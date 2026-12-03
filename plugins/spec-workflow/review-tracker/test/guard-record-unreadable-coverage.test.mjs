import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

test("an unreadable Coverage.json records a blocked attempt with its read reason", async () => {
  const scripts = path.resolve("plugins/spec-workflow/skills/spec-guard/scripts");
  const recorder = path.join(scripts, "guard-record.mjs");
  const fixture = path.resolve("plugins/spec-workflow/review-tracker/test/fixtures/tlc/checkout");
  const specs = "/virtual-coverage/.claude/specs";
  const model = specs + "/demo.guards/KI-1";
  const registry = model + "/Coverage.json";
  const tracker = "/virtual-coverage/tracker.json";
  const ki = specs + "/demo.known-issues.md";
  const entry = specs + "/demo.guards.evidence/KI-1";
  const dirs = new Set([specs, model]);
  const files = new Map([
    [ki, "| KI-1 | fixture | guarded 2026-11-01 |\n"],
    [tracker, JSON.stringify({ slug: "demo", status: "closed", outcome: "complete" })],
    [registry, "{}"],
    ...fs.readdirSync(fixture).map((name) => [
      model + "/" + name, fs.readFileSync(path.join(fixture, name)),
    ]),
  ]);
  const original = { ...fs };
  const virtual = (p) => typeof p === "string" && p.startsWith("/virtual-coverage/");
  const error = (code) => Object.assign(new Error(code), { code });
  const stat = (p) => ({
    name: path.basename(p),
    isFile: () => files.has(p),
    isDirectory: () => dirs.has(p),
    isSymbolicLink: () => false,
  });
  const argv = process.argv;
  const exit = process.exitCode;
  let resultCode;

  try {
    fs.readFileSync = (p, encoding) => {
      if (!virtual(p)) return original.readFileSync(p, encoding);
      if (p === registry) throw error("EACCES");
      if (!files.has(p)) throw error("ENOENT");
      const data = Buffer.from(files.get(p));
      return encoding ? data.toString(encoding) : data;
    };
    fs.readdirSync = (p, options) => {
      if (!virtual(p)) return original.readdirSync(p, options);
      if (!dirs.has(p)) throw error("ENOENT");
      return [...dirs, ...files.keys()].filter((child) => path.dirname(child) === p)
        .map((child) => options?.withFileTypes ? stat(child) : path.basename(child));
    };
    fs.statSync = (p) => {
      if (!virtual(p)) return original.statSync(p);
      if (!dirs.has(p) && !files.has(p)) throw error("ENOENT");
      return stat(p);
    };
    fs.openSync = (p, ...args) => virtual(p) ? p : original.openSync(p, ...args);
    fs.closeSync = (fd) => { if (!virtual(fd)) original.closeSync(fd); };
    fs.writeSync = (fd, data) => { files.set(fd, data); };
    fs.writeFileSync = (p, data) => { files.set(p, data); };
    fs.unlinkSync = (p) => { files.delete(p); };
    fs.mkdirSync = (p) => { dirs.add(p); };
    fs.renameSync = (from, to) => {
      files.set(to, files.get(from));
      files.delete(from);
    };
    syncBuiltinESMExports();
    process.argv = [process.execPath, recorder, specs, "demo", "KI-1", model, tracker, "--check"];
    await import(pathToFileURL(recorder));
    resultCode = process.exitCode;
  } finally {
    process.argv = argv;
    process.exitCode = exit;
    for (const name of ["readFileSync", "readdirSync", "statSync", "openSync", "closeSync",
      "writeSync", "writeFileSync", "unlinkSync", "mkdirSync", "renameSync"]) {
      fs[name] = original[name];
    }
    syncBuiltinESMExports();
  }

  assert.equal(resultCode, 2);
  const saved = [...files].filter(([p]) => p.startsWith(entry + "/") && p.endsWith("/result.json"));
  assert.equal(saved.length, 1, "the recorder must persist the blocked attempt");
  const result = JSON.parse(saved[0][1]);
  assert.equal(result.outcome, "blocked");
  assert.equal(result.reason, "Coverage.json cannot be read: EACCES");
  assert.match(files.get(ki), /\| guard blocked \d{4}-\d{2}-\d{2} \(last pass 2026-11-01\) \|/);
});
