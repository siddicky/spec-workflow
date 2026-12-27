import { after, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  claimsOf, createNewRulesBuild, drivers, execRules,
  installFakeDocker, makeWorkspace, read, runtimeFor, write,
} from "./helpers/realign.mjs";

const env = setupTestEnv("rt-proposed-same-path-");
const savedPath = process.env.PATH;
after(() => { process.env.PATH = savedPath; env.cleanup(); });
const { tools } = await import("../server/review-tracker.mjs");
const steps = 2;
const claims = claimsOf({ steps });
const service = "web-api";
installFakeDocker(env.root, {
  model: { services: { [service]: { build: { context: "." } } } },
  exec: execRules(claims),
});
const file = "test/shared.test.mjs";
const source = [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'import { existsSync } from "node:fs";',
  'test("first", () => assert.ok(existsSync("src/first.txt")));',
  'test("second", () => assert.ok(existsSync("src/second.txt")));',
];

test("the receiver runs both selectors after accepting equal-content tests", async (t) => {
  for (const receiverStatus of ["proposed", "verified"]) {
    await t.test(`receiver starts with a ${receiverStatus} test`, async () => {
      const name = `equal-${receiverStatus}`;
      const runtime = runtimeFor(claims);
      for (const check of Object.values(runtime.checks)) check.service = service;
      const build = await createNewRulesBuild(tools, env.root, {
        name,
        workspace: makeWorkspace(env.root, name, ["api"], { stateDir: env.stateDir }).ws,
        plan_opts: { steps, repos: ["api"] },
        runtime,
        params: { max_lanes: steps },
      });
      const { call: tool, runShellAsync } = drivers(tools);
      const call = (action, args = {}) => tool(action, { run_id: build.run_id, ...args });
      const assign = (task_id) => call("assign_lane_iteration", { task_id });
      const record = ({ lane_id }) => call("record_lane_iteration", { lane_id });
      const run = (lane, command) => runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: command });
      const taskOf = (id) => read(build.state_file).tasks.find((task) => task.id === id);

      await call("route_wave", { candidates: ["T-1", "T-2"] });
      for (const [number, selector] of [[1, "first"], [2, "second"]]) {
        const task = `T-${number}`;
        const lane = await assign(task);
        await run(lane, `mkdir -p src && printf initial > src/f${number}.txt`);
        await record(lane);
        const { output_file } = await call("assign_lane_attest", { lane_id: lane.lane_id });
        write(output_file, [
          "REPRO R-1: missing behaviour",
          `FILE: ${file}`,
          `CMD: node --test --test-name-pattern=${selector} ${file}`,
          `CITES: AC-${number}`,
          "REALISM: EXPECTED — trigger: missing marker; signal: failing test",
          "```", ...source, "```",
          `${"AT" + "TEST"} ${task}: PARTIAL — the selected behaviour fails`, "",
        ].join("\n"));
        await call("record_lane_attest", { lane_id: lane.lane_id });
        if (number === 2) await call("reset_lane", { lane_id: lane.lane_id });
      }

      if (receiverStatus === "verified") {
        const lane = await assign("T-1");
        await run(lane, "printf verified > src/f1.txt");
        await record(lane);
      }
      assert.equal(taskOf("T-1").repros[0].status, receiverStatus);
      await call("resolve_task", {
        task_id: "T-2", by_task: "T-1", resolution: "superseded_by",
        reason: "one task will deliver both behaviours",
      });
      const incoming = taskOf("T-1").repros.find(({ moved_from }) => moved_from === "T-2/R-1");
      assert.equal(incoming.status, "proposed");

      const lane = await assign("T-1");
      await run(lane, "touch src/first.txt src/f2.txt");
      const result = read(path.join(lane.out_dir, "result.json"));
      assert.equal(result.checks.find(({ repro }) => repro === "R-1")?.exit, 0);
      const handedCheck = result.checks.find(({ repro }) => repro === incoming.id);
      assert.equal(handedCheck?.exit, 1, JSON.stringify(result.repros));
      assert.equal(result.all_passed, false);
    });
  }
});
