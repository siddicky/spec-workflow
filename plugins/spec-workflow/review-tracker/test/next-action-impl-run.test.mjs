// next_action given an implementation run id returns that run's next steps (what impl_status next[] says) instead of
// refusing with "is an implementation run". Review runs keep their own next_action.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, writePlan, claimsOf, execRules, createNewRulesBuild, installFakeDocker } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-next-action-impl-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
installFakeDocker(root, { exec: execRules(claimsOf({ steps: 3 })) });

test("next_action on an implementation run returns impl_status's next steps, not a refusal", async () => {
  const repo = makeRepo(root, "na", { stateDir });
  const plan = writePlan(root, "na");
  const build = await createNewRulesBuild(tools, root, { name: "na", repo, plan });
  const status = await tools.impl_status.run({ run_id: build.run_id });
  const next = await tools.next_action.run({ run_id: build.run_id });
  assert.equal(next.kind, "implement");
  assert.equal(next.run_id, build.run_id);
  assert.equal(next.status, "open");
  assert.deepEqual(next.next, status.next);
  assert.deepEqual(next.next_actions, status.next_actions);
  assert.deepEqual(next.completion_blockers, status.completion_blockers);
  assert.ok(next.next.length > 0, "an open build always has a next step");
  assert.match(next.note, /impl_status/);
});

test("next_action on an unknown run id still refuses", async () => {
  await assert.rejects(Promise.resolve().then(() => tools.next_action.run({ run_id: "r-nope" })), /unknown run_id/);
});
