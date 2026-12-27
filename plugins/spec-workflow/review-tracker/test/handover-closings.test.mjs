import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { checkFor, claimsOf, createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, makeWorkspace, read, runtimeFor, write } from "./helpers/realign.mjs";

const T = setupTestEnv("rt-handover-closings-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const docker = installFakeDocker(T.root);

const PASSES = { status: 0, stdout: "1 passed in 0.01s\n" };
const failureOf = (file, title = path.basename(file, ".py")) => `=================================== FAILURES ===================================
_________________________________ ${title} _________________________________
${file}:2: in ${title}
    assert ${title.slice("test_".length)}
E   AssertionError
=========================== short test summary info ============================
FAILED ${file}::${title} - AssertionError
1 failed, 1 passed in 0.01s
`;
const FAILS = { status: 1, stdoutOf: failureOf };
const FAILS_CLOSED = "DEVIATES FAILS-CLOSED — it uses a helper file";
const FINDINGS = ["F-001", "F-002", "F-003", "F-004"];

const showsDefect = (finding) => ({ argv: ["node", "src/f1.mjs", finding], expected: `${finding}: wrong output`, observation: `${finding} is real` });

const pythonTest = (name) => ({
  file: `test/test_${name}.py`,
  cmd: `python -m pytest test/test_${name}.py`,
  shows: `${name} is missing`,
  text: `def test_${name}():\n    assert ${name}\n`,
});
const nodeTest = (name) => ({
  file: `test/${name}.test.mjs`,
  cmd: `node --test test/${name}.test.mjs`,
  shows: `${name} is missing`,
  text: `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
test("${name} is there", () => assert.equal(fs.existsSync("src/${name}.txt"), true));
`,
});

const containerTests = [];
function answerInContainer(answer) {
  docker.setControl({
    model: { services: { web: { build: { context: "." } }, "web-api": { build: { context: "." } } } },
    exec: [
      ...execRules([...claimsOf({ steps: 2 }), "R-1", "T-3", "T-4", "T-5", "T-6"]),
      ...FINDINGS.map((id) => ({ when: showsDefect(id).argv.join(" "), stdout: `${showsDefect(id).expected}\n` })),
      ...containerTests.flatMap(({ file, text }) => [
        { when: `sha256sum -- ${file}`, stdout: `${createHash("sha256").update(text).digest("hex")}  ${file}\n` },
        { when: `readlink -f -- ${file}`, stdout: `/app/${file}\n` },
        { when: `pytest ${file}`, ...answer, ...(answer.stdoutOf && { stdout: answer.stdoutOf(file) }) },
      ]),
    ],
  });
}

const stateOf = (run) => read(run.state_file);
const taskOf = (run, id) => stateOf(run).tasks.find((task) => task.id === id);
const laneOf = (run, id) => stateOf(run).lanes.findLast((lane) => lane.task_id === id);
const reproOf = (run, id) => taskOf(run, id).repros[0];
const routeWave = (run, candidates) => D.call("route_wave", { run_id: run.run_id, candidates });
const reset = (run, task) => D.call("reset_lane", { run_id: run.run_id, lane_id: laneOf(run, task).id });

let builds = 0;
async function startBuild({ workspace = false, steps, route, ...params }) {
  const name = `closings-${++builds}`;
  const runtime = runtimeFor(claimsOf({ steps }));
  if (workspace) for (const check of Object.values(runtime.checks)) check.service = "web-api";
  answerInContainer(PASSES);
  const run = await createNewRulesBuild(tools, T.root, {
    name,
    ...(workspace
      ? { workspace: makeWorkspace(T.root, name, ["api"], { stateDir: T.stateDir }).ws }
      : { repo: makeRepo(T.root, name, { stateDir: T.stateDir }) }),
    plan_opts: { steps, ...(workspace ? { repos: ["api"] } : {}) },
    runtime,
    params: { plan_adherence: true, monotonic_gate: true, max_lanes: 5, ...params },
  });
  await routeWave(run, route ?? Array.from({ length: steps }, (_, i) => `T-${i + 1}`));
  return { ...run, workspace };
}

/** Records a receipt for a claim the tracker asks the orchestrator for, on a lane or on the head a gate reviews. */
async function proveInContainer(run, target, claim, { argv, expected, observation } = checkFor(claim)) {
  const { deployment_id } = await D.call("start_deployment", target);
  return D.call("run_claim_check", {
    run_id: target.run_id, deployment_id, claim, verdict: "verified", service: run.workspace ? "web-api" : "web", argv, expected, observation,
  });
}

let tries = 0;
/** One try of the task whose executor leaves the task's own file, new on every try, and the given ones. */
async function iterate(run, task, { files = {}, proven = [] } = {}) {
  answerInContainer(PASSES);
  const { lane_id, command } = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  const source = path.join(T.root, `executor-${++tries}`);
  const written = { [`src/f${task.slice(2)}.txt`]: `try ${tries}\n`, ...files };
  for (const [file, text] of Object.entries(written)) write(path.join(source, file), text);
  await D.runShellAsync(command, { SPEC_RALPH_EXECUTOR_CMD: `cp -R ${source}/. .` });
  const claims = taskOf(run, task).source === "gate-finding" ? [task, ...proven] : proven;
  for (const claim of claims) await proveInContainer(run, { run_id: run.run_id, lane_id }, claim);
  const recorded = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id });
  assert.equal(recorded.lane_status, "attesting", JSON.stringify(recorded));
}

async function attest(run, task, verdict, { tests = [], plan = "FOLLOWS", cites = `AC-${task.slice(2)}`, answer = FAILS } = {}) {
  const lane_id = laneOf(run, task).id;
  const { output_file } = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id });
  const blocks = tests.map(({ file, cmd, shows, text }, i) => `REPRO R-${i + 1}: ${shows}
FILE: ${file}
CMD: ${cmd}
CITES: ${cites}
REALISM: EXPECTED — trigger: any use; signal: none
\`\`\`
${text}\`\`\`
`);
  write(output_file, [...blocks, `PLAN: ${plan}`, `ATTEST ${task}: ${verdict} — read the diff`, ""].join("\n"));
  containerTests.push(...tests);
  answerInContainer(answer);
  return D.call("record_lane_attest", { run_id: run.run_id, lane_id });
}

async function finish(run, task) {
  await iterate(run, task);
  const attested = await attest(run, task, "FIXED");
  assert.equal(attested.task_status, "done", JSON.stringify(attested));
}

/** A review of the task's try attaches a test: the container judges it at once, a workspace build only at the next try. */
async function attachTest(run, task, name, { status = run.workspace ? "proposed" : "verified", ...options } = {}) {
  await iterate(run, task);
  await attest(run, task, "PARTIAL", { tests: [(run.workspace ? nodeTest : pythonTest)(name)], ...options });
  assert.equal(reproOf(run, task).status, status);
}

/** The test passes on the task's own lane, which is then given back. */
async function passAndGiveBack(run, task) {
  await iterate(run, task);
  assert.equal(reproOf(run, task).passed.lane, laneOf(run, task).id);
  await reset(run, task);
  assert.equal(laneOf(run, task).status, "returned");
}

const reviewDeviation = (run, options) => attest(run, "T-1", "PARTIAL", { plan: FAILS_CLOSED, ...options });

function assertAccepted(run, { rule }) {
  assert.equal(rule, 2);
  assert.deepEqual([taskOf(run, "T-1").status, laneOf(run, "T-1").status], ["done", "done"]);
}

/** Rule 3 returned T-1, and the known issue it filed gives `why` as a reason. */
function assertReturned(run, { rule }, why) {
  assert.equal(rule, 3);
  assert.deepEqual([taskOf(run, "T-1").status, laneOf(run, "T-1").status], ["returned", "returned"]);
  const [issue, ...others] = stateOf(run).plan_hold_known_issues;
  assert.deepEqual([issue.rule, issue.task, others.length], [3, "T-1", 0]);
  assert.ok(issue.unsafe.includes(why), JSON.stringify(issue.unsafe));
}

const TAKEN_OVER = "R-1 (from T-2/R-1) was not run on this head";

/** T-1 is under review on its only try and has taken over the confirmed test of T-2, which comes with a pass when `passed`. */
async function buildThatTookTestOver({ passed = false, ...params } = {}) {
  const run = await startBuild({ steps: 2, lane_iter_cap: 2, ...params });
  await attachTest(run, "T-2", `taken${builds}`);
  if (passed) await passAndGiveBack(run, "T-2");
  else await reset(run, "T-2");
  write(run.state_file, { ...stateOf(run), lane_iter_cap: 1 });
  await iterate(run, "T-1");
  assert.equal(laneOf(run, "T-1").status, "attesting");
  await D.call("resolve_task", { run_id: run.run_id, task_id: "T-2", resolution: "superseded_by", by_task: "T-1", reason: "one step delivers both" });
  assert.deepEqual([reproOf(run, "T-1").moved_from, Boolean(reproOf(run, "T-1").passed)], ["T-2/R-1", passed]);
  return run;
}

test("P-3.1 rule 3 returns a task that took a confirmed test over during its last review, and the known issue names the test", async () => {
  for (const passed of [false, true]) {
    const run = await buildThatTookTestOver({ passed, hold_policy: "auto_policy" });
    assertReturned(run, (await reviewDeviation(run)).plan_hold_answer, TAKEN_OVER);
  }
});

test("P-3.1 set_hold_policy answers a lane that is held already by the same rule", async () => {
  const run = await buildThatTookTestOver();
  assert.equal((await reviewDeviation(run)).lane_status, "held");
  const held = stateOf(run);
  held.lanes.find(({ status }) => status === "held").plan_hold.severity = "FAILS-CLOSED";
  const withoutTest = structuredClone(held);
  delete withoutTest.tasks.find(({ id }) => id === "T-1").repros;
  const answerByRule = async (state) => {
    write(run.state_file, state);
    const { answered } = await D.call("set_hold_policy", { run_id: run.run_id, hold_policy: "auto_policy", by: "the operator", reason: "answer by rule" });
    return answered[0];
  };
  assertAccepted(run, await answerByRule(withoutTest));
  assertReturned(run, await answerByRule(held), TAKEN_OVER);
});

test("P-3.2 rule 2 closes a task without a test and one whose confirmed test passed on the head, but not one whose test came with this review", async () => {
  const withoutTest = await startBuild({ steps: 1, lane_iter_cap: 1, hold_policy: "auto_policy" });
  await iterate(withoutTest, "T-1");
  const underReview = stateOf(withoutTest);
  assertAccepted(withoutTest, (await reviewDeviation(withoutTest)).plan_hold_answer);

  write(withoutTest.state_file, underReview);
  const { plan_hold_answer } = await reviewDeviation(withoutTest, { tests: [pythonTest("attached")] });
  assertReturned(withoutTest, plan_hold_answer, "the attestation's PLAN, FLAG or ATTEST lines cannot be read cleanly");

  const withPass = await startBuild({ steps: 1, lane_iter_cap: 2, hold_policy: "auto_policy" });
  await attachTest(withPass, "T-1", "ran");
  await iterate(withPass, "T-1");
  assertAccepted(withPass, (await reviewDeviation(withPass)).plan_hold_answer);
  assert.equal(reproOf(withPass, "T-1").status, "verified");
});

test("P-3.4 in a workspace build rule 2 accepts only a test that passed in this lane on its head", async () => {
  const run = await startBuild({ workspace: true, steps: 1, lane_iter_cap: 2, hold_policy: "auto_policy" });
  await attachTest(run, "T-1", "judged");
  await iterate(run, "T-1", { files: { "src/judged.txt": "there\n" }, proven: ["R-1"] });
  const underReview = stateOf(run);
  const { id, last_head_sha } = laneOf(run, "T-1");
  const { status, passed } = reproOf(run, "T-1");
  assert.deepEqual([status, passed.lane, passed.head_sha], ["verified", id, last_head_sha]);

  const reviewWith = async (change) => {
    const state = structuredClone(underReview);
    Object.assign(state.tasks[0].repros[0], change);
    write(run.state_file, state);
    return (await reviewDeviation(run)).plan_hold_answer;
  };
  for (const change of [{}, { status: "rejected", passed: null }, { status: "retired", passed: null }]) assertAccepted(run, await reviewWith(change));
  for (const change of [
    { passed: { ...passed, head_sha: "e".repeat(40) } },
    { passed: { ...passed, lane: "L-9" } },
    { passed: null },
    { status: "proposed", passed: null },
  ]) assertReturned(run, await reviewWith(change), "R-1 was not run on this head");
});

/** The wave's gate: every lane answers with an empty review, `settle` works on the findings, and the gate is recorded. */
async function reviewGate(run, settle) {
  const gate = await D.call("open_wave_gate", { run_id: run.run_id });
  for (const { lane, role, prompt_skeleton } of gate.gate_lanes) {
    const prompt_file = path.join(T.root, `gate-${run.run_id}-${gate.cycle}-${lane}.md`);
    write(prompt_file, prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
    const { output_file } = await D.call("assign_task", { run_id: gate.gate_run_id, lane, prompt_file });
    const review = JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] });
    write(output_file, `SPEC_FLOW_REVIEW ${review}\n${role === "attack" ? "" : "VERDICT: SHIP\n"}`);
    await D.call("record_result", { run_id: gate.gate_run_id, lane, exit_code: 0 });
  }
  await settle(gate);
  return D.call("record_wave_gate", { run_id: run.run_id });
}

/** T-1 lands in the first wave, and its gate adopts `count` findings: each becomes a task of the second wave, beside T-2. */
async function buildWithFindings({ count, ...options }) {
  const run = await startBuild({ steps: 2, route: ["T-1"], reachability_rules: true, ...options });
  await finish(run, "T-1");
  answerInContainer(PASSES);
  await D.merge(run);
  const { new_tasks } = await reviewGate(run, async ({ gate_run_id, gate_lanes }) => {
    for (const id of FINDINGS.slice(0, count)) {
      const added = await D.call("ledger_add", {
        run_id: gate_run_id, lane: gate_lanes[0].lane, severity: "MAJOR", scope_kind: "requirement", scope_ref: "AC-1",
        trigger: "routine input", consequence: "wrong output", evidence: "src/f1.txt:1", description: `defect ${id}`,
        ref: `${run.workspace ? "api/" : ""}src/f1.txt:1`,
      });
      assert.equal(added.id, id);
      const { evidence_id } = await proveInContainer(run, { run_id: gate_run_id }, id, showsDefect(id));
      await D.call("adjudicate", { run_id: gate_run_id, finding_id: id, disposition: "ADOPTED", evidence: evidence_id });
    }
  });
  assert.equal(new_tasks.length, count);
  await routeWave(run, ["T-2", ...new_tasks]);
  return { run, tasks: new_tasks };
}

/** T-2 lands in the second wave with what the findings asked for, and the wave's gate confirms every fix. */
async function landFixes(run, tasks) {
  await finish(run, "T-2");
  for (const task of tasks) if (laneOf(run, task).status !== "returned") await reset(run, task);
  answerInContainer(PASSES);
  await D.merge(run);
  return reviewGate(run, async ({ gate_run_id, cycle }) => {
    for (const finding_id of FINDINGS.slice(0, tasks.length)) {
      await D.call("adjudicate", { run_id: gate_run_id, finding_id, disposition: "ADOPTED", force: true, note: "T-2 landed the fix", cycle_fixed: cycle });
      await D.call("accept_fix", { run_id: gate_run_id, finding_id, operator_decision: "the fix is there" });
    }
  });
}

function assertKeptOpen(run, task, finding, { cycle }) {
  const { status, history, repros } = taskOf(run, task);
  assert.equal(status, "returned");
  const { note } = history.at(-1);
  for (const text of [finding, `cycle ${cycle}`, "R-1", repros[0].file]) assert.ok(note.includes(text), `${text} is missing in: ${note}`);
}

test("P-3.3 the gate that settles a finding leaves its task open while the task holds an open test, and route_wave picks it", async () => {
  const { run, tasks } = await buildWithFindings({ count: 4 });
  const [neverPassed, passedElsewhere, withoutTest, withRejected] = tasks;
  await attachTest(run, neverPassed, "never", { cites: "AC-1" });
  await attachTest(run, passedElsewhere, "elsewhere", { cites: "AC-1" });
  await passAndGiveBack(run, passedElsewhere);
  await iterate(run, withoutTest);
  await attest(run, withoutTest, "NOT-FIXED");
  await attachTest(run, withRejected, "refuted", { cites: "AC-1", answer: PASSES, status: "rejected" });

  const recorded = await landFixes(run, tasks);
  assert.deepEqual([recorded.gate, recorded.unresolved], ["OPEN", []], JSON.stringify(recorded));
  assert.deepEqual(recorded.auto_closed, [withoutTest, withRejected]);
  for (const task of [withoutTest, withRejected]) assert.equal(taskOf(run, task).status, "done");
  assertKeptOpen(run, neverPassed, "F-001", recorded);
  assertKeptOpen(run, passedElsewhere, "F-002", recorded);

  assert.deepEqual((await routeWave(run, [neverPassed, passedElsewhere])).picked, [neverPassed, passedElsewhere]);
});

test("P-3.3 in a workspace build the gate leaves a task open whose test nobody has judged yet", async () => {
  const { run, tasks } = await buildWithFindings({ workspace: true, count: 2 });
  const [unjudged, withoutTest] = tasks;
  await attachTest(run, unjudged, "unjudged", { cites: "AC-1" });
  await iterate(run, withoutTest);
  await attest(run, withoutTest, "NOT-FIXED");

  const recorded = await landFixes(run, tasks);
  assert.deepEqual(recorded.auto_closed, [withoutTest]);
  assert.equal(taskOf(run, withoutTest).status, "done");
  assertKeptOpen(run, unjudged, "F-001", recorded);
  assert.deepEqual((await routeWave(run, [unjudged])).picked, [unjudged]);
});

test("P-3.3 a task the gate closes with a confirmed test leaves the run unverified until a merge has run the test", async () => {
  const { run, tasks } = await buildWithFindings({ count: 2 });
  const [withTest, withoutTest] = tasks;
  await attachTest(run, withTest, "kept", { cites: "AC-1" });
  await iterate(run, withTest);
  await attest(run, withTest, "FIXED");
  await iterate(run, withoutTest);
  await attest(run, withoutTest, "NOT-FIXED");
  await reset(run, withoutTest);
  await iterate(run, "T-2");
  await reset(run, "T-2");
  answerInContainer(PASSES);
  await D.merge(run);
  await reviewGate(run, async ({ gate_run_id, cycle }) => {
    await D.call("adjudicate", { run_id: gate_run_id, finding_id: "F-001", disposition: "ADOPTED", force: true, note: "landed", cycle_fixed: cycle });
    const { evidence_id } = await proveInContainer(run, { run_id: gate_run_id }, "F-001", showsDefect("F-001"));
    await D.call("attest", { run_id: gate_run_id, lane: "claude-blind", attestations: [{ finding_id: "F-001", stance: "NOT-FIXED", evidence: `still wrong: ${evidence_id}` }] });
  });
  assert.equal(taskOf(run, withTest).status, "returned");

  await routeWave(run, ["T-2"]);
  await finish(run, "T-2");
  answerInContainer(PASSES);
  await D.merge(run);
  assert.deepEqual(stateOf(run).waves.at(-1).merge_assigned.repro_rows, []);
  const recorded = await reviewGate(run, async ({ gate_run_id, cycle }) => {
    for (const finding_id of FINDINGS.slice(0, 2)) {
      await D.call("adjudicate", { run_id: gate_run_id, finding_id, disposition: "ADOPTED", force: true, note: "T-2 landed the fix", cycle_fixed: cycle });
      await D.call("accept_fix", { run_id: gate_run_id, finding_id, operator_decision: "the fix is there" });
    }
  });
  assert.deepEqual(recorded.auto_closed, tasks);
  for (const task of tasks) assert.equal(taskOf(run, task).status, "done");

  const status = () => D.call("impl_status", { run_id: run.run_id });
  const [unrun, ...others] = (await status()).unverified;
  assert.deepEqual(others, []);
  assert.ok(unrun?.startsWith(`${withTest} `) && unrun.includes("R-1"), unrun);
  await assert.rejects(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" }), new RegExp(`${withTest} was resolved after the wave \\d+ merge was assigned`));

  assert.equal((await routeWave(run, [])).merge_only, true);
  answerInContainer(PASSES);
  await D.merge(run);
  assert.deepEqual(stateOf(run).waves.at(-1).merge_assigned.repro_rows.map(({ task, id }) => `${task}/${id}`), [`${withTest}/R-1`]);
  await reviewGate(run, async () => {});
  assert.deepEqual((await status()).unverified, []);
  const closed = await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
  assert.equal(closed.outcome, "complete", JSON.stringify(closed));
});
