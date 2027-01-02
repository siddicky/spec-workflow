// A command that is launched again without a reset does not commit what the first launch's builder writes late. The real
// tracker, the real runner and plain Git; the builders are shell scripts. This file imports nothing new, so that it also runs
// on the code before the change, where the second launch commits the late file.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, git, read, write } from "./helpers/realign.mjs";

const origNodeTestContext = process.env.NODE_TEST_CONTEXT;
const env = setupTestEnv("rt-relaunch-");
if (origNodeTestContext !== undefined) process.env.NODE_TEST_CONTEXT = origNodeTestContext;
process.env.REVIEW_TRACKER_REX = "0";
putRealGitFirstOnPath();

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const STEPS = 6;
installFakeDocker(env.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(claimsOf({ steps: STEPS })) });

const marks = path.join(env.root, "marks");
fs.mkdirSync(marks);
const mark = (name) => path.join(marks, name);
const alive = [];
let repo, run, mainAtStart;

const until = (file) => `n=0; while [ ! -e '${file}' ] && [ -d '${marks}' ] && [ $n -lt 600 ]; do sleep 0.1; n=$((n+1)); done`;
const commit = (file, text) => `mkdir -p src; echo ${text} > ${file}; git add ${file}; git -c commit.gpgsign=false commit -qm ${text}`;
const write1 = (file) => `mkdir -p src; echo own > ${file}`;

async function appears(file, writerEnded = () => false) {
  for (let i = 0; i < 600 && !fs.existsSync(file) && !writerEnded(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(fs.existsSync(file), `${path.basename(file)} never appeared`);
}

const assign = (task) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
const record = (lane) => D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
const reset = (lane) => D.call("reset_lane", { run_id: run.run_id, lane_id: lane.lane_id });
function launch(command, builder) {
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 60000, env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: builder } });
  assert.deepEqual(mainCheckout(), mainAtStart, "the operator's checkout changed in a launch");
  return ran;
}
const resultFile = (lane) => path.join(lane.out_dir, "result.json");

/** Starts the runner, waits for its builder to say it is there, and ends the runner alone with `signal`. */
async function endedTry(command, name, { before: first = ":", late = ":", signal = "SIGKILL" } = {}) {
  const builder = `old="$PWD"; printf %s "$PWD" > '${mark(name)}.dir'; ${first}; : > '${mark(name)}.started'; ${until(`${mark(name)}.go`)}; ${late}; : > '${mark(name)}.done'`;
  const runner = spawn("/bin/sh", ["-c", `exec ${command}`], { env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: builder }, stdio: "ignore" });
  alive.push(name);
  const gone = new Promise((r) => runner.once("exit", r));
  await appears(`${mark(name)}.started`, () => runner.exitCode !== null);
  runner.kill(signal);
  await gone;
  assert.deepEqual(mainCheckout(), mainAtStart, "the operator's checkout changed in an ended launch");
  return fs.readFileSync(`${mark(name)}.dir`, "utf8");
}

async function released(name) {
  write(`${mark(name)}.go`, "");
  await appears(`${mark(name)}.done`);
}

const branchHas = (branch, file) => git(repo, "log", "--format=%H", branch, "--", file) !== "";
const detached = (dir) => git(repo, "worktree", "list", "--porcelain").split("\n\n").some((block) => block.startsWith(`worktree ${dir}\n`) && block.includes("\ndetached"));
const filesOf = (dir, skip) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (skip.includes(entry.name)) return [];
  return entry.isDirectory() ? filesOf(full, skip) : [[full, fs.readFileSync(full, "base64")]];
});
const mainCheckout = () => ({
  HEAD: fs.readFileSync(path.join(repo, ".git", "HEAD"), "base64"),
  index: fs.readFileSync(path.join(repo, ".git", "index"), "base64"),
  files: filesOf(repo, [".git", ".spec-ralph"]),
  head: git(repo, "rev-parse", "HEAD"),
});
/** Every ref with its commit, the list of worktrees and the files of every worktree. */
const everything = () => {
  const list = git(repo, "worktree", "list", "--porcelain");
  const dirs = list.split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice("worktree ".length));
  return { refs: git(repo, "for-each-ref", "--format=%(refname) %(objectname)"), list, files: dirs.map((dir) => filesOf(dir, [".git", ".spec-ralph"])) };
};
// the command as an older tracker wrote it, and the output folder as an older runner leaves it
const older = (command) => command.replace(/ '--(next-worktree|recorded-head|dropped-ref|after-interrupt|assignment)' '[^']*'/g, "");
const asOlderRunner = (lane) => fs.rmSync(path.join(lane.out_dir, "launched"), { force: true });

async function refusedLaunch(lane, command) {
  const before = everything();
  const ran = launch(command, write1("src/again.txt"));
  assert.notEqual(ran.status, 0, "the launch was not refused");
  assert.match(read(resultFile(lane)).error, /reset_lane/);
  assert.deepEqual(everything(), before);
}

before(async () => {
  repo = makeRepo(env.root, "relaunch", { stateDir: env.stateDir });
  run = await createNewRulesBuild(tools, env.root, { name: "relaunch", repo, plan_opts: { steps: STEPS }, params: { max_lanes: STEPS } });
  const routed = await D.call("route_wave", { run_id: run.run_id, candidates: Array.from({ length: STEPS }, (_, i) => `T-${i + 1}`) });
  assert.equal(routed.picked.length, STEPS, JSON.stringify(routed));
  mainAtStart = mainCheckout();
});

after(() => {
  for (const name of alive) write(`${mark(name)}.go`, "");
  env.cleanup();
});

describe("a second launch without a reset", () => {
  test("P-2.1 a lane's first try, launched again, commits only its own files", async () => {
    const lane = await assign("T-1");
    const old = await endedTry(lane.command, "p21", { late: `mkdir -p src; echo late > src/late.txt; echo late >> "$old/src/late.txt"` });
    const status = await D.call("impl_status", { run_id: run.run_id });
    const command = status.lanes.find((l) => l.lane_id === lane.lane_id || l.id === lane.lane_id).launch.command;
    assert.equal(command, lane.command);
    assert.ok(!command.includes("--after-interrupt"), command);
    const here = mark("p21.second");
    const ran = launch(command, `printf %s "$PWD" > '${here}'; : > '${mark("p21")}.go'; ${until(`${mark("p21")}.done`)}; ${write1("src/f1.txt")}`);
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(fs.existsSync(path.join(old, "src/late.txt")), true);
    assert.equal(branchHas(lane.branch, "src/late.txt"), false, "src/late.txt is in a commit of the lane's branch");
    assert.notEqual(fs.readFileSync(here, "utf8"), old);
    assert.equal(git(repo, "show", `${read(resultFile(lane)).head_sha}:src/f1.txt`), "own");
    await record(lane);
  });

  test("P-2.2 a try in a new worktree that is launched again goes on in a third one", async () => {
    const first = await assign("T-2");
    const original = await endedTry(first.command, "p22a");
    await released("p22a");
    await reset(first);
    const next = await assign("T-2");
    const second = await endedTry(next.command, "p22b", { before: `${commit("src/early.txt", "early")}; git rev-parse HEAD > '${mark("p22b")}.sha'`, late: commit("src/late-commit.txt", "late") });
    const here = mark("p22.third");
    const ran = launch(next.command, `printf %s "$PWD" > '${here}'; ${write1("src/f2.txt")}`);
    assert.equal(ran.status, 0, ran.stderr);
    assert.notEqual(fs.readFileSync(here, "utf8"), second);
    assert.notEqual(fs.readFileSync(here, "utf8"), original);
    assert.notEqual(second, original);
    assert.equal(branchHas(next.branch, "src/early.txt"), false);
    const kept = git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/spec-ralph/dropped").split("\n")
      .filter((row) => row.includes(`/${next.lane_id}/`)).map((row) => row.split(" ")[1]);
    assert.deepEqual(kept, [fs.readFileSync(`${mark("p22b")}.sha`, "utf8").trim()]);
    assert.equal(detached(second), true);
    const tip = git(repo, "rev-parse", next.branch);
    await released("p22b");
    assert.equal(git(second, "log", "--format=%s", "-1"), "late");
    assert.equal(git(repo, "rev-parse", next.branch), tip);
  });

  test("P-2.3 a third launch is refused and changes nothing", async () => {
    const lane = await assign("T-3");
    await endedTry(lane.command, "p23a");
    await released("p23a");
    await endedTry(lane.command, "p23b");
    await released("p23b");
    await refusedLaunch(lane, lane.command);
    assert.equal((await reset(lane)).status, "interrupted");
  });

  test("P-2.4 a command of an older version that was launched before is refused", async () => {
    const lane = await assign("T-4");
    await endedTry(older(lane.command), "p24");
    await released("p24");
    asOlderRunner(lane);
    await refusedLaunch(lane, older(lane.command));
  });

  test("P-2.5 a launch that finds a finished result leaves it to be recorded", async () => {
    const lane = await assign("T-5");
    const ran = launch(lane.command, write1("src/f5.txt"));
    assert.equal(ran.status, 0, ran.stderr);
    const bytes = fs.readFileSync(resultFile(lane), "utf8");
    assert.notEqual(launch(lane.command, write1("src/again.txt")).status, 0, "the launch was not refused");
    assert.equal(fs.existsSync(resultFile(lane)) && fs.readFileSync(resultFile(lane), "utf8"), bytes);
    await record(lane);
  });

  test("P-2.7 a runner ended by SIGTERM counts as a launch, also without its hooks folder", async () => {
    const lane = await assign("T-6");
    await endedTry(older(lane.command), "p27", { before: `rm -rf "$GIT_CONFIG_VALUE_0"`, signal: "SIGTERM" });
    write(`${mark("p27")}.go`, "");
    asOlderRunner(lane);
    assert.equal(fs.existsSync(path.join(lane.out_dir, "lane.pid")), false);
    assert.equal(fs.existsSync(path.join(lane.out_dir, "hooks")), false);
    assert.equal(fs.existsSync(resultFile(lane)), false);
    await refusedLaunch(lane, older(lane.command));
  });

  test("P-2.6 the operator's checkout is as before", () => {
    assert.deepEqual(mainCheckout(), mainAtStart);
  });
});
