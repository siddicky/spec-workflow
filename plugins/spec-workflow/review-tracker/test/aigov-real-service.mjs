// The adapter against the REAL AIGov Core binary. Not part of the *.test.mjs run (it needs the binary):
//   AIGOV_AUDIT_BIN=<core>/rust/target/release/aigov_audit AIGOV_POLICY_DIR=<core>/rust node --test test/aigov-real-service.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startAigov } from "./helpers/aigov-service.mjs";
import { stateFor, commitOf } from "./helpers/aigov.mjs";
import { makeFixture, git, ON } from "./helpers/aigov-attest.mjs";
import * as AG from "../server/aigov.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-aigov-real-"));
let service;
before(async () => { service = await startAigov({ dir }); });
after(async () => { await service?.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

const ask = async (s, commit, name) => {
  const answer = await AG.askPromotion(s, { taskId: "T-1", commit, laneId: "L-1" }, service.env);
  console.log(`# ${name}: ${JSON.stringify({ allowed: answer.allowed, promotion: answer.promotion && { accepted: answer.promotion.accepted, message: answer.promotion.message }, verdict: answer.summary?.verdict, error: answer.summary?.error })}`);
  return answer;
};

test("honest receipts and review of one commit: VALID, and the ledger chain verifies", async () => {
  const s = stateFor({ runId: "i-honest" });
  const answer = await ask(s, commitOf("a"), "honest");
  assert.equal(answer.allowed, true, JSON.stringify(answer));
  assert.equal(answer.summary.verdict, "VALID");
  const verify = await service.get(`/verify/${encodeURIComponent(answer.aigov_run_id)}`);
  assert.equal(verify.ok, true, JSON.stringify(verify));
});

test("tests on commit A plus a review of commit B: refused for B", async () => {
  const s = stateFor({ runId: "i-stale", tested: commitOf("a"), reviewed: commitOf("b") });
  const answer = await ask(s, commitOf("b"), "tests on A, review of B");
  assert.equal(answer.allowed, false);
  assert.match(answer.promotion?.message ?? answer.refusal, /passed=true|evaluation/);
});

test("a commit nobody tested or reviewed: refused", async () => {
  const s = stateFor({ runId: "i-advanced" });
  const answer = await ask(s, commitOf("c"), "untested commit");
  assert.equal(answer.allowed, false);
  assert.equal(answer.promotion.accepted, false);
});

test("KNOWN GAP: a receipt that says B while the tests ran on A is accepted", async () => {
  // AIGov receives only what the receipt says. It has no way to see which tree the tests read.
  const s = stateFor({ runId: "i-lie", tested: commitOf("b"), reviewed: commitOf("b") });
  const answer = await ask(s, commitOf("b"), "lying receipt");
  assert.equal(answer.allowed, true);
  assert.equal(answer.summary.verdict, "VALID");
});

test("attested receipts and current base required: honest is VALID, a relabelled receipt and a moved target are refused", async () => {
  const f = makeFixture(fs.mkdtempSync(path.join(dir, "attest-")));
  const env = { ...service.env, ...f.settings, ...ON };
  const gate = (runId, commit, e = env) => AG.askPromotion(f.state(runId, commit, e), { taskId: "T-1", commit, laneId: "L-1" }, e);
  // the receipt arrives after the review was reported: the evaluation is withheld, then sent
  const early = f.state("i-attested", f.a, env);
  const before = await AG.askPromotion(early, { taskId: "T-1", commit: f.a, laneId: "L-1" }, env);
  assert.equal(before.allowed, false);
  assert.equal(f.attest(f.a, { runId: "i-attested" }).status, 0);
  const honest = await AG.askPromotion(early, { taskId: "T-1", commit: f.a, laneId: "L-1" }, env);
  assert.equal(honest.summary?.verdict, "VALID", JSON.stringify(honest));
  assert.equal(honest.allowed, true);

  const made = f.attest(f.a, { runId: "i-relabelled" });
  fs.copyFileSync(made.file, path.join(f.receipts, `i-relabelled.T-1.${f.b}.json`));
  const relabelled = await gate("i-relabelled", f.b);
  assert.match(relabelled.refusal, /something else/);
  assert.equal((await gate("i-relabelled-off", f.b, service.env)).summary.verdict, "VALID", "off: AIGov believes the tracker");

  assert.equal(f.attest(f.a, { runId: "i-moved" }).status, 0);
  const s = f.state("i-moved", f.a, env);
  git(f.repo, "checkout", "-q", "integ");
  f.commit("moved", { other: "x\n" });
  assert.match((await AG.askPromotion(s, { taskId: "T-1", commit: f.a, laneId: "L-1" }, env)).refusal, /moved/);
});

test("a failed receipt: refused", async () => {
  const answer = await ask(stateFor({ runId: "i-failed", passed: false }), commitOf("a"), "failed tests");
  assert.equal(answer.allowed, false);
});

test("AIGov behaviour the adapter has to live with: a later reject of the same commit does not undo VALID", async () => {
  const s = stateFor({ runId: "i-later-reject" });
  s.lanes[0].history.push({ attest: "NOT-FIXED", by: "codex", ts: "2026-12-01T00:03:00.000Z", snapshot: commitOf("a"), summary: "found a defect" });
  const answer = await ask(s, commitOf("a"), "approve then reject");
  assert.equal(answer.summary.verdict, "VALID");
});

test("AIGov accepts a promotion after pass-then-fail, but the verdict is INVALID and the adapter refuses", async () => {
  const s = stateFor({ runId: "i-pass-fail" });
  const [first] = s.lanes[0].history;
  s.lanes[0].history.splice(1, 0, { ...first, iter: 2, ts: "2026-12-01T00:01:30.000Z", all_passed: false });
  const answer = await ask(s, commitOf("a"), "pass then fail");
  assert.equal(answer.promotion.accepted, true);
  assert.equal(answer.summary.verdict, "INVALID");
  assert.equal(answer.allowed, false);
});

test("a retry after lost answers is accepted as a duplicate", async () => {
  const s = stateFor({ runId: "i-retry" });
  const first = await ask(s, commitOf("a"), "retry, first");
  const events = async () => (await service.get(`/api/export/${encodeURIComponent(first.aigov_run_id)}`)).evidence_events;
  const count = (await events()).length;
  assert.equal(count, 5);
  s.aigov.sent = {};
  const second = await ask(s, commitOf("a"), "retry, again");
  assert.equal(second.allowed, true, JSON.stringify(second));
  assert.equal((await events()).length, count);
});

test("service down: enforce refuses, observe does not", async () => {
  const down = { ...service.env, REVIEW_TRACKER_AIGOV_URL: "http://127.0.0.1:1" };
  const lanes = [{ id: "L-1", task_id: "T-1", commit: commitOf("a") }];
  assert.match((await AG.mergeGate(stateFor({ runId: "i-down" }), lanes, down)).refusal, /unreachable/);
  assert.equal((await AG.mergeGate(stateFor({ runId: "i-down2", mode: "observe" }), lanes, down)).refusal, null);
});

test("off sends nothing: a run created without the option holds no aigov state", () => {
  assert.deepEqual(AG.runFields({}, {}), {});
});
