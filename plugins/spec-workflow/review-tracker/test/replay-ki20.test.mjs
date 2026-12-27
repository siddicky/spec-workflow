import { test, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { assertLinesAreCalls, createConnectedRepo, replayGuard } from "./helpers/replay-connected.mjs";
import { setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-replay-ki20-");
after(env.cleanup);

const { judge } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/replay-trace.mjs"));

const ID = "KI-20";
const TRACKER_FILE = "plugins/spec-workflow/review-tracker/server/impl.mjs";
const DRIVER_FILE = `.claude/specs/monotonic-gate-convergence.conformance/${ID}/driver.mjs`;

const replaceOnce = (before, replacement) => (text) => {
  assert.equal(text.split(before).length, 2, `${before} is there once`);
  return text.replace(before, () => replacement);
};
const lowerOnlyWithReviewRule = replaceOnce("unanswered.length && (task.review_rule || s.monotonic_gate === true)", "unanswered.length && task.review_rule");
const addRefusalToRunTwo = replaceOnce(
  "emit({ run, end: true });",
  'if (run === 2) emit({ run, action: "Iterate", inputs: {}, state: steps.view(), refused: true });\n    emit({ run, end: true });',
);

const thisTree = createConnectedRepo(path.join(env.root, "this-tree"));
const withDefect = createConnectedRepo(path.join(env.root, "with-defect"), { [TRACKER_FILE]: lowerOnlyWithReviewRule });
const withFalseRefusal = createConnectedRepo(path.join(env.root, "with-false-refusal"), { [DRIVER_FILE]: addRefusalToRunTwo });
const [replayed, defective, falselyRefused] = await Promise.all([
  replayGuard(thisTree, ID, { record: true }),
  replayGuard(withDefect, ID, { runs: 20 }),
  replayGuard(withFalseRefusal, ID, { runs: 2, record: true }),
]);

const TASK = "T-1";
const NO_STEP = ["preflight_impl_run", "create_impl_run", "route_wave"];

function readState(text) {
  const state = JSON.parse(text);
  const task = state.tasks.find(({ id }) => id === TASK);
  const lane = state.lanes.filter(({ task_id }) => task_id === TASK).at(-1);
  const iterations = (lane?.history ?? []).filter(({ iter }) => Number.isInteger(iter));
  const attestations = (lane?.history ?? []).filter(({ attest }) => attest !== undefined);
  const flags = iterations.at(-1)?.integrity_flags;
  const findings = attestations.map((review) => {
    const { iter } = lane.history.slice(0, lane.history.indexOf(review)).findLast((entry) => Number.isInteger(entry.iter));
    return `${lane.id}#${iter}`;
  });
  return {
    lane,
    blockNotes: (task.repro_notes ?? []).filter(({ converged }) => !converged).length,
    findings,
    view: {
      iter: iterations.length,
      laneStatus: lane === undefined ? "checking" : lane.status,
      taskStatus: task.status === "done" ? "done" : "open",
      flagged: [...(flags?.likely_weakened ?? []), ...(flags?.test_disabled ?? [])].length > 0,
      misses: lane?.attest?.flag_misses ?? 0,
      lastUnanswered: (attestations.at(-1)?.unanswered_flags ?? []).length > 0,
      reviewRule: task.review_rule !== undefined,
      repeatMiss: attestations.some(({ unanswered_flags: unanswered = [] }) => unanswered.length > 0),
    },
  };
}

function readAnswer(text) {
  const [, v] = /^ATTEST T-1: (FIXED|PARTIAL|NOT-FIXED) /m.exec(text);
  const [, a] = /^FLAG J-1: (OK|PROBLEM) /m.exec(text) ?? [null, "NONE"];
  const answeredFixed = [...text.matchAll(/^PRIOR (L-\d+#\d+): FIXED /gm)].map(([, finding]) => finding);
  return { v, a, hasReproduction: /^REPRO R-1: /m.test(text), answeredFixed };
}

function readReview(call, stateFile) {
  const before = readState(call.before(stateFile));
  const after = readState(call.after(stateFile));
  const answer = readAnswer(call.before(before.lane.attest.output_file));
  const answersEveryFinding = before.findings.every((finding) => answer.answeredFixed.includes(finding));
  return { ...answer, before, after, answersEveryFinding, isFiled: after.blockNotes - before.blockNotes === 1 };
}

function readAttestation(call, stateFile) {
  const { answer, error } = call;
  const { lane, view } = readState(call.before(stateFile));
  if (error) return { review: { error, head: lane.last_head_sha, before: view } };
  const { v, a, before, after: { view: state }, hasReproduction, answersEveryFinding, isFiled } = readReview(call, stateFile);
  const isFirstMiss = before.view.flagged && a === "NONE" && before.view.misses === 0;
  assert.equal(answer.needs_reattest === true, isFirstMiss, "the tracker asks again after the first miss on a head, and only then");
  assert.equal(isFiled, hasReproduction && !isFirstMiss, "the reproduction block of a recorded answer is filed as a note");
  const converges = answersEveryFinding && (hasReproduction || before.findings.length > 0);
  return { review: { answer, before: view, state, inputs: { v, a, converges } } };
}

const stateFileOf = (calls) => calls.find(({ tool }) => tool === "create_impl_run").answer.state_file;

function readSteps(calls) {
  const created = calls.find(({ tool }) => tool === "create_impl_run");
  const stateFile = stateFileOf(calls);
  const steps = [{ action: "Init", inputs: {}, state: readState(created.after(stateFile)).view, refused: false }];
  for (const [n, call] of calls.entries()) {
    const { tool, error } = call;
    if (error) assert.equal(error.name, "ToolError", error.message);
    if (NO_STEP.includes(tool)) continue;
    if (tool === "assign_lane_iteration" && !error && calls[n + 1]?.tool === "record_lane_iteration") continue;
    if (tool === "record_lane_attest") {
      steps.push(readAttestation(call, stateFile));
      continue;
    }
    const action = { assign_lane_iteration: "Iterate", record_lane_iteration: "Iterate", assign_lane_attest: "AssignAttest" }[tool];
    assert.ok(action, `${tool} is no step of the model`);
    steps.push({ action, inputs: {}, state: readState(call.after(stateFile)).view, refused: error !== undefined });
  }
  return steps;
}

const requests = (lines) => lines.map(({ action, inputs }) => ({ action, inputs }));
const isUnansweredFixed = ({ action, inputs, refused }) => action === "Record" && inputs.v === "FIXED" && inputs.a === "NONE" && !refused;

test("P-8.1 the replay of KI-20 on this tree agrees, and its result has refused lines", () => {
  assert.deepEqual([replayed.exit, replayed.lastLine], [0, "agrees"], replayed.stderr);
  const { verdict, facts } = replayed.result;
  assert.equal(verdict, "agrees");
  assert.ok(facts.runs >= 105, `${facts.runs} runs`);
  assert.ok(facts.actions.Iterate.refused > 0);
  assert.ok(facts.actions.AssignAttest.refused > 0);
  assert.ok(facts.actions.Record.refused > 0);
  assert.ok(facts.actions.FirstMiss.refused > 0);
});

test("P-8.1 the replay disagrees on a tracker that does not lower an unanswered FIXED", () => {
  assert.equal(defective.exit, 1, defective.stderr);
  assert.match(defective.lastLine, /^disagrees: run \d+, line \d+: the model cannot take Record with \{"v":"FIXED","a":"NONE",/);
  assert.equal(defective.result.facts.runs, 20);
});

test("P-8.1 without the guard a second unanswered FIXED closes the task, and with it the same scenario leaves it open", () => {
  assert.equal(replayed.recordings.length, 3, replayed.lastLine);
  const [, unedited, edited] = replayed.recordings;
  assert.deepEqual([unedited.runs.length, edited.runs.length], [20, 20]);
  const { runs: verdicts, reason } = judge(thisTree.modelDir(ID), edited.runs, replayed.view);
  assert.equal(reason, undefined);
  const closings = edited.runs.flatMap((lines, n) => {
    const { accepted, line } = verdicts[n];
    if (accepted || !isUnansweredFixed(lines[line - 1])) return [];
    return lines.slice(0, line - 1).some(({ action, refused }) => action === "FirstMiss" && !refused) ? [{ n, line }] : [];
  });
  assert.ok(closings.length > 0, "no run is rejected at the second miss");
  for (const { n, line } of closings) {
    const withGuard = unedited.runs[n].slice(0, line);
    const withoutGuard = edited.runs[n].slice(0, line);
    assert.deepEqual(requests(withGuard), requests(withoutGuard));
    assert.deepEqual([withoutGuard.at(-1).state.taskStatus, withGuard.at(-1).state.taskStatus], ["done", "open"], `run ${n + 1}`);
  }
});

test("P-8.1 a second assignment is taken while one is in flight, and after a first miss it starts again at 0", () => {
  const pairs = replayed.recordings[0].runs.flatMap((lines) => lines.flatMap((line, n) => {
    const next = lines[n + 1];
    if ([line, next].some((one) => one?.action !== "AssignAttest" || one.refused)) return [];
    const step = lines.slice(0, n).findLast(({ refused }) => !refused).action;
    return [{ step, misses: [line.state.misses, next.state.misses] }];
  }));
  const { FirstMiss: afterMiss = [], Iterate: afterIteration = [] } = Object.groupBy(pairs, ({ step }) => step);
  assert.ok(afterMiss.length > 0, "no second assignment after a first miss");
  assert.ok(afterIteration.length > 0, "no second assignment without a miss");
  for (const { misses } of afterMiss) assert.deepEqual(misses, [1, 0]);
  for (const { misses } of afterIteration) assert.deepEqual(misses, [0, 0]);
});

test("P-8.1 a PARTIAL with a filed note closes the task only when it answers the earlier findings with FIXED", () => {
  const { runs, callsOfRun } = replayed.recordings[0];
  const reviews = runs.flatMap((_, n) => {
    const calls = callsOfRun(n + 1);
    return calls.filter(({ tool, error }) => tool === "record_lane_attest" && !error).map((call) => readReview(call, stateFileOf(calls)));
  }).filter(({ v, a, isFiled, before }) => v === "PARTIAL" && a === "OK" && isFiled && before.findings.length > 0);
  const { true: answering = [], false: silent = [] } = Object.groupBy(reviews, ({ answersEveryFinding }) => answersEveryFinding);
  assert.ok(answering.length > 0, "no review answers the earlier findings");
  assert.ok(silent.length > 0, "no review leaves the earlier findings out");
  for (const { after } of answering) assert.equal(after.view.taskStatus, "done");
  for (const { after } of silent) assert.equal(after.view.taskStatus, "open");
});

test("P-8.1 a later PARTIAL without a block closes the task only when it answers the earlier findings with FIXED and the flag with OK", () => {
  const expected = [
    { a: "OK", answersEveryFinding: true, converges: true, taskStatus: "done", lastUnanswered: false },
    { a: "OK", answersEveryFinding: false, converges: false, taskStatus: "open", lastUnanswered: false },
    { a: "NONE", answersEveryFinding: true, converges: true, taskStatus: "open", lastUnanswered: true },
    { a: "PROBLEM", answersEveryFinding: true, converges: true, taskStatus: "open", lastUnanswered: false },
  ];
  const { runs, callsOfRun } = replayed.recordings[0];
  const lastReviews = runs.map((lines, n) => {
    const calls = callsOfRun(n + 1);
    const call = calls.findLast(({ tool, error }) => tool === "record_lane_attest" && !error);
    const line = lines.findLast(({ action, refused }) => ["FirstMiss", "Record"].includes(action) && !refused);
    return { ...readReview(call, stateFileOf(calls)), line };
  }).filter(({ v, hasReproduction, before }) => v === "PARTIAL" && !hasReproduction && before.view.flagged && before.findings.length > 0);
  for (const { a, answersEveryFinding, converges, taskStatus, lastUnanswered } of expected) {
    const found = lastReviews.filter((review) => review.a === a && review.answersEveryFinding === answersEveryFinding);
    assert.ok(found.length > 0, `no run ends with the flag answered ${a} and the earlier findings ${answersEveryFinding ? "answered" : "left out"}`);
    for (const { line } of found) {
      assert.deepEqual([line.action, line.inputs], ["Record", { v: "PARTIAL", a, converges }]);
      assert.deepEqual([line.state.taskStatus, line.state.lastUnanswered], [taskStatus, lastUnanswered]);
    }
  }
});

test("P-8.5 every line the driver logs is a call of the tracker with that outcome and those values", () => {
  assert.ok(replayed.recordings.length > 0, replayed.lastLine);
  assert.ok(replayed.recordings[0].runs.length >= 105, replayed.lastLine);
  for (const recording of replayed.recordings) assertLinesAreCalls(recording, readSteps, ID);
});

test("P-8.5 a refusal that the tracker did not give is found", () => {
  const [recording] = falselyRefused.recordings;
  assert.equal(recording.runs.length, 2);
  assert.equal(recording.runs[1].at(-1).refused, true);
  assert.throws(() => assertLinesAreCalls(recording, readSteps, ID), /run 2 logs other steps than the calls it made/);
});
