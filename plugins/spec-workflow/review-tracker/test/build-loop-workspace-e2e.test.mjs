import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  makeWorkspace,
  createNewRulesBuild,
  installFakeDocker,
  drivers,
  write,
} from "./helpers/realign.mjs";

const origNodeTestContext = process.env.NODE_TEST_CONTEXT;
const env = setupTestEnv("rt-e2e-ws-");
if (origNodeTestContext !== undefined) process.env.NODE_TEST_CONTEXT = origNodeTestContext;
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
installFakeDocker(env.root, {
  model: {
    services: {
      "web-api": { build: { context: "." } },
      "web-web": { build: { context: "." } },
    },
  },
  exec: [
    { when: "web-api echo AC-1: ok", stdout: "AC-1: ok\n" },
    { when: "web-web echo AC-2: ok", stdout: "AC-2: ok\n" },
  ],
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

describe("build-loop workspace end-to-end (rules: 2)", () => {
  test("multi-repo workspace routes and merges across distinct repos", async () => {
    const { ws, repos } = makeWorkspace(env.root, "e2e-ws", ["api", "web"], { stateDir: env.stateDir });
    const rt = {
      checks: {
        "AC-1": { service: "web-api", argv: ["echo", "AC-1: ok"], expected: "AC-1: ok", observation: "api ok" },
        "AC-2": { service: "web-web", argv: ["echo", "AC-2: ok"], expected: "AC-2: ok", observation: "web ok" },
      },
    };
    const run = await createNewRulesBuild(tools, env.root, {
      name: "e2e-ws",
      workspace: ws,
      plan_opts: { steps: 2, repos: ["api", "web"] },
      runtime: rt,
    });
    assert.ok(repos.api && repos.web);
    const routed = await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1", "T-2"] });
    assert.equal(routed.routed, true);
    assert.deepEqual(routed.picked.sort(), ["T-1", "T-2"]);

    const l1 = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    const l2 = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-2" });
    await Promise.all([
      D.runShellAsync(l1.command, { SPEC_RALPH_EXECUTOR_CMD: mkExecutor("src/f1.txt") }),
      D.runShellAsync(l2.command, { SPEC_RALPH_EXECUTOR_CMD: mkExecutor("src/f2.txt") }),
    ]);
    const rec1 = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: l1.lane_id });
    const rec2 = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: l2.lane_id });
    assert.equal(rec1.lane_status, "attesting", JSON.stringify(rec1));
    assert.equal(rec2.lane_status, "attesting", JSON.stringify(rec2));

    await D.attest(run, l1.lane_id, "T-1", "FIXED");
    await D.attest(run, l2.lane_id, "T-2", "FIXED");
    const merged = await D.merge(run);
    assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
    D.gateOpen(run);
    const closed = await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
    assert.equal(closed.outcome, "complete");
  });
});
