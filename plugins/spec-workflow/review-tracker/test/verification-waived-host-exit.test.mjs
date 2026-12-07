import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, makeRepo, writePlan, read, runtimeFor, installFakeDocker,
  execRules, createNewRulesBuild, drivers,
} from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";

test("P-11.3 waived container proof still requires a passing host exit", async () => {
  const root = tmpRoot("rt-waived-host-exit-");
  const stateDir = path.join(root, "state");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  process.env.REVIEW_TRACKER_COMPANION_ROOT = fileURLToPath(new URL("../companions", import.meta.url));
  for (const key of ["TYPESAFE_API_KEY", "REVIEW_TRACKER_JEV_FAKE", "SPEC_RALPH_EXECUTOR_CMD"]) {
    delete process.env[key];
  }

  const { tools } = await import("../server/review-tracker.mjs");
  installFakeDocker(root, { exec: execRules(["AC-1"]) });
  const d = drivers(tools);
  const cmd = "bash scripts/typecheck.sh";
  const claim = commandClaim(cmd);
  const repo = makeRepo(root, "repo", {
    stateDir,
    files: {
      "scripts/typecheck.sh": "#!/bin/sh\nprintf '%s\\n' 'src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.' 'Found 1 error.'\nexit 2\n",
    },
  });
  const plan = writePlan(root, "waived-host-exit", { steps: 1, verification: [cmd] });
  const run = await createNewRulesBuild(tools, root, {
    repo, plan, runtime: runtimeFor(["AC-1"]),
    unprovable: { [claim]: "Container proof requires the deployed environment" },
  });

  await d.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await d.iterate(run, "T-1", "mkdir -p src && echo done > src/f1.txt");
  await d.attest(run, lane.lane_id, "T-1");
  await d.merge(run);
  assert.equal(read(run.state_file).waves.at(-1).merge.verification.find((row) => row.cmd === cmd).exit, 2);
  d.gateOpen(run);

  await assert.rejects(
    d.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" }),
    { message: new RegExp(`^complete refused: .*${claim}`) },
  );
});
