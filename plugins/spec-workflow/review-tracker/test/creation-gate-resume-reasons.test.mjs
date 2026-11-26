import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  createNewRulesBuild, makeRepo, tmpRoot, writePlan,
} from "./helpers/realign.mjs";

test("strict coverage accepts stored proof reasons when resuming", async (t) => {
  const root = tmpRoot("rt-resume-reasons-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateDir = path.join(root, "state");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;

  const repo = makeRepo(root, "fixture", { stateDir });
  const plan = writePlan(root, "fixture");
  const { tools } = await import("../server/review-tracker.mjs");
  const args = {
    repo,
    plan,
    unprovable: { "AC-3": "needs the vendor sandbox" },
    params: { require_runtime_coverage: true },
  };

  const first = await createNewRulesBuild(tools, root, args);
  assert.equal(first.resumed, false);
  const second = await createNewRulesBuild(tools, root, args);
  assert.equal(second.resumed, true);
  assert.equal(second.run_id, first.run_id);
});
