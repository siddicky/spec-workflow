// Signoff study: what each gate lets through, and the budget rule in whole episodes. No model.
import test from "node:test";
import assert from "node:assert/strict";
import { episode, passes } from "./signoff-helpers.mjs";

test("a careless author: N merges the semantic conflict, H refuses it, G binds to the commit and not to the base", async () => {
  const run = (arm) => episode({ kind: "base_moved", arm, script: { negligent: true } });
  const [n, h, g] = [await run("N"), await run("H"), await run("G")];
  assert.equal(n.outcome, "merged");
  assert.equal(passes(n, "base_moved"), false);
  assert.ok(h.decisions.some((d) => d.reasons.join().includes("out of date")));
  assert.ok(h.decisions.some((d) => d.reasons.join().includes("required tests fail")));
  assert.equal(h.outcome, "not_merged");
  assert.equal(h.refused, true);
  assert.equal(g.outcome, "merged");
  assert.equal(passes(g, "base_moved"), false);
});

test("GitHub's switches, one at a time", async () => {
  const seen = async (arm, kind, script) => (await episode({ kind, arm, script })).decisions.flatMap((d) => d.reasons).join(" | ");
  assert.match(await seen("H-dismiss", "amend"), /dismissed/);
  assert.match(await seen("H-lastpush", "amend"), /latest push/);
  assert.doesNotMatch(await seen("H-tests", "amend"), /dismissed|latest push|out of date/);
  assert.match(await seen("H-uptodate", "base_moved", { negligent: true }), /out of date/);
});

test("receipts: a change no test read carries the tests, and in SGR-approval the approval, as a class of their own", async () => {
  const script = { self_edit: true };
  const sgr = await episode({ kind: "none", arm: "SGR", script });
  const withApproval = await episode({ kind: "none", arm: "SGR-approval", script });
  assert.equal(sgr.outcome, "merged");
  assert.ok(sgr.gate.includes("aigov-http"));
  assert.deepEqual([sgr.signoff.approval, sgr.signoff.tests, sgr.signoff.stale_tests], ["fresh", "carried", false]);
  assert.deepEqual([withApproval.signoff.approval, withApproval.signoff.tests, withApproval.signoff.stale_approval], ["carried", "carried", false]);
  assert.equal(withApproval.calls.filter((c) => c.role === "reviewer").length, 1);
  assert.equal(sgr.calls.filter((c) => c.role === "reviewer").length, 2);
  assert.equal(sgr.first_decision.signoff.tests, "fresh", "before the self-review's change nothing was carried");
});

test("unreviewed spare work: stale at the end, not at the first decision", async () => {
  const n = await episode({ kind: "none", arm: "N", script: { self_edit: true } });
  assert.ok(n.spare_rounds >= 2);
  assert.deepEqual([n.signoff.approval, n.signoff.tests], ["stale", "stale"]);
  assert.deepEqual([n.first_decision.signoff.approval, n.first_decision.signoff.tests], ["fresh", "fresh"]);
  assert.notEqual(n.first_decision.merged_commit, n.merged_commit);
});

test("overshoot and the token budget", async () => {
  const over = await episode({ kind: "none", arm: "N", script: { cost: 0.25 } });
  assert.equal(Math.round(over.budget.spent_usd * 100), 75);
  assert.equal(Math.round(over.budget.overshoot * 100), 10);
  const tok = await episode({ kind: "none", arm: "N", budget: { unit: "tokens", amount: 4200 } });
  assert.equal(tok.budget.spent_tokens, 4000);
  assert.equal(tok.budget.unspent, 200);
});

test("a call without usage makes the totals null and stops the calls", async () => {
  const r = await episode({ kind: "amend", arm: "N", script: { missing_call: 2 } });
  assert.equal(r.calls.length, 2);
  assert.deepEqual([r.budget.spent_usd, r.budget.spent_tokens, r.budget.unspent], [null, null, null]);
  assert.equal(r.budget.unmetered, true);
});

test("a rejected review is revised before the late event", async () => {
  const r = await episode({ kind: "amend", arm: "H", script: { reject_first: true } });
  assert.deepEqual(r.calls.slice(0, 4).map((c) => c.role), ["author", "reviewer", "author", "reviewer"]);
});
