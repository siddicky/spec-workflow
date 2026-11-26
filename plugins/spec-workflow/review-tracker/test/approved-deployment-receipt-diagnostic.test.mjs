import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild,
  drivers, execRules, receiptsOf, write,
} from "./helpers/realign.mjs";

test("a receipt from another recipe gets the recipe diagnostic regardless of verdict", async () => {
  const root = tmpRoot("rt-receipt-diagnostic-");
  const stateDir = path.join(root, "state");
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  Object.assign(process.env, {
    HOME: home,
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
  });
  delete process.env.TYPESAFE_API_KEY;
  delete process.env.REVIEW_TRACKER_JEV_FAKE;
  delete process.env.SPEC_RALPH_EXECUTOR_CMD;

  const { tools } = await import("../server/review-tracker.mjs");
  const claims = ["AC-1", "AC-2", "AC-3"];
  installFakeDocker(root, { exec: execRules(claims) });
  const repo = makeRepo(root, "repo", { stateDir });
  const run = await createNewRulesBuild(tools, root, { repo });
  const driver = drivers(tools);
  await driver.call("route_wave", {
    run_id: run.run_id,
    candidates: claims.map((_, index) => ({ task_id: `T-${index + 1}` })),
  });
  for (const index of [1, 2, 3]) {
    const task = `T-${index}`;
    const { lane } = await driver.iterate(run, task, `mkdir -p src && echo ${index} > src/f${index}.txt`);
    await driver.attest(run, lane.lane_id, task);
  }
  await driver.merge(run);
  await driver.gateReview(run);

  const receipts = receiptsOf(stateDir, run.run_id).filter((receipt) => receipt.claim === "AC-2");
  assert.ok(receipts.some((receipt) => receipt.target.startsWith("merge:") && receipt.outcome === "verified"));
  for (const receipt of receipts) {
    write(path.join(stateDir, "orbstack", run.run_id, `${receipt.evidence_id}.json`), {
      ...receipt,
      outcome: "contradicted",
      environment_sha256: "0".repeat(64),
    });
  }
  await assert.rejects(
    driver.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" }),
    /not started from the approved recipe/,
  );
});
