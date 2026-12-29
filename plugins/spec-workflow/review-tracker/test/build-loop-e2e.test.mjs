import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import {
  makeRepo,
  claimsOf,
  execRules,
  createNewRulesBuild,
  installFakeDocker,
  drivers,
  write,
} from "./helpers/realign.mjs";

const origNodeTestContext = process.env.NODE_TEST_CONTEXT;
const env = setupTestEnv("rt-e2e-single-");
// Node reads NODE_TEST_CONTEXT when registering the first hook or test; keep the runner's value.
if (origNodeTestContext !== undefined) process.env.NODE_TEST_CONTEXT = origNodeTestContext;
putRealGitFirstOnPath();
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const dock = installFakeDocker(env.root, {
  model: { services: { web: { build: { context: "." } } } },
  exec: execRules(claimsOf({ steps: 1 })),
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

describe("build-loop end-to-end (rules: 2)", () => {
  test("single-repo happy path from creation through merge, gate, close, and Proof table", async () => {
    dock.setControl({
      model: { services: { web: { build: { context: "." } } } },
      exec: execRules(claimsOf({ steps: 1 })),
    });
    const repo = makeRepo(env.root, "e2e-single", { stateDir: env.stateDir });
    const run = await createNewRulesBuild(tools, env.root, {
      name: "e2e-single",
      repo,
      plan_opts: { steps: 1 },
    });

    const routed = await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
    assert.equal(routed.routed, true);
    assert.deepEqual(routed.picked, ["T-1"]);

    const { lane, rec } = await D.iterate(run, "T-1", mkExecutor("src/f1.txt"));
    assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
    await D.attest(run, lane.lane_id, "T-1", "FIXED");

    const merged = await D.merge(run);
    assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));

    await D.gateReview(run);
    const closed = await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
    assert.equal(closed.outcome, "complete");
    const report = fs.readFileSync(closed.report, "utf8");
    assert.match(report, /## Proof/);
    assert.match(report, /AC-1/);
  });
});
