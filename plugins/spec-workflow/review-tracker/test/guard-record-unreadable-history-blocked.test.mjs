// An earlier attempt's result.json that is there but cannot be read (EACCES) is an unreadable input of the recording: the
// recording is never refused (exit 3) before the write-ahead; it saves a blocked attempt whose reason names the attempt and the
// error code, does not run the checker, and demotes a `guarded` Status. In-memory fs (nothing is written under the worktree).
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const recorder = path.resolve("plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs");
const fixture = path.resolve("plugins/spec-workflow/review-tracker/test/fixtures/tlc/checkout");

async function record(t, { root, withCoverage, args, garbled = false }) {
  const specs = root + "/.claude/specs";
  const model = specs + "/demo.guards/KI-1";
  const ki = specs + "/demo.known-issues.md";
  const tracker = specs + "/tracker.json";
  const entry = specs + "/demo.guards.evidence/KI-1";
  const previous = entry + "/20261101T000000Z-001";
  const unreadableFile = previous + "/result.json";
  const dirs = new Set([root, root + "/.claude", specs, specs + "/demo.guards", model, specs + "/demo.guards.evidence", entry, previous]);
  const files = new Map([
    [ki, "| KI-1 | fixture | guarded 2026-11-01 |\n"],
    [tracker, JSON.stringify({ slug: "demo", status: "closed", outcome: "complete" })],
    [unreadableFile, JSON.stringify({ outcome: "pass", date: "2026-11-01", checker: { pinned: true }, coverage: { repos: {}, items: [], report: [] } })],
    ...fs.readdirSync(fixture).map((name) => [model + "/" + name, fs.readFileSync(path.join(fixture, name))]),
  ]);
  if (garbled) files.set(unreadableFile, "{");   // there, readable, but not JSON: the covered pass is not known
  if (withCoverage) files.set(model + "/Coverage.json", JSON.stringify({ schema_version: 1, repos: {}, items: [] }));
  const virtual = (p) => typeof p === "string" && (p === root || p.startsWith(root + "/"));
  const error = (code) => Object.assign(new Error(code), { code });
  const stat = (p) => ({ name: path.basename(p), isFile: () => files.has(p), isDirectory: () => dirs.has(p), isSymbolicLink: () => false });
  let injected = false;
  const mock = (name, fn) => {
    const original = fs[name];
    t.mock.method(fs, name, (p, ...rest) => (virtual(p) ? fn(p, ...rest) : original(p, ...rest)));
  };
  mock("readFileSync", (p, encoding) => {
    if (p === unreadableFile && !garbled) { injected = true; throw error("EACCES"); }
    if (!files.has(p)) throw error("ENOENT");
    const data = Buffer.from(files.get(p));
    return encoding ? data.toString(encoding) : data;
  });
  mock("readdirSync", (p, options) => {
    if (!dirs.has(p)) throw error("ENOENT");
    return [...dirs, ...files.keys()].filter((c) => path.dirname(c) === p).map((c) => (options?.withFileTypes ? stat(c) : path.basename(c)));
  });
  mock("existsSync", (p) => files.has(p) || dirs.has(p));
  mock("statSync", (p) => { if (!files.has(p) && !dirs.has(p)) throw error("ENOENT"); return stat(p); });
  mock("openSync", (p) => p);
  mock("closeSync", () => {});
  mock("writeSync", (p, data) => { files.set(p, data); });
  mock("writeFileSync", (p, data) => { files.set(p, data); });
  mock("unlinkSync", (p) => { files.delete(p); });
  mock("mkdirSync", (p) => { dirs.add(p); });
  mock("renameSync", (from, to) => { files.set(to, files.get(from)); files.delete(from); });

  const argv = process.argv;
  const exitCode = process.exitCode;
  let code;
  try {
    syncBuiltinESMExports();
    process.argv = [process.execPath, recorder, specs, "demo", "KI-1", model, tracker, ...args];
    // a fresh module instance per recording (the recorder runs on import)
    await import(`${pathToFileURL(recorder)}?${encodeURIComponent(root)}`);
    code = process.exitCode;
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  const saved = [...files.keys()].filter((p) => p.startsWith(entry + "/") && p.endsWith("/result.json") && p !== unreadableFile);
  const tlcDirs = [...dirs].filter((p) => p.startsWith(entry + "/") && p.endsWith("/tlc"));
  return { injected, code, saved, tlcDirs, files, ki };
}

for (const [name, opts] of [
  ["--check with no Coverage.json and unreadable covered history", { withCoverage: false, args: ["--check"] }],
  ["a recording (no --check) with an unreadable earlier attempt", { withCoverage: false, args: [] }],
]) {
  test(`${name}: a blocked attempt naming the read error, the checker not run, guarded demoted`, async (t) => {
    const root = `/virtual-history-blocked-${opts.args.length ? "check" : "record"}`;
    const r = await record(t, { root, ...opts });
    assert.ok(r.injected, "the earlier attempt's result.json read must fail");
    assert.equal(r.code, 2);
    assert.equal(r.saved.length, 1, "exactly one new attempt is saved");
    const result = JSON.parse(r.files.get(r.saved[0]));
    assert.equal(result.outcome, "blocked");
    assert.match(result.reason, /^attempt record cannot be read: 20261101T000000Z-001: .*EACCES/);
    assert.deepEqual(r.tlcDirs, [], "the checker is not run");
    assert.match(r.files.get(r.ki), /\| guard blocked \d{4}-\d{2}-\d{2} \(last pass 2026-11-01\) \|/);
  });
}

test("--check with no Coverage.json over a covered pass whose result.json is not JSON: blocked, the checker not run, guarded demoted", async (t) => {
  const r = await record(t, { root: "/virtual-history-garbled-check", withCoverage: false, args: ["--check"], garbled: true });
  assert.equal(r.code, 2, "never a refusal (exit 3)");
  assert.equal(r.saved.length, 1, "exactly one new attempt is saved");
  const result = JSON.parse(r.files.get(r.saved[0]));
  assert.equal(result.outcome, "blocked");
  assert.match(result.reason, /^Coverage\.json missing; attempt 20261101T000000Z-001 record cannot be read/);
  assert.equal(result.coverage, null);
  assert.deepEqual(r.tlcDirs, [], "the checker is not run");
  assert.match(r.files.get(r.ki), /\| guard blocked \d{4}-\d{2}-\d{2} \(last pass 2026-11-01\) \|/);
});
