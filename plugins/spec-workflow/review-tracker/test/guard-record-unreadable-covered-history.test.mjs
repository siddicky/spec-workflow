import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

test("a lost registry and unreadable covered history do not leave a guarded Status", async () => {
  const recorder = path.resolve("plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs");
  const fixture = path.resolve("plugins/spec-workflow/review-tracker/test/fixtures/tlc/checkout");
  const specs = "/virtual-covered-history/.claude/specs";
  const model = specs + "/demo.guards/KI-1";
  const ki = specs + "/demo.known-issues.md";
  const tracker = specs + "/tracker.json";
  const entry = specs + "/demo.guards.evidence/KI-1";
  const previous = entry + "/20261101T000000Z-001";
  const unreadable = previous + "/result.json";
  const dirs = new Set([specs, model, entry, previous]);
  const files = new Map([
    [ki, "| KI-1 | fixture | guarded 2026-11-01 |\n"],
    [tracker, JSON.stringify({ slug: "demo", status: "closed", outcome: "complete" })],
    [unreadable, JSON.stringify({ outcome: "pass", date: "2026-11-01",
      checker: { pinned: true }, coverage: { repos: {}, items: [], report: [] } })],
    ...fs.readdirSync(fixture).map((name) => [
      path.join(model, name), fs.readFileSync(path.join(fixture, name)),
    ]),
  ]);
  const originals = { ...fs };
  const argv = process.argv;
  const exitCode = process.exitCode;
  const isVirtual = (p) => typeof p === "string" && p.startsWith("/virtual-covered-history/");
  const error = (code) => Object.assign(new Error(code), { code });
  const stat = (p) => ({
    name: path.basename(p),
    isDirectory: () => dirs.has(p),
    isFile: () => files.has(p),
    isSymbolicLink: () => false,
  });
  const overrides = {
    readFileSync(p, encoding) {
      if (p === unreadable) throw error("EACCES");
      if (!files.has(p)) throw error("ENOENT");
      const bytes = Buffer.from(files.get(p));
      return encoding ? bytes.toString(encoding) : bytes;
    },
    readdirSync(p, options) {
      if (!dirs.has(p)) throw error("ENOENT");
      return [...dirs, ...files.keys()].filter((child) => path.dirname(child) === p)
        .map((child) => options?.withFileTypes ? stat(child) : path.basename(child));
    },
    statSync(p) {
      if (!dirs.has(p) && !files.has(p)) throw error("ENOENT");
      return stat(p);
    },
    openSync: (p) => p,
    closeSync() {},
    writeSync: (p, data) => files.set(p, data),
    writeFileSync: (p, data) => files.set(p, data),
    mkdirSync: (p) => dirs.add(p),
    renameSync(from, to) {
      files.set(to, files.get(from));
      files.delete(from);
    },
    unlinkSync: (p) => files.delete(p),
  };
  let code;
  try {
    for (const [name, method] of Object.entries(overrides)) {
      fs[name] = (p, ...args) => isVirtual(p) ? method(p, ...args) : originals[name](p, ...args);
    }
    syncBuiltinESMExports();
    process.argv = [process.execPath, recorder, specs, "demo", "KI-1", model, tracker, "--check"];
    await import(pathToFileURL(recorder));
    code = process.exitCode;
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    for (const name of Object.keys(overrides)) fs[name] = originals[name];
    syncBuiltinESMExports();
  }
  assert.match(files.get(ki), /\| guard blocked \d{4}-\d{2}-\d{2} \(last pass 2026-11-01\) \|/);
  assert.equal(code, 2);
});
