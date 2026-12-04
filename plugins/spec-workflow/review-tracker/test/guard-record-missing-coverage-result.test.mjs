import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

const recorder = new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url);
const fixture = fileURLToPath(new URL("./fixtures/tlc/checkout", import.meta.url));

test("a missing Coverage.json leaves null coverage even when an older pass recorded coverage", async () => {
  const specs = "/virtual/.claude/specs";
  const model = specs + "/demo.guards/KI-1";
  const entry = specs + "/demo.guards.evidence/KI-1";
  const old = "20261101T000000Z-001";
  const tracker = "/virtual/tracker.json";
  const dirs = new Set([specs, model, entry, entry + "/" + old]);
  const files = new Map([
    [tracker, JSON.stringify({ slug: "demo", status: "closed", outcome: "complete" })],
    [specs + "/demo.known-issues.md", "| KI-1 | fixture | guarded 2026-11-01 |\n"],
    [entry + "/" + old + "/result.json", JSON.stringify({
      slug: "demo", entry: "KI-1", date: "2026-11-01", outcome: "pass",
      checker: { pinned: true },
      coverage: { repos: {}, items: [], report: [] },
    })],
  ]);
  for (const f of fs.readdirSync(fixture)) {
    files.set(model + "/" + f, fs.readFileSync(path.join(fixture, f)));
  }

  const original = { ...fs };
  const virtual = (p) => typeof p === "string" && p.startsWith("/virtual/");
  const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  const stat = (p) => ({
    name: path.basename(p),
    isFile: () => files.has(p),
    isDirectory: () => dirs.has(p),
    isSymbolicLink: () => false,
  });
  const argv = process.argv;
  const exitCode = process.exitCode;
  let exit;
  try {
    fs.readFileSync = (p, encoding) => {
      if (!virtual(p)) return original.readFileSync(p, encoding);
      if (!files.has(p)) throw missing();
      const data = Buffer.from(files.get(p));
      return encoding ? data.toString(encoding) : data;
    };
    fs.readdirSync = (p, opts) => {
      if (!virtual(p)) return original.readdirSync(p, opts);
      if (!dirs.has(p)) throw missing();
      const children = [...dirs, ...files.keys()].filter((child) => path.dirname(child) === p);
      return children.map((child) => opts?.withFileTypes ? stat(child) : path.basename(child));
    };
    fs.statSync = (p) => {
      if (!virtual(p)) return original.statSync(p);
      if (!dirs.has(p) && !files.has(p)) throw missing();
      return stat(p);
    };
    fs.openSync = (p, ...args) => virtual(p) ? p : original.openSync(p, ...args);
    fs.closeSync = (fd) => { if (!virtual(fd)) original.closeSync(fd); };
    fs.writeSync = (fd, data) => { files.set(fd, data); };
    fs.writeFileSync = (p, data) => { files.set(p, data); };
    fs.unlinkSync = (p) => { files.delete(p); };
    fs.renameSync = (from, to) => {
      files.set(to, files.get(from));
      files.delete(from);
    };
    fs.mkdirSync = (p) => { dirs.add(p); };
    syncBuiltinESMExports();
    process.argv = [process.execPath, fileURLToPath(recorder), specs, "demo", "KI-1", model, tracker, "--check"];
    await import(recorder);
    exit = process.exitCode;
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    for (const name of ["readFileSync", "readdirSync", "statSync", "openSync", "closeSync", "writeSync",
      "writeFileSync", "unlinkSync", "renameSync", "mkdirSync"]) fs[name] = original[name];
    syncBuiltinESMExports();
  }

  assert.equal(exit, 2);
  const saved = [...files].filter(([p]) => p.startsWith(entry + "/") && p.endsWith("/result.json"));
  assert.equal(saved.length, 2);
  const result = JSON.parse(saved.at(-1)[1]);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.reason, `Coverage.json missing; attempt ${old} recorded coverage`);
  assert.equal(result.coverage, null);
});
