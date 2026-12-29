import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  makeRepo,
  execRules,
  createNewRulesBuild,
  installFakeDocker,
  drivers,
  read,
  write,
} from "./helpers/realign.mjs";

after(() => env.cleanup());
const env = setupTestEnv("rt-e2e-adh-");

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const dock = installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(["AC-1"]),
});

const mkExecutor = (file, content = "created\n", commit = true) => {
  const script = path.join(env.root, `exec-${Math.random().toString(36).slice(2)}.sh`);
  const body = commit
    ? `#!/bin/sh\nmkdir -p "$(dirname "${file}")"\nprintf %s '${content}' > "${file}"\ngit add "${file}"\ngit -c commit.gpgsign=false commit -qm "add ${file}"\n`
    : `#!/bin/sh\nmkdir -p "$(dirname "${file}")"\nprintf %s '${content}' > "${file}"\n`;
  write(script, body);
  fs.chmodSync(script, 0o755);
  return script;
};

describe("build-loop plan adherence end-to-end (rules: 2)", () => {
  test("plan_adherence hold and answer_plan_hold (back_to_plan, accept_deviation, auto refusal)", async () => {
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(["AC-1"]),
    });
    const repo = makeRepo(env.root, "e2e-plan-adh", { stateDir: env.stateDir });
    const run = await createNewRulesBuild(tools, env.root, {
      name: "adh",
      repo,
      plan_opts: { steps: 1 },
      unprovable: { "AC-1": "verified by host check" },
      params: { plan_adherence: true },
    });
    await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
    const { lane } = await D.iterate(run, "T-1", mkExecutor("src/f1.txt"));

    const at = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
    write(at.output_file, "ATTEST T-1: FIXED — works\nPLAN: DEVIATES — used helper file\n");
    const held = await D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
    assert.equal(held.lane_status, "held", JSON.stringify(held));
    assert.ok(held.plan_hold, JSON.stringify(held));

    // Refused under auto: true (set unattended first)
    await D.call("set_unattended", { run_id: run.run_id, unattended: true });
    await assert.rejects(
      async () =>
        await D.call("answer_plan_hold", {
          run_id: run.run_id,
          lane_id: lane.lane_id,
          answer: "accept_deviation",
          reason: "ok",
          decision_ref: "D-1",
          auto: true,
        }),
      /auto/i,
    );

    // accept_deviation applies pending FIXED verdict
    const accepted = await D.call("answer_plan_hold", {
      run_id: run.run_id,
      lane_id: lane.lane_id,
      answer: "accept_deviation",
      reason: "helper improves clarity",
      decision_ref: "D-1",
    });
    assert.ok(accepted);
    const st = read(run.state_file);
    assert.equal(st.lanes.find((l) => l.id === lane.lane_id).status, "done");
  });
});
