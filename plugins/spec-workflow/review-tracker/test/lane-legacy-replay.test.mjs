import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import {
  claimsOf, createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeRepo,
} from "./helpers/realign.mjs";

const nodeTestContext = process.env.NODE_TEST_CONTEXT;
const env = setupTestEnv("rt-legacy-replay-");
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

test("a saved legacy launch after reset cannot commit the interrupted builder's late file", async () => {
  const repo = makeRepo(env.root, "legacy-replay", { stateDir: env.stateDir });
  const run = await createNewRulesBuild(tools, env.root, {
    repo, plan_opts: { steps: 1 }, params: { review_contract_version: 0 },
  });
  const run_id = run.run_id;
  await D.call("route_wave", { run_id, candidates: ["T-1"] });
  const assign = () => D.call("assign_lane_iteration", { run_id, task_id: "T-1" });
  const first = await assign();
  const [ready, go, done] = ["ready", "go", "done"].map((name) => path.join(env.root, name));
  const waitFor = (file) =>
    `n=0; while [ ! -e '${file}' ] && [ "$n" -lt 100 ]; do sleep 0.1; n=$((n+1)); done; test -e '${file}' || exit 1`;
  const firstBuilder =
    `mkdir -p src; touch '${ready}'; ${waitFor(go)}; printf late > src/late.txt; touch '${done}'`;
  const runner = spawn("/bin/sh", ["-c", `exec ${first.command}`], {
    env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: firstBuilder }, stdio: "ignore",
  });
  const exited = new Promise((resolve) => runner.once("exit", resolve));
  const launch = (command, builder) => spawnSync("/bin/sh", ["-c", command], {
    encoding: "utf8", timeout: 20000,
    env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: builder },
  });

  try {
    for (let i = 0; i < 200 && !fs.existsSync(ready) && runner.exitCode === null; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(fs.existsSync(ready), true);
    runner.kill("SIGKILL");
    await exited;
    await D.call("reset_lane", { run_id, lane_id: first.lane_id });
    const next = await assign();
    assert.equal(next.out_dir, first.out_dir);
    const own = "mkdir -p src; printf own > src/f1.txt";
    const replay = launch(first.command, `touch '${go}'; ${waitFor(done)}; ${own}`);
    assert.ifError(replay.error);
    if (replay.status !== 0) {
      fs.writeFileSync(go, "");
      const retry = launch(next.command, `${waitFor(done)}; ${own}`);
      assert.ifError(retry.error);
      assert.equal(retry.status, 0, retry.stderr);
    }
    assert.equal(fs.readFileSync(path.join(first.worktree, "src/late.txt"), "utf8"), "late");
    assert.equal(git(repo, "show", `${first.branch}:src/f1.txt`), "own");
    assert.equal(git(repo, "log", "--format=%H", first.branch, "--", "src/late.txt"), "");
    await D.call("record_lane_iteration", { run_id, lane_id: next.lane_id });
  } finally {
    fs.writeFileSync(go, "");
    if (runner.exitCode === null && runner.signalCode === null) runner.kill("SIGKILL");
    await exited;
  }
});
