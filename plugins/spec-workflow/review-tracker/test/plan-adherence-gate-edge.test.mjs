import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, runtimeFor, drivers, read, write, refused } from "./helpers/realign.mjs";
import { reviewSkeleton } from "../server/prompts.mjs";

const root = tmpRoot("rt-plan-adherence-gate-edge-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
Object.assign(process.env, {
  HOME: path.join(root, "home"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools } = await import("../server/review-tracker.mjs");
const d = drivers(tools);
const refusedCall = (name, args) => refused((async () => d.call(name, args))());
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const CLAIMS = ["AC-1", "AC-2", "AC-3"];
const docker = installFakeDocker(root, { exec: execRules(CLAIMS) });
const allow = (claims) => docker.setControl({ exec: execRules([...CLAIMS, ...claims]) });

const STAKES = { scope_kind: "stakes", scope_ref: "data lost or corrupted", trigger: "a multi-track export", consequence: "the export writes the wrong box" };
const edgeStakes = (local_id, extra = {}) => ({
  local_id, severity: "MAJOR", realism: "EDGE", signal: "wrong box in the export log",
  description: `src/app1.mjs:3 ${local_id} the export box is wrong`, evidence: "read src/app1.mjs", fix: "use masterBox()", ...STAKES, ...extra,
});

async function attestLane(run, laneId, flagged) {
  const at = await d.call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
  write(at.output_file, `${flagged ? "PLAN: FOLLOWS\n" : ""}ATTEST T-1: FIXED — checked the diff and ran it\n`);
  return d.call("record_lane_attest", { run_id: run.run_id, lane_id: laneId });
}

let n = 0;
async function gateWithReview(findings, params = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  allow([]);
  const repo = makeRepo(dir, "repo", { stateDir, files: { "README.md": "fixture\n" } });
  const plan = path.join(dir, "build.plan.md");
  write(plan, planText({ steps: 3 }));
  const run = await createNewRulesBuild(tools, dir, { repo, plan, plan_opts: { steps: 3 }, runtime: runtimeFor(CLAIMS),
    params: { monotonic_gate: true, repro_citations: false, lane_iter_cap: 1, light_gate_max_lines: 0, ...params } });
  await d.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const it = await d.iterate(run, "T-1", "mkdir -p src && echo ok > src/f1.txt && seq 1 20 > src/app1.mjs && git add -A && git commit -qm f1");
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  await attestLane(run, it.lane.lane_id, params.plan_adherence === true);
  await d.merge(run);
  const gate = await d.call("open_wave_gate", { run_id: run.run_id });
  const reporter = gate.gate_lanes.find((l) => l.role !== "attack").lane;
  for (const lane of gate.gate_lanes) {
    const prompt = path.join(dir, `gate-${gate.cycle}-${lane.lane}.md`);
    write(prompt, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
    const mine = lane.lane === reporter ? findings : [];
    const verdict = lane.role === "attack" ? "" : mine.length ? `VERDICT: FIX-FIRST (${mine.length} must-fix)\n` : "VERDICT: SHIP\n";
    const a = await d.call("assign_task", { run_id: gate.gate_run_id, lane: lane.lane, prompt_file: prompt });
    write(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: mine })}\n${verdict}`);
    await d.call("record_result", { run_id: gate.gate_run_id, lane: lane.lane, exit_code: 0 });
  }
  return { run, gate, gateId: gate.gate_run_id, reporter, state: () => read(run.state_file) };
}

async function receipt(gateId, claim, verdict = "verified") {
  allow([claim]);
  const dep = await d.call("start_deployment", { run_id: gateId });
  try {
    const got = await d.call("run_claim_check", { run_id: gateId, deployment_id: dep.deployment_id, claim, service: "web",
      argv: ["echo", `${claim}: ok`], expected: `${claim}: ok`, observation: `${claim} holds`, ...(verdict === "verified" ? {} : { verdict }) });
    assert.equal(got.outcome, verdict, JSON.stringify(got));
    return got.evidence_id;
  } finally {
    await d.call("stop_deployment", { run_id: gateId, deployment_id: dep.deployment_id });
  }
}

const minorStakesEntry = (b, extra = {}) => d.call("ledger_add", { run_id: b.gateId, lane: b.reporter, severity: "MINOR",
  description: "src/app1.mjs:3 the export box is wrong on a multi-track export", evidence: "read src/app1.mjs", scope_kind: "stakes", ...extra });
const downgrade = (local_id, finding_id) => ({ local_id, disposition: "new", finding_id, evidence: `recorded as ${finding_id}`,
  downgrade_evidence: "EDGE: needs a multi-track export, which the spec does not describe as routine" });
const adopt = async (b, id) => d.call("adjudicate", { run_id: b.gateId, finding_id: id, disposition: "ADOPTED", evidence: await receipt(b.gateId, id) });

function recordKnownIssue(b, finding_id) {
  const s = b.state();
  write(path.join(path.dirname(s.plan_path), `${s.slug}.known-issues.md`), "| KI-1 | gate w1 | multi-track export | wrong box | use masterBox() | open |\n");
  return d.call("record_build_known_issue", { run_id: b.run.run_id, expected_revision: s.revision, finding_id, known_issue_id: "KI-1",
    trigger: "a multi-track export", consequence: "the export writes the wrong box", signal: "wrong box in the export log",
    reason: "EDGE stakes finding recorded MINOR [EDGE]", owner: "operator", evidence: "wave 1 gate review" });
}

test("P-4.1 P-4.5 on a flagged gate run an EDGE stakes MAJOR reconciles onto a MINOR entry with downgrade evidence, does not hold the gate, and is linked as a known issue", async () => {
  const b = await gateWithReview([edgeStakes("D1")], { plan_adherence: true });
  const entry = minorStakesEntry(b);
  const rec = await d.call("reconcile_review", { run_id: b.gateId, lane: b.reporter, resolutions: [downgrade("D1", entry.id)] });
  assert.deepEqual(rec.retained_risks.map(([id]) => id), ["D1"]);
  assert.deepEqual(rec.pending, []);
  await adopt(b, entry.id);
  const status = d.call("gate_status", { run_id: b.gateId });
  assert.equal(status.gate, "OPEN", JSON.stringify(status.reasons));
  assert.ok(!(status.reasons ?? []).some((r) => r.includes(entry.id)), JSON.stringify(status.reasons));
  const recorded = await d.call("record_wave_gate", { run_id: b.run.run_id });
  assert.equal(recorded.gate, "OPEN", JSON.stringify(recorded.reasons));
  assert.deepEqual(recorded.new_tasks, []);
  assert.ok(d.call("impl_status", { run_id: b.run.run_id }).eligible_known_issue_findings.includes(entry.id));
  const linked = recordKnownIssue(b, entry.id);
  assert.equal(linked.finding_id, entry.id);
  assert.equal(linked.known_issue_id, "KI-1");
});

test("P-4.2 on a flagged gate run the same finding rated EXPECTED, or unrated, keeps its severity", async () => {
  const b = await gateWithReview([edgeStakes("D1", { realism: "EXPECTED" }), edgeStakes("D2", { realism: undefined, signal: undefined })], { plan_adherence: true });
  const entry = minorStakesEntry(b);
  assert.match(await refusedCall("reconcile_review", { run_id: b.gateId, lane: b.reporter, resolutions: [downgrade("D1", entry.id)] }), /D1 is a stakes finding: it keeps its MAJOR severity/);
  assert.match(await refusedCall("reconcile_review", { run_id: b.gateId, lane: b.reporter, resolutions: [downgrade("D2", entry.id)] }), /D2 is a stakes finding: it keeps its MAJOR severity/);
  const evidence = await receipt(b.gateId, `${b.reporter}/D1`);
  assert.match(await refusedCall("reconcile_review", { run_id: b.gateId, lane: b.reporter,
    resolutions: [{ local_id: "D1", disposition: "deferred", evidence, downgrade_evidence: "EDGE: rare" }] }), /D1 is a stakes finding: it cannot be deferred/);
});

test("on a flagged gate run an EDGE stakes finding mapped below its severity without downgrade_evidence is refused for the evidence", async () => {
  const b = await gateWithReview([edgeStakes("D1")], { plan_adherence: true });
  const entry = minorStakesEntry(b);
  const { downgrade_evidence, ...bare } = downgrade("D1", entry.id);
  assert.ok(downgrade_evidence);
  assert.match(await refusedCall("reconcile_review", { run_id: b.gateId, lane: b.reporter, resolutions: [bare] }), /pass downgrade_evidence/);
});

test("P-4.3 on a flagged gate run the EDGE stakes MAJOR deferred with downgrade_evidence is accepted and retained", async () => {
  const b = await gateWithReview([edgeStakes("D1")], { plan_adherence: true });
  const evidence = await receipt(b.gateId, `${b.reporter}/D1`);
  const bare = { local_id: "D1", disposition: "deferred", evidence };
  assert.match(await refusedCall("reconcile_review", { run_id: b.gateId, lane: b.reporter, resolutions: [bare] }), /D1 is a stakes finding: it cannot be deferred at any severity/);
  const rec = await d.call("reconcile_review", { run_id: b.gateId, lane: b.reporter, resolutions: [{ ...bare, downgrade_evidence: "EDGE: needs a multi-track export" }] });
  assert.deepEqual(rec.retained_risks.map(([id, r]) => [id, r.disposition]), [["D1", "deferred"]]);
  assert.equal(d.call("gate_status", { run_id: b.gateId }).gate, "OPEN");
});

test("on a flagged non-monotonic gate run the EDGE stakes downgrade needs a stakes entry, which keeps its classification", async () => {
  const b = await gateWithReview([edgeStakes("D1")], { plan_adherence: true, monotonic_gate: false });
  const plainEntry = d.call("ledger_add", { run_id: b.gateId, lane: b.reporter, severity: "MINOR",
    description: "src/app1.mjs:3 the export box is wrong on a multi-track export", evidence: "read src/app1.mjs" });
  assert.match(await refusedCall("reconcile_review", { run_id: b.gateId, lane: b.reporter, resolutions: [downgrade("D1", plainEntry.id)] }), /D1 is a stakes finding: \S+ is not a stakes entry/);
  const entry = minorStakesEntry(b);
  const rec = await d.call("reconcile_review", { run_id: b.gateId, lane: b.reporter, resolutions: [downgrade("D1", entry.id)] });
  assert.deepEqual(rec.pending, []);
  const gateState = read(read(path.join(stateDir, "runs-index.json"))[b.gateId].state_path);
  assert.equal(gateState.findings.find((f) => f.id === entry.id).scope_kind, "stakes");
});

test("P-4.4 P-4.5 on an unflagged gate run the EDGE stakes MAJOR keeps its severity, and an adopted MINOR stakes finding is not a known issue", async () => {
  const b = await gateWithReview([edgeStakes("D1")]);
  const entry = minorStakesEntry(b);
  assert.match(await refusedCall("reconcile_review", { run_id: b.gateId, lane: b.reporter, resolutions: [downgrade("D1", entry.id)] }), /D1 is a stakes finding: it keeps its MAJOR severity at any realism/);
  const evidence = await receipt(b.gateId, `${b.reporter}/D1`);
  assert.match(await refusedCall("reconcile_review", { run_id: b.gateId, lane: b.reporter,
    resolutions: [{ local_id: "D1", disposition: "deferred", evidence, downgrade_evidence: "EDGE: rare" }] }), /D1 is a stakes finding: it cannot be deferred/);
  await adopt(b, entry.id);
  assert.ok(!(d.call("impl_status", { run_id: b.run.run_id }).eligible_known_issue_findings ?? []).includes(entry.id));
  assert.throws(() => recordKnownIssue(b, entry.id), /only an adopted non-required finding can be linked/);
});

test("P-4.5 on an unflagged gate run with monotonic gating off, an adopted MINOR stakes entry keeps its classification and is not a known issue", async () => {
  const b = await gateWithReview([], { monotonic_gate: false });
  const entry = minorStakesEntry(b);
  await adopt(b, entry.id);
  const gateState = read(read(path.join(stateDir, "runs-index.json"))[b.gateId].state_path);
  assert.equal(gateState.findings.find((f) => f.id === entry.id).scope_kind, "stakes");
  assert.ok(!(d.call("impl_status", { run_id: b.run.run_id }).eligible_known_issue_findings ?? []).includes(entry.id));
  assert.throws(() => recordKnownIssue(b, entry.id), /only an adopted non-required finding can be linked/);
});

test("on an unflagged gate run a MINOR stakes entry merged into an adopted non-stakes entry takes the defect out of known issues", async () => {
  const b = await gateWithReview([], { monotonic_gate: false });
  const plain = d.call("ledger_add", { run_id: b.gateId, lane: b.reporter, severity: "MINOR",
    description: "src/app1.mjs:3 the export box is off by one pixel", evidence: "read src/app1.mjs" });
  await adopt(b, plain.id);
  assert.ok(d.call("impl_status", { run_id: b.run.run_id }).eligible_known_issue_findings.includes(plain.id));
  const stakes = minorStakesEntry(b);
  d.call("link_duplicate", { run_id: b.gateId, finding_id: stakes.id, duplicate_of: plain.id, evidence: await receipt(b.gateId, stakes.id) });
  assert.ok(!(d.call("impl_status", { run_id: b.run.run_id }).eligible_known_issue_findings ?? []).includes(plain.id));
  assert.throws(() => recordKnownIssue(b, plain.id), /only an adopted non-required finding can be linked/);
});

test("on an unflagged gate run a MINOR stakes re-report of an adopted non-stakes entry takes the defect out of known issues", async () => {
  const b = await gateWithReview([], { monotonic_gate: false });
  const plain = d.call("ledger_add", { run_id: b.gateId, lane: b.reporter, severity: "MINOR",
    description: "src/app1.mjs:3 the export box is off by one pixel", evidence: "read src/app1.mjs" });
  await adopt(b, plain.id);
  assert.ok(d.call("impl_status", { run_id: b.run.run_id }).eligible_known_issue_findings.includes(plain.id));
  const other = b.gate.gate_lanes.find((l) => l.lane !== b.reporter).lane;
  minorStakesEntry(b, { lane: other, duplicate_of: plain.id, evidence: await receipt(b.gateId, plain.id) });
  assert.ok(!(d.call("impl_status", { run_id: b.run.run_id }).eligible_known_issue_findings ?? []).includes(plain.id));
  assert.throws(() => recordKnownIssue(b, plain.id), /only an adopted non-required finding can be linked/);
});

test("on a flagged gate run downgrade evidence on an equal-severity mapping, merged later into an adopted MINOR stakes entry, does not make it a known issue", async () => {
  const b = await gateWithReview([edgeStakes("D1")], { plan_adherence: true });
  const major = d.call("ledger_add", { run_id: b.gateId, lane: b.reporter, severity: "MAJOR",
    description: "src/app1.mjs:3 the export box is wrong on a multi-track export", evidence: "read src/app1.mjs", ...STAKES });
  await d.call("reconcile_review", { run_id: b.gateId, lane: b.reporter, resolutions: [downgrade("D1", major.id)] });
  const contradicted = await receipt(b.gateId, major.id, "contradicted");
  d.call("adjudicate", { run_id: b.gateId, finding_id: major.id, disposition: "ADJUDICATED-INVALID", evidence: contradicted, note: "MAJOR impact not reproduced" });
  const minor = minorStakesEntry(b, { description: "src/app1.mjs:3 the export box is wrong after a retry" });
  await adopt(b, minor.id);
  d.call("link_duplicate", { run_id: b.gateId, finding_id: major.id, duplicate_of: minor.id, force: true, evidence: contradicted });
  assert.ok(!(d.call("impl_status", { run_id: b.run.run_id }).eligible_known_issue_findings ?? []).includes(minor.id));
  assert.throws(() => recordKnownIssue(b, minor.id), /only an adopted non-required finding can be linked/);
});

test("P-4.6 on a flagged build an adopted gate-defect entry, or a MINOR stakes entry no lane downgraded, is not a known issue", async () => {
  const b = await gateWithReview([edgeStakes("D1")], { plan_adherence: true });
  const defect = minorStakesEntry(b, { gate_defect: true });
  await d.call("reconcile_review", { run_id: b.gateId, lane: b.reporter, resolutions: [downgrade("D1", defect.id)] });
  await adopt(b, defect.id);
  const handAdded = minorStakesEntry(b, { description: "src/app1.mjs:9 the export box is wrong on resize" });
  await adopt(b, handAdded.id);
  const eligible = d.call("impl_status", { run_id: b.run.run_id }).eligible_known_issue_findings ?? [];
  assert.ok(!eligible.includes(defect.id) && !eligible.includes(handAdded.id), JSON.stringify(eligible));
  assert.throws(() => recordKnownIssue(b, defect.id), /only an adopted non-required finding can be linked/);
  assert.throws(() => recordKnownIssue(b, handAdded.id), /only an adopted non-required finding can be linked/);
});

test("the gate skeleton of a flagged build tells lanes an EDGE stakes finding is recorded MINOR [EDGE]; the fix-lock blockers name EXPECTED stakes findings", () => {
  for (const role of ["verify", "discover", "attack"]) {
    const flagged = reviewSkeleton({ stage: "gate", role, lane: "codex-x", monotonicGate: true, planAdherence: true });
    const plain = reviewSkeleton({ stage: "gate", role, lane: "codex-x", monotonicGate: true });
    assert.match(flagged, /EDGE finding with scope_kind: stakes is still reported at its severity[^\n]*records it MINOR \[EDGE\] as a known issue/, role);
    assert.doesNotMatch(plain, /MINOR \[EDGE\]/, role);
  }
  const lockedFlagged = reviewSkeleton({ stage: "gate", role: "verify", lane: "codex-x", monotonicGate: true, fixOnly: true, planAdherence: true });
  const locked = reviewSkeleton({ stage: "gate", role: "verify", lane: "codex-x", monotonicGate: true, fixOnly: true });
  assert.match(lockedFlagged, /valid blockers: CRITICAL findings, EXPECTED findings with scope_kind: "stakes"/);
  assert.match(locked, /valid blockers: CRITICAL findings, findings with scope_kind: "stakes"/);
  assert.equal(reviewSkeleton({ stage: "ralplan", role: "discover", lane: "codex-x", planAdherence: true }), reviewSkeleton({ stage: "ralplan", role: "discover", lane: "codex-x" }));
});

test("open_wave_gate hands a flagged build's lanes the EDGE stakes skeleton text and an unflagged build's lanes the old text", async () => {
  const flagged = await gateWithReview([], { plan_adherence: true });
  const plain = await gateWithReview([]);
  for (const lane of flagged.gate.gate_lanes) assert.match(lane.prompt_skeleton, /records it MINOR \[EDGE\] as a known issue/, lane.lane);
  for (const lane of plain.gate.gate_lanes) assert.doesNotMatch(lane.prompt_skeleton, /MINOR \[EDGE\]/, lane.lane);
});
