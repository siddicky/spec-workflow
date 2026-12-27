import { after, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  checkFor, claimsOf, createNewRulesBuild, drivers, execRules,
  installFakeDocker, makeWorkspace, read, runtimeFor, write,
} from "./helpers/realign.mjs";

const env = setupTestEnv("rt-late-same-path-review-");
const savedPath = process.env.PATH;
after(() => { process.env.PATH = savedPath; env.cleanup(); });
const { tools } = await import("../server/review-tracker.mjs");

test("a lane cannot credit a sibling test registered after assignment", async () => {
  const steps = 2;
  const claims = claimsOf({ steps });
  const runtime = runtimeFor(claims);
  const service = "web-api";
  for (const check of Object.values(runtime.checks)) check.service = service;
  installFakeDocker(env.root, {
    model: { services: { [service]: { build: { context: "." } } } },
    exec: execRules([...claims, "R-1"]),
  });
  const build = await createNewRulesBuild(tools, env.root, {
    name: "late-review",
    workspace: makeWorkspace(env.root, "late-review", ["api"], { stateDir: env.stateDir }).ws,
    plan_opts: { steps, repos: ["api"] },
    runtime,
    params: { max_lanes: steps },
  });
  const { call: tool, runShellAsync } = drivers(tools);
  const call = (name, args = {}) => tool(name, { run_id: build.run_id, ...args });
  const assign = (task_id) => call("assign_lane_iteration", { task_id });
  const record = ({ lane_id }) => call("record_lane_iteration", { lane_id });
  const run = (lane, command) => runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: command });
  const rep = (task) => read(build.state_file).tasks.find(({ id }) => id === task).repros[0];
  const file = "test/shared.test.mjs";
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  const header = [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { existsSync } from "node:fs";',
  ];
  async function submit(lane, task, marker) {
    const { output_file } = await call("assign_lane_attest", { lane_id: lane.lane_id });
    write(output_file, [
      "REPRO R-1: the marker is missing",
      `FILE: ${file}`,
      `CMD: node --test ${file}`,
      `CITES: AC-${task.slice(2)}`,
      "REALISM: EXPECTED — trigger: missing marker; signal: failing test",
      "```",
      ...header,
      `test("${marker}", () => assert.ok(existsSync("src/${marker}.txt")));`,
      "```",
      `${"AT" + "TEST"} ${task}: PARTIAL — missing behaviour`,
      "",
    ].join("\n"));
    await call("record_lane_attest", { lane_id: lane.lane_id });
  }

  await call("route_wave", { candidates: ["T-1", "T-2"] });
  const first = await assign("T-1");
  const second = await assign("T-2");
  await run(first, "mkdir -p src && printf initial > src/f1.txt");
  await record(first);
  await run(second, "mkdir -p src && printf initial > src/f2.txt");
  await record(second);
  await submit(first, "T-1", "one");

  const verification = await assign("T-1");
  await run(verification, "printf verified > src/f1.txt");
  await record(verification);
  assert.equal(rep("T-1").status, "verified");
  assert.equal(rep("T-1").last_run.passed, false);

  const assigned = await assign("T-1");
  await submit(second, "T-2", "two");
  assert.equal(rep("T-2").status, "proposed");
  await run(assigned, `cp ${quote(rep("T-2").content_file)} ${file} && touch src/two.txt`);

  const { checks } = read(path.join(assigned.out_dir, "result.json"));
  const row = checks.find(({ repro }) => repro === "R-1");
  if (row?.exit === 0 && row.acceptance_valid !== false) {
    const { deployment_id } = await call("start_deployment", { lane_id: assigned.lane_id });
    const { argv, expected, observation } = checkFor("R-1");
    await call("run_claim_check", {
      deployment_id, claim: "R-1", verdict: "verified", service, argv, expected, observation,
    });
  }
  await record(assigned);
  const result = rep("T-1");
  assert.notEqual(result.last_run?.passed, true, JSON.stringify({
    lastRun: result.last_run, edit: result.edits?.at(-1),
  }));
});
