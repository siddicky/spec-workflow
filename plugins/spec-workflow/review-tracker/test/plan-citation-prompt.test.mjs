import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { claimsOf, createNewRulesBuild, drivers, execRules, makeRepo, write } from "./helpers/realign.mjs";
import { PIN, lineOf, reviewPlan, setupPlanReviews, sha256 } from "./helpers/plan-review.mjs";

const R = await setupPlanReviews("rt-plan-prompt-");
after(R.cleanup);

const PLAN = reviewPlan();
const UNPINNED = reviewPlan({ extra: "" });
const EDITED = reviewPlan({ body: "GET / answers with the whole body." });
const STEPS_LINE = lineOf(PLAN, "## Steps");

const CITE_LINES = "cite its lines in every verdict, as plan:<line>";
const HOLDING_LINES = "Cite the lines that hold the fix: a FIXED counts only while those lines stand";
const DEPLOYMENT = "This run has a deployment";
const RECEIPT_PARAGRAPH = `${DEPLOYMENT}: a CONFIRM, REFUTE or FIXED line counts only when its evidence cites the E- id of an OrbStack receipt (run_claim_check) on the current review target, verbatim. CANNOT-VERIFY needs none.`;
const USE_RECEIPT = "Before recording an attestation, use a current receipt for the chosen stance. FIXED needs a contradicted replay of the baseline assertion or the build's verified finding-check receipt.";
const ADJUDICATE_NEEDS = "For an existing behavior, resolve the applicable runtime_evidence entry before adjudication. For a proposed behavior, bind a pin in the gated plan.";
const MARKED_NEEDS = " This finding is marked coverage: evidence that cites a line of the plan as it stands now, plan:<line>, also adopts it, with no receipt.";

const noReceiptSection = (id, line) =>
  `No receipt is needed: this fix is judged on the plan. Read the plan as it stands now and ${CITE_LINES}. ${HOLDING_LINES}. E.g. "ATTEST ${id}: PARTIAL — plan:${line} <what the line says>".`;
const fixesWithNoPin = (...ids) =>
  `Fixes with no pin: ${ids.join(", ")}; no receipt is needed, so read the plan as it stands now and ${CITE_LINES}. ${HOLDING_LINES}.`;
const replaySentence = (id, receipt) =>
  `A FIXED line needs a replay of the adoption command ${receipt} with run_claim_check (claim ${id}, verdict contradicted, the line it prints now as expected, which must differ from the adoption line); cite the new E- id.`;

const promptOf = async (run_id, ids) => {
  const task = await R.assignAttest(run_id, ids);
  return { task, prompt: fs.readFileSync(task.prompt_file, "utf8") };
};
const sectionOf = (prompt, id) => prompt.split(/^(?=## )/m).find((part) => part.startsWith(`## ${id} `)).trimEnd();
const deploymentParagraphs = (prompt) => prompt.split("\n\n").filter((part) => part.includes(DEPLOYMENT));
const findingOf = async (run_id, id) => (await R.call("get_run", { run_id })).findings.find((f) => f.id === id);
const stepsOf = async (run_id, tool) => (await R.call("next_action", { run_id })).now.filter((step) => step.tool === tool);
const attestStep = async (run_id) => {
  const steps = (await stepsOf(run_id, "assign_task")).filter((step) => step.args.kind === "attest");
  assert.equal(steps.length, 1);
  return steps[0];
};
const adjudicateStep = async (run_id, id) => (await stepsOf(run_id, "adjudicate")).find((step) => step.args.finding_id === id);

async function returnedReview(name, { text = PLAN, ...params } = {}) {
  const review = await R.startReview(name, { text, ...params });
  await R.returnReviews(review.run_id, sha256(text));
  return review;
}

function assertAsksForPlanLines(prompt, id, line) {
  for (const part of [CITE_LINES, HOLDING_LINES]) assert.ok(prompt.includes(part), prompt);
  for (const part of ["run_claim_check", "E- id", DEPLOYMENT, "replay"]) assert.ok(!prompt.includes(part), `${part}: ${prompt}`);
  assert.ok(sectionOf(prompt, id).endsWith(noReceiptSection(id, line)), prompt);
}

test("P-3.1 the attest prompt asks for plan lines and no receipt on an adopted finding with no pin", async () => {
  const { run_id } = await R.startReview("p31");
  const [id] = await R.receiptFindings(run_id, 1);
  assertAsksForPlanLines((await promptOf(run_id, [id])).prompt, id, STEPS_LINE);
});

test("P-3.1 the attest prompt asks for plan lines on a finding whose pin is gone", async () => {
  const { run_id, plan } = await returnedReview("p31-gone");
  const [id] = await R.pinnedFindings(run_id, 1);
  write(plan, UNPINNED);
  await R.call("next_cycle", { run_id, snapshot: sha256(UNPINNED), artifact_path: plan });
  assert.equal((await findingOf(run_id, id)).runtime_obligation, PIN);
  assertAsksForPlanLines((await promptOf(run_id, [id])).prompt, id, lineOf(UNPINNED, "## Steps"));
});

test("P-3.1 the attest prompt asks for plan lines on a finding adopted on a plan line", async () => {
  const { run_id } = await R.startReview("p31-coverage");
  const id = await R.addFinding(run_id, { coverage: true });
  await R.call("adjudicate", { run_id, finding_id: id, disposition: "ADOPTED", evidence: "plan:3 names no body", cycle_fixed: 1 });
  assertAsksForPlanLines((await promptOf(run_id, [id])).prompt, id, STEPS_LINE);
});

test("P-3.2 the example line of the prompt is recorded as it stands, and with the two other stances", async () => {
  const { run_id } = await R.startReview("p32");
  const ids = await R.receiptFindings(run_id, 3);
  for (const [i, stance] of ["PARTIAL", "FIXED", "NOT-FIXED"].entries()) {
    const { task, prompt } = await promptOf(run_id, [ids[i]]);
    const example = prompt.match(/E\.g\. "(ATTEST [^"]+)"/)[1];
    write(task.output_file, `${example.replace("PARTIAL", stance)}\n`);
    const { applied, rejected } = await R.call("record_result", { run_id, lane: "codex", kind: "attest", task_id: task.task_id, exit_code: 0 });
    assert.deepEqual([applied, rejected], [[`${ids[i]}:${stance}`], []]);
    assert.deepEqual((await R.attestationsOf(run_id, ids[i])).map((a) => [a.stance, a.evidence, a.plan_citation]),
      [[stance, `plan:${STEPS_LINE} <what the line says>`, true]]);
  }
});

test("P-3.2 the example names the real Steps heading, and line 1 of a plan that has none", async () => {
  const fenced = reviewPlan({ body: "```\n## Steps\n```" });
  const heading = fenced.split("\n").lastIndexOf("## Steps") + 1;
  assert.notEqual(heading, lineOf(fenced, "## Steps"));
  for (const [name, text, line] of [["p32-fenced", fenced, heading], ["p32-none", "# A plan in prose\n\nGET / answers with the body.\n", 1]]) {
    const { run_id } = await R.startReview(name, { text });
    const [id] = await R.receiptFindings(run_id, 1);
    const { task, prompt } = await promptOf(run_id, [id]);
    assertAsksForPlanLines(prompt, id, line);
    const { applied, rejected } = await R.recordAttest(run_id, task, [[id, "FIXED", `plan:${line} <what the line says>`]]);
    assert.deepEqual([applied, rejected], [[`${id}:FIXED`], []]);
  }
});

test("P-3.3 next_action asks for plan lines and lists no receipt for a landed fix with no pin", async () => {
  const { run_id } = await returnedReview("p33");
  const [id] = await R.receiptFindings(run_id, 1);
  const step = await attestStep(run_id);
  assert.deepEqual(step.args.finding_ids, [id]);
  assert.deepEqual(step.runtime_evidence, []);
  assert.equal(step.evidence_guidance, fixesWithNoPin(id));
  assert.ok(!step.evidence_guidance.includes("use a current receipt"));
});

test("P-3.3 next_action keeps the pin guidance beside the fixes with no pin", async () => {
  const { run_id } = await returnedReview("p33-mixed");
  const [pinned] = await R.pinnedFindings(run_id, 1);
  const unpinned = await R.receiptFindings(run_id, 2);
  const step = await attestStep(run_id);
  assert.deepEqual(step.args.finding_ids, [pinned, ...unpinned]);
  assert.deepEqual(step.runtime_evidence, []);
  assert.equal(step.evidence_guidance,
    `Bound to a pin of the plan: ${pinned} (${PIN}); no receipt is needed or possible, because the plan is not in the container, so read the plan as it stands now and ${CITE_LINES}. ${fixesWithNoPin(...unpinned)}`);
});

test("P-3.3 next_action asks for a receipt as today where a plan line would be refused", async () => {
  const edited = await returnedReview("p33-edited");
  const pullRequest = await returnedReview("p33-pr", { skeleton_stage: "pr" });
  for (const { run_id, plan } of [edited, pullRequest]) {
    const [id] = await R.receiptFindings(run_id, 1);
    if (run_id === edited.run_id) write(plan, EDITED);
    const step = await attestStep(run_id);
    assert.deepEqual(step.runtime_evidence.map((entry) => entry.finding_id), [id]);
    assert.equal(step.evidence_guidance, USE_RECEIPT);
  }
});

test("P-3.4 next_action offers a plan line only for an open finding whose every report is marked", async () => {
  const { run_id, plan } = await returnedReview("p34");
  const marked = await R.addFinding(run_id, { coverage: true });
  const unmarked = await R.addFinding(run_id);
  const mixed = await R.addFinding(run_id, { coverage: true });
  await R.addFinding(run_id, { duplicate_of: mixed, lane: "claude", evidence: await R.claimCheck(run_id, mixed) });

  assert.equal((await adjudicateStep(run_id, marked)).needs, ADJUDICATE_NEEDS + MARKED_NEEDS);
  for (const id of [unmarked, mixed]) assert.equal((await adjudicateStep(run_id, id)).needs, ADJUDICATE_NEEDS);

  write(plan, EDITED);
  assert.equal((await adjudicateStep(run_id, marked)).needs, ADJUDICATE_NEEDS);
});

test("P-3.4 next_action offers no plan line on a pull request review", async () => {
  const { run_id } = await returnedReview("p34-pr", { skeleton_stage: "pr" });
  const id = await R.addFinding(run_id, { coverage: true });
  assert.equal((await adjudicateStep(run_id, id)).needs, ADJUDICATE_NEEDS);
});

test("P-3.5 the receipt paragraph names the open finding only", async () => {
  const { run_id } = await R.startReview("p35");
  const open = await R.addFinding(run_id);
  const [adopted] = await R.receiptFindings(run_id, 1);
  const { prompt } = await promptOf(run_id, [open, adopted]);
  assert.deepEqual(deploymentParagraphs(prompt), [`For ${open}: ${RECEIPT_PARAGRAPH}`]);
  assert.ok(sectionOf(prompt, open).includes(`\`ATTEST ${open}: CONFIRM|REFUTE|CANNOT-VERIFY — evidence\``), prompt);
  assert.ok(!sectionOf(prompt, open).includes("plan:<line>"), prompt);
  assert.ok(sectionOf(prompt, adopted).includes(noReceiptSection(adopted, STEPS_LINE)), prompt);
});

test("P-3.5 a pinned finding keeps its section, and an open finding alone keeps the paragraph without a prefix", async () => {
  const { run_id } = await R.startReview("p35-pinned");
  const open = await R.addFinding(run_id);
  const [pinned] = await R.pinnedFindings(run_id, 1);
  const [unpinned] = await R.receiptFindings(run_id, 1);

  const assertPinnedSection = (prompt) => {
    const section = sectionOf(prompt, pinned);
    assert.ok(section.includes(`bound to pin ${PIN} of the plan. No receipt is needed or possible`), prompt);
    assert.ok(!section.includes("Cite the lines that hold the fix"), prompt);
  };
  const { prompt: all } = await promptOf(run_id, [open, pinned, unpinned]);
  assert.deepEqual(deploymentParagraphs(all), [`For ${open}: ${RECEIPT_PARAGRAPH}`]);
  assertPinnedSection(all);
  const { prompt: adopted } = await promptOf(run_id, [pinned, unpinned]);
  assert.deepEqual(deploymentParagraphs(adopted), []);
  assertPinnedSection(adopted);
  const { prompt: alone } = await promptOf(run_id, [open]);
  assert.deepEqual(deploymentParagraphs(alone), [RECEIPT_PARAGRAPH]);
});

async function assertReceiptPromptAsToday(run_id, id) {
  const { prompt } = await promptOf(run_id, [id]);
  assert.deepEqual(deploymentParagraphs(prompt), [RECEIPT_PARAGRAPH]);
  assert.ok(sectionOf(prompt, id).endsWith(replaySentence(id, (await findingOf(run_id, id)).runtime_disposition)), prompt);
  assert.ok(!prompt.includes("plan:<line>"), prompt);
}

test("P-3.6 the attest prompt keeps its receipt rule on a pull request review and beside an unrecorded plan edit", async () => {
  const pullRequest = await R.startReview("p36-pr", { skeleton_stage: "pr" });
  const [reviewed] = await R.receiptFindings(pullRequest.run_id, 1);
  await assertReceiptPromptAsToday(pullRequest.run_id, reviewed);

  const edited = await R.startReview("p36-edited");
  const [id] = await R.receiptFindings(edited.run_id, 1);
  write(edited.plan, EDITED);
  await assertReceiptPromptAsToday(edited.run_id, id);
});

test("P-3.6 the attest prompt of a wave gate keeps its receipt rule", async () => {
  const D = drivers(R.tools);
  R.docker.setControl({ exec: execRules(claimsOf({ steps: 1 })) });
  const repo = makeRepo(R.env.root, "p36-build", { stateDir: R.env.stateDir });
  const build = await createNewRulesBuild(R.tools, R.env.root, { name: "p36-build", repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: build.run_id, candidates: ["T-1"] });
  const executor = path.join(R.env.root, "executor.sh");
  write(executor, "#!/bin/sh\nmkdir -p src\necho created > src/f1.txt\ngit add src/f1.txt\ngit -c commit.gpgsign=false commit -qm 'add f1'\n");
  fs.chmodSync(executor, 0o755);
  const { lane } = await D.iterate(build, "T-1", executor);
  await D.attest(build, lane.lane_id, "T-1");
  assert.equal((await D.merge(build)).all_checks_passed, true);
  const { gate_run_id } = await D.call("open_wave_gate", { run_id: build.run_id });
  const [id] = await R.receiptFindings(gate_run_id, 1);
  await assertReceiptPromptAsToday(gate_run_id, id);
});
