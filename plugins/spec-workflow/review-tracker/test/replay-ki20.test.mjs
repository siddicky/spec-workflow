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
  return {
    lane,
    notes: task.repro_notes?.length ?? 0,
    view: {
      iter: iterations.length,
      laneStatus: lane === undefined ? "checking" : lane.status,
      taskStatus: task.status === "done" ? "done" : "open",
      flagged: [...(flags?.likely_weakened ?? []), ...(flags?.test_disabled ?? [])].length > 0,
      misses: lane?.attest?.flag_misses ?? 0,
      lastUnanswered: (attestations.at(-1)?.unanswered_flags ?? []).length > 0,
      reviewRule: task.review_rule !== undefined,
    },
  };
}

function readAnswer(text, { flagged, misses }) {
  const [, v] = /^ATTEST T-1: (FIXED|PARTIAL|NOT-FIXED) /m.exec(text);
  const [, a] = /^FLAG J-1: (OK|PROBLEM) /m.exec(text) ?? [null, "NONE"];
  if (flagged && a === "NONE" && misses === 0) return { action: "FirstMiss", inputs: { v } };
  return { action: "Record", inputs: { v, a, converges: /^REPRO R-1: /m.test(text) } };
}

function readAttestation(call, stateFile) {
  const before = readState(call.before(stateFile));
  const step = readAnswer(call.before(before.lane.attest.output_file), before.view);
  const filed = readState(call.after(stateFile)).notes - before.notes;
  assert.equal(filed, step.inputs.converges ? 1 : 0, "the reproduction block of an answer is filed as a note");
  return step;
}

function readSteps(calls) {
  const created = calls.find(({ tool }) => tool === "create_impl_run");
  const stateFile = created.answer.state_file;
  const steps = [{ action: "Init", inputs: {}, state: readState(created.after(stateFile)).view, refused: false }];
  for (const [n, call] of calls.entries()) {
    const { tool, error } = call;
    if (error) assert.equal(error.name, "ToolError", error.message);
    if (NO_STEP.includes(tool)) continue;
    if (tool === "assign_lane_iteration" && !error && calls[n + 1]?.tool === "record_lane_iteration") continue;
    const read = {
      assign_lane_iteration: () => ({ action: "Iterate", inputs: {} }),
      record_lane_iteration: () => ({ action: "Iterate", inputs: {} }),
      assign_lane_attest: () => ({ action: "AssignAttest", inputs: {} }),
      record_lane_attest: () => readAttestation(call, stateFile),
    }[tool];
    assert.ok(read, `${tool} is no step of the model`);
    steps.push({ ...read(), state: readState(call.after(stateFile)).view, refused: error !== undefined });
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
    return lines.slice(0, line - 1).some(({ action }) => action === "FirstMiss") ? [{ n, line }] : [];
  });
  assert.ok(closings.length > 0, "no run is rejected at the second miss");
  for (const { n, line } of closings) {
    const withGuard = unedited.runs[n].slice(0, line);
    const withoutGuard = edited.runs[n].slice(0, line);
    assert.deepEqual(requests(withGuard), requests(withoutGuard));
    assert.deepEqual([withoutGuard.at(-1).state.taskStatus, withGuard.at(-1).state.taskStatus], ["done", "open"], `run ${n + 1}`);
  }
});

test("P-8.5 every line the driver logs is a call of the tracker with that outcome and those values", () => {
  assert.ok(replayed.recordings.length > 0, replayed.lastLine);
  assert.ok(replayed.recordings[0].runs.length >= 105, replayed.lastLine);
  for (const recording of replayed.recordings) assertLinesAreCalls(recording, readSteps);
});

test("P-8.5 a refusal that the tracker did not give is found", () => {
  const [recording] = falselyRefused.recordings;
  assert.equal(recording.runs.length, 2);
  assert.equal(recording.runs[1].at(-1).refused, true);
  assert.throws(() => assertLinesAreCalls(recording, readSteps), /run 2 logs other steps than the calls it made/);
});
