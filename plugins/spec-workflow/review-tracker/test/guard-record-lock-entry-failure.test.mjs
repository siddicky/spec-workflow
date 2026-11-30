import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const recorder = fileURLToPath(new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url));

for (const scenario of ["released-after-collision", "holder-write-error"]) {
  test("P-12.3 records no attempt and publishes nothing: " + scenario, async (t) => {
    const root = path.resolve(".virtual-guard-lock-check");
    const lock = path.join(root, "demo.guards.lock");
    const issues = path.join(root, "demo.known-issues.md");
    const guards = path.join(root, "demo.guards.md");
    const tracker = path.join(root, "tracker.json");
    const entry = path.join(root, "demo.guards.evidence", "KI-1");
    const previousIssues = "| KI-1 | plan | a | a | a | guarded 2026-11-01 |\n";
    const previousGuards = "# Guards: demo\n\n## KI-1\n- Current result: pass\n\n";
    const files = new Map([
      [issues, previousIssues],
      [guards, previousGuards],
      [tracker, JSON.stringify({ slug: "demo", status: "closed", outcome: "complete" })],
    ]);
    const directories = new Set();
    const holderLine = process.pid + " " + Date.now() + " prior-holder\n";
    if (scenario === "released-after-collision") files.set(lock, holderLine);
    const error = (code) => Object.assign(new Error(code), { code });
    const { readFileSync: read, openSync: open, closeSync: close, writeSync: write } = fs;

    t.mock.method(fs, "readFileSync", (file, ...args) => {
      if (typeof file !== "string" || !file.startsWith(root + path.sep)) return read(file, ...args);
      if (!files.has(file)) throw error("ENOENT");
      const value = files.get(file);
      if (file === lock && value === holderLine) files.delete(lock);
      return value;
    });
    t.mock.method(fs, "mkdirSync", (dir) => directories.add(dir));
    t.mock.method(fs, "readdirSync", (dir) => {
      if (!directories.has(dir)) throw error("ENOENT");
      return [...directories].filter((d) => path.dirname(d) === dir).map((d) => path.basename(d));
    });
    t.mock.method(fs, "existsSync", (file) => files.has(file));
    t.mock.method(fs, "openSync", (file, ...args) => {
      if (file !== lock) return open(file, ...args);
      if (files.has(file)) throw error("EEXIST");
      files.set(file, "");
      return 100;
    });
    t.mock.method(fs, "writeSync", (fd, contents, ...args) => {
      if (fd !== 100) return write(fd, contents, ...args);
      if (scenario === "holder-write-error") throw error("EIO");
      files.set(lock, contents);
    });
    t.mock.method(fs, "closeSync", (fd) => { if (fd !== 100) close(fd); });
    t.mock.method(fs, "unlinkSync", (file) => files.delete(file));
    t.mock.method(fs, "rmSync", (file) => files.delete(file));
    t.mock.method(fs, "writeFileSync", (file, contents) => files.set(file, contents));
    t.mock.method(fs, "renameSync", (from, to) => {
      files.set(to, files.get(from));
      files.delete(from);
    });

    const stderr = t.mock.method(console, "error", () => {});
    t.mock.method(console, "log", () => {});
    const savedArgv = process.argv;
    const savedExitCode = process.exitCode;
    try {
      process.argv = [process.execPath, recorder, root, "demo", "KI-1", path.join(root, "missing-model"), tracker];
      await import(pathToFileURL(recorder).href + "?" + scenario);
      assert.equal(process.exitCode, 2);
    } finally {
      process.argv = savedArgv;
      process.exitCode = savedExitCode;
    }

    assert.equal(files.get(issues), previousIssues);
    assert.equal(files.get(guards), previousGuards);
    const results = [...files].filter(([file]) => file.startsWith(entry + path.sep) && path.basename(file) === "result.json");
    assert.equal(results.length, 0, "no attempt is saved when the lock cannot be taken");
    assert.equal([...files.keys()].some((file) => file.startsWith(entry)), false, "no attempt dir or file exists");
    const expected = scenario === "released-after-collision" ? /^publication lock held by / : /^publication lock unreadable: /;
    const notRecorded = stderr.mock.calls.map(({ arguments: [line] }) => String(line)).find((line) => line.startsWith("guard-record: not recorded: "));
    assert.ok(notRecorded, "the not recorded line is printed");
    assert.match(notRecorded.slice("guard-record: not recorded: ".length), expected);
    assert.ok(notRecorded.endsWith("; no attempt was recorded"), notRecorded);
  });
}
