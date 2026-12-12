// On a run created with reachability_rules, a lane that rates a CRITICAL/MAJOR defect MINOR/NOTE (or EDGE) is never
// merged away: gate_status and reconcile_review list the disagreement, the lower-rated lane does not corroborate the
// defect, and adopting it needs a note that answers that lane. A run without the flag computes none of this.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, read } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-reach-disagreement-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions"),
});
const { tools, computeGate } = await import("../server/review-tracker.mjs");
const { newFinding, recordReport } = await import("../server/gate-model.mjs");

const STATIC = {
  argv: ["sh", "-c", "cd /app;f=$(sed -n '/export async function findMemberThreadCore/,/^}/p' messaging/member-start.ts);u=$(printf '%s' \"$f\" | grep -c 'viewPricesFor(deps, \\[req.userId\\])');g=$(printf '%s' \"$f\" | grep -ciE 'role|isFan|fanSide');echo \"find price reads by target id: $u; caller-role gates: $g\""],
  line: "find price reads by target id: 1; caller-role gates: 0",
};
const CURL = { argv: ["curl", "-s", "http://localhost:4000/x"], line: "price shown: 900" };
installFakeDocker(root, {
  exec: [
    { when: "findMemberThreadCore", stdout: `${STATIC.line}\n` },
    { when: "curl -s http://localhost:4000/x", stdout: `${CURL.line}\n` },
  ],
});
const CLAIM = { scope_kind: "requirement", scope_ref: "AC-7 / P-7.2", trigger: "a fan opens a thread", consequence: "the member's price is shown to the fan", evidence: "messaging/member-start.ts" };
const DESCRIPTION = "a fan sees the member's price";
const LANES = ["codex", { lane: "codex-attack", role: "discover" }, { lane: "claude-blind", role: "discover" }];
const STATIC_REFUSAL = /is a MAJOR adopted on E-[0-9a-f]+ only, a static code check/;

let runs = 0;
async function newRun({ flag, runtime = true, lanes = LANES }) {
  const name = `reach-disagreement-${++runs}`;
  const repo = makeRepo(root, name, { stateDir });
  const { run_id } = await tools.create_run.run({
    name, base_dir: repo, lanes, confirmation_scope: "full",
    ...(runtime ? { runtime: {} } : {}),
    ...(flag ? { reachability_rules: true } : {}),
  });
  return run_id;
}

async function receipt(run_id, claim, { argv, line }) {
  const dep = await tools.start_deployment.run({ run_id });
  try {
    const got = await tools.run_claim_check.run({ run_id, deployment_id: dep.deployment_id, claim, service: "web", argv, expected: line, observation: "fixture check", level: "unit" });
    assert.equal(got.outcome, "verified");
    return got.evidence_id;
  } finally {
    await tools.stop_deployment.run({ run_id, deployment_id: dep.deployment_id });
  }
}

const isRuntime = (run_id) => Boolean(read(tools.get_run.run({ run_id }).tracker_file).runtime);
const findingOf = (run_id, id) => read(tools.get_run.run({ run_id }).tracker_file).findings.find((f) => f.id === id);
const addRoot = (run_id) => tools.ledger_add.run({ run_id, severity: "MAJOR", description: DESCRIPTION, lane: "codex", ...CLAIM });
async function reReport(run_id, lane, severity, duplicate_of) {
  const evidence = isRuntime(run_id) ? await receipt(run_id, duplicate_of, CURL) : CLAIM.evidence;
  return tools.ledger_add.run({ run_id, severity, description: DESCRIPTION, lane, duplicate_of, ...CLAIM, evidence });
}

async function threeReports({ flag, runtime = true }) {
  const run_id = await newRun({ flag, runtime });
  const f = await addRoot(run_id);
  await reReport(run_id, "codex-attack", "MAJOR", f.id);
  await reReport(run_id, "claude-blind", "NOTE", f.id);
  return { run_id, id: f.id };
}

async function laneReturns(run_id, lane, finding) {
  const prompt = path.join(root, `prompt-${run_id}-${lane}.md`);
  fs.writeFileSync(prompt, "review");
  const task = await tools.assign_task.run({ run_id, lane, prompt_file: prompt });
  const reachability = { entry_point: "messaging/member-start.ts:40", callers: "fan thread route", preconditions: [{ state: "a fan opens a thread", ref: "messaging/member-start.ts:40" }] };
  const full = { local_id: "L1", description: DESCRIPTION, ...CLAIM, ...(finding.realism === "EXPECTED" ? { reachability } : {}), ...finding };
  const mustFix = ["CRITICAL", "MAJOR"].includes(full.severity) ? 1 : 0;
  const verdict = mustFix ? `VERDICT: FIX-FIRST (${mustFix} must-fix)` : "VERDICT: SHIP";
  fs.writeFileSync(task.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: "working tree", findings: [full] })}\n${verdict}\n`);
  await tools.record_result.run({ run_id, lane });
}

const consensusOf = (run_id, id) => tools.attest.run({ run_id, lane: "codex-attack", attestations: [{ finding_id: id, stance: "CANNOT-VERIFY", evidence: "not checked yet" }] }).applied[0].consensus;
const refusal = (fn) => {
  try { fn(); } catch (e) { return String(e.message); }
  throw new Error("the call was not refused");
};

test("P-3.1 gate_status lists F-001's MAJOR, MAJOR and NOTE reports as a rating disagreement", async () => {
  const { run_id, id } = await threeReports({ flag: true });
  const g = await tools.gate_status.run({ run_id });
  assert.deepEqual(g.rating_disagreements, [
    {
      finding_id: id,
      reports: [
        { lane: "codex", severity: "MAJOR", realism: null },
        { lane: "codex-attack", severity: "MAJOR", realism: null },
        { lane: "claude-blind", severity: "NOTE", realism: null },
      ],
    },
  ]);

  const plain = await threeReports({ flag: false });
  assert.equal(Object.hasOwn(await tools.gate_status.run({ run_id: plain.run_id }), "rating_disagreements"), false);
});

test("P-3.2 the NOTE lane is lower_rated_by, not independent_by, and cannot carry a no-evidence adoption", async () => {
  const { run_id, id } = await threeReports({ flag: true });
  const c = consensusOf(run_id, id);
  assert.deepEqual(c.lower_rated_by, ["claude-blind"]);
  assert.equal(c.independent_by.includes("claude-blind"), false);
  assert.deepEqual(c.independent_by, ["codex-attack"]);

  const flagged = await newRun({ flag: true, runtime: false });
  const f = await addRoot(flagged);
  await reReport(flagged, "claude-blind", "NOTE", f.id);
  const message = refusal(() => tools.adjudicate.run({ run_id: flagged, finding_id: f.id, disposition: "ADOPTED", note: "claude-blind's NOTE answered: the fan path is the default" }));
  assert.match(message, /no evidenced corroboration/);
  assert.equal(findingOf(flagged, f.id).disposition, null);

  const plain = await newRun({ flag: false, runtime: false });
  const g = await addRoot(plain);
  await reReport(plain, "claude-blind", "NOTE", g.id);
  tools.adjudicate.run({ run_id: plain, finding_id: g.id, disposition: "ADOPTED" });
  assert.equal(findingOf(plain, g.id).disposition, "ADOPTED");
});

test("P-3.3 adopting F-001 on a curl receipt needs a note that answers claude-blind", async () => {
  const { run_id, id } = await threeReports({ flag: true });
  const curl = await receipt(run_id, id, CURL);
  const message = refusal(() => tools.adjudicate.run({ run_id, finding_id: id, disposition: "ADOPTED", evidence: curl }));
  assert.ok(message.includes("claude-blind"), message);
  assert.ok(message.includes("note"), message);
  assert.equal(findingOf(run_id, id).disposition, null);

  tools.adjudicate.run({ run_id, finding_id: id, disposition: "ADOPTED", evidence: curl, note: "D1's NOTE answered: every fan thread takes this path" });
  const after = findingOf(run_id, id);
  assert.equal(after.disposition, "ADOPTED");
  assert.equal(after.runtime_disposition, curl);
  const g = await tools.gate_status.run({ run_id });
  assert.deepEqual(g.rating_disagreements, [
    {
      finding_id: id,
      reports: [
        { lane: "codex", severity: "MAJOR", realism: null },
        { lane: "codex-attack", severity: "MAJOR", realism: null },
        { lane: "claude-blind", severity: "NOTE", realism: null },
      ],
    },
  ]);
});

test("P-3.4 a note does not lift the static-receipt refusal", async () => {
  const { run_id, id } = await threeReports({ flag: true });
  const staticId = await receipt(run_id, id, STATIC);
  assert.throws(
    () => tools.adjudicate.run({ run_id, finding_id: id, disposition: "ADOPTED", evidence: staticId, note: "D1's NOTE answered: every fan thread takes this path" }),
    STATIC_REFUSAL,
  );
  assert.equal(findingOf(run_id, id).disposition, null);
});

test("P-3.5 an EXPECTED MAJOR and an EDGE MINOR reconciled to one finding are listed with both realism values", async () => {
  const run_id = await newRun({ flag: true });
  await laneReturns(run_id, "codex", { severity: "MAJOR", realism: "EXPECTED" });
  const f = await addRoot(run_id);
  await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: f.id, evidence: "new defect" }] });
  await laneReturns(run_id, "claude-blind", { severity: "MINOR", realism: "EDGE", signal: "a fan reports a wrong price" });
  await tools.reconcile_review.run({ run_id, lane: "claude-blind", resolutions: [{ local_id: "L1", disposition: "duplicate", finding_id: f.id, evidence: "same defect" }] });
  const g = await tools.gate_status.run({ run_id });
  assert.deepEqual(g.rating_disagreements, [
    {
      finding_id: f.id,
      reports: [
        { lane: "codex", severity: "MAJOR", realism: "EXPECTED" },
        { lane: "claude-blind", severity: "MINOR", realism: "EDGE" },
      ],
    },
  ]);
});

test("P-3.6 reconcile_review returns the disagreement its duplicate resolution keeps; an unflagged run returns none", async () => {
  for (const flag of [true, false]) {
    const run_id = await newRun({ flag, lanes: [{ lane: "claude-blind", role: "discover" }, "codex", { lane: "codex-attack", role: "discover" }] });
    await laneReturns(run_id, "codex", { severity: "MAJOR", realism: "EXPECTED" });
    const f = await addRoot(run_id);
    await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: f.id, evidence: "new defect" }] });
    await laneReturns(run_id, "claude-blind", { severity: "NOTE", realism: "EXPECTED" });
    await reReport(run_id, "claude-blind", "NOTE", f.id);
    const got = await tools.reconcile_review.run({ run_id, lane: "claude-blind", resolutions: [{ local_id: "L1", disposition: "duplicate", finding_id: f.id, evidence: "same defect" }] });
    if (flag) {
      assert.deepEqual(got.rating_disagreements, [
        {
          finding_id: f.id,
          reports: [
            { lane: "codex", severity: "MAJOR", realism: "EXPECTED" },
            { lane: "claude-blind", severity: "NOTE", realism: "EXPECTED" },
          ],
        },
      ]);
    } else {
      assert.equal(Object.hasOwn(got, "rating_disagreements"), false);
      const c = consensusOf(run_id, f.id);
      assert.ok(c.independent_by.includes("claude-blind"), JSON.stringify(c));
      assert.equal(Object.hasOwn(c, "lower_rated_by"), false);
    }
  }
});

test("apply_consensus leaves a defect with a lower-rated lane to the operator on a flagged run only", async () => {
  const flagged = await threeReports({ flag: true, runtime: false });
  const held = tools.apply_consensus.run({ run_id: flagged.run_id });
  assert.equal(held.adopted.includes(flagged.id), false);
  assert.ok(held.left_for_operator.some((line) => line.startsWith(flagged.id) && line.includes("claude-blind")), JSON.stringify(held.left_for_operator));
  assert.equal(findingOf(flagged.run_id, flagged.id).disposition, null);

  const plain = await threeReports({ flag: false, runtime: false });
  assert.deepEqual(tools.apply_consensus.run({ run_id: plain.run_id }).adopted, [plain.id]);
});

test("next_action routes a corroborated defect with a lower-rated lane to adjudicate, never to apply_consensus", async () => {
  const { run_id, id } = await threeReports({ flag: true, runtime: false });
  for (const lane of ["codex", "codex-attack", "claude-blind"]) {
    const prompt = path.join(root, `prompt-${run_id}-${lane}.md`);
    fs.writeFileSync(prompt, "review");
    const task = await tools.assign_task.run({ run_id, lane, prompt_file: prompt });
    fs.writeFileSync(task.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: "working tree", findings: [] })}\nVERDICT: SHIP\n`);
    await tools.record_result.run({ run_id, lane });
  }
  for (const lane of ["codex-attack", "claude-blind"])
    tools.attest.run({ run_id, lane, attestations: [{ finding_id: id, stance: "CONFIRM", evidence: "member-start.ts:40 reads the member's price for the fan" }] });
  const next = tools.next_action.run({ run_id });
  const steps = next.now.map((s) => s.then ?? s);
  assert.equal(steps.some((s) => s.tool === "apply_consensus"), false, JSON.stringify(next.now));
  assert.ok(steps.some((s) => s.tool === "adjudicate" && s.args.finding_id === id), JSON.stringify(next.now));
});

function memoryRun(lanes) {
  return { status: "open", mode: "adversary", gate_rule: "consensus", reachability_rules: true, cycle: 1, cycle_cap: 3, findings: [], lanes };
}
const reconciled = (findings, resolutions, verdict) => ({
  role: "discover", status: "returned",
  results: [{ cycle: 1, verdict, must_fix: 0, review_reconciliation: { findings, resolutions } }],
});

test("a lone EDGE duplicate does not corroborate a MAJOR whose original has no structured realism", () => {
  const state = memoryRun({
    codex: { role: "verify", status: "unassigned", results: [] },
    "claude-blind": reconciled(
      [{ local_id: "D1", severity: "MAJOR", realism: "EDGE", description: "A resumed build is refused", evidence: "resume.mjs:12" }],
      { D1: { disposition: "duplicate", finding_id: "F-001", evidence: "Same resume failure" } },
      "FIX-FIRST"),
  });
  const original = newFinding(state, { id: "F-001", lane: "codex", severity: "MAJOR", description: "A resumed build is refused" });
  recordReport(state, original, { lane: "claude-blind", cycle: 1, severity: "MAJOR", blind: true });

  assert.deepEqual(computeGate(state).uncorroborated_must_fix, [original.id]);
});

test("a lane's ledgered MAJOR and its reconciled NOTE both stay in the disagreement with another lane's NOTE", () => {
  const state = memoryRun({
    codex: reconciled(
      [{ local_id: "V1", severity: "NOTE", realism: "EXPECTED", description: "The summary omits a pending task", evidence: "summary.mjs:12" }],
      { V1: { disposition: "new", finding_id: "F-001", evidence: "Same omission; ledgered as MAJOR" } },
      "SHIP"),
    "claude-blind": { role: "discover", status: "unassigned", results: [] },
  });
  const original = newFinding(state, { id: "F-001", lane: "codex", severity: "MAJOR", description: "The summary omits a pending task" });
  recordReport(state, original, { lane: "claude-blind", cycle: 1, severity: "NOTE", blind: true });

  const gate = computeGate(state);
  assert.deepEqual(gate.unadjudicated_must_fix, [original.id]);
  const reports = gate.rating_disagreements.find((entry) => entry.finding_id === original.id)?.reports ?? [];
  assert.equal(reports.length, 3, JSON.stringify(reports));
  assert.ok(reports.some((r) => r.lane === "codex" && r.severity === "MAJOR"), JSON.stringify(reports));
  assert.ok(reports.some((r) => r.lane === "codex" && r.severity === "NOTE" && r.realism === "EXPECTED"), JSON.stringify(reports));
  assert.ok(reports.some((r) => r.lane === "claude-blind" && r.severity === "NOTE"), JSON.stringify(reports));
});

test("a NOTE dismissed with its defect still does not corroborate the defect a fresh MAJOR reopens", async () => {
  for (const dismissal of ["STALE", "ADJUDICATED-INVALID"]) {
    for (const reopen of ["re-report", "merge"]) {
      const run_id = await newRun({ flag: true, runtime: false });
      const f = await addRoot(run_id);
      await reReport(run_id, "claude-blind", "NOTE", f.id);
      tools.adjudicate.run({ run_id, finding_id: f.id, disposition: dismissal, note: "not reachable at this revision" });
      if (reopen === "re-report") await reReport(run_id, "codex-attack", "MAJOR", f.id);
      else {
        const fresh = await tools.ledger_add.run({ run_id, severity: "MAJOR", description: DESCRIPTION, lane: "codex-attack", ...CLAIM });
        tools.link_duplicate.run({ run_id, finding_id: fresh.id, duplicate_of: f.id, force: true });
      }
      const label = `${dismissal} reopened by ${reopen}`;

      const c = consensusOf(run_id, f.id);
      assert.equal(c.independent_by.includes("claude-blind"), false, label);
      assert.ok(c.lower_rated_by.includes("claude-blind"), label);

      const gate = await tools.gate_status.run({ run_id });
      const listed = gate.rating_disagreements.find((x) => x.finding_id === f.id);
      assert.ok(listed?.reports.some((r) => r.lane === "claude-blind" && r.severity === "NOTE"), label);

      const settled = tools.apply_consensus.run({ run_id });
      assert.equal(settled.adopted.includes(f.id), false, label);
      assert.notEqual(findingOf(run_id, f.id).disposition, "ADOPTED", label);
    }
  }
});

test("a blind MINOR re-report still corroborates a MINOR defect on a flagged run", async () => {
  const run_id = await newRun({ flag: true, runtime: false });
  const f = await tools.ledger_add.run({ run_id, severity: "MINOR", description: DESCRIPTION, lane: "codex", ...CLAIM });
  await tools.ledger_add.run({ run_id, severity: "MINOR", description: DESCRIPTION, lane: "claude-blind", duplicate_of: f.id, ...CLAIM });
  const c = consensusOf(run_id, f.id);
  assert.deepEqual(c.independent_by, ["claude-blind"]);
  assert.deepEqual(c.lower_rated_by, []);
});

test("ledger_add and link_duplicate never tell the operator a lower-rated report corroborates", async () => {
  const run_id = await newRun({ flag: true, runtime: false });
  const f = await addRoot(run_id);
  const added = await reReport(run_id, "claude-blind", "NOTE", f.id);
  assert.doesNotMatch(added.note, /counts as/);
  assert.match(added.note, /does not corroborate/);

  const g = await addRoot(run_id);
  const low = await tools.ledger_add.run({ run_id, severity: "MINOR", description: DESCRIPTION, lane: "codex-attack", ...CLAIM });
  const linked = tools.link_duplicate.run({ run_id, finding_id: low.id, duplicate_of: g.id });
  assert.doesNotMatch(linked.report, /counts as/);
  assert.match(linked.report, /does not corroborate/);
});

test("carry_from keeps a carried defect's reconciled realism: the EDGE lane is listed and never corroborates", async () => {
  const source = await newRun({ flag: true, runtime: false });
  await laneReturns(source, "codex", { severity: "MAJOR", realism: "EXPECTED" });
  const f = await addRoot(source);
  await tools.reconcile_review.run({ run_id: source, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: f.id, evidence: "new defect" }] });
  await laneReturns(source, "claude-blind", { severity: "MAJOR", realism: "EDGE", signal: "a fan reports a wrong price" });
  await reReport(source, "claude-blind", "MAJOR", f.id);
  await tools.reconcile_review.run({ run_id: source, lane: "claude-blind", resolutions: [{ local_id: "L1", disposition: "duplicate", finding_id: f.id, evidence: "same defect" }] });
  tools.close_run.run({ run_id: source, reason: "restarted review" });

  let from = source;
  for (const hop of ["first carry", "second carry"]) {
    const repo = makeRepo(root, `reach-disagreement-carry-${from}`, { stateDir });
    const { run_id } = await tools.create_run.run({ name: `carry-${from}`, base_dir: repo, lanes: LANES, confirmation_scope: "full", reachability_rules: true, carry_from: from });

    const gate = await tools.gate_status.run({ run_id });
    assert.deepEqual(gate.rating_disagreements, [
      {
        finding_id: f.id,
        reports: [
          { lane: "codex", severity: "MAJOR", realism: "EXPECTED" },
          { lane: "claude-blind", severity: "MAJOR", realism: "EDGE" },
        ],
      },
    ], hop);
    const c = consensusOf(run_id, f.id);
    assert.equal(c.independent_by.includes("claude-blind"), false, hop);
    assert.deepEqual(c.lower_rated_by, ["claude-blind"], hop);
    const settled = tools.apply_consensus.run({ run_id });
    assert.equal(settled.adopted.includes(f.id), false, hop);
    assert.notEqual(findingOf(run_id, f.id).disposition, "ADOPTED", hop);

    tools.close_run.run({ run_id, reason: "restarted review", force: true });
    from = run_id;
  }
});

test("a forced adoption without a note of a reopened MAJOR names the lower-rated lane", async () => {
  const run_id = await newRun({ flag: true, runtime: false });
  const f = await addRoot(run_id);
  await reReport(run_id, "claude-blind", "NOTE", f.id);
  tools.adjudicate.run({ run_id, finding_id: f.id, disposition: "STALE", note: "not reachable at this revision" });
  await reReport(run_id, "codex-attack", "MAJOR", f.id);
  const message = refusal(() => tools.adjudicate.run({ run_id, finding_id: f.id, disposition: "ADOPTED", force: true, evidence: "member-start.ts:40 reads the member's price for the fan" }));
  assert.match(message, /claude-blind/);
  assert.match(message, /note that answers/);
});

test("a rebaseline without a note of an adopted MAJOR names the lower-rated lane", async () => {
  const { run_id, id } = await threeReports({ flag: true });
  const curl = await receipt(run_id, id, CURL);
  tools.adjudicate.run({ run_id, finding_id: id, disposition: "ADOPTED", evidence: curl, note: "D1's NOTE answered: every fan thread takes this path" });
  const fresh = await receipt(run_id, id, CURL);
  const message = refusal(() => tools.adjudicate.run({ run_id, finding_id: id, disposition: "ADOPTED", force: true, rebaseline: true, evidence: fresh }));
  assert.match(message, /claude-blind/);
  assert.match(message, /note that answers/);
  assert.equal(findingOf(run_id, id).runtime_disposition, curl);
});

test("an adoption with a missing, null, empty or whitespace-only note names the lower-rated lane", async () => {
  const { run_id, id } = await threeReports({ flag: true });
  const curl = await receipt(run_id, id, CURL);
  for (const note of [undefined, null, "", " \t "]) {
    const message = refusal(() => tools.adjudicate.run({ run_id, finding_id: id, disposition: "ADOPTED", evidence: curl, ...(note === undefined ? {} : { note }) }));
    assert.match(message, /claude-blind/, JSON.stringify(note));
    assert.match(message, /note that answers/, JSON.stringify(note));
  }
  assert.equal(findingOf(run_id, id).disposition, null);
});

test("a forced adoption with a whitespace-only note of a reopened MAJOR names the lower-rated lane", async () => {
  const run_id = await newRun({ flag: true, runtime: false });
  const f = await addRoot(run_id);
  await reReport(run_id, "claude-blind", "NOTE", f.id);
  tools.adjudicate.run({ run_id, finding_id: f.id, disposition: "STALE", note: "not reachable at this revision" });
  await reReport(run_id, "codex-attack", "MAJOR", f.id);
  const message = refusal(() => tools.adjudicate.run({ run_id, finding_id: f.id, disposition: "ADOPTED", force: true, note: "  ", evidence: "member-start.ts:40 reads the member's price for the fan" }));
  assert.match(message, /claude-blind/);
});

test("a blank note with no disagreement is still refused as a blank note", async () => {
  const run_id = await newRun({ flag: true, runtime: false });
  const f = await addRoot(run_id);
  assert.throws(() => tools.adjudicate.run({ run_id, finding_id: f.id, disposition: "ADOPTED", note: " ", evidence: "member-start.ts:40" }), /note must be a non-empty string/);
  assert.throws(() => tools.adjudicate.run({ run_id, finding_id: f.id, disposition: "ADOPTED", note: 7, evidence: "member-start.ts:40" }), /note must be a non-empty string/);
});
