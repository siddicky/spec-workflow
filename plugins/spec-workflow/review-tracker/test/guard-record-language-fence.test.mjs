import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

test("a blocked recheck replaces an earlier pass after a language-tagged fence", async (t) => {
  const recorder = fileURLToPath(new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url));
  const root = path.resolve(".virtual-guard-language-fence");
  const tracker = path.join(root, "tracker.json");
  const issues = path.join(root, "demo.known-issues.md");
  const guards = path.join(root, "demo.guards.md");
  const lock = path.join(root, "demo.guards.lock");
  const neighbor = "# Guards: demo\n\n## KI-1\n\n```text\nA note for KI-1.\n```\n\n";
  const files = new Map([
    [tracker, JSON.stringify({ slug: "demo", status: "closed", outcome: "complete" })],
    [issues, "| KI-2 | plan | trigger | signal | fix | guarded 2026-11-01 |\n"],
    [guards, neighbor + "<!-- guard:KI-2:begin -->\n## KI-2\n- Current result: pass\n<!-- guard:KI-2:end -->\n\n"],
  ]);
  const dirs = new Set();
  const error = (code) => Object.assign(new Error(code), { code });
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (typeof file !== "string" || !file.startsWith(root + path.sep)) return read(file, ...args);
    if (!files.has(file)) throw error("ENOENT");
    return files.get(file);
  });
  t.mock.method(fs, "mkdirSync", (dir) => dirs.add(dir));
  t.mock.method(fs, "readdirSync", (dir) => {
    if (!dirs.has(dir)) throw error("ENOENT");
    return [...dirs].filter((child) => path.dirname(child) === dir).map((child) => path.basename(child));
  });
  t.mock.method(fs, "statSync", () => { throw error("ENOENT"); });
  t.mock.method(fs, "existsSync", (file) => files.has(file));
  const { openSync, closeSync } = fs;
  t.mock.method(fs, "openSync", (file, ...args) => file === lock ? 100 : openSync(file, ...args));
  t.mock.method(fs, "writeSync", (_fd, data) => files.set(lock, data));
  t.mock.method(fs, "closeSync", (fd) => { if (fd !== 100) closeSync(fd); });
  t.mock.method(fs, "unlinkSync", (file) => files.delete(file));
  t.mock.method(fs, "writeFileSync", (file, data) => files.set(file, data));
  t.mock.method(fs, "renameSync", (from, to) => {
    files.set(to, files.get(from));
    files.delete(from);
  });
  const stderr = t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {});

  const { argv, exitCode } = process;
  try {
    process.argv = [process.execPath, recorder, root, "demo", "KI-2", path.join(root, "missing-model"), tracker];
    await import(pathToFileURL(recorder).href);
    assert.equal(process.exitCode, 2);
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
  }

  assert.ok(stderr.mock.calls.some(({ arguments: [line] }) => line.includes("blocked: model directory")));
  assert.match(files.get(issues), /\| guard blocked \d{4}-\d{2}-\d{2} \(last pass 2026-11-01\) \|/);
  const published = files.get(guards);
  assert.ok(published.startsWith(neighbor), "the other entry's section must survive byte for byte");
  assert.match(published, /^- Current result: blocked$/m);
  assert.doesNotMatch(published, /^- Current result: pass$/m, "the old pass must not remain visible");
  assert.equal(published.match(/^## KI-2$/gm).length, 1);
});
