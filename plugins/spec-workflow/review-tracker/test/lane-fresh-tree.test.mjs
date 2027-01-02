// A try after an interrupted one, or after a commit that no recorded try made, runs in a new worktree, and the lane's branch
// goes back to its last recorded head. The real tracker, the real runner and plain Git; the builders are shell scripts.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { makeRepo, planText, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, git, read, write, tmpRoot } from "./helpers/realign.mjs";

const origNodeTestContext = process.env.NODE_TEST_CONTEXT;
const env = setupTestEnv("rt-fresh-tree-");
if (origNodeTestContext !== undefined) process.env.NODE_TEST_CONTEXT = origNodeTestContext;
process.env.REVIEW_TRACKER_REX = "0";
putRealGitFirstOnPath();

const { tools } = await import("../server/review-tracker.mjs");
const { moveLane } = await import("../server/lane-retry.mjs");
const { git: runnerGit } = await import("../bin/lane-iter.mjs");
const D = drivers(tools);
const STEPS = 8;
installFakeDocker(env.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(claimsOf({ steps: STEPS })) });

const marks = path.join(env.root, "marks");
fs.mkdirSync(marks);
const mark = (name) => path.join(marks, name);
const checkDirs = mark("check-dirs");
const alive = [];
const laneBranches = [];
let repo, run, mainAtStart;

const until = (file) => `n=0; while [ ! -e '${file}' ] && [ -d '${marks}' ] && [ $n -lt 600 ]; do sleep 0.1; n=$((n+1)); done`;
const commit = (file, text) => `mkdir -p src; echo ${text} > ${file}; git add ${file}; git -c commit.gpgsign=false commit -qm ${text}`;
const write1 = (file) => `mkdir -p src; echo own > ${file}`;
const noteHead = (name) => `git rev-parse HEAD > '${mark(name)}.sha'`;
const notedHead = (name) => fs.readFileSync(`${mark(name)}.sha`, "utf8").trim();

async function appears(file, writerEnded = () => false) {
  for (let i = 0; i < 600 && !fs.existsSync(file) && !writerEnded(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(fs.existsSync(file), `${path.basename(file)} never appeared`);
}

const stateLane = (id) => read(run.state_file).lanes.find((l) => l.id === id);
const assign = (task) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
const record = (lane) => D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
const reset = (lane) => D.call("reset_lane", { run_id: run.run_id, lane_id: lane.lane_id });
const launch = (command, builder) => spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 60000, env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: builder } });

function finish(lane, builder) {
  const ran = launch(lane.command, builder);
  const error = ran.status === 0 ? "" : read(path.join(lane.out_dir, "result.json")).error;
  assert.equal(ran.status, 0, `${error}\n${ran.stderr}`);
  return read(path.join(lane.out_dir, "result.json"));
}

/** Starts the runner, waits for its builder to say it is there, and kills the runner alone. The builder lives on until `name.go`. */
async function killedTry(lane, name, before = ":", late = ":") {
  const builder = `old="$PWD"; printf %s "$PWD" > '${mark(name)}.dir'; ${before}; : > '${mark(name)}.started'; ${until(`${mark(name)}.go`)}; ${late}; : > '${mark(name)}.done'`;
  const runner = spawn("/bin/sh", ["-c", `exec ${lane.command}`], { env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: builder }, stdio: "ignore" });
  alive.push(name);
  const gone = new Promise((r) => runner.once("exit", r));
  await appears(`${mark(name)}.started`, () => runner.exitCode !== null);
  runner.kill("SIGKILL");
  await gone;
  return fs.readFileSync(`${mark(name)}.dir`, "utf8");
}

async function released(name) {
  write(`${mark(name)}.go`, "");
  await appears(`${mark(name)}.done`);
}

const branchHas = (branch, file) => git(repo, "log", "--format=%H", branch, "--", file) !== "";
const tipOf = (ref) => git(repo, "rev-parse", ref);
const dropped = (lane, attempt) => `refs/spec-ralph/dropped/${run.run_id.slice(2, 10)}/${lane.lane_id}/${attempt}`;
const detached = (dir) => git(repo, "worktree", "list", "--porcelain").split("\n\n").some((block) => block.startsWith(`worktree ${dir}\n`) && block.includes("\ndetached"));
const filesOf = (dir, skip) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (skip.includes(entry.name)) return [];
  return entry.isDirectory() ? filesOf(full, skip) : [[path.relative(repo, full), fs.readFileSync(full, "base64")]];
});
const mainCheckout = (laneBranches) => ({
  HEAD: fs.readFileSync(path.join(repo, ".git", "HEAD"), "base64"),
  index: fs.readFileSync(path.join(repo, ".git", "index"), "base64"),
  files: filesOf(repo, [".git", ".spec-ralph"]),
  head: tipOf("HEAD"),
  branches: git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads").split("\n").filter((row) => !laneBranches.some((b) => row.startsWith(`refs/heads/${b} `))),
});

before(async () => {
  repo = makeRepo(env.root, "fresh", { stateDir: env.stateDir, files: { "check.sh": `pwd >> '${checkDirs}'\ntest -f "src/f$1.txt"\n` } });
  git(repo, "checkout", "-q", "-b", "operator");
  write(path.join(repo, "own.txt"), "own\n");
  git(repo, "add", "own.txt");
  git(repo, "commit", "-qm", "operator work");
  git(repo, "checkout", "-q", "main");
  const plan = path.join(env.root, "fresh.plan.md");
  write(plan, planText({ steps: STEPS }).replace("`test -f src/f6.txt`", "`sh check.sh 6`"));
  run = await createNewRulesBuild(tools, env.root, { name: "fresh", repo, plan, plan_opts: { steps: STEPS }, params: { max_lanes: STEPS } });
  const routed = await D.call("route_wave", { run_id: run.run_id, candidates: Array.from({ length: STEPS }, (_, i) => `T-${i + 1}`) });
  assert.equal(routed.picked.length, STEPS, JSON.stringify(routed));
  mainAtStart = mainCheckout([]);
});

after(() => {
  for (const name of alive) write(`${mark(name)}.go`, "");
  env.cleanup();
});

const mainAsAtStart = () => assert.deepEqual(mainCheckout(laneBranches), { ...mainAtStart, branches: mainAtStart.branches.filter((row) => !laneBranches.some((b) => row.startsWith(`refs/heads/${b} `))) });

describe("a new worktree after an interrupted try or a second launch", () => {
  test("P-1.1 a file written late by the killed try's builder is in no commit of the next try", async () => {
    const first = await assign("T-1");
    laneBranches.push(first.branch);
    const old = await killedTry(first, "p11", ":", `mkdir -p src; echo late > src/late.txt; echo late >> "$old/src/late.txt"`);
    mainAsAtStart();
    await reset(first);
    const next = await assign("T-1");
    const result = finish(next, `: > '${mark("p11")}.go'; ${until(`${mark("p11")}.done`)}; ${write1("src/f1.txt")}`);
    mainAsAtStart();
    assert.equal(fs.existsSync(path.join(old, "src/late.txt")), true);
    assert.equal(branchHas(first.branch, "src/late.txt"), false);
    assert.notEqual(result.worktree, old);
    assert.equal(git(repo, "show", `${first.branch}:src/f1.txt`), "own");
    assert.equal(result.all_passed, true);
    const recorded = await record(next);
    assert.equal(recorded.all_passed, true, JSON.stringify(recorded));
    const attest = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: next.lane_id });
    assert.ok(attest.command.startsWith(`cd '${result.worktree}' `), attest.command);
  });

  test("P-1.2 a commit of the killed try is kept under a backup ref and leaves the branch", async () => {
    const first = await assign("T-2");
    laneBranches.push(first.branch);
    const old = await killedTry(first, "p12", `${commit("src/early.txt", "early")}; ${noteHead("p12")}`, commit("src/late-commit.txt", "late"));
    mainAsAtStart();
    const others = mainCheckout([first.branch]).branches;
    await reset(first);
    const next = await assign("T-2");
    finish(next, write1("src/f2.txt"));
    assert.deepEqual(mainCheckout([first.branch]).branches, others);
    mainAsAtStart();
    await record(next);
    assert.equal(branchHas(first.branch, "src/early.txt"), false);
    const ref = dropped(next, next.attempt_id);
    const kept = tipOf(ref);
    assert.equal(kept, notedHead("p12"));
    const lane = stateLane(next.lane_id);
    assert.ok(lane.history.some((h) => h.dropped_ref === ref && h.commit === kept), "the history holds the ref and its commit");
    assert.ok(lane.history.some((h) => h.worktree_from === old && h.worktree === lane.worktree && lane.worktree !== old), "the history holds both paths");
    assert.equal(detached(old), true);
    const branches = git(repo, "for-each-ref", "refs/heads");
    const main = mainCheckout(laneBranches);
    await released("p12");
    assert.equal(git(old, "log", "--format=%s", "-1"), "late");
    assert.equal(git(repo, "for-each-ref", "refs/heads"), branches);
    assert.deepEqual(mainCheckout(laneBranches), main);
  });

  test("P-1.3 the operator's checkout and every other branch are as before", () => {
    mainAsAtStart();
  });

  test("P-1.4 a rebase left in the old worktree cannot take the branch back", async () => {
    const first = await assign("T-3");
    finish(first, write1("src/first.txt"));
    await record(first);
    const reported = stateLane(first.lane_id).last_head_sha;
    const second = await assign("T-3");
    const midRebase = [commit("src/mid.txt", "mid"), noteHead("p14"), "git checkout -q --detach HEAD~1", commit("src/mid.txt", "other"), "other=$(git rev-parse HEAD)",
      `git checkout -q ${first.branch}`, `git rebase -q --apply $other >/dev/null 2>&1 || git diff --name-only --diff-filter=U > '${mark("p14")}.conflict'`,
      "echo resolved > src/mid.txt", "git add src/mid.txt"].join("; ");
    const old = await killedTry(second, "p14", midRebase);
    assert.equal(fs.readFileSync(`${mark("p14")}.conflict`, "utf8").trim(), "src/mid.txt", "the rebase did not stop with a conflict");
    await reset(second);
    const next = await assign("T-3");
    finish(next, write1("src/f3.txt"));
    assert.equal(tipOf(`${first.branch}~1`), reported);
    assert.equal(git(repo, "show", `${first.branch}:src/first.txt`), "own");
    assert.equal(tipOf(dropped(next, next.attempt_id)), notedHead("p14"));
    const tip = tipOf(first.branch);
    const went = spawnSync("git", ["-C", old, "rebase", "--continue"], { env: { ...process.env, GIT_EDITOR: "true" } });
    assert.notEqual(went.status, 0);
    assert.equal(tipOf(first.branch), tip);
    assert.equal(detached(old), true);
    await released("p14");
  });

  let foreign, moved, secondTry;
  test("P-1.5 a commit that no recorded try made leads to a new worktree too", async () => {
    const first = await assign("T-4");
    finish(first, write1("src/other.txt"));
    await record(first);
    const old = stateLane(first.lane_id).worktree;
    const sh = (script) => assert.equal(spawnSync("/bin/sh", ["-ec", script], { cwd: old }).status, 0);
    sh(commit("src/foreign.txt", "foreign"));
    foreign = tipOf(first.branch);
    sh("git bisect start >/dev/null; git bisect bad HEAD >/dev/null; git bisect good HEAD~2 >/dev/null");
    const next = await assign("T-4");
    const ran = await killedTry(next, "p15", `${commit("src/second.txt", "second")}; ${noteHead("p15")}`).catch((error) => error);
    assert.equal(ran.message, undefined);
    assert.equal(branchHas(first.branch, "src/foreign.txt"), false, "src/foreign.txt is in a commit of the lane's branch");
    assert.equal(tipOf(dropped(next, next.attempt_id)), foreign);
    moved = ran;
    secondTry = next;
    assert.notEqual(moved, old);
    const tip = tipOf(first.branch);
    git(old, "bisect", "reset");
    assert.equal(tipOf(first.branch), tip);
    assert.equal(detached(old), true);
    await released("p15");
  });

  test("P-1.6 the history holds the backup ref of every try, also of one that never reported", async () => {
    await reset(secondTry);
    const next = await assign("T-4");
    const held = () => stateLane(next.lane_id).history.filter((h) => h.dropped_ref);
    assert.deepEqual(held().map((h) => h.commit), [foreign]);
    finish(next, write1("src/f4.txt"));
    await record(next);
    const refs = held();
    assert.equal(refs.length, 2, JSON.stringify(refs));
    assert.equal(refs[1].commit, notedHead("p15"));
    for (const { dropped_ref: ref, commit: sha } of refs) assert.equal(tipOf(ref), sha);
  });

  test("P-1.7 a lane that goes on from an earlier lane starts at its last recorded head", async () => {
    const first = await assign("T-5");
    finish(first, write1("src/other.txt"));
    await record(first);
    const lane = stateLane(first.lane_id);
    assert.equal(spawnSync("/bin/sh", ["-ec", commit("src/foreign.txt", "foreign")], { cwd: lane.worktree }).status, 0);
    const left = tipOf(first.branch);
    await reset(first);
    const next = await assign("T-5");
    assert.notEqual(next.lane_id, first.lane_id);
    finish(next, write1("src/f5.txt"));
    assert.equal(branchHas(next.branch, "src/foreign.txt"), false);
    assert.equal(tipOf(`${next.branch}~1`), lane.last_head_sha);
    assert.ok(stateLane(next.lane_id).history.some((h) => h.from_branch === first.branch && h.left_out === left));
  });

  let rerunLane, rerunResult;
  test("P-1.12 a deployment before the record copies the new worktree", async () => {
    const first = await assign("T-6");
    await killedTry(first, "p18");
    await reset(first);
    rerunLane = await assign("T-6");
    rerunResult = finish(rerunLane, write1("src/other.txt"));
    await released("p18");
    write(path.join(rerunResult.worktree, "only-here.txt"), "new tree\n");
    const started = await tools.start_deployment.run({ run_id: run.run_id, lane_id: rerunLane.lane_id }).catch((e) => ({ error: e.message }));
    assert.equal(started.error, undefined);
    const shown = JSON.stringify(started);
    assert.ok(shown.includes(rerunResult.head_sha), shown);
    const copy = path.join(env.stateDir, "orbstack", run.run_id, started.deployment_id, "source");
    assert.equal(fs.existsSync(path.join(copy, "only-here.txt")), true, "the copy is not of the new worktree");
    await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: started.deployment_id });
    fs.rmSync(path.join(rerunResult.worktree, "only-here.txt"));
  });

  test("P-1.8 a rerun of the checks runs in the new worktree", async () => {
    fs.rmSync(checkDirs, { force: true });
    const rerun = D.call("rerun_lane_checks", { run_id: run.run_id, lane_id: rerunLane.lane_id, reason: "again", accept_unclassified: true });
    const ran = launch(rerun.command, ":");
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(fs.readFileSync(checkDirs, "utf8").trim(), rerunResult.worktree);
    await record(rerunLane);
    assert.equal(stateLane(rerunLane.lane_id).worktree, rerunResult.worktree);
  });

  test("P-1.9 a try whose worktree was never made gets another path", async () => {
    const first = await assign("T-7");
    const old = stateLane(first.lane_id).worktree;
    await reset(first);
    fs.mkdirSync(old, { recursive: true });
    const main = mainCheckout([first.branch]);
    const next = await assign("T-7");
    const result = finish(next, write1("src/f7.txt"));
    assert.notEqual(result.worktree, old);
    assert.equal(result.worktree, next.worktree);
    assert.equal(git(repo, "show", `${first.branch}:src/f7.txt`), "own");
    assert.deepEqual(fs.readdirSync(old), []);
    assert.deepEqual(mainCheckout([first.branch]), main);
  });

  test("P-1.10 a move that fails at any call loses no commit", () => {
    const root = tmpRoot("rt-move-");
    const prepare = (n) => {
      const dir = makeRepo(root, `m${n}`, { recipe: "none" });
      const recorded = git(dir, "rev-parse", "HEAD");
      const trees = path.join(root, `trees${n}`);
      git(dir, "worktree", "add", "-q", "-b", "lane", path.join(trees, "L-1"));
      write(path.join(trees, "L-1", "x.txt"), "x\n");
      git(path.join(trees, "L-1"), "add", "x.txt");
      git(path.join(trees, "L-1"), "commit", "-qm", "x");
      return { dir, trees, recorded, held: git(dir, "rev-parse", "lane") };
    };
    const move = ({ dir, trees, recorded }, gitCall, ref) => moveLane({ git: gitCall, repo: dir, branch: "lane", recordedHead: recorded, droppedRef: ref, worktreesDir: trees });
    let calls = 0;
    move(prepare(0), (...args) => (calls++, runnerGit(...args)), "refs/spec-ralph/dropped/r/L-1/a");
    let reached = 0;
    for (let n = 1; n <= calls; n++) {
      const at = prepare(n);
      const main = () => [git(at.dir, "rev-parse", "HEAD"), fs.readFileSync(path.join(at.dir, ".git", "HEAD"), "base64"), fs.readFileSync(path.join(at.dir, ".git", "index"), "base64")];
      const reachable = () => git(at.dir, "for-each-ref", `--contains=${at.held}`, "refs/heads/lane", "refs/spec-ralph") !== "";
      const untouched = main();
      let seen = 0;
      const failing = (...args) => {
        if (++seen === n) {
          reached++;
          throw new Error("injected");
        }
        return runnerGit(...args);
      };
      assert.throws(() => move(at, failing, "refs/spec-ralph/dropped/r/L-1/a"), /injected/);
      assert.deepEqual(main(), untouched, `after a failure at call ${n}`);
      assert.equal(reachable(), true, `after a failure at call ${n}`);
      move(at, runnerGit, "refs/spec-ralph/dropped/r/L-1/b");
      assert.equal(reachable(), true, `after the second move, failure at call ${n}`);
      assert.equal(git(at.dir, "rev-parse", "lane"), at.recorded);
      assert.deepEqual(main(), untouched);
    }
    assert.equal(reached, calls);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("P-1.11 the close lists every worktree of a lane that is on disk, that of a killed try too", async () => {
    const first = await assign("T-8");
    const old = await killedTry(first, "p111a");
    await reset(first);
    const next = await assign("T-8");
    const made = await killedTry(next, "p111b");
    const closed = await D.call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
    const listed = (closed.worktrees_to_remove ?? []).filter((w) => w.lane_id === first.lane_id).map((w) => w.path).sort();
    assert.deepEqual(listed, [old, made].sort());
    const report = fs.readFileSync(closed.report, "utf8");
    const reported = report.split("\n").filter((line) => line.startsWith(`- ${first.lane_id}: \``)).sort();
    assert.deepEqual(reported, [old, made].map((dir) => `- ${first.lane_id}: \`${dir}\``).sort());
    await released("p111a");
    await released("p111b");
  });
});
