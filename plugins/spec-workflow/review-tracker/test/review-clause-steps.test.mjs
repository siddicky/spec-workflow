import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  initContractEnv,
  makeRepo,
  installFakeDocker,
  createNewRulesBuild,
  execRules,
  runtimeFor,
  drivers,
  read,
  write,
  refused,
  specText,
  contractPlanText,
  outsideRunner,
} from "./helpers/contract-fixture.mjs";
import { headsSnapshot, registerImplTools } from "../server/impl.mjs";
import { obligationStatuses } from "../server/obligations.mjs";

const { root, stateDir } = initContractEnv("rt-review-clause-steps-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const call = D.call;

const EXISTS_FILES = { "bin/exists.mjs": "import fs from 'node:fs';\nprocess.exit(process.argv.slice(2).every((f) => fs.existsSync(f)) ? 0 : 1);\n" };
const exists = (file) => `node bin/exists.mjs ${file}`;
const WRITE_A = "mkdir -p src && echo one > src/a.mjs";
const WRITE_B = "mkdir -p src && echo b > src/b.mjs";
const TOUCH_A = "echo again >> src/a.mjs";

async function twoStepBuild(label, { third = null } = {}) {
  const dir = path.join(root, label);
  fs.mkdirSync(dir, { recursive: true });
  const acs = [
    { ac: "AC-1", steps: [1, 2], tag: "[static_assertion] [new]", cmd: exists("src/a.mjs") },
    { ac: "AC-2", step: 1, tag: "[static_assertion] [new]", cmd: exists("src/a.mjs") },
    ...(third ? [{ ac: "AC-3", step: 3, tag: "[static_assertion] [new]", cmd: "test -f src/three.txt" }] : []),
  ];
  const pins = ["P-1.1 [AC-1.E1] a exists", "P-1.2 [AC-1.E2] the work reads well", "P-2.1 [AC-2.E1] a exists", ...(third ? ["P-3.1 [AC-3.E1] step 3 ran"] : [])];
  const claims = [...acs.map((a) => a.ac), ...pins.map((p) => p.split(" ")[0]), "T-2"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir, files: EXISTS_FILES });
  const plan = path.join(dir, "build.plan.md");
  write(plan, contractPlanText({
    steps: [
      { n: 1, files: ["src/a.mjs"] },
      { n: 2, files: ["src/b.mjs"] },
      ...(third ? [{ n: 3, files: ["src/three.txt", third] }] : []),
    ],
    acs,
    pins,
  }));
  write(path.join(dir, "build.md"), specText([
    { ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists", E2: "the work reads well" }, verify: { E2: "review" } } },
    { ac: "AC-2", contract: { ensures: { E1: "src/a.mjs exists" } } },
    ...(third ? [{ ac: "AC-3", contract: { ensures: { E1: "step 3 ran" } } }] : []),
  ]));
  const run = await createNewRulesBuild(tools, dir, { repo, plan, runtime: runtimeFor(claims), params: { lane_iter_cap: 1 } });
  const state = read(run.state_file);
  delete state.runtime;
  write(run.state_file, state);
  return run;
}

const status = (run) => call("impl_status", { run_id: run.run_id });
const obligation = async (run, id = "AC-1.E2") => (await status(run)).contract_obligations.find((o) => o.id === id);
const taskIn = (run, id) => read(run.state_file).tasks.find((t) => t.id === id);
const resolve = (run, task, resolution, reason, extra = {}) =>
  call("resolve_task", { run_id: run.run_id, task_id: task, resolution, reason, ...extra });

const rejudgeProposal = (run, name, acRefs = ["AC-1"]) => ({
  new: {
    title: name,
    ac_refs: acRefs,
    rationale: "Re-judge the review clause of AC-1 on the current head.",
    operator_decision: { decision_ref: `${name} ${run.run_id}`, reason: "the clause needs a fresh judgment" },
  },
});

async function route(run, candidates) {
  const routed = await call("route_wave", { run_id: run.run_id, candidates });
  assert.equal(routed.routed, true, JSON.stringify(routed));
  return routed.picked;
}

async function iterateAndAttest(run, task, executor, stance = "FIXED") {
  const it = await outsideRunner(() => D.iterate(run, task, executor));
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  await D.attest(run, it.lane.lane_id, task, stance);
  return it.lane.lane_id;
}

async function mergeWave(run) {
  const merged = await outsideRunner(() => D.merge(run));
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged.failing));
  D.gateOpen(run);
  return merged;
}

async function landTask(run, candidate, executor) {
  const [task] = await route(run, [candidate]);
  await iterateAndAttest(run, task, executor);
  return { task, merge: await mergeWave(run) };
}

async function acceptPartial(run, task, executor, reason) {
  await iterateAndAttest(run, task, executor, "PARTIAL");
  assert.equal(taskIn(run, task).status, "returned");
  await resolve(run, task, "accepted", reason);
}

async function acceptUnchangedRejudge(run, reason) {
  const [task] = await route(run, [rejudgeProposal(run, "re-judge without a change")]);
  await outsideRunner(() => D.iterate(run, task, "true"));
  assert.equal(taskIn(run, task).status, "returned");
  await resolve(run, task, "accepted", reason);
  return task;
}

async function firstLandedSecondOpen(label, options) {
  const run = await twoStepBuild(label, options);
  const { merge } = await landTask(run, { task_id: "T-1" }, WRITE_A);
  return { run, m1: merge };
}

const DROPPED = "accepted by the operator: T-2 waived: dropped: not needed";
async function firstLandedSecondWaived(label, options) {
  const ctx = await firstLandedSecondOpen(label, options);
  await resolve(ctx.run, "T-2", "waived", "dropped: not needed");
  return ctx;
}

function assertClause(clause, { status: expected, evidence_class = null, revision, reason }) {
  assert.deepEqual(
    [clause.status, clause.evidence_class, clause.revision, clause.reason],
    [expected, evidence_class, revision, reason],
    JSON.stringify(clause),
  );
}
const assertReviewed = (clause, revision) =>
  assertClause(clause, { status: "satisfied", evidence_class: "reviewer_judgment", revision, reason: null });
const assertPending = (clause, reason) => assertClause(clause, { status: "pending", revision: null, reason });
const assertAccepted = (clause, revision, reason) => assertClause(clause, { status: "operator_accepted", revision, reason });
const assertMachine = (clause, revision) =>
  assertClause(clause, { status: "satisfied", evidence_class: "machine", revision, reason: null });

test("P-2.1 a review clause stays pending and names the delivering task that is still open", async () => {
  const { run } = await firstLandedSecondOpen("p21");
  assertPending(await obligation(run), "awaiting an accepted attestation: T-2 (pending)");
});

test("P-2.2 a waived delivering task makes the clause operator_accepted with the operator's words", async () => {
  const { run, m1 } = await firstLandedSecondWaived("p22");
  assert.deepEqual(taskIn(run, "T-2").ac_refs, []);
  assertAccepted(await obligation(run), m1.head_sha, DROPPED);
});

test("P-2.3 a PARTIAL task the operator accepted makes the clause operator_accepted in a later merge than the other task", async () => {
  const { run } = await firstLandedSecondOpen("p23-later");
  await route(run, [{ task_id: "T-2" }]);
  await acceptPartial(run, "T-2", WRITE_B, "good enough");
  assertPending(await obligation(run), "awaiting the merge that lands the attested lane");
  const m2 = await mergeWave(run);
  assertAccepted(await obligation(run), m2.head_sha, "accepted by the operator: T-2 accepted: good enough");
});

test("P-2.3 a PARTIAL task the operator accepted makes the clause operator_accepted in the same merge as the other task", async () => {
  const run = await twoStepBuild("p23-same");
  await route(run, [{ task_id: "T-1" }, { task_id: "T-2" }]);
  await iterateAndAttest(run, "T-1", WRITE_A);
  await acceptPartial(run, "T-2", WRITE_B, "good enough");
  assertPending(await obligation(run), "awaiting the merge that lands the attested lane");
  const m1 = await mergeWave(run);
  assertAccepted(await obligation(run), m1.head_sha, "accepted by the operator: T-2 accepted: good enough");
});

test("P-2.4 a clause whose second task is judged FIXED waits for its merge and is then reviewer judgment at that merge", async () => {
  const { run, m1 } = await firstLandedSecondOpen("p24");
  await route(run, [{ task_id: "T-2" }]);
  await iterateAndAttest(run, "T-2", WRITE_B);
  assertPending(await obligation(run), "awaiting the merge that lands the attested lane");
  const m2 = await mergeWave(run);
  assert.notEqual(m2.head_sha, m1.head_sha);
  assertReviewed(await obligation(run), m2.head_sha);
});

test("P-2.5 a later re-judge task that is judged FIXED and lands settles an accepted clause", async () => {
  const { run } = await firstLandedSecondWaived("p25-later");
  const [task] = await route(run, [rejudgeProposal(run, "re-judge")]);
  assertPending(await obligation(run), `awaiting an accepted attestation: ${task} (${taskIn(run, task).status})`);
  await iterateAndAttest(run, task, TOUCH_A);
  const merge = await mergeWave(run);
  assertReviewed(await obligation(run), merge.head_sha);
});

test("P-2.5 a re-judge task that landed before the waiver does not settle it", async () => {
  const { run } = await firstLandedSecondOpen("p25-before");
  const { merge } = await landTask(run, rejudgeProposal(run, "early re-judge"), TOUCH_A);
  await resolve(run, "T-2", "waived", "dropped: not needed");
  assertAccepted(await obligation(run), merge.head_sha, DROPPED);
});

test("P-2.5 a re-judge task routed beside the accepted task does not settle it, though it is judged after the acceptance", async () => {
  const { run } = await firstLandedSecondOpen("p25-beside");
  const picked = await route(run, [{ task_id: "T-2" }, rejudgeProposal(run, "beside")]);
  assert.equal(picked.length, 2);
  const rejudge = picked.find((id) => id !== "T-2");
  await acceptPartial(run, "T-2", WRITE_B, "good enough");
  await iterateAndAttest(run, rejudge, TOUCH_A);
  const m2 = await mergeWave(run);
  const { merged } = read(run.state_file).waves[1].merge;
  assert.equal(merged.length, 2, JSON.stringify(merged));
  assertAccepted(await obligation(run), m2.head_sha, "accepted by the operator: T-2 accepted: good enough");
});

const HEADS = [1, 2, 3, 4].map((n) => String(n).repeat(40));
const at = (minute) => `2026-12-20T00:${String(minute).padStart(2, "0")}:00.000Z`;
const planTask = (n, fields = {}) => ({
  id: `T-${n}`, title: `Step ${n}`, source: "plan", plan_step: String(n), status: "done",
  ac_refs: ["AC-1"], files_line: [n === 1 ? "src/a.mjs" : "src/b.mjs"], local_checks: [], depends_on: [], history: [], ...fields,
});
const closedTask = (n, kind, reason, { minute, seq, ...fields }) => planTask(n, {
  status: "skipped", ac_refs: [],
  resolution: { kind, by_task: null, reason, at: at(minute), seq, handed: { to: kind === "waived" ? "waived" : "run", checks: [], findings: [], acs: ["AC-1"] }, held_by: kind === "waived" ? "waived" : "run" },
  ...fields,
});
const supersededTask = (n, by, { minute, seq, ...fields }) => planTask(n, {
  status: "skipped", ac_refs: [],
  resolution: { kind: "superseded_by", by_task: by, reason: `${by} does it`, at: at(minute), seq, handed: { to: by, checks: [], findings: [], acs: ["AC-1"] }, held_by: by },
  ...fields,
});
const doneLane = (task, wave, stance, fields = {}) => {
  const head = `${task.at(-1)}${String(wave)}`.repeat(20);
  return {
    id: `L-${task.slice(2)}`, task_id: task, wave, status: "done", merged: true, last_head_sha: head,
    history: [{ iter: 1, head_sha: head }, ...(stance ? [{ attest: stance, snapshot: head }] : [])], ...fields,
  };
};
const landedWave = (n, lanes, changed, { minute, seq = 0 }) => ({
  n, task_ids: [], lanes, started_at: at(minute),
  merge: { head_sha: HEADS[n - 1], merged: lanes, already: [], conflicts: [], changed_paths: changed, seq },
});
const proposedTask = (n, fields = {}) => ({
  ...planTask(n), source: "proposed", plan_step: null, files_line: [],
  proposal: { title: "re-judge", ac_refs: ["AC-1"], operator_decision: { decision_ref: "op", reason: "check again" } }, ...fields,
});

async function storedClause({ tasks, lanes, waves, ...fields }) {
  const state = {
    run_id: "i-stored", kind: "implement", layout: 2, run8: "stored", status: "closed", handover: 1, proposal_gate: 1,
    repo: process.cwd(), integration_branch: "stored", wave: waves.length,
    acs: [{ ac: "AC-1", steps: [1, 2] }], verification: [], merge_checks: [],
    contract: { snapshot: {}, assumptions: {} },
    contract_obligations: [{ id: "AC-1.E2", acceptance_criterion: "AC-1", verify: "review", dependencies: ["src/a.mjs", "src/b.mjs"], checker: [] }],
    tasks, lanes, waves, ...fields,
  };
  const stored = {};
  registerImplTools(stored, { loadRun: () => state, git: () => waves.at(-1).merge.head_sha, nowIso: () => at(59) });
  return (await stored.impl_status.run({ run_id: state.run_id })).contract_obligations[0];
}

const storedWaivedClause = (extraTask, changed, fields = {}) => storedClause({
  tasks: [planTask(1), closedTask(2, "waived", "dropped: not needed", { minute: 10, seq: 1 }), extraTask],
  lanes: [doneLane("T-1", 1, "FIXED"), doneLane("T-3", 2, "FIXED")],
  waves: [landedWave(1, ["L-1"], ["src/a.mjs"], { minute: 1 }), landedWave(2, ["L-3"], changed, { minute: 20, seq: 1 })],
  ...fields,
});

test("P-2.6 a task made from a finding, a failed check or a conflict never settles an accepted clause", async () => {
  const findingProposal = { title: "fix", ac_refs: ["AC-1"], covers_findings: ["F-1"] };
  const checkProposal = { title: "fix", ac_refs: ["AC-1"], failed_check: { claim: "AC-1", revision: HEADS[0] } };
  const { proposal: _none, ...ungatedTask } = proposedTask(3, { finding_id: "F-1", finding_ids: ["F-1"] });
  const cases = [
    ["gate-finding", proposedTask(3, { source: "gate-finding", proposal: undefined })],
    ["verification", proposedTask(3, { source: "verification", proposal: undefined })],
    ["merge-conflict", proposedTask(3, { source: "merge-conflict", proposal: undefined })],
    ["covers_findings", proposedTask(3, { proposal: findingProposal })],
    ["failed_check", proposedTask(3, { proposal: checkProposal })],
    ["finding ids without proposal_gate", ungatedTask, { proposal_gate: undefined }],
  ];
  for (const [name, task, fields] of cases) {
    const untouched = await storedWaivedClause(task, ["docs/guide.md"], fields);
    assert.deepEqual([untouched.status, untouched.revision, untouched.reason], ["operator_accepted", HEADS[0], DROPPED], name);
    const touched = await storedWaivedClause(task, ["src/a.mjs"], fields);
    assert.deepEqual([touched.status, touched.evidence_class, touched.revision], ["stale", null, HEADS[0]], name);
  }
  assertReviewed(await storedWaivedClause(proposedTask(3), ["docs/guide.md"]), HEADS[1]);
  assertReviewed(await storedWaivedClause(proposedTask(3), ["src/a.mjs"]), HEADS[1]);
});

test("P-2.7 an on_base task leaves the clause pending with a hint until a later re-judge task is judged FIXED and lands", async () => {
  const { run } = await firstLandedSecondOpen("p27-fixed");
  await resolve(run, "T-2", "on_base", "the base already has it");
  const st = await status(run);
  const clause = st.contract_obligations.find((o) => o.id === "AC-1.E2");
  assertPending(clause, "T-2 was closed on_base and nobody reviewed it: route a new task for AC-1 to re-judge it");
  assert.equal(clause.needs_rejudge, true);
  assert.ok(
    st.next.includes("review obligation AC-1.E2 needs a review: route a new task for AC-1 to re-judge it; a re-judge lane with no change is closed as accepted, not on base"),
    JSON.stringify(st.next),
  );
  const { merge } = await landTask(run, rejudgeProposal(run, "re-judge"), TOUCH_A);
  assertReviewed(await obligation(run), merge.head_sha);
});

test("P-2.7 the operator's acceptance of an unchanged re-judge lane makes an on_base clause operator_accepted", async () => {
  const { run } = await firstLandedSecondOpen("p27-accepted");
  await resolve(run, "T-2", "on_base", "the base already has it");
  const rejudge = await acceptUnchangedRejudge(run, "still holds");
  assert.equal(rejudge, "T-3");
  const waiting = await obligation(run);
  assert.equal(waiting.status, "pending");
  assert.notEqual(waiting.evidence_class, "reviewer_judgment");
  const merge = await mergeWave(run);
  assertAccepted(await obligation(run), merge.head_sha, "accepted by the operator: T-3 accepted (T-2 was closed on_base): still holds");
});

test("P-2.7 a task done on the reviewer's notes needs a re-judge, and an accepted one clears it", async () => {
  const wave1 = landedWave(1, ["L-1", "L-2"], ["src/a.mjs", "src/b.mjs"], { minute: 1 });
  const onNotes = { tasks: [planTask(1), planTask(2)], lanes: [doneLane("T-1", 1, "FIXED"), doneLane("T-2", 1, "PARTIAL")], waves: [wave1] };
  const pending = await storedClause(onNotes);
  assertPending(pending, "T-2 is done with no FIXED judgment of its final head: route a new task for AC-1 to re-judge it");
  assert.equal(pending.needs_rejudge, true);

  const accepted = proposedTask(3, { resolution: { kind: "accepted", reason: "still holds", at: at(30), seq: 1, lane: "L-3" } });
  const cleared = await storedClause({
    tasks: [...onNotes.tasks, accepted],
    lanes: [...onNotes.lanes, doneLane("T-3", 2, null, { accepted: true })],
    waves: [wave1, landedWave(2, ["L-3"], [], { minute: 20, seq: 1 })],
  });
  assertAccepted(cleared, HEADS[1], "accepted by the operator: T-3 accepted (T-2 had no FIXED judgment): still holds");
});

test("P-2.8 a later merge that changes a dependency makes an accepted clause stale until a re-judge task settles it", async () => {
  const { run, m1 } = await firstLandedSecondWaived("p28-stale", { third: "src/a.mjs" });
  await landTask(run, { task_id: "T-3" }, "echo three > src/three.txt && echo three >> src/a.mjs");
  const stale = await obligation(run);
  assert.deepEqual([stale.status, stale.evidence_class, stale.revision], ["stale", null, m1.head_sha]);
  assert.deepEqual(stale.invalidated_by, [{ wave: 2, paths: ["src/a.mjs"] }]);
  assert.ok(stale.reason.startsWith(DROPPED), stale.reason);
  assert.ok(stale.reason.endsWith("route a new task for AC-1 to re-judge it"), stale.reason);
  assert.match(await refused(call("close_impl_run", { run_id: run.run_id, outcome: "complete" })), /AC-1\.E2 \(stale\)/);

  const { merge } = await landTask(run, rejudgeProposal(run, "re-judge"), TOUCH_A);
  const st = await status(run);
  assertReviewed(st.contract_obligations.find((o) => o.id === "AC-1.E2"), merge.head_sha);
  assert.ok(!st.completion_blockers.some((b) => b.includes("AC-1.E2")), JSON.stringify(st.completion_blockers));
});

test("P-2.8 a later merge that changes only another file leaves the clause operator_accepted", async () => {
  const { run, m1 } = await firstLandedSecondWaived("p28-other", { third: "src/c.mjs" });
  await landTask(run, { task_id: "T-3" }, "echo three > src/three.txt && echo c > src/c.mjs");
  assertAccepted(await obligation(run), m1.head_sha, DROPPED);
});

test("P-2.9 the task that took over a delivering task counts in its place", async () => {
  const { run, m1 } = await firstLandedSecondOpen("p29-handed");
  const [holder] = await route(run, [rejudgeProposal(run, "take over step 2")]);
  assert.equal(holder, "T-3");
  await resolve(run, "T-2", "superseded_by", "T-3 does it", { by_task: holder });
  assertPending(await obligation(run), `awaiting an accepted attestation: T-3 (${taskIn(run, holder).status})`);
  await resolve(run, holder, "waived", "no longer wanted");
  assertAccepted(await obligation(run), m1.head_sha, "accepted by the operator: T-3 waived: no longer wanted");
});

test("P-2.9 a clause whose tasks were all waived names both rulings, has no revision and goes stale on a later change", async () => {
  const run = await twoStepBuild("p29-waived", { third: "src/a.mjs" });
  await resolve(run, "T-1", "waived", "first dropped");
  await resolve(run, "T-2", "waived", "second dropped");
  const both = "accepted by the operator: T-1 waived: first dropped; T-2 waived: second dropped";
  assertAccepted(await obligation(run), null, both);
  await landTask(run, { task_id: "T-3" }, "mkdir -p src && echo three > src/three.txt && echo three > src/a.mjs");
  const stale = await obligation(run);
  assert.deepEqual([stale.status, stale.evidence_class, stale.revision], ["stale", null, null]);
  assert.deepEqual(stale.invalidated_by, [{ wave: 1, paths: ["src/a.mjs"] }]);
  assert.ok(stale.reason.startsWith(both), stale.reason);
});

test("P-2.10 the machine clause keeps the status its check rows give it while the review clause waits or is accepted", async () => {
  const { run, m1 } = await firstLandedSecondOpen("p210-open");
  assertMachine(await obligation(run, "AC-1.E1"), m1.head_sha);
  await resolve(run, "T-2", "waived", "dropped: not needed");
  assertMachine(await obligation(run, "AC-1.E1"), m1.head_sha);
});

test("P-2.10 the machine clause follows its check rows when both tasks land", async () => {
  const { run, m1 } = await firstLandedSecondOpen("p210-both");
  await route(run, [{ task_id: "T-2" }]);
  await iterateAndAttest(run, "T-2", WRITE_B);
  assertMachine(await obligation(run, "AC-1.E1"), m1.head_sha);
  const m2 = await mergeWave(run);
  assertMachine(await obligation(run, "AC-1.E1"), m2.head_sha);
});

test("P-2.10 obligationStatuses without reviewStates follows reviewAccepted and reviewHeads as before", () => {
  const def = { id: "AC-1.E2", acceptance_criterion: "AC-1", verify: "review", dependency_set: ["src/a.mjs"], checker: [] };
  const merges = (changed) => [
    { wave: 1, head_sha: HEADS[0], rows: [], changed_paths: ["src/a.mjs"] },
    { wave: 2, head_sha: HEADS[1], rows: [], changed_paths: changed },
  ];
  const clause = (inputs) => obligationStatuses({ obligations: [def], merges: merges(["docs/x.md"]), currentHead: HEADS[1], ...inputs })[0];
  const base = { ...def, evidence: [] };
  const reviewed = { ...base, evidence_class: "reviewer_judgment" };
  assert.deepEqual(clause({}), { ...base, status: "pending", evidence_class: null, revision: null, reason: "awaiting an accepted attestation" });
  assert.deepEqual(clause({ reviewAccepted: ["AC-1"] }), { ...reviewed, status: "satisfied", revision: HEADS[1], reason: null });
  assert.deepEqual(clause({ reviewAccepted: ["AC-1"], reviewHeads: {} }), {
    ...base, status: "pending", evidence_class: null, revision: null, reason: "awaiting the merge that lands the attested lane",
  });
  assert.deepEqual(clause({ reviewAccepted: ["AC-1"], reviewHeads: { "AC-1": HEADS[0] } }), {
    ...reviewed, status: "satisfied", revision: HEADS[0], reason: null, carried: true,
  });
  assert.deepEqual(clause({ reviewAccepted: ["AC-1"], reviewHeads: { "AC-1": HEADS[0] }, merges: merges(["src/a.mjs"]) }), {
    ...reviewed, status: "stale", revision: HEADS[0], invalidated_by: [{ wave: 2, paths: ["src/a.mjs"] }],
    reason: "invalidated by changes to src/a.mjs at wave 2; route a new task for AC-1 to re-judge it",
  });
  assert.deepEqual(clause({ reviewAccepted: ["AC-1"], reviewHeads: { "AC-1": HEADS[2] } }), {
    ...reviewed, status: "stale", revision: HEADS[2], reason: `judged at ${HEADS[2]}, current head is ${HEADS[1]}`,
    head_rule: `revision ${HEADS[2]} is not a recorded merge head`,
  });
});

test("an attested gate fix keeps a reviewed clause fresh at its own merge", async () => {
  const clause = await storedClause({
    tasks: [planTask(1), planTask(2), proposedTask(3, { source: "gate-finding", proposal: undefined })],
    lanes: [doneLane("T-1", 1, "FIXED"), doneLane("T-2", 1, "FIXED"), doneLane("T-3", 2, "FIXED")],
    waves: [landedWave(1, ["L-1", "L-2"], ["src/a.mjs"], { minute: 1 }), landedWave(2, ["L-3"], ["src/a.mjs"], { minute: 20 })],
  });
  assertReviewed(clause, HEADS[1]);
});

test("a task closed with its conflict repair carries the operator's words for the repair", async () => {
  const retired = closedTask(2, "waived", "its branch never merged, and its repair T-3 was resolved waived", { minute: 10, seq: 1 });
  retired.resolution.with = "T-3";
  const repair = { ...closedTask(3, "waived", "the branch is not worth repairing", { minute: 10, seq: 1 }), source: "merge-conflict", plan_step: "2" };
  const clause = await storedClause({
    tasks: [planTask(1), retired, repair],
    lanes: [doneLane("T-1", 1, "FIXED"), doneLane("T-2", 1, "FIXED", { status: "superseded", merged: false })],
    waves: [landedWave(1, ["L-1"], ["src/a.mjs"], { minute: 1 })],
  });
  assertAccepted(clause, HEADS[0], "accepted by the operator: T-2 waived: the branch is not worth repairing");
});

test("an operator's acceptance of a re-judge task does not hide an earlier ruling", async () => {
  const accepted = proposedTask(3, { resolution: { kind: "accepted", reason: "still holds", at: at(30), seq: 2, lane: "L-3" } });
  const clause = await storedClause({
    tasks: [planTask(1), closedTask(2, "waived", "dropped: not needed", { minute: 10, seq: 1 }), accepted],
    lanes: [doneLane("T-1", 1, "FIXED"), doneLane("T-3", 2, null, { accepted: true })],
    waves: [landedWave(1, ["L-1"], ["src/a.mjs"], { minute: 1 }), landedWave(2, ["L-3"], [], { minute: 20, seq: 2 })],
  });
  assertAccepted(clause, HEADS[1], `${DROPPED}; T-3 accepted: still holds`);
});

test("when every task was waived only a merge after the ruling can make the clause stale", async () => {
  const waivedAfterFirstMerge = (waves) => storedClause({
    tasks: [
      closedTask(1, "waived", "first dropped", { minute: 10, seq: 1 }),
      closedTask(2, "waived", "second dropped", { minute: 11, seq: 2 }),
    ],
    lanes: [], waves,
  });
  const before = landedWave(1, [], ["src/a.mjs"], { minute: 1, seq: 0 });
  const both = "accepted by the operator: T-1 waived: first dropped; T-2 waived: second dropped";
  assertAccepted(await waivedAfterFirstMerge([before]), null, both);
  assertAccepted(await waivedAfterFirstMerge([before, landedWave(2, [], ["docs/x.md"], { minute: 20, seq: 2 })]), null, both);
  const stale = await waivedAfterFirstMerge([before, landedWave(2, [], ["src/b.mjs"], { minute: 20, seq: 2 })]);
  assert.deepEqual([stale.status, stale.invalidated_by], ["stale", [{ wave: 2, paths: ["src/b.mjs"] }]]);
});

const workspaceHeads = (n) => ({ api: String(n).repeat(40), web: String(n + 4).repeat(40) });
const workspaceWave = (n, lanes, changed, options) => {
  const wave = landedWave(n, lanes, changed, options);
  return { ...wave, merge: { ...wave.merge, heads: workspaceHeads(n), head_sha: headsSnapshot(workspaceHeads(n)) } };
};
async function workspaceClauses({ tasks, lanes, changed }) {
  const head = workspaceHeads(2);
  const state = {
    run_id: "i-ws", kind: "implement", layout: 3, run8: "ws", status: "closed", handover: 1, proposal_gate: 1,
    workspace: root, state_root: path.join(root, ".spec-ralph"), wave: 2, final_heads: head, integration_heads: head,
    repos: Object.fromEntries(["api", "web"].map((id) => [id, { rel: id, path: path.join(root, id), integration_branch: "ws" }])),
    acs: [{ ac: "AC-1", steps: [1, 2] }], verification: [], merge_checks: [],
    contract: { snapshot: {}, assumptions: {} },
    contract_obligations: [
      { id: "AC-1.E2", acceptance_criterion: "AC-1", verify: "review", dependencies: ["src/a.mjs", "src/b.mjs"], checker: [] },
      { id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["src/a.mjs", "src/b.mjs"], checker: ["true"] },
    ],
    tasks, lanes,
    waves: [workspaceWave(1, lanes.map((l) => l.id), ["api:src/a.mjs"], { minute: 1 }), workspaceWave(2, [], changed, { minute: 20, seq: 1 })],
  };
  const stored = {};
  registerImplTools(stored, { loadRun: () => state, git: (repo) => head[path.basename(repo)], nowIso: () => at(59) });
  return (await stored.impl_status.run({ run_id: state.run_id })).contract_obligations;
}

test("a workspace review clause keeps the files of a waived task in its dependency set", async () => {
  const waivedSecond = (changed) => workspaceClauses({
    tasks: [planTask(1, { repo: "api" }), closedTask(2, "waived", "dropped: not needed", { minute: 10, seq: 1, repo: "web" })],
    lanes: [doneLane("T-1", 1, "FIXED", { repo: "api" })],
    changed,
  });
  const [untouched, machine] = await waivedSecond(["api:docs/x.md"]);
  assert.deepEqual(untouched.dependency_set, ["api:src/a.mjs", "web:src/b.mjs"]);
  assertAccepted(untouched, headsSnapshot(workspaceHeads(1)), DROPPED);
  assert.deepEqual(machine.dependency_set, []);
  const [touched] = await waivedSecond(["web:src/b.mjs"]);
  assert.deepEqual([touched.status, touched.invalidated_by], ["stale", [{ wave: 2, paths: ["web:src/b.mjs"] }]]);
});

test("a workspace review clause does not read the files of a task that another task replaced", async () => {
  const [clause] = await workspaceClauses({
    tasks: [
      planTask(1, { repo: "api" }),
      supersededTask(2, "T-3", { minute: 1, seq: 0, repo: "web" }),
      proposedTask(3, { repo: "web" }),
    ],
    lanes: [doneLane("T-1", 1, "FIXED", { repo: "api" }), doneLane("T-3", 1, "FIXED", { repo: "web" })],
    changed: ["api:docs/x.md"],
  });
  assert.deepEqual(clause.dependency_set, []);
});

const proposalFor = (ac, fields = {}) => ({ title: `re-judge ${ac}`, ac_refs: [ac], operator_decision: { decision_ref: `op-${ac}`, reason: "check again" }, ...fields });

test("a task routed for another AC that takes over a re-judge task does not settle a waived task", async () => {
  const clause = await storedClause({
    tasks: [
      planTask(1),
      closedTask(2, "waived", "dropped: not needed", { minute: 10, seq: 1 }),
      supersededTask(3, "T-4", { minute: 15, seq: 2, source: "proposed", plan_step: null, proposal: proposalFor("AC-1") }),
      proposedTask(4, { ac_refs: ["AC-2"], delivers_acs: ["AC-1"], proposal: proposalFor("AC-2") }),
    ],
    lanes: [doneLane("T-1", 1, "FIXED"), doneLane("T-4", 2, "FIXED")],
    waves: [landedWave(1, ["L-1"], ["src/a.mjs"], { minute: 1 }), landedWave(2, ["L-4"], ["src/a.mjs"], { minute: 20, seq: 2 })],
  });
  assertAccepted(clause, HEADS[1], DROPPED);
});

test("a closed proposal that only inherited the AC from a finding's task does not count", async () => {
  const clause = await storedClause({
    tasks: [
      planTask(1), planTask(2),
      supersededTask(3, "T-4", { minute: 10, seq: 1, source: "proposed", plan_step: null, proposal: { title: "fix", ac_refs: ["AC-1"], covers_findings: ["F-1"] } }),
      closedTask(4, "waived", "not wanted", { minute: 11, seq: 2, source: "proposed", plan_step: null, proposal: proposalFor("AC-2") }),
    ],
    lanes: [doneLane("T-1", 1, "FIXED"), doneLane("T-2", 1, "FIXED")],
    waves: [landedWave(1, ["L-1", "L-2"], ["src/a.mjs"], { minute: 1 })],
  });
  assertReviewed(clause, HEADS[0]);
});

test("a done task with no lane has no later re-judge task", async () => {
  const clause = await storedClause({
    tasks: [
      planTask(1),
      supersededTask(2, "T-4", { minute: 5, seq: 1 }),
      proposedTask(3),
      proposedTask(4, {
        source: "gate-finding", proposal: undefined, ac_refs: [], delivers_acs: ["AC-1"], gate_closed: { wave: 1 },
        resolution: { kind: "landed_by", auto: true, reason: "the gate closed it", at: at(10) },
      }),
    ],
    lanes: [doneLane("T-1", 1, "FIXED"), doneLane("T-3", 2, "FIXED")],
    waves: [landedWave(1, ["L-1"], ["src/a.mjs"], { minute: 1 }), landedWave(2, ["L-3"], [], { minute: 20, seq: 1 })],
  });
  assertPending(clause, "T-4 is done with no FIXED judgment of its final head: route a new task for AC-1 to re-judge it");
});

test("a verification retry at the ruling's head keeps an all-waived clause accepted", async () => {
  const first = landedWave(1, [], ["src/a.mjs"], { minute: 1, seq: 0 });
  const clause = await storedClause({
    tasks: [
      closedTask(1, "waived", "first dropped", { minute: 10, seq: 1 }),
      closedTask(2, "waived", "second dropped", { minute: 11, seq: 2 }),
    ],
    lanes: [],
    waves: [{ ...first, verification_attempts: [{ merge: first.merge }], merge: { ...first.merge, seq: 2 } }],
  });
  assertAccepted(clause, null, "accepted by the operator: T-1 waived: first dropped; T-2 waived: second dropped");
});

test("reviewStates leaves a machine obligation's result as it is", () => {
  const cmd = "node check.mjs";
  const machine = { id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine", dependencies: ["src/a.mjs"], checker: [cmd] };
  const review = { id: "AC-1.E2", acceptance_criterion: "AC-1", verify: "review", checker: [] };
  const inputs = {
    obligations: [machine, review],
    merges: [{ wave: 1, head_sha: HEADS[0], rows: [{ cmd, exit: 0 }] }, { wave: 2, head_sha: HEADS[1], rows: [] }],
    currentHead: HEADS[1],
  };
  const expected = {
    ...machine, status: "stale", evidence_class: "machine", revision: HEADS[0],
    evidence: [{ wave: 1, head_sha: HEADS[0], cmd, exit: 0 }],
    reason: `last verified at ${HEADS[0]}, current head is ${HEADS[1]}`,
  };
  const reason = "awaiting an accepted attestation: T-2 (pending)";
  const [machineResult, reviewResult] = obligationStatuses({ ...inputs, reviewStates: { "AC-1": { state: "pending", reason } } });
  assert.equal(reviewResult.reason, reason);
  assert.deepEqual(obligationStatuses(inputs)[0], expected);
  assert.deepEqual(machineResult, expected);
});
