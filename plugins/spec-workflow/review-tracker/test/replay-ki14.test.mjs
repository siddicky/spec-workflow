import { test, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { assertLinesAreCalls, createConnectedRepo, replayGuard } from "./helpers/replay-connected.mjs";
import { setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-replay-ki14-");
after(env.cleanup);

const { judge } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/replay-trace.mjs"));

const ID = "KI-14";
const thisTree = createConnectedRepo(path.join(env.root, "this-tree"));
const replayed = await replayGuard(thisTree, ID, { record: true });

const TASK = "T-1";
const OTHER_TASK = "T-2";
const OF_THE_BUILD = ["preflight_impl_run", "create_impl_run", "route_wave"];

function creditOf(reproductions, head) {
  const outcomes = reproductions.map(({ last_run: run }) => (run?.head_sha === head ? run.passed : null));
  if (outcomes.length === 0 || outcomes.includes(null)) return "none";
  return outcomes.includes(false) ? "fail" : "pass";
}

function readState(text) {
  const state = JSON.parse(text);
  const task = state.tasks.find(({ id }) => id === TASK);
  const lane = state.lanes.filter(({ task_id }) => task_id === TASK).at(-1);
  const history = lane?.history ?? [];
  const iterations = history.filter(({ iter }) => Number.isInteger(iter));
  const attestations = history.filter(({ attest }) => attest !== undefined);
  const findings = attestations.slice(attestations.findLastIndex(({ attest }) => attest === "FIXED") + 1);
  const reproductions = task.repros ?? [];
  const verified = reproductions.filter(({ status }) => status === "verified");
  return {
    lane,
    verified,
    findings: findings.map((review) => {
      const { iter } = history.slice(0, history.indexOf(review)).findLast((entry) => Number.isInteger(entry.iter));
      return `${lane.id}#${iter}`;
    }),
    view: {
      iter: iterations.length,
      laneStatus: lane === undefined ? "checking" : lane.status,
      taskStatus: task.status === "done" ? "done" : "open",
      verified: verified.length > 0,
      unsettled: reproductions.some(({ status, runs }) => status === "unresolved" && runs.at(-1).unresolved_kind === "infra"),
      credit: creditOf(verified, iterations.at(-1)?.head_sha),
      earlierFinding: findings.length > 0,
    },
  };
}

const creationIn = (calls) => calls.find(({ tool }) => tool === "create_impl_run");
const stateFileOf = (calls) => creationIn(calls).answer.state_file;
const dockerControlOf = (calls) => path.join(creationIn(calls).args.path_env.split(path.delimiter)[0], "control.json");

/** What the model calls the answer's reproduction block, given what the stand-in Docker is set to answer when it is run. */
function readBlock(text, control) {
  if (!/^REPRO R-1: /m.test(text)) return "none";
  if (/^REALISM: EDGE /m.test(text)) return "filed";
  const [, file] = /^FILE: (\S+)$/m.exec(text);
  const [, command] = /^CMD: (.+)$/m.exec(text);
  if (!command.endsWith(`pytest ${file}`)) return "stored_unconfirmed";
  const { status } = control.exec.find(({ when }) => command.includes(when));
  return { 0: "stored_unconfirmed", 1: "stored_confirmed" }[status] ?? "stored_unsettled";
}

function readReview(call, calls) {
  const before = readState(call.before(stateFileOf(calls)));
  const after = readState(call.after(stateFileOf(calls)));
  const text = call.before(before.lane.attest.output_file);
  const [, v] = /^ATTEST T-1: (FIXED|PARTIAL|NOT-FIXED) /m.exec(text);
  const b = readBlock(text, JSON.parse(call.before(dockerControlOf(calls))));
  const answered = [...text.matchAll(/^PRIOR (L-\d+#\d+): FIXED /gm)].map(([, finding]) => finding);
  const others = before.findings.every((finding) => answered.includes(finding));
  return { v, b, others, before, after, answer: call.answer };
}

/** Whether this review leaves the task open although only the pass of an earlier confirmed reproduction is missing. */
function isHeldForCredit({ v, others, before, after }) {
  const { attest, contradiction, repros: { filed = [], stored = [] } = {} } = after.lane.history.findLast((entry) => entry.attest !== undefined);
  const hasOnlyNotes = [v, attest].every((verdict) => verdict === "PARTIAL") && !contradiction && filed.length > 0 && stored.length === 0;
  const lacksOnlyCredit = others && !before.view.unsettled && before.verified.length > 0 && before.view.credit !== "pass";
  return hasOnlyNotes && lacksOnlyCredit && after.view.taskStatus === "open";
}

function isAboutOtherTask({ tool, args, after: textAfter }, stateFile) {
  if (tool === "resolve_task" || OF_THE_BUILD.includes(tool)) return false;
  if (args.task_id !== undefined) return args.task_id === OTHER_TASK;
  return JSON.parse(textAfter(stateFile)).lanes.find(({ id }) => id === args.lane_id).task_id === OTHER_TASK;
}

const ownCalls = (calls) => calls.filter((call) => !isAboutOtherTask(call, stateFileOf(calls)));

function readSteps(calls) {
  const stateFile = stateFileOf(calls);
  let notesHeld = false;
  const viewOf = (text) => ({ ...readState(text).view, notesHeld });
  const readAttestation = (call) => {
    const { answer, error } = call;
    const before = viewOf(call.before(stateFile));
    if (error) return { review: { error, before } };
    const review = readReview(call, calls);
    notesHeld ||= isHeldForCredit(review);
    const { v, b, others } = review;
    return { review: { answer, before, state: viewOf(call.after(stateFile)), inputs: { v, b, others } } };
  };
  const steps = [{ action: "Init", inputs: {}, state: viewOf(creationIn(calls).after(stateFile)), refused: false }];
  const own = ownCalls(calls);
  for (const [n, call] of own.entries()) {
    const { tool, args, error } = call;
    if (error) assert.equal(error.name, "ToolError", error.message);
    if (OF_THE_BUILD.includes(tool) || tool === "assign_lane_attest") continue;
    if (tool === "assign_lane_iteration" && !error && own[n + 1]?.tool === "record_lane_iteration") continue;
    if (tool === "record_lane_attest") {
      steps.push(readAttestation(call));
      continue;
    }
    const read = {
      assign_lane_iteration: () => ({ action: "Iterate", inputs: {} }),
      record_lane_iteration: () => ({ action: "Iterate", inputs: {} }),
      resolve_task: () => {
        assert.deepEqual([args.task_id, args.resolution, args.by_task], [OTHER_TASK, "superseded_by", TASK]);
        if (error) assert.ok(error.message.startsWith(`${OTHER_TASK} cannot be superseded_by ${TASK} now: ${OTHER_TASK}/R-1 `), error.message);
        return { action: "TakeOver", inputs: {} };
      },
    }[tool];
    assert.ok(read, `${tool} is no step of the model`);
    steps.push({ ...read(), state: viewOf(call.after(stateFile)), refused: error !== undefined });
  }
  return steps;
}

const reviewsOfRun = (calls) => ownCalls(calls).filter(({ tool, error }) => tool === "record_lane_attest" && !error).map((call) => readReview(call, calls));
const reviewsOf = ({ runs, callsOfRun }) => runs.flatMap((_, n) => reviewsOfRun(callsOfRun(n + 1)));

const requests = (lines) => lines.map(({ action, inputs }) => ({ action, inputs }));
const isTakenRecord = ({ action, refused }) => action === "Record" && !refused;
const isNotesOnly = (line) => isTakenRecord(line) && line.inputs.v === "PARTIAL" && line.inputs.b === "filed";

test("P-8.2 the replay of KI-14 on this tree agrees, and its result has refused lines", () => {
  assert.deepEqual([replayed.exit, replayed.lastLine], [0, "agrees"], replayed.stderr);
  const { verdict, facts } = replayed.result;
  assert.equal(verdict, "agrees");
  assert.ok(facts.runs >= 105, `${facts.runs} runs`);
  assert.ok(facts.actions.Iterate.refused > 0);
  assert.ok(facts.actions.Record.refused > 0);
});

test("P-8.2 the tracker refuses an iteration of a lane that waits for its attestation and an attestation of a lane that is done", () => {
  const refused = replayed.recordings[0].runs.flat().filter((line) => line.refused);
  const isRefusedIn = (action, laneStatus) => refused.some((line) => line.action === action && line.state.laneStatus === laneStatus);
  assert.ok(isRefusedIn("Iterate", "attesting"));
  assert.ok(isRefusedIn("Record", "done"));
});

test("P-8.2 a PARTIAL closes the task in both ways, and a verified reproduction has then passed on the lane's head", () => {
  const closing = reviewsOf(replayed.recordings[0]).filter(({ v, after: { view } }) => v === "PARTIAL" && view.taskStatus === "done");
  const { true: unconfirmed = [], false: onNotes = [] } = Object.groupBy(closing, ({ answer }) => answer.accepted_on_unconfirmed === true);
  for (const { b, answer } of onNotes) {
    assert.equal(b, "filed");
    assert.ok(answer.accepted_on_notes.length > 0);
  }
  for (const [way, reviews] of Object.entries({ unconfirmed, onNotes })) {
    const withVerified = reviews.filter(({ before }) => before.view.verified);
    assert.ok(withVerified.length > 0, `no PARTIAL closes a task with a verified reproduction: ${way}`);
    for (const { before } of withVerified) assert.equal(before.view.credit, "pass");
  }
});

test("P-8.2 without the guard a PARTIAL with only a note closes a task whose verified reproduction did not pass, and with it the task stays open", () => {
  assert.equal(replayed.recordings.length, 3, replayed.lastLine);
  const [, unedited, edited] = replayed.recordings;
  assert.deepEqual([unedited.runs.length, edited.runs.length], [20, 20]);
  const { runs: verdicts, reason } = judge(thisTree.modelDir(ID), edited.runs, replayed.view);
  assert.equal(reason, undefined);
  const closings = edited.runs.flatMap((lines, n) => {
    const { accepted, line } = verdicts[n];
    return !accepted && isNotesOnly(lines[line - 1]) ? [{ n, line }] : [];
  });
  assert.ok(closings.length > 0, "no run is rejected at a PARTIAL with only a note");
  for (const { n, line } of closings) {
    const withGuard = unedited.runs[n].slice(0, line);
    const withoutGuard = edited.runs[n].slice(0, line);
    assert.deepEqual(requests(withGuard), requests(withoutGuard));
    assert.deepEqual([withoutGuard.at(-1).state.taskStatus, withGuard.at(-1).state.taskStatus], ["done", "open"], `run ${n + 1}`);

    const { before, answer } = reviewsOfRun(edited.callsOfRun(n + 1))[withoutGuard.filter(isTakenRecord).length - 1];
    assert.ok(before.verified.some(({ runs }) => runs.at(-1).class !== "passed"), `run ${n + 1}: the last run of every verified reproduction passed`);
    assert.ok(answer.accepted_on_notes.length > 0);
    assert.equal(answer.accepted_on_unconfirmed, undefined);
  }
});

test("P-8.2 a lane is not attested after an iteration in which a verified reproduction fails or ends in an error", () => {
  const { runs, callsOfRun } = replayed.recordings[0];
  const iterations = runs.flatMap((_, n) => {
    const calls = callsOfRun(n + 1);
    return ownCalls(calls).filter(({ tool }) => tool === "record_lane_iteration").map((call) => readState(call.after(stateFileOf(calls))));
  });
  const outcomes = iterations.flatMap(({ verified, view: { laneStatus } }) => verified.map((one) => ({ outcome: one.runs.at(-1).class, laneStatus })));
  const { passed = [], failed = [], unresolved = [] } = Object.groupBy(outcomes, ({ outcome }) => outcome);
  assert.ok(passed.some(({ laneStatus }) => laneStatus === "attesting"));
  assert.ok(failed.length > 0, "no reproduction fails");
  assert.ok(unresolved.length > 0, "no run of a reproduction ends in an error");
  for (const { outcome, laneStatus } of [...failed, ...unresolved]) assert.notEqual(laneStatus, "attesting", outcome);
});

test("P-8.2 a later PARTIAL with only a note closes the task only when it answers every earlier finding with FIXED", () => {
  const reviews = reviewsOf(replayed.recordings[0]).filter(({ v, b, before: { findings, view } }) =>
    v === "PARTIAL" && b === "filed" && findings.length > 0 && !view.unsettled && (!view.verified || view.credit === "pass"));
  const { true: answering = [], false: silent = [] } = Object.groupBy(reviews, ({ others }) => others);
  assert.ok(answering.length > 0, "no review answers the earlier findings");
  assert.ok(silent.length > 0, "no review leaves an earlier finding out");
  for (const { after: { view } } of answering) assert.equal(view.taskStatus, "done");
  for (const { after: { view } } of silent) assert.equal(view.taskStatus, "open");
});

test("P-8.2 a PARTIAL without a note closes the task only when an earlier review found a defect, and one with only a note also on the first review", () => {
  const reviews = reviewsOf(replayed.recordings[0]).filter(({ v, b, others, before: { view } }) =>
    v === "PARTIAL" && ["none", "stored_unconfirmed", "filed"].includes(b) && others && !view.unsettled && (!view.verified || view.credit === "pass"));
  const statusesOf = (block, earlierFinding) => {
    const taken = reviews.filter(({ b, before: { view } }) => b === block && view.earlierFinding === earlierFinding);
    return [...new Set(taken.map(({ after: { view } }) => view.taskStatus))];
  };
  for (const b of ["none", "stored_unconfirmed"]) {
    assert.deepEqual(statusesOf(b, false), ["open"], `first review, ${b}`);
    assert.deepEqual(statusesOf(b, true), ["done"], `later review, ${b}`);
  }
  assert.deepEqual(statusesOf("filed", false), ["done"]);
  assert.deepEqual(statusesOf("filed", true), ["done"]);
});

test("P-8.2 most runs have one or two iterations and a few have three", () => {
  const { runs } = replayed.recordings[0];
  const withThree = runs.filter((lines) => lines.at(-1).state.iter === 3);
  assert.ok(withThree.length > 0);
  assert.ok(withThree.length < runs.length / 2, `${withThree.length} of ${runs.length} runs have three iterations`);
});

test("P-8.5 every line the driver logs is a call of the tracker with that outcome and those values", () => {
  assert.equal(replayed.recordings.length, 3, replayed.lastLine);
  assert.ok(replayed.recordings[0].runs.length >= 105, replayed.lastLine);
  for (const recording of replayed.recordings) assertLinesAreCalls(recording, readSteps, ID);
});
