import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runPooled } from "../bin/wave-merge.mjs";

// Verification commands run through a bounded pool (--check-concurrency, default 4). Results, logs and verdicts stay in
// manifest order whatever finishes first; 1 is the sequential path; a command several entries name runs once.
const WM = new URL("../bin/wave-merge.mjs", import.meta.url).pathname;
const GIT_ID = ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false"];
const git = (cwd, ...args) => execFileSync("git", [...GIT_ID, ...args], { cwd, encoding: "utf8" }).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-check-concurrency-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "base.txt"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  git(repo, "branch", "integ");
  fs.mkdirSync(path.join(root, "marks"));
  return { root, repo, marks: path.join(root, "marks"), wt: path.join(root, "wt-merge"), out: path.join(root, "out") };
}

function wave(env, checks, { extraArgs = [], extraEnv = {} } = {}) {
  const file = path.join(env.root, "manifest.json");
  fs.writeFileSync(file, JSON.stringify({ wave: 1, lanes: [], checks }));
  const r = spawnSync(process.execPath, [WM, "--repo", env.repo, "--worktree", env.wt, "--branch", "integ", "--manifest", file,
    "--out-dir", env.out, "--path-env", process.env.PATH, ...extraArgs], { encoding: "utf8", env: { ...process.env, ...extraEnv } });
  return { ...r, result: JSON.parse(fs.readFileSync(path.join(env.out, "result.json"), "utf8")) };
}

// A check that proves it ran beside another one: it leaves its mark, then waits (3 s at most) for the other's.
const meet = (env, mine, theirs) => `touch ${env.marks}/${mine}; i=0; while [ ! -e ${env.marks}/${theirs} ]; do i=$((i+1)); [ $i -gt 60 ] && exit 1; sleep 0.05; done`;

test("runPooled keeps results in list order, never exceeds the limit and runs one at a time at limit 1", async () => {
  for (const limit of [1, 3]) {
    let running = 0, peak = 0;
    const started = [];
    const out = await runPooled([30, 5, 20, 1, 10], limit, async (ms, i) => {
      started.push(i);
      peak = Math.max(peak, ++running);
      await sleep(ms);
      running--;
      return `r${i}`;
    });
    assert.deepEqual(out, ["r0", "r1", "r2", "r3", "r4"]);
    assert.equal(peak, limit);
    assert.deepEqual(started, [0, 1, 2, 3, 4]);
  }
});

test("runPooled stops starting items at the first throw and settles the running ones before it rethrows", async () => {
  const started = [];
  let finished = 0;
  await assert.rejects(runPooled([0, 1, 2, 3, 4, 5], 2, async (_, i) => {
    started.push(i);
    if (i === 1) throw new Error("boom");
    await sleep(60);
    finished++;
  }), /boom/);
  assert.deepEqual(started, [0, 1], "nothing starts after the throw");
  assert.equal(finished, 1, "the check still running when it threw was waited for");
});

test("two Verification commands that wait for each other pass at the default concurrency and in manifest order", (t) => {
  const env = makeRepo(t);
  const checks = { verification: [{ cmd: meet(env, "a", "b") }, { cmd: meet(env, "b", "a") }, { cmd: "true" }] };
  const r = wave(env, checks);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.result.error, undefined);
  assert.deepEqual(r.result.verification.map((c) => c.cmd), checks.verification.map((c) => c.cmd));
  assert.deepEqual(r.result.verification.map((c) => c.exit), [0, 0, 0]);
  assert.equal(r.result.all_checks_passed, true);
  assert.deepEqual(r.result.verification.map((c) => path.basename(c.log)), ["vcheck-1.log", "vcheck-2.log", "vcheck-3.log"]);
});

test("--check-concurrency 1 runs one command at a time, each to its end, in manifest order", (t) => {
  const env = makeRepo(t);
  const trace = path.join(env.marks, "trace");
  const step = (n) => ({ cmd: `echo start-${n} >> ${trace}; sleep 0.2; echo end-${n} >> ${trace}` });
  const r = wave(env, { verification: [step(1), step(2), step(3), step(4)] }, { extraArgs: ["--check-concurrency", "1"] });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readFileSync(trace, "utf8").trim().split("\n"), ["start-1", "end-1", "start-2", "end-2", "start-3", "end-3", "start-4", "end-4"]);
  // the same pair that passes together fails alone: the first waits for a mark the second has not made yet
  const alone = wave(env, { verification: [{ cmd: meet(env, "c", "d") }, { cmd: meet(env, "d", "c") }] }, { extraArgs: ["--check-concurrency", "1"] });
  assert.deepEqual(alone.result.verification.map((c) => c.exit), [1, 0]);
  assert.equal(alone.result.all_checks_passed, false);
});

test("SPEC_RALPH_CHECK_CONCURRENCY sets the default and the flag wins over it", (t) => {
  const env = makeRepo(t);
  const checks = { verification: [{ cmd: meet(env, "e", "f") }, { cmd: meet(env, "f", "e") }] };
  const byEnv = wave(env, checks, { extraEnv: { SPEC_RALPH_CHECK_CONCURRENCY: "1" } });
  assert.deepEqual(byEnv.result.verification.map((c) => c.exit), [1, 0]);
  fs.rmSync(env.marks, { recursive: true });
  fs.mkdirSync(env.marks);
  const byFlag = wave(env, checks, { extraArgs: ["--check-concurrency", "2"], extraEnv: { SPEC_RALPH_CHECK_CONCURRENCY: "1" } });
  assert.deepEqual(byFlag.result.verification.map((c) => c.exit), [0, 0]);
});

test("a command named by several entries runs once, and a failing one keeps its verdict and its place", (t) => {
  const env = makeRepo(t);
  const count = path.join(env.marks, "count");
  const once = { cmd: `echo x >> ${count}; sleep 0.3` };
  const r = wave(env, { verification: [once, { cmd: "exit 3" }, once, { cmd: "true" }, once], merge: [once] });
  assert.equal(r.result.error, undefined);
  assert.equal(fs.readFileSync(count, "utf8").trim().split("\n").length, 1);
  assert.deepEqual(r.result.verification.map((c) => c.exit), [0, 3, 0, 0, 0]);
  assert.deepEqual(r.result.merge_checks.map((c) => c.exit), [0]);
  assert.equal(r.result.all_checks_passed, false);
});

test("a check count that is not a whole number of at least 1 is refused before anything runs", (t) => {
  const env = makeRepo(t);
  for (const bad of ["0", "1.5", "many", "-2"]) {
    const r = wave(env, { verification: [{ cmd: `touch ${env.marks}/ran` }] }, { extraArgs: ["--check-concurrency", bad] });
    assert.equal(r.status, 1);
    assert.match(r.result.error, /--check-concurrency needs a whole number of at least 1/);
    assert.equal(fs.existsSync(path.join(env.marks, "ran")), false);
  }
});
