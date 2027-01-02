import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import {
  claimsOf, createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeRepo,
} from "./helpers/realign.mjs";

const nodeTestContext = process.env.NODE_TEST_CONTEXT;
const env = setupTestEnv("rt-superseded-launch-");
if (nodeTestContext !== undefined) process.env.NODE_TEST_CONTEXT = nodeTestContext;
process.env.REVIEW_TRACKER_REX = "0";
putRealGitFirstOnPath();
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claimsOf({ steps: 1 })),
});

function launch(command, builder) {
  const result = spawnSync("/bin/sh", ["-c", command], {
    encoding: "utf8",
    timeout: 15000,
    env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: builder },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

for (const version of [0, 1]) {
  test(`a superseded retry cannot change the branch (review contract ${version})`, async () => {
    const name = `superseded-${version}`;
    const repo = makeRepo(env.root, name, { stateDir: env.stateDir });
    const { run_id } = await createNewRulesBuild(tools, env.root, {
      name, repo, plan_opts: { steps: 1 },
      params: { review_contract_version: version },
    });
    await D.call("route_wave", { run_id, candidates: ["T-1"] });
    const assign = () => D.call("assign_lane_iteration", { run_id, task_id: "T-1" });
    const reset = (lane) => D.call("reset_lane", { run_id, lane_id: lane.lane_id });

    const first = await assign();
    assert.equal((await reset(first)).status, "interrupted");
    const superseded = await assign();
    assert.equal((await reset(superseded)).status, "interrupted");
    const current = await assign();
    assert.equal(superseded.lane_id, current.lane_id);

    const branch = () => git(repo, "for-each-ref", "--format=%(objectname)", `refs/heads/${current.branch}`);
    const before = branch();
    const stale = launch(superseded.command, "mkdir -p src && printf stale > src/stale.txt");
    assert.equal(branch(), before, "the reset assignment changed the lane branch");
    assert.notEqual(stale.status, 0, "the reset assignment was allowed to run");

    const fresh = launch(current.command, "mkdir -p src && printf current > src/f1.txt");
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.equal(git(repo, "show", `${current.branch}:src/f1.txt`), "current");
    assert.equal(git(repo, "log", "--format=%H", current.branch, "--", "src/stale.txt"), "");
    await D.call("record_lane_iteration", { run_id, lane_id: current.lane_id });
  });
}
