import { test, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { reviewSkeleton } from "../server/prompts.mjs";

const T = setupTestEnv("rt-plan-wrong-answers-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");

const ROLES = ["verify", "discover", "attack"];
const LANES = [{ lane: "codex", role: "verify" }, { lane: "claude-blind", role: "discover" }, { lane: "muse", role: "attack" }];

const itemOf = (skeleton) => skeleton.split(/^(?=\d+\. |## )/m).find((part) => /^\d+\. Wrong answers:/.test(part));

let runs = 0;
async function planReviewSkeletons() {
  const name = `review-${++runs}`;
  const run = await tools.create_run.run({ name, lanes: LANES, mode: "combo", base_dir: path.join(T.root, name) });
  return Object.fromEntries(LANES.map(({ lane, role }) => [role, run.lanes[lane].prompt_skeleton]));
}

test("P-2.1 the verify skeleton of a plan review asks three things about every pin, after the check-strength table", async () => {
  const { verify } = await planReviewSkeletons();
  const item = itemOf(verify);
  assert.ok(item, verify);
  assert.match(item, /EVERY pin/);
  assert.match(item, /`Wrong answer: [^`]*`: is it something a plausible implementation would give for the same case/);
  assert.match(item, /would the check reject that answer, by a failing assertion/);
  assert.match(item, /`no twin: [^`]*`: does the reason hold\?/);
  for (const reason of [/an absence/, /a text/, /runs no test/, /no report with test names/, /production code that a twin may not edit/]) assert.match(item, reason);
  assert.ok(verify.indexOf("| AC | check |") < verify.indexOf(item));
  assert.ok(verify.indexOf(item) < verify.indexOf(". Grounding:"));
});

test("P-2.1 the numbered items of the verify skeleton count up without a gap", async () => {
  const { verify } = await planReviewSkeletons();
  const stance = verify.split("## Your stance: verify")[1].split("\n## ")[0];
  assert.deepEqual([...stance.matchAll(/^(\d+)\. /gm)].map(([, n]) => Number(n)), [1, 2, 3, 4, 5, 6]);
});

test("P-2.1 the discover and attack skeletons, and every gate and pull request skeleton, do not have the item", async () => {
  const { discover, attack } = await planReviewSkeletons();
  const others = [discover, attack];
  for (const stage of ["gate", "pr"])
    for (const role of ROLES)
      for (const fixOnly of [false, true]) others.push(reviewSkeleton({ stage, role, lane: "codex", fixOnly, monotonicGate: fixOnly, cheatList: true }));
  assert.equal(others.length, 14);
  for (const skeleton of others) assert.doesNotMatch(skeleton, /Wrong answers?:|no twin:/);
});

test("P-2.2 a wrong answer the check would accept and a no twin reason that does not hold are must-fix findings with coverage: true", async () => {
  const { verify } = await planReviewSkeletons();
  const rule = itemOf(verify).split("\n").find((line) => line.includes("must-fix"));
  assert.match(rule, /wrong answer the check would accept, and a `no twin:` reason that does not hold, are must-fix findings with `coverage: true`/);
});
