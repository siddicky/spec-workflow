import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

test("an unreadable workspace marker blocks an aliased guard recheck and demotes guarded", async (t) => {
  const root = "/virtual-guard-workspace";
  const repo = root + "/api";
  const specs = repo + "/.claude/specs";
  const marker = root + "/.spec-workspace.json";
  const model = specs + "/demo.guards/KI-1";
  const ki = specs + "/demo.known-issues.md";
  const entry = specs + "/demo.guards.evidence/KI-1";
  const prior = entry + "/20261101T000000Z-001";
  const revision = "a".repeat(40);
  const recorder = path.resolve("plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs");
  const fixture = path.resolve("plugins/spec-workflow/review-tracker/test/fixtures/tlc/checkout");
  const coverage = {
    schema_version: 1,
    repos: { api: { synced: revision } },
    items: [{ repo: "api", path: "src/a.js", symbol: "f", definition: "^function f", lines: [1, 3] }],
  };
  const dirs = new Set([root, repo, specs, model, path.dirname(model), entry, path.dirname(entry), prior]);
  const files = new Map([
    [marker, JSON.stringify({ id: "demo", repos: { api: "api" } })],
    [specs + "/demo.md", "# Spec: demo\n> Status: APPROVED by user\n"],
    [ki, "| KI-1 | fixture | guarded 2026-11-01 |\n"],
    [prior + "/result.json", JSON.stringify({ outcome: "pass", date: "2026-11-01",
      checker: { pinned: true }, coverage: { report: [], items: [] } })],
    [model + "/Coverage.json", JSON.stringify(coverage)],
    ...fs.readdirSync(fixture).map((name) => [model + "/" + name, fs.readFileSync(path.join(fixture, name))]),
  ]);
  const virtual = (p) => typeof p === "string" && (p === root || p.startsWith(root + "/"));
  const error = (code) => Object.assign(new Error(code), { code });
  const stat = (p) => ({
    name: path.basename(p), isFile: () => files.has(p), isDirectory: () => dirs.has(p), isSymbolicLink: () => false,
  });
  const mock = (name, fn) => {
    const original = fs[name];
    t.mock.method(fs, name, (p, ...args) => virtual(p) ? fn(p, ...args) : original(p, ...args));
  };
  let injected = false;
  mock("readFileSync", (p, encoding) => {
    if (p === marker) {
      injected = true;
      throw error("EACCES");
    }
    if (!files.has(p)) throw error("ENOENT");
    const data = Buffer.from(files.get(p));
    return encoding ? data.toString(encoding) : data;
  });
  mock("readdirSync", (p, options) => {
    if (!dirs.has(p)) throw error("ENOENT");
    return [...dirs, ...files.keys()].filter((child) => path.dirname(child) === p)
      .map((child) => options?.withFileTypes ? stat(child) : path.basename(child));
  });
  mock("existsSync", (p) => files.has(p) || dirs.has(p));
  mock("statSync", (p) => {
    if (!files.has(p) && !dirs.has(p)) throw error("ENOENT");
    return stat(p);
  });
  mock("realpathSync", (p) => p);
  mock("openSync", (p) => p);
  mock("closeSync", () => {});
  mock("writeSync", (p, data) => { files.set(p, data); });
  mock("writeFileSync", (p, data) => { files.set(p, data); });
  mock("unlinkSync", (p) => { files.delete(p); });
  mock("mkdirSync", (p) => { dirs.add(p); });
  mock("renameSync", (from, to) => {
    files.set(to, files.get(from));
    files.delete(from);
  });

  const argv = process.argv;
  const exitCode = process.exitCode;
  let actualExit;
  try {
    syncBuiltinESMExports();
    process.argv = [process.execPath, recorder, specs, "demo", "KI-1", model, "--commit", "api=" + revision, "--check"];
    await import(pathToFileURL(recorder));
    actualExit = process.exitCode;
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }

  assert.ok(injected, "the marker read must fail");
  assert.equal(actualExit, 2, "the read failure must record a blocked attempt");
  const saved = [...files.keys()].filter((p) => p.startsWith(entry + "/") && p.endsWith("/result.json") && p !== prior + "/result.json");
  assert.equal(saved.length, 1);
  const result = JSON.parse(files.get(saved[0]));
  assert.equal(result.outcome, "blocked");
  assert.match(result.reason, /\.spec-workspace\.json.*EACCES/);
  assert.deepEqual([...dirs].filter((p) => p.startsWith(entry + "/") && p.endsWith("/tlc")), []);
  assert.match(files.get(ki), /\| guard blocked \d{4}-\d{2}-\d{2} \(last pass 2026-11-01\) \|/);
});
