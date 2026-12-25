import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { claimsOf, createNewRulesBuild, drivers, execRules, makeRepo, refused, write } from "./helpers/realign.mjs";
import { PIN, lineCount, reviewPlan, setupPlanReviews, sha256 } from "./helpers/plan-review.mjs";

const R = await setupPlanReviews("rt-plan-adoption-");
after(R.cleanup);

const PLAN = reviewPlan();
const GATED = sha256(PLAN);
const N = lineCount(PLAN);
const EDITED = reviewPlan({ body: "GET / answers with the whole body." });
const CITES = "plan:3 names no body";
const UNKNOWN_RECEIPT = `E-${"0".repeat(32)}`;
const MARKED_HINT = ` This finding is marked coverage: evidence that cites the plan as it stands now, plan:<line> (1 to ${N}), or a runtime_obligation pin also adopts it.`;
const UNMARKED_HINT = " A runtime_obligation pin also adopts it; a plan line does not, because the finding is not marked coverage.";

const addMarked = (run_id, params = {}) => R.addFinding(run_id, { coverage: true, ...params });
const adjudicate = (run_id, finding_id, disposition, params = {}) => R.call("adjudicate", { run_id, finding_id, disposition, ...params });
const adopt = (run_id, id, params = { evidence: CITES }) => adjudicate(run_id, id, "ADOPTED", params);
const landFix = (run_id, id, params = {}) =>
  adopt(run_id, id, { force: true, note: "the plan names the body now", cycle_fixed: 1, ...params });
const findingOf = async (run_id, id) => (await R.call("get_run", { run_id })).findings.find((f) => f.id === id);
const gateOf = (run_id) => R.call("gate_status", { run_id });
const runtimeClaim = (gate, id) => gate.runtime_claims.find((item) => item.claim === id);
const reportAgain = async (run_id, id, params = {}) =>
  R.addFinding(run_id, { duplicate_of: id, lane: "claude", evidence: await R.claimCheck(run_id, id), ...params });
const mergeInto = async (run_id, survivor, duplicate) =>
  R.call("link_duplicate", { run_id, finding_id: duplicate, duplicate_of: survivor, evidence: await R.claimCheck(run_id, duplicate) });

async function assertAdoption(run_id, id, { plan_adoption, runtime_disposition = null, runtime_obligation = null }) {
  const f = await findingOf(run_id, id);
  assert.deepEqual([f.disposition, f.plan_adoption, f.runtime_disposition, f.runtime_obligation ?? null],
    ["ADOPTED", plan_adoption, runtime_disposition, runtime_obligation]);
}

async function refusedAdoption(run_id, id, params) {
  const message = await refused(adopt(run_id, id, params));
  for (const part of ["needs verified OrbStack evidence", "run_claim_check"]) assert.ok(message.includes(part), message);
  assert.equal((await findingOf(run_id, id)).disposition, null);
  return message;
}

test("P-2.1 a plan line adopts a marked MAJOR with no deployment, and its fix lands with no new evidence", async () => {
  const { run_id, plan } = await R.startReview("p21", { reachability_rules: true });
  const id = await addMarked(run_id);
  await adopt(run_id, id);
  await assertAdoption(run_id, id, { plan_adoption: true });
  assert.equal((await findingOf(run_id, id)).adoption_evidence, CITES);

  await landFix(run_id, id);
  await assertAdoption(run_id, id, { plan_adoption: true });
  write(plan, EDITED);
  await landFix(run_id, id);
  await assertAdoption(run_id, id, { plan_adoption: true });
  const { cycle_fixed, adoption_evidence } = await findingOf(run_id, id);
  assert.deepEqual([cycle_fixed, adoption_evidence], [1, CITES]);
  assert.equal(R.docker.calls().filter((c) => c.sub === "up").length, 0);
});

test("P-2.1 a plan line beside an unusable receipt adopts a marked finding, and a valid receipt is used first", async () => {
  const { run_id } = await R.startReview("p21-receipts");
  const [unusable, valid] = [await addMarked(run_id), await addMarked(run_id)];
  await adopt(run_id, unusable, { evidence: `${CITES} (${UNKNOWN_RECEIPT})` });
  await assertAdoption(run_id, unusable, { plan_adoption: true });
  const receipt = await R.claimCheck(run_id, valid);
  await adopt(run_id, valid, { evidence: `${CITES} (${receipt})` });
  await assertAdoption(run_id, valid, { plan_adoption: undefined, runtime_disposition: receipt });
});

test("P-2.1 landing a fix after a marked re-report needs a plan line again", async () => {
  const { run_id } = await R.startReview("p21-again-marked");
  const id = await addMarked(run_id);
  await adopt(run_id, id);
  await reportAgain(run_id, id, { coverage: true });
  assert.ok((await refused(landFix(run_id, id))).endsWith(MARKED_HINT));
  assert.equal((await findingOf(run_id, id)).cycle_fixed, null);
  await landFix(run_id, id, { evidence: CITES });
  await assertAdoption(run_id, id, { plan_adoption: true });
});

test("P-2.1 landing a fix after an unmarked re-report needs a receipt or a pin", async () => {
  const { run_id } = await R.startReview("p21-again-unmarked");
  const id = await addMarked(run_id);
  await adopt(run_id, id);
  await reportAgain(run_id, id);
  for (const params of [{}, { evidence: CITES }]) assert.ok((await refused(landFix(run_id, id, params))).endsWith(UNMARKED_HINT));
  assert.equal((await findingOf(run_id, id)).cycle_fixed, null);
  const receipt = await R.claimCheck(run_id, id);
  await landFix(run_id, id, { evidence: receipt });
  await assertAdoption(run_id, id, { plan_adoption: undefined, runtime_disposition: receipt });
});

test("P-2.1 landing a fix needs a receipt or a pin once an unmarked finding from before the adoption is merged in", async () => {
  const { run_id } = await R.startReview("p21-merged-later");
  const [id, behaviour] = [await addMarked(run_id), await R.addFinding(run_id)];
  await adopt(run_id, id);
  await mergeInto(run_id, id, behaviour);
  for (const params of [{}, { evidence: CITES }]) assert.ok((await refused(landFix(run_id, id, params))).endsWith(UNMARKED_HINT));
  await landFix(run_id, id, { runtime_obligation: PIN });
  await assertAdoption(run_id, id, { plan_adoption: undefined, runtime_obligation: PIN });
});

test("P-2.2 a marked finding is refused without a line of the plan, a receipt or a pin", async () => {
  const { run_id } = await R.startReview("p22");
  const id = await addMarked(run_id);
  for (const params of [{ evidence: "the body is missing" }, { evidence: "plan:0" }, { evidence: `plan:${N + 1}` }, {}]) {
    const message = await refusedAdoption(run_id, id, params);
    assert.ok(message.endsWith(MARKED_HINT), message);
  }
});

test("P-2.2 a plan line adopts nothing while the plan file holds an unrecorded edit", async () => {
  const { run_id, plan } = await R.startReview("p22-edited");
  const id = await addMarked(run_id);
  write(plan, EDITED);
  const message = await refusedAdoption(run_id, id);
  assert.ok(!message.includes("plan:<line>"), message);
});

async function adoptedReview(name, severity) {
  const review = await R.startReview(name);
  await R.returnReviews(review.run_id, GATED);
  const id = await addMarked(review.run_id, { severity });
  await adopt(review.run_id, id);
  return { ...review, id };
}

async function assertHeld(run_id, id, status) {
  const gate = await gateOf(run_id);
  assert.equal(gate.gate, "HELD");
  assert.ok(gate.unresolved_must_fix.some((entry) => entry.startsWith(`${id}(`)), JSON.stringify(gate.unresolved_must_fix));
  assert.equal(runtimeClaim(gate, id).status, status);
}

async function assertReleased(run_id, id, status) {
  const gate = await gateOf(run_id);
  assert.equal(runtimeClaim(gate, id).status, status);
  assert.equal(gate.gate, "OPEN", JSON.stringify(gate.reasons));
}

for (const severity of ["CRITICAL", "MAJOR"]) {
  test(`P-2.3 a ${severity} adopted on a plan line holds the gate until another lane judges its fix FIXED`, async () => {
    const { run_id, id } = await adoptedReview(`p23-${severity.toLowerCase()}`, severity);
    await assertHeld(run_id, id, "pending");
    const proposal = await R.call("assign_task", { run_id, lane: "codex", kind: "propose", finding_ids: [id], prompt_file: R.writePrompt() });
    write(proposal.output_file, "name the body on line 3\n");
    await R.call("record_result", { run_id, lane: "codex", kind: "propose", exit_code: 0 });
    await landFix(run_id, id);
    await assertHeld(run_id, id, "pending");
    await R.attest(run_id, id, "PARTIAL", "plan:3 names half of it", { snapshot: GATED, lane: "claude" });
    await assertHeld(run_id, id, "blocked");
    assert.match(await refused(R.attest(run_id, id, "FIXED", "plan:3 names the body", { snapshot: GATED })), /lane codex authored the proposed fix/);
    await assertHeld(run_id, id, "blocked");
    await R.attest(run_id, id, "FIXED", "plan:3 names the body", { snapshot: GATED, lane: "claude", force: true });
    await assertReleased(run_id, id, "plan_citation");
  });
}

test("P-2.3 the operator's acceptance releases a MAJOR adopted on a plan line", async () => {
  const { run_id, id } = await adoptedReview("p23-accepted", "MAJOR");
  await landFix(run_id, id);
  await assertHeld(run_id, id, "pending");
  await R.call("accept_fix", { run_id, finding_id: id, operator_decision: "the plan reads well now" });
  await assertReleased(run_id, id, "user_decision");
});

for (const severity of ["MINOR", "NOTE"]) {
  test(`P-2.3 a ${severity} adopted on a plan line never holds the gate`, async () => {
    const { run_id, plan, id } = await adoptedReview(`p23-${severity.toLowerCase()}`, severity);
    await assertReleased(run_id, id, "plan_citation");
    await landFix(run_id, id);
    await assertReleased(run_id, id, "plan_citation");
    for (const stance of ["PARTIAL", "NOT-FIXED", "FIXED"]) {
      await R.attest(run_id, id, stance, "plan:3 is what it says", { snapshot: GATED, force: true });
      await assertReleased(run_id, id, "plan_citation");
    }
    write(plan, EDITED);
    await assertReleased(run_id, id, "plan_citation");
  });
}

test("P-2.3 a MINOR adopted on a plan line holds the gate once a report raises it to MAJOR", async () => {
  const { run_id, id } = await adoptedReview("p23-raised", "MINOR");
  await reportAgain(run_id, id, { coverage: true });
  await assertHeld(run_id, id, "pending");
});

test("P-2.4 an unmarked finding is adopted on a verified receipt or a pin, not on a plan line", async () => {
  const { run_id } = await R.startReview("p24");
  const [byReceipt, byPin] = [await R.addFinding(run_id), await R.addFinding(run_id, { coverage: false })];
  for (const id of [byReceipt, byPin]) assert.ok((await refusedAdoption(run_id, id)).endsWith(UNMARKED_HINT));
  const receipt = await R.claimCheck(run_id, byReceipt);
  await adopt(run_id, byReceipt, { evidence: receipt });
  await assertAdoption(run_id, byReceipt, { plan_adoption: undefined, runtime_disposition: receipt });
  await adopt(run_id, byPin, { runtime_obligation: PIN });
  await assertAdoption(run_id, byPin, { plan_adoption: undefined, runtime_obligation: PIN });
});

for (const [name, lanes, arrange] of [
  ["an unmarked finding of another lane merged into it", "other", async (run_id, id) =>
    mergeInto(run_id, id, await R.addFinding(run_id, { lane: "claude" }))],
  ["an unmarked finding of its own lane merged into it", "own", async (run_id, id) =>
    mergeInto(run_id, id, await R.addFinding(run_id, { lane: "codex" }))],
  ["an unmarked independent report", "report", (run_id, id) => reportAgain(run_id, id)],
  ["a marked finding with an unmarked independent report merged into it", "nested", async (run_id, id) => {
    const merged = await addMarked(run_id, { lane: "codex" });
    await reportAgain(run_id, merged);
    await mergeInto(run_id, id, merged);
  }],
]) {
  test(`P-2.4 a plan line does not adopt a marked finding with ${name}`, async () => {
    const { run_id } = await R.startReview(`p24-${lanes}`);
    const id = await addMarked(run_id, { lane: "codex" });
    await arrange(run_id, id);
    assert.ok((await refusedAdoption(run_id, id)).endsWith(UNMARKED_HINT));
  });
}

test("P-2.4 a plan line does not adopt an unmarked finding that a marked one was merged into", async () => {
  const { run_id } = await R.startReview("p24-unmarked-root");
  const id = await R.addFinding(run_id, { lane: "codex" });
  await mergeInto(run_id, id, await addMarked(run_id, { lane: "claude" }));
  assert.ok((await refusedAdoption(run_id, id)).endsWith(UNMARKED_HINT));
});

test("P-2.4 a plan line adopts a marked finding whose merged and repeated reports are all marked", async () => {
  const { run_id } = await R.startReview("p24-all-marked");
  const merged = await addMarked(run_id, { lane: "codex" });
  await mergeInto(run_id, merged, await addMarked(run_id, { lane: "claude" }));
  const reReported = await addMarked(run_id, { lane: "codex" });
  await reportAgain(run_id, reReported, { coverage: true });
  for (const id of [merged, reReported]) {
    await adopt(run_id, id);
    await assertAdoption(run_id, id, { plan_adoption: true });
  }
});

const LANE_FINDING = {
  local_id: "D1",
  severity: "MAJOR",
  realism: "EXPECTED",
  scope_kind: "requirement",
  scope_ref: "AC-1",
  description: "GET / serves no body",
  trigger: "GET /",
  consequence: "the response has no body",
  evidence: "src/server.js:1 exports a null body",
};

const laneReview = (finding) => ({ schema_version: 1, reviewed_revision: GATED, findings: [finding] });

async function returnLaneReport(run_id, params, { declared = 1 } = {}) {
  const lane = "claude";
  const reported = { ...LANE_FINDING, ...params };
  const { output_file } = await R.call("assign_task", { run_id, lane, prompt_file: R.writePrompt() });
  const verdict = reported.severity === "MAJOR" ? `FIX-FIRST (${declared} must-fix)` : "SHIP";
  write(output_file, `SPEC_FLOW_REVIEW ${JSON.stringify(laneReview(reported))}\nVERDICT: ${verdict}\n`);
  await R.call("record_result", { run_id, lane, exit_code: 0 });
}

async function resolveLaneReport(run_id, finding_id, disposition, params = {}) {
  const { pending } = await R.call("reconcile_review", {
    run_id,
    lane: "claude",
    resolutions: [{ local_id: LANE_FINDING.local_id, disposition, finding_id, evidence: "the same missing body" }],
    ...params,
  });
  assert.deepEqual(pending, []);
}

async function mapLaneReport(run_id, finding_id, disposition, params) {
  await returnLaneReport(run_id, params);
  await resolveLaneReport(run_id, finding_id, disposition);
}

for (const [disposition, reporter] of [["new", "claude"], ["duplicate", "codex"]]) {
  for (const [name, slug, report] of [
    ["MAJOR with coverage false", "false", { coverage: false }],
    ["MAJOR without the mark", "absent", {}],
    ["MINOR without the mark", "minor", { severity: "MINOR" }],
  ]) {
    test(`P-2.4 a plan line does not adopt a marked finding once a lane's ${name} is mapped onto it as ${disposition}`, async () => {
      const { run_id } = await R.startReview(`p24-adopt-${disposition}-${slug}`);
      const id = await addMarked(run_id, { lane: reporter });
      await mapLaneReport(run_id, id, disposition, report);
      assert.ok((await refusedAdoption(run_id, id)).endsWith(UNMARKED_HINT));
      assert.equal((await findingOf(run_id, id)).cycle_fixed, null);
    });

    test(`P-2.4 landing a fix needs a receipt once a lane's ${name} is mapped onto the adopted finding as ${disposition}`, async () => {
      const { run_id } = await R.startReview(`p24-land-${disposition}-${slug}`);
      const id = await addMarked(run_id, { lane: reporter });
      await adopt(run_id, id);
      await mapLaneReport(run_id, id, disposition, report);
      for (const params of [{}, { evidence: CITES }]) {
        const message = await refused(landFix(run_id, id, params));
        assert.ok(message.includes("needs verified OrbStack evidence") && message.endsWith(UNMARKED_HINT), message);
      }
      await assertAdoption(run_id, id, { plan_adoption: true });
      assert.equal((await findingOf(run_id, id)).cycle_fixed, null);
      const receipt = await R.claimCheck(run_id, id);
      await landFix(run_id, id, { evidence: receipt });
      await assertAdoption(run_id, id, { plan_adoption: undefined, runtime_disposition: receipt });
    });
  }

  test(`P-2.4 a plan line adopts a marked finding, and its fix lands, when the lane report mapped onto it as ${disposition} is marked`, async () => {
    const { run_id } = await R.startReview(`p24-marked-${disposition}`);
    const id = await addMarked(run_id, { lane: reporter });
    await mapLaneReport(run_id, id, disposition, { coverage: true });
    await adopt(run_id, id);
    await assertAdoption(run_id, id, { plan_adoption: true });
    await landFix(run_id, id);
    await assertAdoption(run_id, id, { plan_adoption: true });
    assert.equal((await findingOf(run_id, id)).cycle_fixed, 1);
  });
}

async function carry(source, name) {
  await R.call("close_run", { run_id: source.run_id, reason: "the review continues in a new run" });
  return R.startReview(name, { repo: source.repo, plan: source.plan, carry_from: source.run_id });
}

async function assertPlanLineAdoptsNothing(run_id, id) {
  assert.ok((await refusedAdoption(run_id, id)).endsWith(UNMARKED_HINT));
}

async function assertPlanLineLandsNothing(run_id, id) {
  for (const params of [{}, { evidence: CITES }]) {
    const message = await refused(landFix(run_id, id, params));
    assert.ok(message.includes("needs verified OrbStack evidence") && message.endsWith(UNMARKED_HINT), message);
  }
  assert.equal((await findingOf(run_id, id)).cycle_fixed, null);
}

for (const [disposition, reporter] of [["new", "claude"], ["duplicate", "codex"]]) {
  test(`P-2.4 a plan line does not adopt a carried finding that an unmarked lane report was mapped onto as ${disposition}`, async () => {
    const source = await R.startReview(`p24-carry-adopt-${disposition}`);
    const id = await addMarked(source.run_id, { lane: reporter });
    await mapLaneReport(source.run_id, id, disposition, {});
    const { run_id } = await carry(source, `p24-carry-adopt-${disposition}-2`);
    await assertPlanLineAdoptsNothing(run_id, id);
    const receipt = await R.claimCheck(run_id, id);
    await adopt(run_id, id, { evidence: receipt });
    await assertAdoption(run_id, id, { plan_adoption: undefined, runtime_disposition: receipt });
  });

  test(`P-2.4 landing a fix needs a receipt on a carried finding that an unmarked lane report was mapped onto as ${disposition}`, async () => {
    const source = await R.startReview(`p24-carry-land-${disposition}`);
    const id = await addMarked(source.run_id, { lane: reporter });
    await adopt(source.run_id, id);
    await mapLaneReport(source.run_id, id, disposition, {});
    const { run_id } = await carry(source, `p24-carry-land-${disposition}-2`);
    await assertPlanLineLandsNothing(run_id, id);
    const receipt = await R.claimCheck(run_id, id);
    await landFix(run_id, id, { evidence: receipt });
    await assertAdoption(run_id, id, { plan_adoption: undefined, runtime_disposition: receipt });
  });

  test(`P-2.4 a plan line adopts a carried finding, and its fix lands, when the lane report mapped onto it as ${disposition} is marked`, async () => {
    const source = await R.startReview(`p24-carry-marked-${disposition}`);
    const [open, adopted] = [await addMarked(source.run_id, { lane: reporter }), await addMarked(source.run_id, { lane: reporter })];
    await mapLaneReport(source.run_id, open, disposition, { coverage: true });
    await adopt(source.run_id, adopted);
    const second = await carry(source, `p24-carry-marked-${disposition}-2`);
    const { run_id } = await carry(second, `p24-carry-marked-${disposition}-3`);
    await adopt(run_id, open);
    for (const id of [open, adopted]) {
      await landFix(run_id, id);
      await assertAdoption(run_id, id, { plan_adoption: true });
      assert.equal((await findingOf(run_id, id)).cycle_fixed, 1);
    }
  });
}

test("P-2.4 an unmarked lane report still counts after the finding was carried twice", async () => {
  const source = await R.startReview("p24-carry-twice");
  const [open, adopted] = [await addMarked(source.run_id, { lane: "codex" }), await addMarked(source.run_id, { lane: "codex" })];
  await adopt(source.run_id, adopted);
  await mapLaneReport(source.run_id, open, "duplicate", {});
  const second = await carry(source, "p24-carry-twice-2");
  await mapLaneReport(second.run_id, adopted, "duplicate", {});
  const { run_id } = await carry(second, "p24-carry-twice-3");
  await assertPlanLineAdoptsNothing(run_id, open);
  await assertPlanLineLandsNothing(run_id, adopted);
});

for (const [name, slug, mergedFirst] of [["before", "source", true], ["after", "target", false]]) {
  test(`P-2.4 an unmarked lane report on a finding merged into a marked one ${name} the carry still counts`, async () => {
    const source = await R.startReview(`p24-carry-merged-${slug}`);
    const [id, merged] = [await addMarked(source.run_id, { lane: "codex" }), await addMarked(source.run_id, { lane: "codex" })];
    await mapLaneReport(source.run_id, merged, "duplicate", {});
    if (mergedFirst) await mergeInto(source.run_id, id, merged);
    const { run_id } = await carry(source, `p24-carry-merged-${slug}-2`);
    if (!mergedFirst) await mergeInto(run_id, id, merged);
    await assertPlanLineAdoptsNothing(run_id, id);
  });
}

test("P-2.4 a carried finding with lane ratings and no word on their marks counts as unmarked", async () => {
  const source = await R.startReview("p24-carry-unknown");
  const id = await addMarked(source.run_id, { lane: "codex" });
  await mapLaneReport(source.run_id, id, "duplicate", { coverage: true });
  const { run_id } = await carry(source, "p24-carry-unknown-2");
  await R.editState(run_id, (state) => { delete state.findings.find((f) => f.id === id).every_report_marked; });
  await assertPlanLineAdoptsNothing(run_id, id);
});

test("P-2.4 a marked lane report mapped as new does not mark the unmarked finding, here or after a carry", async () => {
  const source = await R.startReview("p24-new-marked");
  const id = await R.addFinding(source.run_id, { lane: "claude" });
  await mapLaneReport(source.run_id, id, "new", { coverage: true });
  await assertPlanLineAdoptsNothing(source.run_id, id);
  const { run_id } = await carry(source, "p24-new-marked-2");
  await assertPlanLineAdoptsNothing(run_id, id);
});

test("P-2.4 a marked lane report mapped as new does not mark a carried unmarked finding", async () => {
  const source = await R.startReview("p24-carry-new-marked");
  const id = await R.addFinding(source.run_id, { lane: "claude" });
  const { run_id } = await carry(source, "p24-carry-new-marked-2");
  await mapLaneReport(run_id, id, "new", { coverage: true });
  await assertPlanLineAdoptsNothing(run_id, id);
});

for (const [name, slug, mappedFirst] of [["after", "mapped", true], ["before", "unmapped", false]]) {
  test(`P-2.4 replacing a review result ${name} its unmarked report is mapped does not mark that report`, async () => {
    const source = await R.startReview(`p24-replaced-${slug}`);
    const id = await addMarked(source.run_id, { lane: "codex" });
    await returnLaneReport(source.run_id, {});
    if (mappedFirst) await resolveLaneReport(source.run_id, id, "duplicate");
    await resolveLaneReport(source.run_id, id, "duplicate", { review_result: laneReview({ ...LANE_FINDING, coverage: true }) });
    await assertPlanLineAdoptsNothing(source.run_id, id);
    const { run_id } = await carry(source, `p24-replaced-${slug}-2`);
    await assertPlanLineAdoptsNothing(run_id, id);
  });
}

test("P-2.4 repairing a malformed review does not mark its unmarked report, and keeps the mark of a marked one", async () => {
  const { run_id } = await R.startReview("p24-repaired");
  const repairedReport = async (returned) => {
    const id = await addMarked(run_id, { lane: "codex" });
    await returnLaneReport(run_id, returned, { declared: 2 });
    await resolveLaneReport(run_id, id, "duplicate", { review_result: laneReview({ ...LANE_FINDING, coverage: true }), count_mismatch_evidence: "the list is complete" });
    return id;
  };
  const marked = await repairedReport({ coverage: true });
  await adopt(run_id, marked);
  await assertAdoption(run_id, marked, { plan_adoption: true });
  await landFix(run_id, marked);
  await R.call("next_cycle", { run_id, snapshot: GATED });
  await assertPlanLineAdoptsNothing(run_id, await repairedReport({}));
});

test("P-2.5 a plan line rejects nothing, and the user's ruling still does", async () => {
  const { run_id } = await R.startReview("p25");
  const id = await addMarked(run_id);
  for (const disposition of ["ADJUDICATED-INVALID", "STALE"]) {
    const message = await refused(adjudicate(run_id, id, disposition, { evidence: "plan:3 names the body" }));
    assert.ok(message.includes("needs contradicted OrbStack evidence") && !message.includes("plan:<line>"), message);
    assert.equal((await findingOf(run_id, id)).disposition, null);
  }
  await adjudicate(run_id, id, "ADJUDICATED-INVALID", { user_decision: "the body is out of scope" });
  assert.equal((await findingOf(run_id, id)).disposition, "ADJUDICATED-INVALID");
});

test("P-2.5 the plan adoption is gone after a receipt, a pin, a rejection or STALE takes its place", async () => {
  const { run_id } = await R.startReview("p25-replaced");
  const again = { force: true, note: "judged again" };
  const adoptedFinding = async () => {
    const id = await addMarked(run_id);
    await adopt(run_id, id);
    return id;
  };

  const byReceipt = await adoptedFinding();
  const receipt = await R.claimCheck(run_id, byReceipt);
  await adopt(run_id, byReceipt, { ...again, evidence: receipt });
  await assertAdoption(run_id, byReceipt, { plan_adoption: undefined, runtime_disposition: receipt });

  const byPin = await adoptedFinding();
  await adopt(run_id, byPin, { ...again, runtime_obligation: PIN });
  await assertAdoption(run_id, byPin, { plan_adoption: undefined, runtime_obligation: PIN });

  const contradicted = async (id) => ({ evidence: await R.claimCheck(run_id, id, { verdict: "contradicted", printed: `${id}: a body` }) });
  for (const [disposition, answer] of [
    ["ADJUDICATED-INVALID", () => ({ user_decision: "the body is out of scope" })],
    ["ADJUDICATED-INVALID", contradicted],
    ["STALE", contradicted],
  ]) {
    const id = await adoptedFinding();
    await adjudicate(run_id, id, disposition, { ...again, ...(await answer(id)) });
    const f = await findingOf(run_id, id);
    assert.deepEqual([f.disposition, "plan_adoption" in f], [disposition, false]);
  }
});

test("P-2.5 rebaseline needs a valid receipt, also with a plan line beside it", async () => {
  const { run_id } = await R.startReview("p25-rebaseline");
  const id = await addMarked(run_id);
  await adopt(run_id, id);
  const rebaseline = (evidence) => adopt(run_id, id, { evidence, force: true, note: "a new baseline", rebaseline: true });
  assert.match(await refused(rebaseline(CITES)), /rebaseline needs evidence citing a verified OrbStack receipt/);
  const message = await refused(rebaseline(`${CITES} (${UNKNOWN_RECEIPT})`));
  assert.ok(message.includes("needs verified OrbStack evidence") && !message.includes("plan:<line>"), message);
  await assertAdoption(run_id, id, { plan_adoption: true });
  const receipt = await R.claimCheck(run_id, id);
  await rebaseline(receipt);
  await assertAdoption(run_id, id, { plan_adoption: undefined, runtime_disposition: receipt });
});

async function assertPlanLineRefusedAsToday(run_id) {
  const message = await refusedAdoption(run_id, await addMarked(run_id));
  assert.ok(!message.includes("plan:<line>"), message);
}

test("P-2.6 a plan line adopts nothing on a pull request review", async () => {
  const { run_id } = await R.startReview("p26-pr", { skeleton_stage: "pr" });
  await assertPlanLineRefusedAsToday(run_id);
});

test("P-2.6 a plan line adopts nothing on the wave gate of a build", async () => {
  const D = drivers(R.tools);
  R.docker.setControl({ exec: execRules(claimsOf({ steps: 1 })) });
  const repo = makeRepo(R.env.root, "p26-build", { stateDir: R.env.stateDir });
  const build = await createNewRulesBuild(R.tools, R.env.root, { name: "p26-build", repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: build.run_id, candidates: ["T-1"] });
  const executor = path.join(R.env.root, "executor.sh");
  write(executor, "#!/bin/sh\nmkdir -p src\necho created > src/f1.txt\ngit add src/f1.txt\ngit -c commit.gpgsign=false commit -qm 'add f1'\n");
  fs.chmodSync(executor, 0o755);
  const { lane } = await D.iterate(build, "T-1", executor);
  await D.attest(build, lane.lane_id, "T-1");
  assert.equal((await D.merge(build)).all_checks_passed, true);
  const { gate_run_id } = await D.call("open_wave_gate", { run_id: build.run_id });
  await assertPlanLineRefusedAsToday(gate_run_id);
});
