import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeRepo, tmpRoot, writePlan } from "./helpers/realign.mjs";

test("dry run reports both Compose overrides and missing approval", async (t) => {
  const root = tmpRoot("rt-compose-overrides-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateDir = path.join(root, "state");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;

  const repo = makeRepo(root, "fixture", { stateDir, recipe: "unapproved" });
  const plan = writePlan(root, "fixture", { steps: 1 });
  const { tools } = await import("../server/review-tracker.mjs");
  const dry = await tools.preflight_impl_run.run({
    plan_path: plan,
    repo,
    path_env: process.env.PATH,
    qa_mcp_servers: { playwright: null },
    runtime: { recipe: { services: {} }, compose_file: "compose.yaml" },
  });

  assert.equal(dry.ready, false);
  const problems = dry.problems.join("\n");
  assert.match(problems, /runtime\.recipe is not accepted/);
  assert.match(problems, /runtime\.compose_file is not accepted/);
  assert.match(problems, /no approval record/);
});
