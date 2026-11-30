// The run-once cache of the ordinary suite (helpers/ordinary-cache.mjs): a saved run is read only for the same tree, with its completion
// marker and complete; two checks that start at once run the suite once; a stale lock is taken over.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { propertyRunProblems, declaredPropertiesOf } from "./helpers/property-run.mjs";
import { EXPECTED_ARTIFACTS, MARKER, cacheKey, fileProblem, headOf, loadSaved, lockIsStale, obtain, runProblems, save, treeHash } from "./helpers/ordinary-cache.mjs";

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

// ---- F-008: a saved run is reused only when it was made on the same revision
const git = (cwd, ...args) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
function gitRepo(t) {
  const repo = repoWith(scratch(t), { "a/x.txt": "plugin file" });
  fs.mkdirSync(path.join(repo, "docs"));
  fs.writeFileSync(path.join(repo, "docs/plan.md"), "plan v1\n");
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "one");
  return repo;
}
const runOf = (t, head) => { const run = makeRun(path.join(scratch(t), "run")); fs.writeFileSync(path.join(run, "summary.json"), `${JSON.stringify({ head })}\n`); return run; };

test("the cache key follows HEAD, the uncommitted tracked changes and the plugins/ tree, so a change outside plugins/ never reuses an earlier run", (t) => {
  const repo = gitRepo(t);
  const key = cacheKey(repo), tree = treeHash(repo), head = headOf(repo);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.match(head, /^[0-9a-f]{40}$/);
  assert.equal(cacheKey(repo), key, "the same revision, the same key");
  assert.notEqual(key, tree, "the key is not the plugins/ tree hash alone");
  // an uncommitted change to a tracked file outside plugins/
  fs.writeFileSync(path.join(repo, "docs/plan.md"), "plan v2\n");
  assert.equal(treeHash(repo), tree, "plugins/ did not change");
  const dirty = cacheKey(repo);
  assert.notEqual(dirty, key, "an uncommitted tracked change outside plugins/");
  // the same change committed: plugins/ is still the same tree, HEAD moved
  git(repo, "commit", "-q", "-am", "two");
  assert.equal(treeHash(repo), tree, "plugins/ still did not change");
  assert.notEqual(headOf(repo), head);
  const committed = cacheKey(repo);
  assert.notEqual(committed, key, "a later commit outside plugins/");
  assert.notEqual(committed, dirty, "HEAD is part of the key");
  // an uncommitted change under plugins/ moves it too
  fs.writeFileSync(path.join(repo, "plugins/a/x.txt"), "edited");
  assert.notEqual(cacheKey(repo), committed);
  // outside a git checkout the head is no-git and the key still follows plugins/
  const bare = repoWith(scratch(t), { "a.txt": "x" });
  assert.equal(headOf(bare), "no-git");
  assert.match(cacheKey(bare), /^[0-9a-f]{64}$/);
});

test("a saved run whose summary.head is another commit is refused, and the suite runs again", async (t) => {
  const root = path.join(scratch(t), "cache");
  const hash = "7".repeat(64);
  const old = "a".repeat(40), now = "b".repeat(40);
  save(root, hash, runOf(t, old), "run-old");
  assert.ok(loadSaved(root, hash, old), "the run made on its own commit is read");
  assert.equal(loadSaved(root, hash, now), null, "the run made on another commit is refused");
  assert.match(runProblems(path.join(root, hash), hash, now).join("\n"), /summary\.json names the head "a{40}", not the current HEAD b{40}/);
  // no head in the saved summary at all
  const bare = "8".repeat(64);
  save(root, bare, makeRun(path.join(scratch(t), "bare")), "run-bare");
  assert.equal(loadSaved(root, bare, now), null, "a summary that names no head");
  // obtain runs the suite again instead of reusing it, and the new run is the one reused afterwards
  let produced = 0;
  const produce = async (runId) => { produced++; save(root, hash, runOf(t, now), runId); };
  assert.equal((await obtain({ root, hash, head: now, produce, pollMs: 20 })).mode, "ran");
  assert.equal((await obtain({ root, hash, head: now, produce, pollMs: 20 })).mode, "reused");
  assert.equal(produced, 1);
});

// ---- F-009: a property seed run is credited from named tests and runProperty receipts, never from the TAP pass count
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PBT = path.join(HERE, "helpers", "pbt.mjs");
// the preload the driver gives every property run, taken from the driver itself
const observeJs = () => /observe_js <<'JS'\n([\s\S]*?)\nJS\n/.exec(fs.readFileSync(path.join(HERE, "ordinary-suite.sh"), "utf8"))[1].replaceAll("@PBT@", PBT);
function propertyRun(t, suiteSource, seed = 101) {
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, "observe.mjs"), `${observeJs()}\n`);
  fs.writeFileSync(path.join(dir, "suite.test.mjs"), suiteSource);
  const r = spawnSync(process.execPath, ["--import", path.join(dir, "observe.mjs"), "--test", "--test-reporter=tap", path.join(dir, "suite.test.mjs")], { cwd: dir, env: { PATH: process.env.PATH, RT_PBT_SEED: String(seed) }, encoding: "utf8" });
  return { log: r.stdout + r.stderr, status: r.status };
}
const HEADER = `import { test } from "node:test";\nimport { fc, runProperty } from ${JSON.stringify(PBT)};\n`;
const GUARD = `test("guard: executed-count", () => {});\n`;

test("a property seed run is credited with the evaluated count of its runProperty receipts, a named ok line each and the guard test", (t) => {
  const run = propertyRun(t, `${HEADER}test("P-1 sums", () => { runProperty("sums", fc.tuple(fc.nat(), fc.nat()), ([a, b]) => a + b === b + a, { seed: 1, numRuns: 25 }); });\n${GUARD}`);
  assert.equal(run.status, 0, run.log);
  const got = propertyRunProblems({ log: run.log, suite: "suite.test.mjs", seed: 101 });
  assert.deepEqual(got.problems, []);
  assert.equal(got.cases, 25, "the evaluated count of the receipt, not the TAP pass count");
  assert.deepEqual(got.receipts.map(({ name, seed, evaluated }) => [name, seed, evaluated]), [["sums", 101, 25]], "the seed the run used is the requested one");
  assert.notEqual(got.cases, Number(/^# pass (\d+)$/m.exec(run.log)[1]));
});

test("a seed run whose selection matches no property (a passing file wrapper, no runProperty receipt) is refused", (t) => {
  // tests that register no body: the file still reports `pass` and the preload still reports the seed
  const run = propertyRun(t, `import { test } from "node:test";\ntest("guard: executed-count", () => {});\n`);
  assert.equal(run.status, 0, run.log);
  assert.match(run.log, /^# pass 1$/m, "the TAP says pass 1");
  assert.match(run.log, /^# S01-PBT-OBSERVED \{.*"seed":101/m, "the preload reports the seed");
  const got = propertyRunProblems({ log: run.log, suite: "suite.test.mjs", seed: 101 });
  assert.equal(got.cases, 0);
  assert.match(got.problems.join("\n"), /no runProperty receipt of a property under test/);
  // a file with no test at all, and a log with no receipts line at all
  assert.match(propertyRunProblems({ log: "ok 1 - suite.test.mjs\n# pass 1\n# S01-PBT-OBSERVED {\"suite\":\"suite.test.mjs\",\"seed\":101,\"runs\":null,\"error\":null}\n", suite: "suite.test.mjs", seed: 101 }).problems.join("\n"), /printed no S01-PBT-RECEIPTS line/);
});

test("a property run is refused for an evaluated count of 0, another seed, a control-only receipt, a missing or failed test line and a missing guard", () => {
  const rec = (o) => ({ name: "P", kind: "property", seed: 101, evaluated: 30, failed: false, ...o });
  const log = ({ receipts = [rec({})], tests = ["ok 1 - P-1 P", "ok 2 - guard: executed-count"] } = {}) => [
    ...tests, `# S01-PBT-RECEIPTS ${JSON.stringify({ suite: "s.test.mjs", receipts })}`, "# pass 2",
  ].join("\n");
  const problems = (o) => propertyRunProblems({ log: log(o), suite: "s.test.mjs", seed: 101 }).problems.join("\n");
  assert.equal(problems(), "", "the control: a property with a receipt, its named line and the guard is credited");
  assert.deepEqual(propertyRunProblems({ log: log(), suite: "s.test.mjs", seed: 101 }).cases, 30);
  assert.match(problems({ receipts: [rec({ evaluated: 0 })] }), /evaluated 0 cases/);
  assert.match(problems({ receipts: [rec({ seed: 202 })] }), /ran at seed 202, 101 was requested/);
  assert.match(problems({ receipts: [rec({ kind: "control" }), rec({ name: "C", kind: "calibration" })] }), /no runProperty receipt of a property under test/);
  assert.match(problems({ tests: ["ok 1 - guard: executed-count"] }), /property P has no named test line/);
  assert.match(problems({ tests: ["not ok 1 - P-1 P", "ok 2 - guard: executed-count"] }), /did not pass/);
  assert.match(problems({ tests: ["ok 1 - P-1 P # SKIP", "ok 2 - guard: executed-count"] }), /was skipped/);
  assert.match(problems({ tests: ["ok 1 - P-1 P"] }), /guard: executed-count/);
  assert.match(problems({ tests: ["ok 1 - P-1 P", "not ok 2 - guard: executed-count"] }), /guard: executed-count/);
  // a known-issue property that ran and failed with its counterexample (a todo) is a test that ran
  assert.equal(problems({ receipts: [rec({ failed: true })], tests: ["not ok 1 - P-1 P # TODO known issue KI-37", "ok 2 - guard: executed-count"] }), "");
  // a receipt of another suite's process does not credit this one
  assert.match(propertyRunProblems({ log: log().replace("s.test.mjs", "other.test.mjs"), suite: "s.test.mjs", seed: 101 }).problems.join("\n"), /printed no S01-PBT-RECEIPTS line/);
});

// ---- F-009 (wave 4 gate): the suite's DECLARED properties are what must be credited, not the receipts that happen to be in the log
test("declaredPropertiesOf names the properties a suite's source declares, from its own property(...) and runProperty(T.x ...) sites", () => {
  const src = `const T = {\n  one: "first one",\n  two: "second, one",\n};\nproperty("P-6.1", "P1", a, b, {});\nproperty(T.one, a, b);\n  runProperty(T.two, a, b);\nrunProperty(\`\${T.two} (calibration)\`, a, b);\n`;
  assert.deepEqual(declaredPropertiesOf(src), ["P1", "first one", "second, one"]);
});

test("a property run is refused when one declared property has its named ok line but no receipt", () => {
  const rec = (name) => ({ name, kind: "property", seed: 101, evaluated: 30, failed: false });
  const log = (names, tests) => [...tests, `# S01-PBT-RECEIPTS ${JSON.stringify({ suite: "s.test.mjs", receipts: names.map(rec) })}`].join("\n");
  const tests = ["ok 1 - P-1 A", "ok 2 - P-2 B", "ok 3 - guard: executed-count"];
  const declaredProperties = ["A", "B"];
  const both = propertyRunProblems({ log: log(["A", "B"], tests), suite: "s.test.mjs", seed: 101, declaredProperties });
  assert.deepEqual(both.problems, [], "the control: every declared property has its receipt and its named line");
  assert.equal(both.cases, 60);
  // B keeps its named ok line and the guard line, but its receipt is gone: the other receipts alone are not enough
  const dropped = propertyRunProblems({ log: log(["A"], tests), suite: "s.test.mjs", seed: 101, declaredProperties });
  assert.match(dropped.problems.join("\n"), /declared property B has no runProperty receipt at seed 101/);
  assert.equal(dropped.cases, 30);
  // a receipt that evaluated nothing, or ran at another seed, is no receipt for the declared property
  assert.match(propertyRunProblems({ log: log(["A", "B"], tests).replace(/"B","kind":"property","seed":101,"evaluated":30/, '"B","kind":"property","seed":101,"evaluated":0'), suite: "s.test.mjs", seed: 101, declaredProperties }).problems.join("\n"), /declared property B has no runProperty receipt/);
  // a declared property with no named ok/TODO line is refused although its receipt is there
  assert.match(propertyRunProblems({ log: log(["A", "B"], ["ok 1 - P-1 A", "ok 3 - guard: executed-count"]), suite: "s.test.mjs", seed: 101, declaredProperties }).problems.join("\n"), /declared property B has no named test line/);
  // a suite that declares nothing credits nothing
  assert.match(propertyRunProblems({ log: log(["A"], tests), suite: "s.test.mjs", seed: 101, declaredProperties: [] }).problems.join("\n"), /declares no property/);
});

test("a property run whose receipts carry another seed (999) than the requested one is refused, so the driver's verdict is not ok", (t) => {
  const run = propertyRun(t, `${HEADER}test("P-1 sums", () => { runProperty("sums", fc.tuple(fc.nat(), fc.nat()), ([a, b]) => a + b === b + a, { seed: 1, numRuns: 25 }); });\n${GUARD}`, 999);
  assert.equal(run.status, 0, run.log);
  const got = propertyRunProblems({ log: run.log, suite: "suite.test.mjs", seed: 101, declaredProperties: ["sums"] });
  assert.match(got.problems.join("\n"), /sums ran at seed 999, 101 was requested/);
  assert.match(got.problems.join("\n"), /declared property sums has no runProperty receipt at seed 101/);
  assert.deepEqual(propertyRunProblems({ log: run.log, suite: "suite.test.mjs", seed: 999, declaredProperties: ["sums"] }).problems, [], "the same log at the seed it ran is credited");
});
