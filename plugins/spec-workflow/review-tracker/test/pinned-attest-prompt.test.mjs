import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot, makeRepo, installFakeDocker, write, planText } from "./helpers/realign.mjs";

const root = tmpRoot("rt-pinned-prompt-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
const { tools } = await import("../server/review-tracker.mjs");
const docker = installFakeDocker(root);

const LANE = "codex";
const PIN = "- P-1.1 GET / serves the body";
const MENTIONS = "## Notes\n\n- P-1.1 was added in review\n\n```\n## Pins\n- P-1.1 a quoted pin\n```\n\n";
const PLAN = planText({ steps: 1, extra: `\n${MENTIONS}## Pins\n\n- P-1.2 GET / answers 200, unlike P-1.1\n${PIN}\n- P-1.1 a second declaration\n` });
const PIN_LINE = PLAN.split("\n").indexOf(PIN) + 1;
const RECEIPT_RULE = "This run has a deployment: a CONFIRM, REFUTE or FIXED line counts only when its evidence cites the E- id of an OrbStack receipt (run_claim_check) on the current review target, verbatim. CANNOT-VERIFY needs none.";
const PIN_RULE = "No receipt is needed or possible: the plan is not in the container.";
const CITE_RULE = "cite its lines in every verdict, as plan:<line>";
const NEXT_ACTION_RECEIPT_RULE = "Before recording an attestation, use a current receipt for the chosen stance. FIXED needs a contradicted replay of the baseline assertion or the build's verified finding-check receipt.";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

async function planReview(name) {
  const repo = makeRepo(root, name, { stateDir, files: { "src/server.js": "export const body = null;\n" } });
  const plan = path.join(repo, ".claude", "specs", "body.plan.md");
  write(plan, PLAN);
  const run = await tools.create_run.run({
    name, base_dir: path.join(root, "reviews", name), artifact_path: plan, snapshot: sha256(PLAN),
    lanes: [LANE], runtime: {}, runtime_repo: repo, confirmation_scope: "full", convergence_check: false, review_contract_version: 0,
  });
  assert.equal(run.runtime_skipped, undefined);
  return { run_id: run.run_id, plan };
}

const addFinding = async (run_id, description) => (await tools.ledger_add.run({ run_id, severity: "MAJOR", description })).id;

async function pinnedFinding(run_id) {
  const id = await addFinding(run_id, "the plan omits the body");
  await tools.adjudicate.run({ run_id, finding_id: id, disposition: "ADOPTED", runtime_obligation: "P-1.1", cycle_fixed: 1 });
  return id;
}

async function receiptFinding(run_id) {
  const id = await addFinding(run_id, "GET / serves no body");
  const line = `${id}: no body`;
  docker.setControl({ exec: [{ when: `echo ${line}`, stdout: `${line}\n` }] });
  const deployment = await tools.start_deployment.run({ run_id });
  const receipt = await tools.run_claim_check.run({
    run_id, deployment_id: deployment.deployment_id, claim: id, service: "web", argv: ["echo", line], expected: line, observation: "the body is absent",
  });
  await tools.stop_deployment.run({ run_id, deployment_id: deployment.deployment_id });
  await tools.adjudicate.run({ run_id, finding_id: id, disposition: "ADOPTED", evidence: receipt.evidence_id, cycle_fixed: 1 });
  return { id, receipt: receipt.evidence_id };
}

async function attestTask(run_id, finding_ids) {
  const task = await tools.assign_task.run({ run_id, lane: LANE, kind: "attest", finding_ids });
  assert.equal(task.prompt_rendered, true);
  return { task, prompt: fs.readFileSync(task.prompt_file, "utf8") };
}

const paragraphs = (prompt) => prompt.trimEnd().split("\n\n");
const sectionOf = (prompt, id) => prompt.split(/^(?=## )/m).find((section) => section.startsWith(`## ${id} `));
const replaySentence = (id, receipt) =>
  `A FIXED line needs a replay of the adoption command ${receipt} with run_claim_check (claim ${id}, verdict contradicted, the line it prints now as expected, which must differ from the adoption line); cite the new E- id.`;

function passage(text, start, end) {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, start);
  const to = text.indexOf(end, from + start.length);
  assert.notEqual(to, -1, end);
  return text.slice(from, to);
}

test("P-6.1 the prompt for a pinned finding names the pin, asks for plan lines and has no receipt rule", async () => {
  const { run_id } = await planReview("p61");
  const id = await pinnedFinding(run_id);
  const { prompt } = await attestTask(run_id, [id]);
  const section = sectionOf(prompt, id);
  assert.ok(section.includes(
    `This finding is bound to pin P-1.1 of the plan. ${PIN_RULE} Read the plan as it stands now and ${CITE_RULE}, e.g. "ATTEST ${id}: PARTIAL — plan:${PIN_LINE} <what the line says>".`), section);
  assert.doesNotMatch(prompt, /This run has a deployment|run_claim_check/);
});

test("P-6.1 the spec-ralplan skill attests a fix bound to a pin from plan lines and scopes the replay rule", () => {
  const text = fs.readFileSync(new URL("../../skills/spec-ralplan/SKILL.md", import.meta.url), "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const evidence = passage(text, "## Local deployment evidence", "**Two-sided adoption checks.**");
  const attestStep = passage(text.slice(text.indexOf("### Combo and adversary")), "\n6. ", "\n7. ");
  for (const section of [evidence, attestStep]) {
    assert.match(section, /fix bound to a (plan )?pin is attested from the plan text/);
    assert.match(section, /FIXED, PARTIAL and NOT-FIXED all [^.]*`plan:<line>`[^.]* no receipt/);
    assert.match(section, /the plan is never in the container, committed or not/);
  }
  const twoSided = passage(text, "**Two-sided adoption checks.**", "\n\n");
  assert.match(twoSided, /For a finding adopted on a receipt, not for one bound to a plan pin[^.]*, a FIXED attestation replays that receipt/);
  assert.ok(!twoSided.includes("A FIXED attestation replays the adoption receipt and must"));
});

test("P-6.2 with pinned and unpinned findings the receipt rule names the unpinned ones only", async () => {
  const { run_id } = await planReview("p62");
  const pinned = await pinnedFinding(run_id);
  const { id: unpinned, receipt } = await receiptFinding(run_id);
  assert.deepEqual([pinned, unpinned], ["F-001", "F-002"]);
  const { prompt } = await attestTask(run_id, [pinned, unpinned]);
  assert.deepEqual(paragraphs(prompt).filter((p) => p.includes("This run has a deployment")), [`For F-002: ${RECEIPT_RULE}`]);
  assert.ok(sectionOf(prompt, pinned).includes("bound to pin P-1.1"));
  assert.ok(sectionOf(prompt, pinned).includes(CITE_RULE));
  assert.ok(!sectionOf(prompt, pinned).includes("run_claim_check"));
  assert.ok(sectionOf(prompt, unpinned).includes(replaySentence(unpinned, receipt)));
  assert.ok(!sectionOf(prompt, unpinned).includes(CITE_RULE));

  const open = await addFinding(run_id, "GET / may be slow");
  const three = await attestTask(run_id, [open, pinned, unpinned]);
  assert.ok(paragraphs(three.prompt).includes(`For F-003, F-002: ${RECEIPT_RULE}`));
});

test("P-6.3 the example line of the prompt is recorded as it stands and with FIXED and NOT-FIXED", async () => {
  for (const stance of ["PARTIAL", "FIXED", "NOT-FIXED"]) {
    const { run_id } = await planReview(`p63-${stance.toLowerCase()}`);
    const id = await pinnedFinding(run_id);
    const { task, prompt } = await attestTask(run_id, [id]);
    const [, example] = prompt.match(/"(ATTEST F-\d+: PARTIAL — plan:\d+ [^"\n]*)"/);
    write(task.output_file, `${example.replace("PARTIAL", stance)}\n`);
    const result = await tools.record_result.run({ run_id, lane: LANE, kind: "attest", task_id: task.task_id, exit_code: 0 });
    assert.deepEqual(result.rejected, []);
    assert.deepEqual(result.applied, [`${id}:${stance}`]);
  }
});

test("P-6.4 the prompt of a runtime run with only unpinned findings is unchanged", async () => {
  const { run_id, plan } = await planReview("p64");
  const { id, receipt } = await receiptFinding(run_id);
  const { prompt } = await attestTask(run_id, [id]);
  assert.equal(prompt, `# Cross-examination (cycle 1)

Check each finding below against ${plan} (revision ${sha256(PLAN)}). Read or run what you need; do not trust the description.

${RECEIPT_RULE}

## ${id} (MAJOR, ADOPTED)

GET / serves no body

Answer \`ATTEST ${id}: FIXED|PARTIAL|NOT-FIXED — evidence\` (its fix has landed: does the original claim still hold?).
${replaySentence(id, receipt)}

## Output

One line per finding, each on its own line starting at column 1, exactly:

\`ATTEST F-NNN: STANCE — evidence\`

STANCE is CONFIRM, REFUTE or CANNOT-VERIFY for an open finding and FIXED, PARTIAL or NOT-FIXED for an adopted one. A REFUTE needs evidence.
`);
});

test("rendering the prompt reads the plan once for any number of pinned findings", async () => {
  const { run_id, plan } = await planReview("single-read");
  const ids = [await pinnedFinding(run_id), await pinnedFinding(run_id), await pinnedFinding(run_id)];
  const real = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = function (file, ...rest) {
    if (String(file) === plan) reads++;
    return real.call(this, file, ...rest);
  };
  try {
    await tools.assign_task.run({ run_id, lane: LANE, kind: "attest", finding_ids: ids });
  } finally {
    fs.readFileSync = real;
  }
  assert.equal(reads, 1);
});

async function returnedReview(run_id) {
  const prompt = path.join(root, `${run_id}-review.md`);
  write(prompt, "review the plan\n");
  const task = await tools.assign_task.run({ run_id, lane: LANE, prompt_file: prompt });
  write(task.output_file, "nothing to add\nVERDICT: SHIP\n");
  await tools.record_result.run({ run_id, lane: LANE, exit_code: 0 });
}

async function nextAttestStep(run_id) {
  const { now } = await tools.next_action.run({ run_id });
  const step = now.find((action) => action.tool === "assign_task" && action.args.kind === "attest");
  assert.ok(step, JSON.stringify(now));
  return step;
}

test("next_action asks for plan lines on pinned findings and keeps the receipt guidance for the others", async () => {
  const pinnedRun = await planReview("next-pinned");
  await returnedReview(pinnedRun.run_id);
  const only = await pinnedFinding(pinnedRun.run_id);
  const pinnedStep = await nextAttestStep(pinnedRun.run_id);
  assert.deepEqual(pinnedStep.args.finding_ids, [only]);
  assert.ok(pinnedStep.evidence_guidance.includes(`${only} (P-1.1)`));
  assert.ok(pinnedStep.evidence_guidance.includes(CITE_RULE));
  assert.ok(!pinnedStep.evidence_guidance.includes(NEXT_ACTION_RECEIPT_RULE));

  const mixedRun = await planReview("next-mixed");
  await returnedReview(mixedRun.run_id);
  const pinned = await pinnedFinding(mixedRun.run_id);
  const { id: unpinned } = await receiptFinding(mixedRun.run_id);
  const mixedStep = await nextAttestStep(mixedRun.run_id);
  assert.deepEqual(mixedStep.args.finding_ids, [pinned, unpinned]);
  assert.ok(mixedStep.evidence_guidance.includes(`${pinned} (P-1.1)`));
  assert.ok(mixedStep.evidence_guidance.includes(CITE_RULE));
  assert.ok(mixedStep.evidence_guidance.endsWith(` For ${unpinned}: ${NEXT_ACTION_RECEIPT_RULE}`), mixedStep.evidence_guidance);

  const receiptRun = await planReview("next-receipt");
  await returnedReview(receiptRun.run_id);
  await receiptFinding(receiptRun.run_id);
  assert.equal((await nextAttestStep(receiptRun.run_id)).evidence_guidance, NEXT_ACTION_RECEIPT_RULE);
});
