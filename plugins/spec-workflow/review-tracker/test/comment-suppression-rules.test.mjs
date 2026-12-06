// Comment and checker-suppression discipline in the build loop: the executor prompt carries the authorship rule, the lane
// attester and the wave gate judge a suppression only when it buys a passing check, and neither raises a FLAG line, so a
// legitimate suppression (a negative type test) in an attested-FIXED lane stays FIXED. No model call is made.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, runtimeFor, drivers, write } from "./helpers/realign.mjs";

const root = tmpRoot("rt-comment-rules-");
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
const { reviewSkeleton, COMMENT_RULES, SUPPRESSION_DEFECT } = await import("../server/prompts.mjs");
const driver = drivers(tools);
const call = driver.call;

const CLAIMS = ["AC-1", "T-2"];
const EXEC = "mkdir -p src tests && echo one > src/f1.txt && printf '// @ts-expect-error a number is not a string\\nconst s: string = 1;\\n' > tests/types.test.ts";

async function build() {
  const dir = path.join(root, "b");
  fs.mkdirSync(dir);
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  write(planFile, planText({ steps: 2 }).replace(/^\| AC-2 \| 2 \|.*\n/m, ""));
  return createNewRulesBuild(tools, dir, { repo, plan: planFile, plan_opts: { steps: 1 }, runtime: runtimeFor(CLAIMS) });
}

test("executor, attester and gate carry the comment and suppression rules; a suppression is never a FLAG", async () => {
  const run = await build();
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  let it;
  try { it = await driver.iterate(run, "T-1", EXEC); } finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; }
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));

  const executorPrompt = fs.readFileSync(path.join(it.lane.out_dir, "prompt.md"), "utf8");
  for (const line of COMMENT_RULES) assert.ok(executorPrompt.includes(line), `executor prompt has: ${line}`);
  assert.match(executorPrompt, /## Comments and suppressions[\s\S]*Write no comment that narrates the code/);
  assert.match(executorPrompt, /Add no checker suppression to make a check pass\. One is fine when it is the assertion itself \(a negative type test\)/);

  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: it.lane.lane_id });
  const attestPrompt = fs.readFileSync(at.prompt_file, "utf8");
  assert.ok(attestPrompt.includes(SUPPRESSION_DEFECT), "attest prompt judges a suppression that buys a passing check");
  assert.match(attestPrompt, /A suppression that is itself the assertion \(a negative type test\), or that silences a faulty or style-only rule, is not a defect\./);
  assert.match(attestPrompt, /A comment is not a defect by itself and needs no answer here\./);
  assert.doesNotMatch(attestPrompt, /## Test-integrity flags/, "a suppression or comment raises no FLAG line");

  write(at.output_file, "ATTEST T-1: FIXED — the @ts-expect-error is the negative type test the step asks for\n");
  const rec = await call("record_lane_attest", { run_id: run.run_id, lane_id: it.lane.lane_id });
  assert.equal(rec.stance ?? rec.attest ?? rec.verdict, "FIXED", JSON.stringify(rec));

  for (const role of ["verify", "discover"]) {
    const gate = reviewSkeleton({ stage: "gate", role });
    assert.match(gate, /a checker suppression added so that a required check passes without enforcing its requirement/, `gate ${role} lens`);
  }
  assert.match(reviewSkeleton({ stage: "pr", role: "verify" }), /a checker suppression added so that a required check passes/);
});
