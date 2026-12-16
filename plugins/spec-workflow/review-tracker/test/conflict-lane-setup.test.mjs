// A conflict lane's worktree holds a merge with conflict markers, and a setup command that parses the code fails on it
// (AC-14 build i-8385e652, wave 8, L-23: `encore gen wrappers` on messaging/thread-events.ts). lane-iter skips the setup
// and the baselines before the executor, runs the executor, and runs the setup after it once the markers are gone.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { registerImplTools } from "../server/impl.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LANE_ITER = path.join(ROOT, "bin", "lane-iter.mjs");
const HOOKS = path.join(ROOT, "hooks", "no-push");

// main -> side-a (the lane's base) and side-b (the conflicting branch) both change f.txt
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-conflict-setup-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "f@localhost");
  git(repo, "config", "user.name", "F");
  fs.writeFileSync(path.join(repo, "f.txt"), "base\n");
  fs.writeFileSync(path.join(repo, "g.txt"), "untouched\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  git(repo, "checkout", "-qb", "side-a");
  fs.writeFileSync(path.join(repo, "f.txt"), "a\n");
  git(repo, "commit", "-qam", "a");
  const base = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "main");
  git(repo, "checkout", "-qb", "side-b");
  fs.writeFileSync(path.join(repo, "f.txt"), "b\n");
  git(repo, "commit", "-qam", "b");
  git(repo, "checkout", "-q", "main");
  const stamp = path.join(dir, "setup-ran");
  // the setup "parses" f.txt: it fails on conflict markers (and on the word "broken"), and stamps each run
  const setupFile = path.join(dir, "setup.json");
  fs.writeFileSync(setupFile, JSON.stringify([
    `if grep -qE '^(<{7}|>{7})' f.txt; then echo "f.txt: Expected '{', got '<<'" >&2; exit 1; fi; if grep -q broken f.txt; then echo "f.txt: broken" >&2; exit 1; fi; echo ran >> '${stamp}'`,
  ]));
  const checksFile = path.join(dir, "checks.json");
  fs.writeFileSync(checksFile, JSON.stringify([{ ac: "AC-1", cmd: "grep -qx resolved f.txt" }]));
  const promptFile = path.join(dir, "prompt.md");
  fs.writeFileSync(promptFile, "# resolve the merge\n");
  const wt = path.join(dir, "wt");
  return { dir, repo, git, base, stamp, setupFile, checksFile, promptFile, wt };
}

function laneIter(f, { iter = 1, conflict = true, executor, extra = [] }) {
  const outDir = path.join(f.dir, `iter-${iter}`);
  const args = [
    LANE_ITER, "--repo", f.repo, "--worktree", f.wt, "--branch", "lane-a", "--base", f.base,
    ...(conflict ? ["--conflict-branch", "side-b"] : []),
    "--prompt-file", f.promptFile, "--checks-file", f.checksFile, "--setup-file", f.setupFile,
    "--out-dir", outDir, "--iter", String(iter), "--path-env", process.env.PATH, "--hooks-dir", HOOKS,
    "--diff-base", f.base, ...extra,
  ];
  const r = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor },
    timeout: 120_000,
  });
  const result = JSON.parse(fs.readFileSync(path.join(outDir, "result.json"), "utf8"));
  return { status: r.status, stderr: r.stderr, result, outDir };
}

const RESOLVE = "printf 'resolved\\n' > f.txt"; // the executor edits the file and leaves staging to the harness
const LEAVE = "true";
const owed = (f) => path.resolve(f.wt, f.git(f.wt, "rev-parse", "--git-path", "spec-ralph-setup-owed"));
const runs = (f) => (fs.existsSync(f.stamp) ? fs.readFileSync(f.stamp, "utf8").trim().split("\n").length : 0);
const merging = (f) => spawnSync("git", ["-C", f.wt, "rev-parse", "-q", "--verify", "MERGE_HEAD"]).status === 0;

test("a fresh conflict lane skips setup and baselines, the executor resolves, then setup and checks run", (t) => {
  const f = fixture(t);
  const { status, stderr, result, outDir } = laneIter(f, { executor: RESOLVE, extra: ["--baseline", "1"] });
  assert.equal(status, 0, stderr);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.conflict.files, ["f.txt"]);
  assert.deepEqual(result.conflict.skipped_before_executor, ["setup", "review_baseline", "base_checks"]);
  assert.equal(result.conflict.setup_after_executor, true);
  assert.equal(result.conflict.failure, undefined);
  assert.equal(result.base_checks, undefined, "no baseline on a tree that does not parse");
  assert.equal(fs.existsSync(path.join(outDir, "setup-1.log")), false, "no setup before the executor");
  assert.equal(result.setup.length, 1);
  assert.equal(result.setup[0].exit, 0);
  assert.match(result.setup[0].log, /setup-post-1\.log$/);
  assert.equal(runs(f), 1);
  assert.equal(result.committed, true);
  assert.equal(result.all_passed, true);
  assert.equal(result.checks[0].exit, 0);
  assert.equal(merging(f), false, "the merge is concluded");
  assert.equal(fs.existsSync(owed(f)), false);
  assert.equal(f.git(f.wt, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").length, 3, "a merge commit");
  const prompt = fs.readFileSync(path.join(outDir, "prompt.effective.md"), "utf8");
  assert.match(prompt, /## Merge conflict state/);
  assert.match(prompt, /- `f\.txt`/);
  assert.match(prompt, /skipped the dependency setup, the agreed-rule baseline and the baseline checks/);
});

test("markers left by the executor fail the iteration with the files named; the next iteration resolves and runs setup", (t) => {
  const f = fixture(t);
  const first = laneIter(f, { executor: LEAVE });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.result.error, undefined, "a valid receipt, not a runner error");
  assert.deepEqual(first.result.conflict.unresolved, ["f.txt"]);
  assert.match(first.result.conflict.failure, /conflict markers remain in f\.txt; setup and checks were not run/);
  assert.deepEqual(first.result.checks, []);
  assert.deepEqual(first.result.setup, []);
  assert.equal(first.result.all_passed, false);
  assert.equal(first.result.committed, false);
  assert.equal(first.result.head_sha, f.base);
  assert.equal(runs(f), 0, "setup never ran on the conflicted tree");
  assert.equal(merging(f), true, "the merge stays in progress for the next iteration");
  assert.equal(fs.existsSync(owed(f)), true);

  // iteration 2, same worktree (not fresh): still conflicted at the start, so setup waits for the executor again
  const second = laneIter(f, { iter: 2, executor: RESOLVE });
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(second.result.conflict.files, ["f.txt"]);
  assert.equal(second.result.conflict.failure, undefined);
  assert.equal(second.result.setup[0].exit, 0);
  assert.equal(runs(f), 1);
  assert.equal(second.result.all_passed, true);
  assert.equal(merging(f), false);
  assert.equal(fs.existsSync(owed(f)), false);
});

test("an existing worktree with the merge already in progress at iteration 1 (L-23's state) runs the executor", (t) => {
  const f = fixture(t);
  f.git(f.repo, "worktree", "add", "-q", "-b", "lane-a", f.wt, f.base);
  spawnSync("git", ["-C", f.wt, "-c", "user.email=f@localhost", "-c", "user.name=F", "merge", "--no-commit", "--no-ff", "side-b"]);
  assert.equal(merging(f), true);
  const { status, stderr, result } = laneIter(f, { executor: RESOLVE });
  assert.equal(status, 0, stderr);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.conflict.files, ["f.txt"]);
  assert.equal(result.all_passed, true);
  assert.equal(runs(f), 1);
});

test("markers an executor committed itself are still found, and the iteration fails", (t) => {
  const f = fixture(t);
  const { status, stderr, result } = laneIter(f, { executor: "git add -A && git -c user.email=f@localhost -c user.name=F commit -qm 'keep markers'" });
  assert.equal(status, 0, stderr);
  assert.deepEqual(result.conflict.unresolved, ["f.txt"]);
  assert.notEqual(result.head_sha, f.base);
  assert.equal(runs(f), 0);
  // next iteration: the worktree is reset to the committed markers, which still defer setup
  const second = laneIter(f, { iter: 2, executor: RESOLVE });
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(second.result.conflict.files, ["f.txt"]);
  assert.equal(second.result.all_passed, true);
  assert.equal(runs(f), 1);
});

test("a setup that fails on the resolved tree fails the iteration and stays owed until it passes", (t) => {
  const f = fixture(t);
  const first = laneIter(f, { executor: "printf 'broken\\n' > f.txt" });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.result.error, undefined);
  assert.match(first.result.conflict.failure, /environment setup failed after the conflict was resolved: .* exited 1 \(log .*setup-post-1\.log\); checks were not run/);
  assert.equal(first.result.conflict.unresolved, undefined);
  assert.equal(first.result.committed, true, "the resolution is kept");
  assert.deepEqual(first.result.checks, []);
  assert.equal(first.result.all_passed, false);
  assert.equal(fs.existsSync(owed(f)), true);
  // iteration 2: no markers, no merge in progress, but the setup is owed: it still waits for the executor
  const second = laneIter(f, { iter: 2, executor: RESOLVE });
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(second.result.conflict.files, []);
  assert.equal(second.result.setup[0].exit, 0);
  assert.equal(second.result.all_passed, true);
  assert.equal(fs.existsSync(owed(f)), false);
  assert.match(fs.readFileSync(path.join(second.outDir, "prompt.effective.md"), "utf8"), /No file holds conflict markers now/);
});

test("a lane without a conflict keeps failing on a broken setup before the executor", (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.setupFile, JSON.stringify(["exit 3"]));
  const { status, result } = laneIter(f, { conflict: false, executor: RESOLVE });
  assert.notEqual(status, 0);
  assert.equal(result.error, "environment setup failed; baseline and executor were not run");
  assert.equal(result.conflict, undefined);
  assert.equal(fs.existsSync(path.join(f.dir, "iter-1", "executor.out")), false, "the executor never ran");
});

test("a conflict lane whose merge is clean keeps the usual setup before the executor", (t) => {
  const f = fixture(t);
  // side-b touches only g.txt here, so the merge has no conflict
  f.git(f.repo, "checkout", "-q", "side-b");
  f.git(f.repo, "reset", "-q", "--hard", "main");
  fs.writeFileSync(path.join(f.repo, "g.txt"), "b\n");
  f.git(f.repo, "commit", "-qam", "b on g");
  f.git(f.repo, "checkout", "-q", "main");
  const { status, stderr, result, outDir } = laneIter(f, { executor: RESOLVE });
  assert.equal(status, 0, stderr);
  assert.equal(result.conflict, undefined);
  assert.equal(fs.existsSync(path.join(outDir, "setup-1.log")), true);
  assert.equal(result.all_passed, true);
});

// ---- the tracker's side: record_lane_iteration and the receipt validator

const HEAD = "1".repeat(40);
const NEXT = "2".repeat(40);
const check = { ac: "AC-1", cmd: "grep -qx resolved f.txt" };

async function record(t, result, laneExtra = {}) {
  const outDir = "/fixture/lane-1/iter-1";
  let state = {
    run_id: "fixture", repo: "/fixture", handover: 1, wave: 1,
    lane_iter_cap: 3, waves: [{ n: 1, base_sha: "0".repeat(40) }], merge_checks: [],
    tasks: [{ id: "T-1", status: "active", local_checks: [check], history: [] }],
    lanes: [{
      id: "L-1", task_id: "T-1", branch: "lane-1", wave: 1,
      status: "running", iterations: 0, current_iter: 1, out_dir: outDir, history: [], ...laneExtra,
    }],
  };
  const results = new Map([[`${outDir}/result.json`, JSON.stringify({ iter: 1, executor_exit: 0, ...result })]]);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...options) => (results.has(file) ? results.get(file) : read(file, ...options)));
  const tools = {};
  class ToolError extends Error {}
  registerImplTools(tools, {
    ToolError,
    loadRun: () => structuredClone(state),
    saveRun: (next) => { state = structuredClone(next); },
    requireOpen() {},
    requireString: (value) => value,
    nowIso: () => "2026-01-01T00:00:00.000Z",
    pushEvent() {},
    git: () => result.head_sha,
  });
  const answer = await tools.record_lane_iteration.run({ run_id: state.run_id, lane_id: "L-1", jev: false, jev_skip_reason: "No model needed for this fixture" });
  return { answer, state };
}

const unresolved = {
  committed: false, base_sha: HEAD, head_sha: HEAD, changed_files: ["f.txt"], setup: [], checks: [], all_passed: false,
  conflict: { branch: "side-b", files: ["f.txt"], skipped_before_executor: ["setup", "review_baseline", "base_checks"], unresolved: ["f.txt"], failure: "conflict markers remain in f.txt; setup and checks were not run" },
};

test("tracker: an unresolved conflict receipt records a failed iteration naming the files, not an attestation", async (t) => {
  const { answer, state } = await record(t, unresolved, { conflict_branch: "side-b" });
  assert.equal(answer.lane_status, "checking");
  assert.equal(answer.all_passed, false);
  const f = answer.failing.find((x) => x.ac === "merge conflict");
  assert.equal(f.cmd, "git merge side-b");
  assert.deepEqual(f.files, ["f.txt"]);
  assert.match(f.reason, /conflict markers remain in f\.txt/);
  assert.equal(state.lanes[0].history.at(-1).all_passed, false);
});

test("tracker: a resolved conflict receipt with passing checks is attested", async (t) => {
  const { answer } = await record(t, {
    committed: true, base_sha: HEAD, head_sha: NEXT, changed_files: ["f.txt"], all_passed: true, checks: [{ ...check, exit: 0 }],
    setup: [{ cmd: "gen", exit: 0, timed_out: false }],
    conflict: { branch: "side-b", files: ["f.txt"], skipped_before_executor: ["setup", "review_baseline", "base_checks"], setup_after_executor: true },
  }, { conflict_branch: "side-b" });
  assert.equal(answer.lane_status, "attesting");
  assert.deepEqual(answer.failing, []);
});

test("tracker: a receipt that skipped setup for a conflict is refused on a lane without a conflict branch", async (t) => {
  await assert.rejects(record(t, unresolved), /skipped setup and baselines before the executor for a merge conflict, but lane L-1 has no conflict branch/);
  t.mock.restoreAll();
  await assert.rejects(record(t, { ...unresolved, conflict: "yes" }, { conflict_branch: "side-b" }), /malformed result\.json \(conflict/);
});

// ---- a rerun of the same iteration on the same worktree (reset_lane then assign_lane_iteration: AC-14 L-23's path)

test("a second launch of the same iteration on the reused worktree defers setup again and finishes", (t) => {
  const f = fixture(t);
  const first = laneIter(f, { executor: LEAVE });
  assert.deepEqual(first.result.conflict.unresolved, ["f.txt"]);
  // the earlier launch's error result and setup logs stay in the out dir, as L-23's iter-1 does
  fs.writeFileSync(path.join(first.outDir, "result.json"), JSON.stringify({ iter: 1, setup: [{ cmd: "gen", exit: 1 }], error: "environment setup failed; baseline and executor were not run" }));
  fs.writeFileSync(path.join(first.outDir, "setup-1.log"), "error: Expected '{', got 'interface'\n");
  const again = laneIter(f, { executor: RESOLVE });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.result.error, undefined);
  assert.deepEqual(again.result.conflict.files, ["f.txt"]);
  assert.match(again.result.setup[0].log, /setup-post-1\.log$/);
  assert.equal(runs(f), 1);
  assert.equal(again.result.all_passed, true);
  assert.equal(merging(f), false);
});

// ---- a later lane of a returned conflict task: a fresh worktree from the earlier lane's branch, with --conflict-branch again

function continueFrom(f, branch, executor) {
  const outDir = path.join(f.dir, "cont");
  const wt = path.join(f.dir, "wt2");
  const r = spawnSync(process.execPath, [
    LANE_ITER, "--repo", f.repo, "--worktree", wt, "--branch", "lane-b", "--base", branch, "--conflict-branch", "side-b",
    "--prompt-file", f.promptFile, "--checks-file", f.checksFile, "--setup-file", f.setupFile,
    "--out-dir", outDir, "--iter", "1", "--path-env", process.env.PATH, "--hooks-dir", HOOKS, "--diff-base", f.base,
  ], { encoding: "utf8", env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor }, timeout: 120_000 });
  return { status: r.status, stderr: r.stderr, outDir, wt, result: JSON.parse(fs.readFileSync(path.join(outDir, "result.json"), "utf8")) };
}

test("a continuing lane whose branch committed the markers finds them through the no-op merge", (t) => {
  const f = fixture(t);
  laneIter(f, { executor: "git add -A && git -c user.email=f@localhost -c user.name=F commit -qm 'keep markers'" });
  const next = continueFrom(f, "lane-a", RESOLVE);
  assert.equal(next.status, 0, next.stderr);
  assert.deepEqual(next.result.conflict.files, ["f.txt"]);
  assert.equal(next.result.all_passed, true);
  assert.equal(runs(f), 1);
});

test("a continuing lane whose branch holds a resolution that does not build runs the executor, then the setup", (t) => {
  const f = fixture(t);
  laneIter(f, { executor: "printf 'broken\\n' > f.txt" });
  const next = continueFrom(f, "lane-a", RESOLVE);
  assert.equal(next.status, 0, next.stderr);
  assert.equal(next.result.error, undefined);
  assert.deepEqual(next.result.conflict.files, []);
  assert.equal(next.result.conflict.setup_failed_before_executor[0].exit, 1);
  assert.deepEqual(next.result.conflict.skipped_before_executor, ["review_baseline", "base_checks"]);
  assert.match(next.result.setup[0].log, /setup-post-1\.log$/);
  assert.equal(next.result.all_passed, true);
  assert.match(fs.readFileSync(path.join(next.outDir, "prompt.effective.md"), "utf8"), /setup failed on this tree before you started/);
});

// ---- the tracker: reset and re-assign keep --conflict-branch

test("tracker: reset of a runner error leaves the conflict lane interrupted, and a returned conflict task's next lane merges again", async (t) => {
  process.env.REVIEW_TRACKER_REX = "0";
  process.env.SPEC_ROUTING = "off";
  t.after(() => delete process.env.SPEC_ROUTING);
  const base = "a".repeat(40);
  const task = {
    id: "T-2", status: "pending", title: "Resolve merge conflict from T-1", source: "merge-conflict", conflict_branch: "side-b",
    step_text: "Merging branch side-b (T-1) into the integration branch conflicted in: f.txt.", files: [], local_checks: [check], history: [],
  };
  const state = {
    repo: "/conflict-fixture", run_id: "cf", run8: "cf", slug: "cf", handover: 1,
    executor: "claude", attester: "codex", routing: { mode: "off", decisions: [] },
    tasks: [task], lanes: [], waves: [{ n: 1, base_sha: base, task_ids: [task.id], lanes: [] }],
    wave: 1, lane_seq: 0, lane_iter_cap: 5, replan_after: 0, repro_handoff: false, review_contract_version: 0,
  };
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error, loadRun: () => state, saveRun() {}, requireOpen() {}, pushEvent() {},
    laneBase: (name) => name, resolveCompanion: (name) => `/conflict-fixture/${name}-companion.mjs`,
    shq: (value) => `'${value}'`, nowIso: () => "2026-01-01T00:00:00Z", git: () => "",
  });
  const files = new Map();
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "rmSync", (file) => files.delete(file));
  t.mock.method(fs, "writeFileSync", (file, value) => files.set(file, value));
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => (files.has(file) ? files.get(file) : readFileSync(file, ...args)));
  const existsSync = fs.existsSync;
  t.mock.method(fs, "existsSync", (file) => files.has(file) || existsSync(file));
  // the launched command, and the arguments the tracker keeps to rebuild it
  const flag = (a) => {
    const args = state.lanes.find((l) => l.id === a.lane_id).launch_spec.args;
    const at = args.indexOf("--conflict-branch");
    const value = at === -1 ? null : args[at + 1];
    assert.equal(a.command.includes("'--conflict-branch' 'side-b'"), value === "side-b", a.command);
    return value;
  };

  const first = tools.assign_lane_iteration.run({ run_id: "cf", task_id: task.id });
  assert.equal(flag(first), "side-b");
  // L-23's state: the runner wrote only an error
  files.set(path.join(first.out_dir, "result.json"), JSON.stringify({ iter: 1, setup: [], error: "environment setup failed; baseline and executor were not run" }));
  const reset = await tools.reset_lane.run({ run_id: "cf", lane_id: first.lane_id });
  assert.equal(reset.status, "interrupted");
  assert.equal(state.lanes[0].status, "interrupted");
  const rerun = tools.assign_lane_iteration.run({ run_id: "cf", task_id: task.id });
  assert.equal(rerun.lane_id, first.lane_id);
  assert.equal(rerun.iteration, 1);
  assert.equal(flag(rerun), "side-b");

  // the lane goes back to routing (checking, then reset): the task's next lane starts from its branch and merges again
  Object.assign(state.lanes[0], { status: "checking", iterations: 1, last_head_sha: "b".repeat(40) });
  assert.equal((await tools.reset_lane.run({ run_id: "cf", lane_id: first.lane_id })).status, "returned");
  assert.equal(task.last_branch, state.lanes[0].branch);
  const next = tools.assign_lane_iteration.run({ run_id: "cf", task_id: task.id });
  assert.notEqual(next.lane_id, first.lane_id);
  assert.equal(state.lanes[1].start_from, state.lanes[0].branch);
  assert.equal(state.lanes[1].conflict_branch, "side-b");
  assert.equal(flag(next), "side-b");
});
