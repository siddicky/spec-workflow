import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { claimsOf, createNewRulesBuild, drivers, execRules, makeRepo, refused, write } from "./helpers/realign.mjs";
import { PIN, PINS_SECTION, PLAN_NAME, lineCount, lineOf, reviewPlan, setupPlanReviews, sha256 } from "./helpers/plan-review.mjs";

const R = await setupPlanReviews("rt-plan-citation-");
after(R.cleanup);

const PLAN = reviewPlan();
const GATED = sha256(PLAN);
const N = lineCount(PLAN);
const WRITE_LINE = `write plan:<line> (1 to ${N}) in the evidence`;
const STANCES = ["FIXED", "PARTIAL", "NOT-FIXED"];
const short = (text) => sha256(text).slice(0, 12);

const CITED = "GET / answers with the body and status 200.";
const SECOND = "GET / sets the content type.";
const NOTES = `\n## Notes\n\n${CITED}\nAn unrelated note.\n${SECOND}\n`;
const NOTED = reviewPlan({ extra: PINS_SECTION + NOTES });
const UNRELATED_EDIT = NOTED.replace("An unrelated note.", "Another unrelated note.");
const CITED_EDIT = NOTED.replace(CITED, "GET / answers with nothing.");
const L = lineOf(NOTED, CITED);
const M = lineOf(NOTED, SECOND);

const UNPINNED = reviewPlan({ extra: "" });
const PINNED_EDIT = reviewPlan({ body: "GET / answers without a body." });
const UNKNOWN_RECEIPT = `E-${"0".repeat(32)}`;
const staleAnswer = (id, from, to) =>
  `${id}: this answer was written about plan revision ${short(from)}, and the gated revision is now ${short(to)}: assign a new attest task`;

const heldOn = (gate, id) => gate.unresolved_must_fix.some((entry) => entry.startsWith(`${id}(`));
const runtimeClaim = (gate, id) => gate.runtime_claims.find((item) => item.claim === id);
const gateOf = (run_id) => R.call("gate_status", { run_id });
const attestIsOffered = async (run_id, id) =>
  (await R.call("next_action", { run_id })).now.some((step) => step.tool === "assign_task" && step.args.kind === "attest" && step.args.finding_ids.includes(id));

async function assertNoVerdict(run_id, id) {
  assert.deepEqual(await R.attestationsOf(run_id, id), []);
}

async function judgedFixed(name, evidence, { text = NOTED, severity = "MAJOR" } = {}) {
  const review = await R.startReview(name, { text });
  await R.returnReviews(review.run_id, sha256(text));
  const [id] = await R.receiptFindings(review.run_id, 1, { severity });
  await R.attest(review.run_id, id, "FIXED", evidence, { snapshot: sha256(text) });
  assert.equal(heldOn(await gateOf(review.run_id), id), false);
  return { ...review, id };
}

test("P-1.1 attest records the three verdicts from a plan line on a finding with no pin", async () => {
  const { run_id, plan } = await R.startReview("p11");
  const ids = await R.receiptFindings(run_id, 3);
  const deployments = () => R.docker.calls().filter((c) => c.sub === "up").length;
  const before = deployments();
  for (const [id, stance, evidence] of [
    [ids[0], "FIXED", "plan:3 now names the body"],
    [ids[1], "PARTIAL", `${PLAN_NAME}:3 names half of it`],
    [ids[2], "NOT-FIXED", `${plan}:3 names no body`],
  ]) {
    await R.attest(run_id, id, stance, evidence, { snapshot: GATED });
    assert.deepEqual((await R.attestationsOf(run_id, id)).map((a) => [a.stance, a.evidence, a.plan_citation]), [[stance, evidence, true]]);
  }
  assert.equal(deployments(), before);
});

test("P-1.1 a citation counts when one entry of its list names a line of the plan", async () => {
  const { run_id } = await R.startReview("p11-lists");
  for (const [stance, evidence] of [["FIXED", "plan:0,3"], ["PARTIAL", `plan:${N + 1},3`], ["NOT-FIXED", `plan:${N + 1}-${N + 3},3`]]) {
    const [byAttest, byRecord] = await R.receiptFindings(run_id, 2);
    await R.attest(run_id, byAttest, stance, evidence, { snapshot: GATED });
    const { applied, rejected } = await R.recordAttestOutput(run_id, [[byRecord, stance, evidence]]);
    assert.deepEqual([applied, rejected], [[`${byRecord}:${stance}`], []]);
    for (const id of [byAttest, byRecord])
      assert.deepEqual((await R.attestationsOf(run_id, id)).map((a) => [a.stance, a.evidence, a.plan_citation]), [[stance, evidence, true]]);
  }
});

test("P-1.2 record_result applies the three verdicts, and rejects an answer about another plan revision", async () => {
  const { run_id, plan } = await R.startReview("p12");
  const verdictsOn = (ids) => [
    [ids[0], "FIXED", "plan:3 now names the body"],
    [ids[1], "PARTIAL", `${PLAN_NAME}:3 names half of it`],
    [ids[2], "NOT-FIXED", `${plan}:3 names no body`],
  ];
  const allApplied = (ids) => [`${ids[0]}:FIXED`, `${ids[1]}:PARTIAL`, `${ids[2]}:NOT-FIXED`];
  const staleAnswers = (ids, from, to) =>
    ids.map((id) => `${id}: this answer was written about plan revision ${short(from)}, and the gated revision is now ${short(to)}: assign a new attest task`);

  const first = await R.receiptFindings(run_id, 3);
  const task = await R.assignAttest(run_id, first);
  assert.ok(!task.command.includes("SPEC_LANE_META="));
  const recorded = await R.recordAttest(run_id, task, verdictsOn(first));
  assert.deepEqual([recorded.applied, recorded.rejected], [allApplied(first), []]);
  for (const id of first) assert.deepEqual((await R.attestationsOf(run_id, id)).map((a) => a.plan_citation), [true]);

  const second = await R.receiptFindings(run_id, 3);
  const assignedOnFirst = await R.assignAttest(run_id, second);
  assert.ok(!assignedOnFirst.command.includes("SPEC_LANE_META="));
  const planB = reviewPlan({ body: "GET / answers with the whole body." });
  await R.recordRevision(run_id, plan, planB);
  const late = await R.recordAttest(run_id, assignedOnFirst, verdictsOn(second));
  assert.deepEqual([late.applied, late.rejected], [[], staleAnswers(second, PLAN, planB)]);
  for (const id of second) await assertNoVerdict(run_id, id);

  const unrecorded = reviewPlan({ body: "GET / answers with an edit nobody recorded." });
  write(plan, unrecorded);
  const assignedOnEdit = await R.assignAttest(run_id, second);
  const planC = reviewPlan({ body: "GET / answers with the recorded edit." });
  await R.recordRevision(run_id, plan, planC);
  const other = await R.recordAttest(run_id, assignedOnEdit, verdictsOn(second));
  assert.deepEqual([other.applied, other.rejected], [[], staleAnswers(second, unrecorded, planC)]);
  for (const id of second) await assertNoVerdict(run_id, id);

  const fresh = await R.recordAttestOutput(run_id, verdictsOn(second));
  assert.deepEqual([fresh.applied, fresh.rejected], [allApplied(second), []]);
});

test("P-1.2 the generated attest prompt names the plan revision that its answer is judged on", async () => {
  const { run_id, plan } = await R.startReview("p12-prompt");
  const [id] = await R.receiptFindings(run_id, 1);
  const promptOf = (task) => fs.readFileSync(task.prompt_file, "utf8");
  assert.ok(promptOf(await R.assignAttest(run_id, [id])).includes(`${plan} (revision ${GATED})`));

  const edited = reviewPlan({ body: "GET / answers with an empty response." });
  write(plan, edited);
  const task = await R.assignAttest(run_id, [id]);
  assert.ok(promptOf(task).includes(`${plan} (revision ${sha256(edited)})`), promptOf(task));
  assert.ok(!promptOf(task).includes(GATED), promptOf(task));
  await R.recordRevision(run_id, plan, edited);
  const { applied, rejected } = await R.recordAttest(run_id, task, [[id, "FIXED", "plan:3 now names the body"]]);
  assert.deepEqual([applied, rejected], [[`${id}:FIXED`], []]);
});

test("P-1.2 no attest task is assigned while the plan file cannot be read", async () => {
  const { run_id, plan } = await R.startReview("p12-missing");
  const [id] = await R.receiptFindings(run_id, 1);
  fs.renameSync(plan, `${plan}.previous`);
  for (const params of [{}, { prompt_file: R.writePrompt() }]) {
    const message = await refused(R.assignAttest(run_id, [id], params));
    assert.ok(message.includes(plan), message);
  }
  fs.renameSync(`${plan}.previous`, plan);
  assert.deepEqual((await R.recordAttestOutput(run_id, [[id, "FIXED", "plan:3 now names the body"]])).applied, [`${id}:FIXED`]);
});

for (const [change, planName, text, cite] of [
  ["deletes the cited line", PLAN_NAME, reviewPlan(), () => `plan:${M}`],
  ["moves the plan", "renamed.plan.md", CITED_EDIT, (plan) => `${plan}:3`],
]) {
  test(`P-1.2 record_result names both revisions when the new one ${change}`, async () => {
    const { run_id, plan } = await R.startReview(`p12-${planName === PLAN_NAME ? "deleted" : "moved"}`, { text: NOTED });
    const ids = await R.receiptFindings(run_id, 3);
    const task = await R.assignAttest(run_id, ids);
    await R.recordRevision(run_id, path.join(path.dirname(plan), planName), text);
    const { applied, rejected } = await R.recordAttest(run_id, task, STANCES.map((stance, i) => [ids[i], stance, `${cite(plan)} describes the response`]));
    assert.deepEqual([applied, rejected], [[], ids.map((id) =>
      `${id}: this answer was written about plan revision ${short(NOTED)}, and the gated revision is now ${short(text)}: assign a new attest task`)]);
    for (const id of ids) await assertNoVerdict(run_id, id);
  });
}

async function assertAllRejected(run_id, task, verdicts, from, to) {
  const { applied, rejected } = await R.recordAttest(run_id, task, verdicts);
  assert.deepEqual([applied, rejected], [[], verdicts.map(([id]) => staleAnswer(id, from, to))]);
  for (const [id] of verdicts) await assertNoVerdict(run_id, id);
}

async function bindToPin(run_id, ids) {
  for (const id of ids) await R.adoptOnPin(run_id, id, { force: true });
}

for (const [name, planName, cite] of [
  ["in place", PLAN_NAME, () => "plan:3"],
  ["at another path", "renamed.plan.md", (plan) => `${plan}:3`],
]) {
  test(`P-1.2 record_result rejects the old answer when the new revision, ${name}, binds the finding to a pin`, async () => {
    const { run_id, plan } = await R.startReview(`p12-bound-${planName.split(".")[0]}`, { text: UNPINNED });
    const ids = await R.receiptFindings(run_id, 3);
    const task = await R.assignAttest(run_id, ids);
    await R.recordRevision(run_id, path.join(path.dirname(plan), planName), PINNED_EDIT);
    await bindToPin(run_id, ids);
    const evidence = `${cite(plan)} specifies a response body`;
    await assertAllRejected(run_id, task, STANCES.map((stance, i) => [ids[i], stance, evidence]), UNPINNED, PINNED_EDIT);
  });
}

test("P-1.2 record_result names both revisions when the plan moved and the old answer also cites a receipt", async () => {
  const { run_id, plan } = await R.startReview("p12-moved-receipt");
  const ids = await R.receiptFindings(run_id, 3);
  const task = await R.assignAttest(run_id, ids);
  await R.recordRevision(run_id, path.join(path.dirname(plan), "renamed.plan.md"), PINNED_EDIT);
  const evidence = `${plan}:3 specifies a response body (see also ${UNKNOWN_RECEIPT})`;
  await assertAllRejected(run_id, task, STANCES.map((stance, i) => [ids[i], stance, evidence]), PLAN, PINNED_EDIT);
});

test("P-1.2 record_result rejects the old answer when the new revision drops the pin of the finding", async () => {
  const { run_id, plan } = await R.startReview("p12-unbound");
  const ids = await R.pinnedFindings(run_id, 3);
  const task = await R.assignAttest(run_id, ids);
  await R.recordRevision(run_id, plan, UNPINNED);
  await assertAllRejected(run_id, task, STANCES.map((stance, i) => [ids[i], stance, "plan:3 is what it says"]), PLAN, UNPINNED);
});

test("P-1.2 record_result names both revisions when the plan file holds yet another edit", async () => {
  const { run_id, plan } = await R.startReview("p12-edited-again");
  const ids = await R.receiptFindings(run_id, 3);
  const task = await R.assignAttest(run_id, ids);
  await R.recordRevision(run_id, plan, PINNED_EDIT);
  write(plan, UNPINNED);
  await assertAllRejected(run_id, task, STANCES.map((stance, i) => [ids[i], stance, "plan:3 is what it says"]), PLAN, PINNED_EDIT);
});

test("P-1.2 an answer that cites the old path of the same plan text is applied after a move", async () => {
  const { run_id, plan } = await R.startReview("p12-same-text");
  const ids = await R.receiptFindings(run_id, 3);
  const task = await R.assignAttest(run_id, ids);
  await R.recordRevision(run_id, path.join(path.dirname(plan), "renamed.plan.md"), PLAN);
  const { applied, rejected } = await R.recordAttest(run_id, task, STANCES.map((stance, i) => [ids[i], stance, `${plan}:3 is what it says`]));
  assert.deepEqual([applied, rejected], [STANCES.map((stance, i) => `${ids[i]}:${stance}`), []]);
  for (const id of ids) assert.deepEqual((await R.attestationsOf(run_id, id)).map((a) => a.plan_citation), [true]);
});

test("P-1.2 the answer to a task from before the update, which names no revision, is recorded", async () => {
  const { run_id } = await R.startReview("p12-legacy");
  const [id] = await R.receiptFindings(run_id, 1);
  const task = await R.assignAttest(run_id, [id]);
  await R.editState(run_id, (state) => { delete state.lanes.codex.aux_tasks[0].snapshot; });
  const recorded = await R.recordAttest(run_id, task, [[id, "FIXED", "plan:3 now names the body"]]);
  assert.deepEqual([recorded.applied, recorded.rejected], [[`${id}:FIXED`], []]);
});

for (const [review_contract_version, uncited] of [[0, [undefined]], [1, [undefined, "the body is there", "plan:0", `plan:${N + 1}`, "other.md:3"]]]) {
  test(`P-1.3 a verdict with no plan line is refused under review contract ${review_contract_version}`, async () => {
    const { run_id } = await R.startReview(`p13-v${review_contract_version}`, { review_contract_version });
    const [id] = await R.receiptFindings(run_id, 1);
    const unknown = `E-${"0".repeat(32)}`;
    const assertReceiptRefusal = (message) => {
      assert.ok(message.includes(`${unknown} is not a receipt of this run`), message);
      assert.ok(message.endsWith(` Or cite the plan as it stands now: ${WRITE_LINE}.`), message);
    };
    for (const stance of STANCES) {
      const refusal = `${id}: ${stance} needs a citation of the plan as it stands now: ${WRITE_LINE}. No receipt is needed.`;
      for (const evidence of uncited) {
        assert.equal(await refused(R.attest(run_id, id, stance, evidence)), refusal, String(evidence));
        const { applied, rejected } = await R.recordAttestOutput(run_id, [[id, stance, evidence]]);
        assert.deepEqual([applied, rejected], [[], [refusal]], String(evidence));
      }
      assertReceiptRefusal(await refused(R.attest(run_id, id, stance, unknown)));
      const { applied, rejected } = await R.recordAttestOutput(run_id, [[id, stance, unknown]]);
      assert.deepEqual([applied.length, rejected.length], [0, 1]);
      assertReceiptRefusal(rejected[0]);
    }
    await assertNoVerdict(run_id, id);
  });
}

test("P-1.4 the gate holds the finding until a FIXED by plan line, and lets go of it then", async () => {
  const { run_id } = await R.startReview("p14");
  await R.returnReviews(run_id, GATED);
  const [id] = await R.receiptFindings(run_id, 1);
  const assertHeld = async (status, reason) => {
    const gate = await gateOf(run_id);
    assert.equal(gate.gate, "HELD");
    assert.ok(heldOn(gate, id), JSON.stringify(gate.unresolved_must_fix));
    assert.deepEqual([runtimeClaim(gate, id).status, runtimeClaim(gate, id).reason], [status, reason]);
  };
  await assertHeld("pending", "awaiting fix verification");
  for (const stance of ["PARTIAL", "NOT-FIXED"]) {
    await R.attest(run_id, id, stance, "plan:3 names half of it", { snapshot: GATED, force: true });
    await assertHeld("blocked", `fix attested ${stance}`);
  }
  await R.attest(run_id, id, "FIXED", "plan:3 now names the body", { snapshot: GATED, force: true });
  const gate = await gateOf(run_id);
  assert.deepEqual(gate.unresolved_must_fix, []);
  assert.deepEqual(runtimeClaim(gate, id), { claim: id, status: "plan_citation", evidence_id: null });
  assert.ok(gate.reasons.every((reason) => !reason.includes(id)), gate.reasons.join("; "));
  assert.equal(gate.gate, "OPEN", gate.reasons.join("; "));
});

test("P-1.5 a finding whose pin the gated plan no longer has takes the three verdicts by plan line only", async () => {
  const { run_id, plan } = await R.startReview("p15");
  const ids = await R.pinnedFindings(run_id, 3);
  const unpinned = reviewPlan({ extra: "" });
  write(plan, unpinned);
  await R.call("next_cycle", { run_id, snapshot: sha256(unpinned), artifact_path: plan });
  for (const [i, stance] of STANCES.entries()) {
    assert.equal(await refused(R.attest(run_id, ids[i], stance, "the body is there")),
      `${ids[i]}: ${stance} needs a citation of the plan as it stands now: write plan:<line> (1 to ${lineCount(unpinned)}) in the evidence. No receipt is needed.`);
    await assertNoVerdict(run_id, ids[i]);
    await R.attest(run_id, ids[i], stance, "plan:3 is what it says", { snapshot: sha256(unpinned) });
    assert.deepEqual((await R.attestationsOf(run_id, ids[i])).map((a) => [a.stance, a.plan_citation]), [[stance, true]]);
  }
});

test("P-1.6 a receipt still settles a verdict, and is not stored as a plan citation", async () => {
  const { run_id } = await R.startReview("p16");
  const [fixed, partial] = await R.receiptFindings(run_id, 2);
  const replay = await R.claimCheck(run_id, fixed, { verdict: "contradicted", printed: `${fixed}: a body` });
  await R.attest(run_id, fixed, "FIXED", `${replay} prints a body`);
  const verified = await R.claimCheck(run_id, partial);
  await R.attest(run_id, partial, "PARTIAL", `${verified} still prints no body`);
  for (const [id, stance] of [[fixed, "FIXED"], [partial, "PARTIAL"]])
    assert.deepEqual((await R.attestationsOf(run_id, id)).map((a) => [a.stance, "plan_citation" in a]), [[stance, false]]);
  assert.deepEqual(runtimeClaim(await gateOf(run_id), fixed), { claim: fixed, status: "verified", evidence_id: replay });
});

test("P-1.6 an answer that rests on a receipt alone keeps the receipt rules after a new plan revision", async () => {
  const { run_id, plan } = await R.startReview("p16-revised");
  const [known, unknown] = await R.receiptFindings(run_id, 2);
  const task = await R.assignAttest(run_id, [known, unknown]);
  await R.recordRevision(run_id, plan, PINNED_EDIT);
  const verified = await R.claimCheck(run_id, known);
  const { applied, rejected } = await R.recordAttest(run_id, task, [
    [known, "PARTIAL", `${verified} still prints no body`],
    [unknown, "PARTIAL", `${UNKNOWN_RECEIPT} still prints no body`],
  ]);
  assert.deepEqual([applied, rejected.length], [[`${known}:PARTIAL`], 1]);
  assert.ok(rejected[0].includes(`${UNKNOWN_RECEIPT} is not a receipt of this run`), rejected[0]);
});

test("P-1.7 the lane that authored the landed proposal cannot judge it by plan line", async () => {
  const { run_id } = await R.startReview("p17");
  const [id] = await R.receiptFindings(run_id, 1);
  const proposal = await R.call("assign_task", { run_id, lane: "codex", kind: "propose", finding_ids: [id], prompt_file: R.writePrompt() });
  write(proposal.output_file, "name the body on line 3\n");
  await R.call("record_result", { run_id, lane: "codex", kind: "propose", exit_code: 0 });
  await R.call("adjudicate", { run_id, finding_id: id, disposition: "ADOPTED", force: true, note: "proposal applied", cycle_fixed: 1 });
  const evidence = "plan:3 now names the body";
  assert.match(await refused(R.attest(run_id, id, "FIXED", evidence, { snapshot: GATED })), /lane codex authored the proposed fix/);
  await assertNoVerdict(run_id, id);
  await R.attest(run_id, id, "FIXED", evidence, { snapshot: GATED, lane: "claude" });
  assert.deepEqual((await R.attestationsOf(run_id, id)).map((a) => [a.lane, a.stance, a.evidence]), [["claude", "FIXED", evidence]]);
});

test("P-1.8 a plan line settles nothing while the plan file holds an unrecorded edit", async () => {
  const { run_id, plan, id: judged } = await judgedFixed("p18", `plan:${L}`);
  const [open] = await R.receiptFindings(run_id, 1);
  write(plan, UNRELATED_EDIT);
  for (const stance of STANCES)
    assert.match(await refused(R.attest(run_id, open, stance, "plan:3 names the body", { snapshot: sha256(NOTED) })), /OrbStack evidence/);
  await assertNoVerdict(run_id, open);
  assert.deepEqual(runtimeClaim(await gateOf(run_id), judged), {
    claim: judged, status: "blocked", evidence_id: null, reason: "the plan file does not match the gated revision: record it with gate_status",
  });
  const recorded = await R.recordRevision(run_id, plan, UNRELATED_EDIT);
  assert.deepEqual(runtimeClaim(recorded, judged), { claim: judged, status: "plan_citation", evidence_id: null });
});

test("P-1.9 a plan line is no evidence on a pull request review", async () => {
  const { run_id } = await R.startReview("p19-pr", { skeleton_stage: "pr" });
  const [id] = await R.receiptFindings(run_id, 1);
  for (const stance of STANCES)
    assert.match(await refused(R.attest(run_id, id, stance, "plan:3 names the body", { snapshot: GATED })), /OrbStack evidence/);
  await assertNoVerdict(run_id, id);
});

test("P-1.9 a plan line is no evidence on the wave gate of a build", async () => {
  const D = drivers(R.tools);
  R.docker.setControl({ exec: execRules(claimsOf({ steps: 1 })) });
  const repo = makeRepo(R.env.root, "p19-build", { stateDir: R.env.stateDir });
  const build = await createNewRulesBuild(R.tools, R.env.root, { name: "p19-build", repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: build.run_id, candidates: ["T-1"] });
  const executor = path.join(R.env.root, "executor.sh");
  write(executor, "#!/bin/sh\nmkdir -p src\necho created > src/f1.txt\ngit add src/f1.txt\ngit -c commit.gpgsign=false commit -qm 'add f1'\n");
  fs.chmodSync(executor, 0o755);
  const { lane } = await D.iterate(build, "T-1", executor);
  await D.attest(build, lane.lane_id, "T-1");
  assert.equal((await D.merge(build)).all_checks_passed, true);
  const { gate_run_id: run_id } = await D.call("open_wave_gate", { run_id: build.run_id });
  const [id] = await R.receiptFindings(run_id, 1);
  assert.match(await refused(R.attest(run_id, id, "FIXED", "plan:3 names the body")), /FIXED on a gate run cites either/);
  for (const stance of ["PARTIAL", "NOT-FIXED"])
    assert.match(await refused(R.attest(run_id, id, stance, "plan:3 names the body")), /OrbStack evidence/);
  await assertNoVerdict(run_id, id);
});

test("P-1.10 a finding bound to a live pin keeps its own rules through both tools", async () => {
  const { run_id } = await R.startReview("p110");
  const throughAttest = (id, stance, evidence) => R.attest(run_id, id, stance, evidence).then(() => null, (err) => err.message);
  const throughRecord = async (id, stance, evidence) => (await R.recordAttestOutput(run_id, [[id, stance, evidence]])).rejected[0] ?? null;
  for (const judge of [throughAttest, throughRecord]) {
    const ids = await R.pinnedFindings(run_id, 3);
    assert.equal(await judge(ids[0], "FIXED", "P-1.1 names the response"), null);
    for (const [id, stance] of [[ids[1], "PARTIAL"], [ids[2], "NOT-FIXED"]]) {
      assert.equal(await judge(id, stance, "the body is missing"),
        `${id}: ${stance} on a finding bound to plan pin P-1.1 needs a citation of the plan as it stands now: ${WRITE_LINE}. No receipt is needed.`);
      assert.equal(await judge(id, stance, "plan:3 names half of it"), null);
    }
    for (const [i, stance] of STANCES.entries())
      assert.deepEqual((await R.attestationsOf(run_id, ids[i])).map((a) => [a.stance, "plan_citation" in a]), [[stance, false]]);
  }
});

test("P-1.10 a finding that stays bound to a live pin keeps its own rules over a new plan revision", async () => {
  const { run_id, plan } = await R.startReview("p110-revised");
  const evidence = { FIXED: "P-1.1 names the response", PARTIAL: "plan:3 names half of it", "NOT-FIXED": "plan:3 names no body" };
  const recorded = await R.pinnedFindings(run_id, 3);
  const byHand = await R.pinnedFindings(run_id, 3);
  const task = await R.assignAttest(run_id, recorded);
  await R.assignAttest(run_id, byHand);
  await R.recordRevision(run_id, plan, PINNED_EDIT);
  const { applied, rejected } = await R.recordAttest(run_id, task, STANCES.map((stance, i) => [recorded[i], stance, evidence[stance]]));
  assert.deepEqual([applied, rejected], [STANCES.map((stance, i) => `${recorded[i]}:${stance}`), []]);
  for (const [i, stance] of STANCES.entries()) await R.attest(run_id, byHand[i], stance, evidence[stance]);
  for (const ids of [recorded, byHand])
    for (const [i, stance] of STANCES.entries())
      assert.deepEqual((await R.attestationsOf(run_id, ids[i])).map((a) => [a.stance, "plan_citation" in a]), [[stance, false]]);
});

for (const [name, change, evidence, text] of [
  ["changed", "changes the cited line", `plan:${L}`, CITED_EDIT],
  ["deleted", "deletes the cited line", `plan:${L}`, NOTED.replace(`${CITED}\n`, "")],
  ["listed", "changes only the second line of a list", `plan:${L},${M}`, NOTED.replace(SECOND, "GET / sets no content type.")],
  ["ranged", "changes only the last line of a range", `plan:${L}-${M}`, NOTED.replace(SECOND, "GET / sets no content type.")],
]) {
  test(`P-1.11 a FIXED by plan line stops counting after a revision that ${change}`, async () => {
    const { run_id, plan, id } = await judgedFixed(`p111-${name}`, evidence);
    const gate = await R.recordRevision(run_id, plan, text);
    assert.equal(gate.gate, "HELD");
    assert.ok(heldOn(gate, id), JSON.stringify(gate.unresolved_must_fix));
    assert.deepEqual([runtimeClaim(gate, id).status, runtimeClaim(gate, id).reason], ["pending", "awaiting fix verification"]);
    assert.equal(await attestIsOffered(run_id, id), true);
    await R.attest(run_id, id, "FIXED", "plan:3 now names the body", { snapshot: sha256(text), force: true });
    assert.equal(heldOn(await gateOf(run_id), id), false);
  });
}

test("P-1.11 a revision recorded by next_cycle asks for the verdict again", async () => {
  const { run_id, plan, id } = await judgedFixed("p111-cycle", `plan:${L}`);
  write(plan, CITED_EDIT);
  const next = await R.call("next_cycle", { run_id, snapshot: sha256(CITED_EDIT), artifact_path: plan });
  assert.ok(next.ledger_text.includes(`${id} MAJOR [ADOPTED, fixed, not attested yet`), next.ledger_text);
  assert.ok(heldOn(await gateOf(run_id), id));
  await R.returnReviews(run_id, sha256(CITED_EDIT));
  assert.equal(await attestIsOffered(run_id, id), true);
});

test("P-1.11 a revision that leaves the cited line alone costs no new verdict", async () => {
  const { run_id, plan, id } = await judgedFixed("p111-stands", `plan:${L}`);
  const text = UNRELATED_EDIT.replace("## Notes\n", "## Notes\n\nA line above.\nAnother line above.\n");
  const gate = await R.recordRevision(run_id, plan, text);
  assert.equal(heldOn(gate, id), false);
  assert.equal(runtimeClaim(gate, id).status, "plan_citation");
});

test("P-1.11 a cited text that stood twice and stands once is gone", async () => {
  const text = NOTED.replace(SECOND, `${SECOND}\n${CITED}`);
  const { run_id, plan, id } = await judgedFixed("p111-twice", `plan:${L}`, { text });
  assert.ok(heldOn(await R.recordRevision(run_id, plan, NOTED), id));
  assert.equal(heldOn(await R.recordRevision(run_id, plan, text), id), false);
});

test("P-1.11 a citation of a blank line stands for its own revision only", async () => {
  assert.equal(NOTED.split("\n")[L - 2], "");
  const { run_id, plan, id } = await judgedFixed("p111-blank", `plan:${L - 1}`);
  assert.ok(heldOn(await R.recordRevision(run_id, plan, UNRELATED_EDIT), id));
});

test("P-1.11 a CRITICAL fixed in the current cycle is asked for again on any new revision", async () => {
  const { run_id, plan, id } = await judgedFixed("p111-critical", `plan:${L}`, { severity: "CRITICAL" });
  assert.ok(heldOn(await R.recordRevision(run_id, plan, UNRELATED_EDIT), id));
  assert.equal(await attestIsOffered(run_id, id), true);
});

test("P-1.11 an older verdict does not take the place of a FIXED whose line is gone", async () => {
  const { run_id, plan } = await R.startReview("p111-older", { text: NOTED });
  const [id] = await R.receiptFindings(run_id, 1);
  await R.attest(run_id, id, "FIXED", "plan:3 names the body", { snapshot: sha256(NOTED), lane: "claude" });
  await R.attest(run_id, id, "FIXED", `plan:${L}`, { snapshot: sha256(NOTED) });
  assert.ok(heldOn(await R.recordRevision(run_id, plan, CITED_EDIT), id));
});

test("P-1.11 a verdict whose line is gone does not close the task that asks for it again", async () => {
  const { run_id, plan, id } = await judgedFixed("p111-task", `plan:${L}`);
  const [other] = await R.receiptFindings(run_id, 1);
  await R.recordRevision(run_id, plan, CITED_EDIT);
  const task = await R.assignAttest(run_id, [id, other]);
  const { attest_task_open } = await R.attest(run_id, other, "FIXED", "plan:3 names the body", { snapshot: sha256(CITED_EDIT) });
  assert.deepEqual(attest_task_open, { task_id: task.task_id, finding_ids: [id, other], remaining: [id] });
});

const restart = (name, source, text) => R.startReview(name, { text, repo: source.repo, plan: source.plan, carry_from: source.run_id });

test("P-1.12 a restarted review keeps a FIXED by plan line only while the cited line stands", async () => {
  const source = await judgedFixed("p112-source", `plan:${L}`);
  await R.call("close_run", { run_id: source.run_id, reason: "restart" });

  const same = await restart("p112-same", source, NOTED);
  assert.deepEqual(same.carried.open_ids, []);
  assert.equal(heldOn(await gateOf(same.run_id), source.id), false);

  const changed = await restart("p112-changed", source, CITED_EDIT);
  assert.deepEqual(changed.carried.open_ids, [source.id]);
  assert.ok(heldOn(await gateOf(changed.run_id), source.id));
  await R.returnReviews(changed.run_id, sha256(CITED_EDIT));
  assert.equal(await attestIsOffered(changed.run_id, source.id), true);
});

test("P-1.12 a FIXED on a receipt and an accepted fix stand over the same edit", async () => {
  const source = await R.startReview("p112-other", { text: NOTED });
  const [byReceipt, accepted] = await R.receiptFindings(source.run_id, 2);
  const replay = await R.claimCheck(source.run_id, byReceipt, { verdict: "contradicted", printed: `${byReceipt}: a body` });
  await R.attest(source.run_id, byReceipt, "FIXED", `${replay} prints a body`);
  await R.call("accept_fix", { run_id: source.run_id, finding_id: accepted, operator_decision: `accepted, see plan:${L}` });
  assert.deepEqual((await R.recordRevision(source.run_id, source.plan, CITED_EDIT)).unresolved_must_fix, []);
  await R.call("close_run", { run_id: source.run_id, reason: "restart" });
  const { run_id } = await restart("p112-other-restart", source, CITED_EDIT);
  assert.deepEqual((await gateOf(run_id)).unresolved_must_fix, []);
});

for (const stance of STANCES) {
  test(`P-1.13 attest takes a ${stance} by plan line only for the gated plan that the lane read`, async () => {
    const { run_id, plan } = await R.startReview(`p113-${stance.toLowerCase()}`);
    const [id] = await R.receiptFindings(run_id, 1);
    const evidence = "plan:3 is what it says";
    const refusedWith = async (snapshot) => {
      const message = await refused(R.attest(run_id, id, stance, evidence, { snapshot }));
      await assertNoVerdict(run_id, id);
      return message;
    };
    const missing = `${id}: say which plan this verdict is about: pass snapshot = the sha256 of the plan file the lane read`;
    assert.equal(await refusedWith(undefined), missing);
    assert.equal(await refusedWith("f".repeat(64)), "attestation snapshot is stale");

    const task = await R.assignAttest(run_id, [id]);
    const planB = reviewPlan({ body: "GET / answers with the whole body." });
    await R.recordRevision(run_id, plan, planB);
    const answered = `${id}: this answer was written about plan revision ${short(PLAN)}, and the gated revision is now ${short(planB)}: assign a new attest task`;
    const assertRefusedForTheTask = async () => {
      assert.equal(await refusedWith(undefined), missing);
      assert.equal(await refusedWith(sha256(planB)), answered);
      assert.equal(await refusedWith(GATED), answered);
    };
    await assertRefusedForTheTask();
    assert.deepEqual((await R.recordAttest(run_id, task, [[id, stance, evidence]])).rejected, [answered]);
    await assertRefusedForTheTask();

    await R.assignAttest(run_id, [id]);
    await R.attest(run_id, id, stance, evidence, { snapshot: sha256(planB) });
    assert.deepEqual((await R.attestationsOf(run_id, id)).map((a) => [a.stance, a.plan_citation]), [[stance, true]]);
  });

  test(`P-1.13 attest refuses the old ${stance} by plan line after the new revision binds the finding to a pin`, async () => {
    const { run_id, plan } = await R.startReview(`p113-bound-${stance.toLowerCase()}`, { text: UNPINNED });
    const [id] = await R.receiptFindings(run_id, 1);
    const evidence = "plan:3 specifies a response body";
    const task = await R.assignAttest(run_id, [id]);
    await R.recordRevision(run_id, plan, PINNED_EDIT);
    await bindToPin(run_id, [id]);
    const assertRefused = async () => {
      for (const snapshot of [undefined, sha256(UNPINNED), sha256(PINNED_EDIT)]) {
        assert.equal(await refused(R.attest(run_id, id, stance, evidence, { snapshot })), staleAnswer(id, UNPINNED, PINNED_EDIT));
        await assertNoVerdict(run_id, id);
      }
    };
    await assertRefused();
    await assertAllRejected(run_id, task, [[id, stance, evidence]], UNPINNED, PINNED_EDIT);
    await assertRefused();

    await R.assignAttest(run_id, [id]);
    await R.attest(run_id, id, stance, evidence);
    assert.deepEqual((await R.attestationsOf(run_id, id)).map((a) => [a.stance, "plan_citation" in a]), [[stance, false]]);
  });

  test(`P-1.13 attest refuses the old ${stance} that cites the path the plan had when its task was assigned`, async () => {
    const { run_id, plan } = await R.startReview(`p113-moved-${stance.toLowerCase()}`);
    const [id] = await R.receiptFindings(run_id, 1);
    await R.assignAttest(run_id, [id]);
    await R.recordRevision(run_id, path.join(path.dirname(plan), "renamed.plan.md"), PINNED_EDIT);
    const evidence = `${plan}:3 specifies a response body (see also ${UNKNOWN_RECEIPT})`;
    assert.equal(await refused(R.attest(run_id, id, stance, evidence, { snapshot: sha256(PINNED_EDIT) })), staleAnswer(id, PLAN, PINNED_EDIT));
    await assertNoVerdict(run_id, id);
  });
}

const TOOLS = ["record_result", "attest"];

async function refusalsThrough(tool, run_id, task, verdicts, params) {
  if (tool === "record_result") {
    const { applied, rejected } = await R.recordAttest(run_id, task, verdicts);
    assert.deepEqual(applied, []);
    return rejected;
  }
  const messages = [];
  for (const [id, stance, evidence] of verdicts) messages.push(await refused(R.attest(run_id, id, stance, evidence, params)));
  return messages;
}

const verdictsOf = (ids, evidence) => STANCES.map((stance, i) => [ids[i], stance, evidence]);

for (const tool of TOOLS) {
  test(`P-1.${tool === "attest" ? 13 : 2} ${tool} refuses the old answer when only an unrecorded draft held the pin at assignment`, async () => {
    const { run_id, plan } = await R.startReview(`draft-pin-${tool}`);
    const ids = await R.pinnedFindings(run_id, 3);
    await R.recordRevision(run_id, plan, UNPINNED);
    const draft = reviewPlan({ body: "GET / answers with a response body." });
    write(plan, draft);
    const task = await R.assignAttest(run_id, ids);
    await R.recordRevision(run_id, plan, PINNED_EDIT);
    const messages = await refusalsThrough(tool, run_id, task, verdictsOf(ids, "plan:3 specifies a response body"), { snapshot: sha256(PINNED_EDIT) });
    assert.deepEqual(messages, ids.map((id) => staleAnswer(id, draft, PINNED_EDIT)));
    for (const id of ids) await assertNoVerdict(run_id, id);
  });

  for (const review_contract_version of [0, 1]) {
    test(`P-1.${tool === "attest" ? 13 : 2} ${tool} refuses an old answer with no plan line on a newly bound finding under review contract ${review_contract_version}`, async () => {
      const { run_id, plan } = await R.startReview(`uncited-bound-${tool}-${review_contract_version}`, { text: UNPINNED, review_contract_version });
      const ids = await R.receiptFindings(run_id, 3);
      const answers = [undefined, "P-1.1 names the response", `${UNKNOWN_RECEIPT} prints a body`];
      const tasks = [];
      for (const evidence of answers) tasks.push([evidence, await R.assignAttest(run_id, ids)]);
      await R.recordRevision(run_id, plan, PINNED_EDIT);
      await bindToPin(run_id, ids);
      for (const [evidence, task] of tasks) {
        const messages = await refusalsThrough(tool, run_id, task, verdictsOf(ids, evidence));
        assert.deepEqual(messages, ids.map((id) => staleAnswer(id, UNPINNED, PINNED_EDIT)), String(evidence));
      }
      for (const id of ids) await assertNoVerdict(run_id, id);
    });

    test(`P-1.3 ${tool} asks for a citation when an old answer cites neither revision under review contract ${review_contract_version}`, async () => {
      const { run_id, plan } = await R.startReview(`uncited-old-${tool}-${review_contract_version}`, { review_contract_version });
      const ids = await R.receiptFindings(run_id, 3);
      const answers = [undefined, "the body is there", "plan:0", `plan:${N + 1}`, "other.md:3"];
      const tasks = [];
      for (const evidence of answers) tasks.push([evidence, await R.assignAttest(run_id, ids)]);
      await R.recordRevision(run_id, plan, PINNED_EDIT);
      assert.equal(lineCount(PINNED_EDIT), N);
      for (const [evidence, task] of tasks) {
        const messages = await refusalsThrough(tool, run_id, task, verdictsOf(ids, evidence));
        assert.deepEqual(messages, STANCES.map((stance, i) =>
          `${ids[i]}: ${stance} needs a citation of the plan as it stands now: ${WRITE_LINE}. No receipt is needed.`), String(evidence));
      }
      for (const id of ids) await assertNoVerdict(run_id, id);
    });
  }

  test(`P-1.8 ${tool} refuses a plan line with the receipt message while the cycle has no gated revision`, async () => {
    const { run_id, plan } = await R.startReview(`ungated-${tool}`);
    await R.call("next_cycle", { run_id });
    const ids = await R.receiptFindings(run_id, 3);
    write(plan, PINNED_EDIT);
    const task = await R.assignAttest(run_id, ids);
    const messages = await refusalsThrough(tool, run_id, task, verdictsOf(ids, "plan:3 names the body"));
    assert.equal(messages.length, ids.length);
    for (const [i, message] of messages.entries()) {
      assert.ok(message.startsWith(ids[i]), message);
      assert.match(message, /OrbStack evidence/);
    }
    for (const id of ids) await assertNoVerdict(run_id, id);
  });

  test(`P-1.10 ${tool} keeps the live-pin rules when the file held an unrecorded draft without the pin at assignment`, async () => {
    const { run_id, plan } = await R.startReview(`draft-unpinned-${tool}`);
    const ids = await R.pinnedFindings(run_id, 3);
    write(plan, UNPINNED);
    const task = await R.assignAttest(run_id, ids);
    await R.recordRevision(run_id, plan, PINNED_EDIT);
    const verdicts = [[ids[0], "FIXED", "P-1.1 names the response"], [ids[1], "PARTIAL", "plan:3 names half of it"], [ids[2], "NOT-FIXED", "plan:3 names no body"]];
    if (tool === "record_result") assert.deepEqual((await R.recordAttest(run_id, task, verdicts)).rejected, []);
    else for (const [id, stance, evidence] of verdicts) await R.attest(run_id, id, stance, evidence);
    for (const [id, stance] of verdicts)
      assert.deepEqual((await R.attestationsOf(run_id, id)).map((a) => [a.stance, "plan_citation" in a]), [[stance, false]]);
  });
}

test("P-1.11 a standing verdict by plan line keeps its runtime status when a revision restores the pin", async () => {
  const withoutPin = reviewPlan({ extra: NOTES });
  const { run_id, plan } = await R.startReview("restored-pin", { text: NOTED });
  const ids = await R.pinnedFindings(run_id, 4);
  await R.recordRevision(run_id, plan, withoutPin);
  for (const [i, stance] of STANCES.entries())
    await R.attest(run_id, ids[i], stance, `plan:${lineOf(withoutPin, CITED)}`, { snapshot: sha256(withoutPin) });
  const gate = await R.recordRevision(run_id, plan, UNRELATED_EDIT);
  assert.deepEqual(ids.slice(0, 3).map((id) => runtimeClaim(gate, id)), [
    { claim: ids[0], status: "plan_citation", evidence_id: null },
    { claim: ids[1], status: "blocked", evidence_id: null, reason: "fix attested PARTIAL" },
    { claim: ids[2], status: "blocked", evidence_id: null, reason: "fix attested NOT-FIXED" },
  ]);
  assert.deepEqual(ids.slice(0, 3).map((id) => heldOn(gate, id)), [false, true, true]);
  await R.attest(run_id, ids[3], "FIXED", "P-1.1 names the response");
  assert.deepEqual(runtimeClaim(await gateOf(run_id), ids[3]), { claim: ids[3], status: "pending", evidence_id: null, build_obligation: "P-1.1" });
});

for (const gate_rule of ["verdict", "consensus"]) {
  test(`P-1.11 the ${gate_rule} gate holds for a new verdict when a revision restores the pin and changes the cited line`, async () => {
    const { run_id, plan } = await R.startReview(`restored-pin-${gate_rule}`, { text: PLAN, gate_rule });
    await R.returnReviews(run_id, GATED);
    const [major] = await R.pinnedFindings(run_id, 1);
    const [minor] = await R.pinnedFindings(run_id, 1, { severity: "MINOR" });
    await R.recordRevision(run_id, plan, UNPINNED);
    for (const id of [major, minor]) await R.attest(run_id, id, "FIXED", "plan:3 names the body", { snapshot: sha256(UNPINNED) });
    assert.equal((await gateOf(run_id)).gate, "OPEN");

    const buildObligation = (claim) => ({ claim, status: "pending", evidence_id: null, build_obligation: "P-1.1" });
    const assertHeld = (gate) => {
      assert.equal(gate.gate, "HELD");
      assert.deepEqual(runtimeClaim(gate, major), { claim: major, status: "pending", evidence_id: null, reason: "awaiting fix verification" });
      assert.deepEqual(runtimeClaim(gate, minor), buildObligation(minor));
    };
    assertHeld(await R.recordRevision(run_id, plan, PINNED_EDIT));
    assert.equal(await attestIsOffered(run_id, major), true);
    await R.attest(run_id, major, "CANNOT-VERIFY", "the plan could not be read", { force: true });
    assertHeld(await gateOf(run_id));
    await R.adoptOnPin(run_id, major, { force: true });
    assertHeld(await gateOf(run_id));

    await R.attest(run_id, major, "FIXED", "P-1.1 names the response", { force: true });
    const settled = await gateOf(run_id);
    assert.equal(settled.gate, "OPEN", JSON.stringify(settled.reasons));
    assert.deepEqual(runtimeClaim(settled, major), buildObligation(major));
  });
}

const UNPINNED_NOTED = reviewPlan({ extra: NOTES });

async function judgedByTwoLanes(name, lostLane, params) {
  const { run_id, plan } = await R.startReview(name, { text: NOTED, ...params });
  await R.returnReviews(run_id, sha256(NOTED));
  const [id] = await R.pinnedFindings(run_id, 1);
  await R.recordRevision(run_id, plan, UNPINNED_NOTED);
  for (const lane of ["claude", "codex"]) {
    const line = lane === lostLane ? 3 : lineOf(UNPINNED_NOTED, SECOND);
    await R.attest(run_id, id, "FIXED", `plan:${line}`, { lane, snapshot: sha256(UNPINNED_NOTED) });
  }
  assert.equal((await gateOf(run_id)).gate, "OPEN");
  return { run_id, plan, id };
}

for (const gate_rule of ["verdict", "consensus"]) {
  for (const [name, when, lostLane, withdrawnFirst, pins] of [
    ["before-pin", "before the edit, which restores the pin", "claude", true, PINS_SECTION],
    ["after-pin", "after the edit, which restores the pin", "codex", false, PINS_SECTION],
    ["after", "after the edit, which restores no pin", "codex", false, ""],
  ]) {
    test(`P-1.11 the ${gate_rule} gate holds for a new verdict when the newer of two lanes withdraws ${when}`, async () => {
      const { run_id, plan, id } = await judgedByTwoLanes(`withdrawn-${name}-${gate_rule}`, lostLane, { gate_rule });
      const withdraw = async () => {
        await R.attest(run_id, id, "CANNOT-VERIFY", "the plan could not be read", { force: true });
        return gateOf(run_id);
      };
      const assertHeld = (gate) => {
        assert.equal(gate.gate, "HELD");
        assert.deepEqual(runtimeClaim(gate, id), { claim: id, status: "pending", evidence_id: null, reason: "awaiting fix verification" });
      };
      if (withdrawnFirst) assert.equal((await withdraw()).gate, "OPEN");
      const edited = reviewPlan({ body: "GET / answers without a body.", extra: pins + NOTES });
      assertHeld(await R.recordRevision(run_id, plan, edited));
      if (!withdrawnFirst) assertHeld(await withdraw());
      assert.equal(await attestIsOffered(run_id, id), true);

      await R.attest(run_id, id, "FIXED", `plan:${lineOf(edited, SECOND)}`, { snapshot: sha256(edited), force: true });
      const settled = await gateOf(run_id);
      assert.equal(settled.gate, "OPEN", JSON.stringify(settled.reasons));
      assert.deepEqual(runtimeClaim(settled, id), pins
        ? { claim: id, status: "pending", evidence_id: null, build_obligation: PIN }
        : { claim: id, status: "plan_citation", evidence_id: null });
    });
  }
}

for (const gate_rule of ["verdict", "consensus"]) {
  for (const when of ["before", "after"]) {
    test(`P-1.11 the ${gate_rule} gate holds for a new verdict when a lane withdraws its second answer ${when} the edit`, async () => {
      const { run_id, plan } = await R.startReview(`second-answer-${when}-${gate_rule}`, { text: NOTED, gate_rule });
      const snapshot = sha256(UNPINNED_NOTED);
      await R.returnReviews(run_id, sha256(NOTED));
      const [id] = await R.pinnedFindings(run_id, 1);
      await R.recordRevision(run_id, plan, UNPINNED_NOTED);
      const withdraw = (params) => R.attest(run_id, id, "CANNOT-VERIFY", "the plan could not be read", params);
      await R.attest(run_id, id, "FIXED", "plan:3 names the body", { lane: "claude", snapshot });
      await withdraw();
      await R.attest(run_id, id, "FIXED", `plan:${lineOf(UNPINNED_NOTED, SECOND)}`, { snapshot, force: true });
      assert.equal((await gateOf(run_id)).gate, "OPEN");

      if (when === "before") await withdraw({ force: true });
      const edited = reviewPlan({ body: "GET / answers without a body.", extra: NOTES });
      await R.recordRevision(run_id, plan, edited);
      if (when === "after") await withdraw({ force: true });

      const gate = await gateOf(run_id);
      assert.equal(gate.gate, "HELD");
      assert.deepEqual(runtimeClaim(gate, id), { claim: id, status: "pending", evidence_id: null, reason: "awaiting fix verification" });
      assert.equal(await attestIsOffered(run_id, id), true);

      await R.attest(run_id, id, "FIXED", `plan:${lineOf(edited, SECOND)}`, { snapshot: sha256(edited), force: true });
      const settled = await gateOf(run_id);
      assert.equal(settled.gate, "OPEN", JSON.stringify(settled.reasons));
    });
  }
}

test("P-1.11 a verdict older than the one whose line is gone does not close the task that asks for a new one", async () => {
  const { run_id, plan, id } = await judgedByTwoLanes("p111-older-task", "codex");
  const [other] = await R.receiptFindings(run_id, 1);
  const edited = reviewPlan({ body: "GET / answers without a body.", extra: NOTES });
  await R.recordRevision(run_id, plan, edited);
  const task = await R.assignAttest(run_id, [id, other], { lane: "claude" });
  const { attest_task_open } = await R.attest(run_id, other, "FIXED", "plan:3 names the response", { lane: "claude", snapshot: sha256(edited) });
  assert.deepEqual(attest_task_open, { task_id: task.task_id, finding_ids: [id, other], remaining: [id] });
});

const linkInto = (run_id, survivor, duplicate, params = {}) =>
  R.call("link_duplicate", { run_id, finding_id: duplicate, duplicate_of: survivor, reason: "same root cause", force: true, ...params });

for (const gate_rule of ["verdict", "consensus"]) {
  for (const [name, when, order] of [
    ["linked-before", "after the link and before the edit", ["link", "withdraw", "edit"]],
    ["linked-after", "after the link and after the edit", ["link", "edit", "withdraw"]],
    ["unlinked", "on the surviving finding before the link", ["withdraw", "link", "edit"]],
  ]) {
    test(`P-1.11 the ${gate_rule} gate holds for a new verdict when the lane that judged a merged finding withdraws ${when}`, async () => {
      const { run_id, plan } = await R.startReview(`${name}-${gate_rule}`, { text: UNPINNED_NOTED, gate_rule });
      const snapshot = sha256(UNPINNED_NOTED);
      const edited = reviewPlan({ body: "GET / answers without a body.", extra: NOTES });
      await R.returnReviews(run_id, snapshot);
      const survivor = await R.addFinding(run_id);
      const duplicate = await R.addFinding(run_id);
      for (const id of [survivor, duplicate]) await R.adoptOnReceipt(run_id, id);
      await R.attest(run_id, survivor, "FIXED", "plan:3 names the body", { lane: "claude", snapshot });
      await R.attest(run_id, duplicate, "FIXED", `plan:${lineOf(UNPINNED_NOTED, SECOND)}`, { snapshot });
      assert.equal((await gateOf(run_id)).gate, "OPEN");

      const steps = {
        link: async () => linkInto(run_id, survivor, duplicate, { evidence: await R.claimCheck(run_id, duplicate) }),
        edit: () => R.recordRevision(run_id, plan, edited),
        withdraw: () => R.attest(run_id, survivor, "CANNOT-VERIFY", "the plan could not be read", { force: true }),
      };
      for (const step of order) await steps[step]();

      const gate = await gateOf(run_id);
      assert.equal(gate.gate, "HELD");
      assert.deepEqual([runtimeClaim(gate, survivor).status, runtimeClaim(gate, survivor).reason], ["pending", "awaiting fix verification"]);
      assert.equal(await attestIsOffered(run_id, survivor), true);

      await R.attest(run_id, survivor, "FIXED", `plan:${lineOf(edited, SECOND)}`, { snapshot: sha256(edited), force: true });
      const settled = await gateOf(run_id);
      assert.equal(settled.gate, "OPEN", JSON.stringify(settled.reasons));
    });
  }
}

test("P-1.11 the consensus gate holds when the only lane that judged a merged finding on a live pin withdraws on the surviving one", async () => {
  const { run_id } = await R.startReview("linked-live-pin", { gate_rule: "consensus" });
  await R.returnReviews(run_id, GATED);
  const survivor = await R.addFinding(run_id);
  const duplicate = await R.addFinding(run_id);
  for (const id of [survivor, duplicate]) await R.adoptOnPin(run_id, id);
  await R.attest(run_id, duplicate, "FIXED", "P-1.1 names the response");
  await linkInto(run_id, survivor, duplicate);
  assert.equal((await gateOf(run_id)).gate, "OPEN");

  await R.attest(run_id, survivor, "CANNOT-VERIFY", "the plan could not be read", { force: true });
  const gate = await gateOf(run_id);
  assert.equal(gate.gate, "HELD");
  assert.equal(heldOn(gate, survivor), true);
});

for (const stance of ["NOT-FIXED", "PARTIAL"]) {
  test(`P-1.11 the consensus gate stays held on the ${stance} of a merged finding when its lane answers CANNOT-VERIFY on the surviving one`, async () => {
    const { run_id } = await R.startReview(`linked-${stance.toLowerCase()}`, { gate_rule: "consensus" });
    await R.returnReviews(run_id, GATED);
    const survivor = await R.addFinding(run_id);
    const duplicate = await R.addFinding(run_id);
    for (const id of [survivor, duplicate]) await R.adoptOnPin(run_id, id);
    await R.attest(run_id, survivor, "FIXED", "P-1.1 names the response", { lane: "claude" });
    await R.attest(run_id, duplicate, stance, "plan:3 does not name the whole response");
    await linkInto(run_id, survivor, duplicate);
    const assertHeld = (gate) => {
      assert.equal(gate.gate, "HELD");
      const held = gate.unresolved_must_fix.filter((entry) => entry.startsWith(`${survivor}(`));
      assert.equal(held.length, 1, JSON.stringify(gate.unresolved_must_fix));
      assert.ok(held[0].includes(`fix ${stance} per codex`), held[0]);
    };
    assertHeld(await gateOf(run_id));

    await R.attest(run_id, survivor, "CANNOT-VERIFY", "the plan could not be read", { force: true });
    assertHeld(await gateOf(run_id));

    await R.attest(run_id, survivor, "FIXED", "P-1.1 names the response", { force: true });
    const settled = await gateOf(run_id);
    assert.equal(settled.gate, "OPEN", JSON.stringify(settled.reasons));
  });
}
