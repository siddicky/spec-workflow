// Ordinary work stays as it was: an iteration after a recorded one keeps its worktree and repeats no setup. The real tracker
// and the real runner; the builders write down the folder they run in. Nothing here is newer than the code before the change.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, write } from "./helpers/realign.mjs";

const origNodeTestContext = process.env.NODE_TEST_CONTEXT;
const env = setupTestEnv("rt-ordinary-");
if (origNodeTestContext !== undefined) process.env.NODE_TEST_CONTEXT = origNodeTestContext;
process.env.REVIEW_TRACKER_REX = "0";
putRealGitFirstOnPath();
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const STEPS = 3;
installFakeDocker(env.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(claimsOf({ steps: STEPS })) });

const setups = path.join(env.root, "setups");
const here = path.join(env.root, "here");
let run;

const assign = (task) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
const record = (lane) => D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
const setupRuns = () => (fs.existsSync(setups) ? fs.readFileSync(setups, "utf8").split("\n").filter(Boolean) : []);

/** Runs the command; the builder notes its folder and writes `file`. Returns that folder. */
function ranIn(command, file) {
  const ran = spawnSync("/bin/sh", ["-c", command], {
    encoding: "utf8", timeout: 60000,
    env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: `printf %s "$PWD" > '${here}'; mkdir -p src; echo "$$" > ${file}` },
  });
  assert.equal(ran.status, 0, ran.stderr);
  return fs.readFileSync(here, "utf8");
}

before(async () => {
  const repo = makeRepo(env.root, "ordinary", { stateDir: env.stateDir, recipeOverrides: { setup_cmds: [`pwd >> '${setups}'`] } });
  run = await createNewRulesBuild(tools, env.root, { name: "ordinary", repo, plan_opts: { steps: STEPS }, params: { max_lanes: STEPS } });
  const routed = await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1", "T-2", "T-3"] });
  assert.equal(routed.picked.length, STEPS, JSON.stringify(routed));
});

describe("an iteration after a recorded one", () => {
  test("P-3.1 keeps the worktree of a failed try and runs no setup", async () => {
    const ranBefore = setupRuns().length;
    const first = await assign("T-1");
    const folder = ranIn(first.command, "src/other.txt");
    await record(first);
    assert.equal(ranIn((await assign("T-1")).command, "src/other.txt"), folder);
    assert.equal(setupRuns().length - ranBefore, 1);
  });

  test("P-3.2 keeps the worktree after a PARTIAL review", async () => {
    const first = await assign("T-2");
    const folder = ranIn(first.command, "src/f2.txt");
    await record(first);
    const attest = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: first.lane_id });
    write(attest.output_file, "ATTEST T-2: PARTIAL — one case is not covered\n");
    await D.call("record_lane_attest", { run_id: run.run_id, lane_id: first.lane_id });
    assert.equal(ranIn((await assign("T-2")).command, "src/f2.txt"), folder);
    // a deployment runs setup in its own copy of the tree, so only the runs in the lane's folder are the lane's
    assert.equal(setupRuns().filter((dir) => dir === folder).length, 1);
  });

  test("P-3.3 a command of an older version runs to its end and its lane gets its next iteration", async () => {
    const first = await assign("T-3");
    const command = first.command.replace(/ '--(next-worktree|recorded-head|dropped-ref|after-interrupt|assignment)' '[^']*'/g, "");
    assert.equal(ranIn(command, "src/other.txt"), first.worktree);
    await record(first);
    assert.equal((await assign("T-3")).iteration, 2);
  });
});
