import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const recorder = path.resolve("plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs");
const fixture = path.resolve("plugins/spec-workflow/review-tracker/test/fixtures/tlc/checkout");

for (const [input, previousCoverage, failOnce] of [
  ["tracker.json", false, false],
  ["Normal.cfg", false, false],
  ["demo.known-issues.md", true, true],
  [".spec-workspace.json", true, true],
]) {
  test(`--check saves and demotes on EACCES reading ${input}`, async (t) => {
    const root = "/virtual-record-preflight";
    const specs = root + "/api/.claude/specs";
    const model = specs + "/demo.guards/KI-1";
    const entry = specs + "/demo.guards.evidence/KI-1";
    const prior = entry + "/20261101T000000Z-001";
    const ki = specs + "/demo.known-issues.md";
    const tracker = root + "/tracker.json";
    const aliased = input === ".spec-workspace.json";
    const revision = "a".repeat(40);
    const spawnSync = cp.spawnSync;
    t.mock.method(cp, "spawnSync", (command, args, options) => {
      if (command !== "git") return spawnSync(command, args, options);
      const stdout = args.includes("--show-toplevel") ? root + "/api"
        : args.includes("rev-parse") ? revision : "";
      return { status: 0, stdout, stderr: "" };
    });
    const target = input === "Normal.cfg" ? model + "/" + input
      : input === "demo.known-issues.md" ? ki : root + "/" + input;
    const dirs = new Set([root, root + "/api", specs, model, path.dirname(model),
      entry, path.dirname(entry), prior]);
    const files = new Map([
      [root + "/.spec-workspace.json", '{"id":"demo","repos":{"api":"api"}}'],
      [specs + "/demo.md", "# Spec: demo\n> Status: APPROVED by user\n"],
      [ki, "| KI-1 | fixture | guarded 2026-11-01 |\n"],
      [tracker, '{"slug":"demo","status":"closed","outcome":"complete"}'],
      [prior + "/result.json", JSON.stringify({
        outcome: "pass", date: "2026-11-01", checker: { pinned: true },
        coverage: previousCoverage ? { items: [], report: [] } : null,
      })],
      ...fs.readdirSync(fixture).map((name) => [model + "/" + name, fs.readFileSync(path.join(fixture, name))]),
    ]);
    const error = (code) => Object.assign(new Error(code), { code });
    const stat = (p) => ({
      name: path.basename(p), isFile: () => files.has(p),
      isDirectory: () => dirs.has(p), isSymbolicLink: () => false,
    });
    const mock = (name, fn) => {
      const original = fs[name];
      t.mock.method(fs, name, (p, ...args) => (
        typeof p === "string" && (p === root || p.startsWith(root + "/"))
          ? fn(p, ...args) : original(p, ...args)
      ));
    };

    let reads = 0;
    let failures = 0;
    mock("readFileSync", (p, encoding) => {
      if (p === target && (++reads === (aliased ? 2 : 1) || !failOnce)) {
        failures++;
        throw error("EACCES");
      }
      if (!files.has(p)) throw error("ENOENT");
      const bytes = Buffer.from(files.get(p));
      return encoding ? bytes.toString(encoding) : bytes;
    });
    mock("statSync", (p) => {
      if (!files.has(p) && !dirs.has(p)) throw error("ENOENT");
      return stat(p);
    });
    mock("existsSync", (p) => files.has(p) || dirs.has(p));
    mock("realpathSync", (p) => p);
    mock("readdirSync", (p, options) => {
      if (!dirs.has(p)) throw error("ENOENT");
      return [...dirs, ...files.keys()].filter((child) => path.dirname(child) === p)
        .map((child) => options?.withFileTypes ? stat(child) : path.basename(child));
    });
    mock("openSync", (p) => p);
    mock("closeSync", () => {});
    mock("writeSync", (p, bytes) => { files.set(p, bytes); });
    mock("writeFileSync", (p, bytes) => { files.set(p, bytes); });
    mock("unlinkSync", (p) => { files.delete(p); });
    mock("mkdirSync", (p) => { dirs.add(p); });
    mock("renameSync", (from, to) => {
      files.set(to, files.get(from));
      files.delete(from);
    });

    const { argv, exitCode } = process;
    let code;
    try {
      syncBuiltinESMExports();
      const binding = aliased ? ["--commit", "api=" + revision] : [tracker];
      process.argv = [process.execPath, recorder, specs, "demo", "KI-1", model, ...binding, "--check"];
      const url = pathToFileURL(recorder);
      url.searchParams.set("input", input);
      await import(url.href);
      code = process.exitCode;
    } finally {
      process.argv = argv;
      process.exitCode = exitCode;
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }

    if (!aliased) assert.ok(failures, "the read fault must fire");
    assert.equal(code, 2, "the recorder must save a blocked attempt");
    const saved = [...files.keys()].filter((p) => p.startsWith(entry + "/")
      && p.endsWith("/result.json") && p !== prior + "/result.json");
    assert.equal(saved.length, 1);
    const result = JSON.parse(files.get(saved[0]));
    assert.equal(result.outcome, "blocked");
    if (aliased && !failures) {
      assert.match(result.reason, /^Coverage\.json missing;/);
    } else {
      assert.ok(result.reason.includes(input) && result.reason.includes("EACCES"), result.reason);
    }
    assert.match(files.get(ki), /\| guard blocked \d{4}-\d{2}-\d{2} \(last pass 2026-11-01\) \|/);
  });
}
