// The run-once cache of the ordinary suite (helpers/ordinary-cache.mjs): a saved run is read only for the same tree, with its completion
// marker and complete; two checks that start at once run the suite once; a stale lock is taken over.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { EXPECTED_ARTIFACTS, MARKER, fileProblem, loadSaved, lockIsStale, obtain, runProblems, save, treeHash } from "./helpers/ordinary-cache.mjs";

const scratch = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ordinary-cache-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
// a finished run's output directory: what the driver and clean-controls leave
function makeRun(dir, extra = {}) {
  fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "logs", "a.log"), "a\n");
  for (const f of EXPECTED_ARTIFACTS) { // every artifact the cache requires, whatever the manifest says
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), f === "driver-result.json" ? '{"code":0}\n' : "x\n");
  }
  fs.writeFileSync(path.join(dir, "summary.json"), "{}\n");
  fs.writeFileSync(path.join(dir, "bundle.json"), JSON.stringify({ files: ["summary.json", "logs/a.log", ...(extra.files ?? [])] }));
  return dir;
}
const repoWith = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, "plugins", f)), { recursive: true }); fs.writeFileSync(path.join(dir, "plugins", f), text); } return dir; };

test("the tree hash follows the sorted paths and contents under plugins/, never the mtime", (t) => {
  const repo = repoWith(scratch(t), { "a/x.txt": "one", "b.txt": "two" });
  const h = treeHash(repo);
  assert.match(h, /^[0-9a-f]{64}$/);
  fs.utimesSync(path.join(repo, "plugins/b.txt"), new Date(1e9), new Date(1e9));
  assert.equal(treeHash(repo), h, "a touched file with the same content");
  fs.writeFileSync(path.join(repo, "plugins/b.txt"), "twO");
  assert.notEqual(treeHash(repo), h, "a changed content");
  fs.writeFileSync(path.join(repo, "plugins/b.txt"), "two");
  assert.equal(treeHash(repo), h);
  fs.renameSync(path.join(repo, "plugins/b.txt"), path.join(repo, "plugins/c.txt"));
  assert.notEqual(treeHash(repo), h, "a renamed file");
  fs.renameSync(path.join(repo, "plugins/c.txt"), path.join(repo, "plugins/b.txt"));
  fs.writeFileSync(path.join(repo, "outside.txt"), "not under plugins");
  assert.equal(treeHash(repo), h, "files outside plugins/ do not count");
});

test("a saved run is read only on a hash match with its marker and a complete run", (t) => {
  const root = path.join(scratch(t), "cache");
  const run = makeRun(path.join(scratch(t), "run"));
  const hash = "a".repeat(64), other = "b".repeat(64);
  assert.equal(loadSaved(root, hash), null, "nothing saved");
  save(root, hash, run, "run-1");
  assert.deepEqual(loadSaved(root, hash), { dir: path.join(root, hash), run_id: "run-1" });
  assert.equal(loadSaved(root, other), null, "another tree hash");
  // a directory copied under another hash names its own tree in the marker
  fs.cpSync(path.join(root, hash), path.join(root, other), { recursive: true });
  assert.equal(loadSaved(root, other), null, "the marker names another tree");
  assert.match(runProblems(path.join(root, other), other)[0], /the marker names the tree/);
  // no marker
  fs.rmSync(path.join(root, hash, MARKER));
  assert.equal(loadSaved(root, hash), null, "no marker");
  assert.deepEqual(runProblems(path.join(root, hash), hash), ["no completion marker"]);
  // incomplete: a file bundle.json lists is gone, or empty; a required file is missing
  for (const [name, damage] of [["listed file removed", (d) => fs.rmSync(path.join(d, "logs/a.log"))], ["listed file emptied", (d) => fs.writeFileSync(path.join(d, "logs/a.log"), "")], ["summary removed", (d) => fs.rmSync(path.join(d, "summary.json"))], ["no driver result", (d) => fs.rmSync(path.join(d, "driver-result.json"))]]) {
    const h = createHash(name);
    save(root, h, run, "run-2");
    assert.ok(loadSaved(root, h), `${name}: complete before the damage`);
    damage(path.join(root, h));
    assert.equal(loadSaved(root, h), null, name);
  }
});

test("a saved run missing a required artifact is refused even when bundle.json does not list it, and the expected set is the 15 runs", (t) => {
  const root = path.join(scratch(t), "cache");
  assert.equal(EXPECTED_ARTIFACTS.filter((f) => f.endsWith(".receipt.json")).length, 15, "one receipt per run of the driver's CANON list");
  for (const f of ["summary.json", "bundle.json", "driver-result.json", "driver-output.log", "node-tests-root.tap", "node-tests-testdir.tap", "logs/shard-impl-seq/impl-seq.log", "property-zero-test-property-seed-101.rc", "impl-seq-gen2.sec"]) assert.ok(EXPECTED_ARTIFACTS.includes(f), f);
  const cases = [
    ["a per-seed receipt", "property-preflight-generation-model-seed-202.receipt.json"],
    ["a shard log", "logs/shard-mutants/mutants.log"],
    ["a node-tests TAP file", "node-tests-testdir.tap"],
    ["an impl-seq exit code", "impl-seq-gen1.rc"],
  ];
  // the fixture's bundle.json LISTS every artifact of the table, so each case really has the manifest entry to remove
  const run = makeRun(path.join(scratch(t), "run"), { files: cases.map(([, a]) => a) });
  cases.forEach(([name, artifact], i) => {
    const h = String(i + 1).repeat(64);
    save(root, h, run, "run-m");
    const dir = path.join(root, h);
    const listedNow = () => JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8")).files;
    assert.ok(listedNow().includes(artifact), `${name}: bundle.json lists it`);
    assert.ok(loadSaved(root, h), `${name}: complete before the damage`);
    // delete the artifact AND its bundle.json entry
    fs.rmSync(path.join(dir, artifact));
    const bundle = JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8"));
    bundle.files = bundle.files.filter((f) => f !== artifact);
    fs.writeFileSync(path.join(dir, "bundle.json"), JSON.stringify(bundle));
    assert.equal(listedNow().includes(artifact), false, `${name}: the entry is gone`);
    assert.equal(loadSaved(root, h), null, `${name}: refused`);
    assert.ok(runProblems(dir, h).some((p) => p.startsWith(`${artifact} is missing`)), name);
    // an emptied one is refused too
    fs.writeFileSync(path.join(dir, artifact), "");
    assert.equal(loadSaved(root, h), null, `${name}: emptied`);
  });
});

test("a saved run is refused when a required file is a directory, a symlink, a FIFO or leaves the run directory", (t) => {
  const root = path.join(scratch(t), "cache");
  const outside = path.join(scratch(t), "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "big.log"), "non-empty, but outside the run directory\n");
  const receipt = "property-preflight-generation-model-seed-202.receipt.json";
  const log = "logs/shard-mutants/mutants.log";
  const run = makeRun(path.join(scratch(t), "run"), { files: [receipt, log, "logs/b.log"] });
  fs.writeFileSync(path.join(run, "logs/b.log"), "b\n");
  const asDir = (d, f) => { fs.rmSync(path.join(d, f)); fs.mkdirSync(path.join(d, f)); fs.writeFileSync(path.join(d, f, "inner"), "a directory has a non-zero size and contents\n"); };
  const asLink = (d, f) => { fs.rmSync(path.join(d, f)); fs.symlinkSync(path.join(outside, "big.log"), path.join(d, f)); };
  const cases = [
    ["a directory in place of a required receipt", (d) => asDir(d, receipt), receipt],
    ["a symlink in place of a required log, to a non-empty file outside", (d) => asLink(d, log), log],
    ["a directory in place of a bundle-listed file", (d) => asDir(d, "logs/a.log"), "listed in bundle.json: logs/a.log"],
    ["a symlink in place of a bundle-listed file", (d) => asLink(d, "logs/b.log"), "listed in bundle.json: logs/b.log"],
    ["a symlinked directory above a required log", (d) => { fs.cpSync(path.join(d, "logs/shard-mutants"), path.join(outside, "shard-mutants"), { recursive: true }); fs.rmSync(path.join(d, "logs/shard-mutants"), { recursive: true }); fs.symlinkSync(path.join(outside, "shard-mutants"), path.join(d, "logs/shard-mutants")); }, "logs/shard-mutants/mutants.log"],
    ["a directory in place of summary.json", (d) => asDir(d, "summary.json"), "summary.json"],
    ["a symlink in place of driver-result.json", (d) => asLink(d, "driver-result.json"), "driver-result.json"],
    ["a directory in place of bundle.json", (d) => asDir(d, "bundle.json"), "bundle.json"],
    ["a symlink in place of bundle.json", (d) => asLink(d, "bundle.json"), "bundle.json"],
    ["a directory in place of the marker", (d) => asDir(d, MARKER), "no completion marker"],
    ["a symlink in place of the marker", (d) => { const m = path.join(outside, "marker"); fs.copyFileSync(path.join(d, MARKER), m); fs.rmSync(path.join(d, MARKER)); fs.symlinkSync(m, path.join(d, MARKER)); }, "no completion marker"],
    ["a bundle entry that leaves the run directory", (d) => { const b = JSON.parse(fs.readFileSync(path.join(d, "bundle.json"), "utf8")); b.files.push("../outside/big.log"); fs.writeFileSync(path.join(d, "bundle.json"), JSON.stringify(b)); }, "listed in bundle.json: ../outside/big.log"],
    ["an absolute bundle entry", (d) => { const b = JSON.parse(fs.readFileSync(path.join(d, "bundle.json"), "utf8")); b.files.push(path.join(outside, "big.log")); fs.writeFileSync(path.join(d, "bundle.json"), JSON.stringify(b)); }, "listed in bundle.json:"],
  ];
  const mkfifo = spawnSync("mkfifo", [path.join(scratch(t), "probe")]);
  if (mkfifo.status === 0) cases.push(["a FIFO in place of a required receipt", (d) => { fs.rmSync(path.join(d, receipt)); assert.equal(spawnSync("mkfifo", [path.join(d, receipt)]).status, 0); }, receipt]);
  cases.forEach(([name, damage, expectProblem], i) => {
    const h = createHash(`nonreg-${i}`);
    save(root, h, run, "run-n");
    const dir = path.join(root, h);
    assert.ok(loadSaved(root, h), `${name}: complete before the damage`);
    damage(dir);
    assert.equal(loadSaved(root, h), null, `${name}: refused`);
    assert.ok(runProblems(dir, h).some((p) => p.includes(expectProblem)), `${name}: names ${expectProblem}, got ${JSON.stringify(runProblems(dir, h))}`);
  });
  // a run directory that is itself a symlink to a complete run is refused
  const real = path.join(root, createHash("real"));
  save(root, createHash("real"), run, "run-r");
  assert.ok(loadSaved(root, createHash("real")));
  const linkHash = createHash("linked");
  fs.symlinkSync(real, path.join(root, linkHash));
  fs.cpSync(path.join(real, MARKER), path.join(scratch(t), "m"));
  assert.equal(loadSaved(root, linkHash), null, "the run directory is a symlink");
});

test("fileProblem accepts a regular non-empty file and judges each shape", (t) => {
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, "ok"), "x");
  fs.writeFileSync(path.join(dir, "empty"), "");
  fs.mkdirSync(path.join(dir, "d"));
  assert.equal(fileProblem(dir, "ok"), null);
  for (const [rel, re] of [["empty", /missing or empty/], ["nope", /missing or empty/], ["d", /a directory/], ["../x", /leaves/], ["a//b", /leaves/], ["/etc/passwd", /not a path inside/], ["", /not a path inside/], [null, /not a path inside/]]) assert.match(fileProblem(dir, rel), re, String(rel));
});

const createHash = (s) => Buffer.from(s).toString("hex").padEnd(64, "0").slice(0, 64);

test("save writes the marker last and replaces an earlier incomplete save", (t) => {
  const root = path.join(scratch(t), "cache");
  const run = makeRun(path.join(scratch(t), "run"));
  const hash = "c".repeat(64);
  fs.mkdirSync(path.join(root, hash), { recursive: true });
  fs.writeFileSync(path.join(root, hash, "junk"), "left by a crashed save");
  save(root, hash, run, "run-3");
  assert.ok(loadSaved(root, hash));
  assert.equal(fs.existsSync(path.join(root, hash, "junk")), false);
  assert.deepEqual(fs.readdirSync(root).filter((n) => n.startsWith(".")), [], "no temp or dead directory is left");
});

test("two checks that start at once run the suite once; the other reuses the saved run", async (t) => {
  const root = path.join(scratch(t), "cache");
  const hash = "d".repeat(64);
  let produced = 0;
  const check = () => obtain({
    root, hash, pollMs: 20,
    produce: async (runId) => {
      produced++;
      await new Promise((r) => setTimeout(r, 300));
      save(root, hash, makeRun(path.join(scratch(t), `run-${produced}`)), runId);
    },
  });
  const results = await Promise.all([check(), check(), check()]);
  assert.equal(produced, 1);
  assert.deepEqual(results.map((r) => r.mode).sort(), ["ran", "reused", "reused"]);
  assert.equal(new Set(results.map((r) => r.run_id)).size, 1, "every check names the same run");
  assert.equal(fs.existsSync(path.join(root, `${hash}.lock`)), false, "the lock is released");
  assert.equal((await check()).mode, "reused");
  assert.equal(produced, 1);
});

test("a check reruns the suite when the saved run has no marker or the tree differs, and a failed run leaves no lock", async (t) => {
  const root = path.join(scratch(t), "cache");
  const hash = "e".repeat(64), next = "f".repeat(64);
  const run = makeRun(path.join(scratch(t), "run"));
  save(root, hash, run, "run-old");
  fs.rmSync(path.join(root, hash, MARKER));
  let produced = 0;
  const produce = (h) => async (runId) => { produced++; save(root, h, run, runId); };
  assert.equal((await obtain({ root, hash, produce: produce(hash), pollMs: 20 })).mode, "ran", "no marker");
  assert.equal((await obtain({ root, hash: next, produce: produce(next), pollMs: 20 })).mode, "ran", "another tree");
  assert.equal(produced, 2);
  await assert.rejects(obtain({ root, hash: "9".repeat(64), produce: async () => { throw new Error("driver crashed"); }, pollMs: 20 }), /driver crashed/);
  assert.equal(fs.existsSync(path.join(root, `${"9".repeat(64)}.lock`)), false);
});

test("a lock whose owner is dead, or that is too old, is stale and taken over; a live owner's lock is waited for", async (t) => {
  const root = path.join(scratch(t), "cache");
  fs.mkdirSync(root, { recursive: true });
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  const deadPid = Number(dead.stdout);
  const lockOf = (hash, pid) => { const l = path.join(root, `${hash}.lock`); fs.mkdirSync(l); if (pid !== null) fs.writeFileSync(path.join(l, "pid"), `${pid} ${Date.now()}\n`); return l; };
  assert.equal(lockIsStale(lockOf("1".repeat(64), deadPid)), true, "dead owner");
  assert.equal(lockIsStale(lockOf("2".repeat(64), process.pid)), false, "live owner");
  assert.equal(lockIsStale(lockOf("3".repeat(64), process.pid), 1, Date.now() + 5000), true, "older than the limit");
  assert.equal(lockIsStale(lockOf("4".repeat(64), null)), false, "a lock whose pid file is not written yet");
  assert.equal(lockIsStale(path.join(root, "nothing.lock")), false, "no lock");
  // a dead owner's lock does not block: the check takes over and runs
  const hash = "5".repeat(64);
  lockOf(hash, deadPid);
  const run = makeRun(path.join(scratch(t), "run"));
  const got = await obtain({ root, hash, pollMs: 20, produce: async (runId) => save(root, hash, run, runId) });
  assert.equal(got.mode, "ran");
  // a live owner's lock is waited for, and the saved run it makes is reused
  const live = "6".repeat(64);
  lockOf(live, process.pid);
  setTimeout(() => { save(root, live, run, "run-by-owner"); fs.rmSync(path.join(root, `${live}.lock`), { recursive: true }); }, 200);
  const waited = await obtain({ root, hash: live, pollMs: 20, produce: async () => assert.fail("the waiter must not run the suite") });
  assert.deepEqual([waited.mode, waited.run_id], ["reused", "run-by-owner"]);
});
