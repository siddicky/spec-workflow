import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeRepo, tmpRoot, writePlan } from "./helpers/realign.mjs";

test("dry run lists uncovered claims alongside missing runtime", async (t) => {
  const root = tmpRoot("rt-missing-runtime-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateDir = path.join(root, "state");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;

  const repo = makeRepo(root, "fixture", { stateDir });
  const plan = writePlan(root, "fixture", { steps: 2 });
  const { tools } = await import("../server/review-tracker.mjs");
  const dry = await tools.preflight_impl_run.run({
    plan_path: plan,
    repo,
    path_env: process.env.PATH,
    qa_mcp_servers: { playwright: null },
  });

  assert.equal(dry.ready, false);
  const problems = dry.problems.join("\n");
  assert.match(problems, /`runtime` is missing/);
  assert.match(problems, /\bAC-1\b/);
  assert.match(problems, /\bAC-2\b/);
});
