/**
 * Runs the tracker of the commit in the working directory through KI-14's scenarios and prints what it did.
 * Each logged value is read from the state file after the call, and a line is refused when the tracker threw.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runDriver } from "./processes.mjs";

const TRACKER = path.resolve("plugins/spec-workflow/review-tracker");
const load = (file) => import(pathToFileURL(path.join(TRACKER, file)));

const TASK = "T-1";
const OTHER_TASK = "T-2";
const CRITERION = { [TASK]: "AC-1", [OTHER_TASK]: "AC-2" };
const MOST_ITERATIONS = 3;
const REPRODUCTIONS = ["other", ...Array.from({ length: MOST_ITERATIONS }, (_, n) => `review_${n + 1}`)];
const reproductionFile = (name) => `test/test_${name}.py`;
const reproductionText = (name) => `def test_${name}():\n    assert ${name}\n`;

const PASS = { status: 0, stdout: "1 passed in 0.01s\n" };
const FAIL = { status: 1, stdoutOf: (name) => `=================================== FAILURES ===================================
_________________________________ test_${name} _________________________________
${reproductionFile(name)}:2: in test_${name}
    assert ${name}
E   AssertionError
=========================== short test summary info ============================
FAILED ${reproductionFile(name)}::test_${name} - AssertionError
1 failed, 1 passed in 0.01s
` };
const ERROR = { status: 137, stderr: "Killed\n" };

/** How a review's reproduction block is written, what the container answers when it is run, and what the model calls that. */
const BLOCKS = {
  none: { b: "none" },
  note: { b: "filed", cites: "none", realism: "EDGE" },
  confirmed: { b: "stored_confirmed", container: FAIL },
  refuted: { b: "stored_unconfirmed", container: PASS },
  errored: { b: "stored_unsettled", container: ERROR },
  misshapen: { b: "stored_unconfirmed", container: FAIL, alsoNames: "test/test_neighbour.py" },
};

const VERDICTS = ["FIXED", "PARTIAL", "NOT-FIXED"];
const SETTLED = ["note", "none", "confirmed", "refuted"];
const ANY_BLOCK = [...SETTLED, "errored"];
const review = (v, block, answersEarlier = false) => ({ review: { v, block, answersEarlier } });
const reviews = (verdicts, blocks, answers = [false]) => answers.flatMap((answersEarlier) =>
  verdicts.flatMap((v) => blocks.map((block) => review(v, block, answersEarlier))));
const iterate = (container, work = "done") => ({ iterate: { container, work } });
const takeOver = { takeOver: true };

const alone = (steps) => steps.map((one) => [one]);
const afterTakeOver = (steps) => steps.map((one) => [takeOver, one]);

const STARTS = {
  reviewedFirst: { hasOther: true, steps: [iterate(PASS)] },
  neverPassing: { hasOther: true, steps: [iterate(PASS), review("PARTIAL", "confirmed"), iterate(PASS, "undone"), iterate(FAIL)] },
  passing: { steps: [iterate(PASS), review("PARTIAL", "confirmed"), iterate(PASS)] },
  unconfirmed: { steps: [iterate(PASS), review("PARTIAL", "misshapen"), iterate(PASS)] },
  unsettled: { steps: [iterate(PASS), review("PARTIAL", "errored"), iterate(PASS)] },
  takenOverBetween: { hasOther: true, steps: [iterate(PASS), review("NOT-FIXED", "none"), takeOver, iterate(PASS)] },
  passingAfterError: { steps: [iterate(PASS), review("NOT-FIXED", "confirmed"), iterate(ERROR), iterate(PASS)] },
  reviewedAfterUndone: { steps: [iterate(PASS, "undone"), iterate(PASS)] },
};
const SCENARIOS = [
  ["reviewedFirst", [
    ...afterTakeOver(reviews(VERDICTS, ANY_BLOCK)),
    ...alone(reviews(VERDICTS, SETTLED)),
    [review("NOT-FIXED", "confirmed"), takeOver],
  ]],
  ["neverPassing", [[], [takeOver]]],
  ["passing", alone(reviews(VERDICTS, ANY_BLOCK, [true, false]))],
  ["unconfirmed", alone(reviews(VERDICTS, SETTLED, [true, false]))],
  ["unsettled", alone([...reviews(["PARTIAL"], ANY_BLOCK, [true]), review("FIXED", "none")])],
  ["takenOverBetween", alone([...reviews(["PARTIAL"], SETTLED, [true, false]), review("FIXED", "none"), review("NOT-FIXED", "note", true)])],
  ["passingAfterError", alone([...reviews(["PARTIAL"], SETTLED, [true, false]), ...reviews(["FIXED", "NOT-FIXED"], SETTLED, [true])])],
  ["reviewedAfterUndone", alone(reviews(["PARTIAL"], SETTLED))],
].flatMap(([start, continuations]) => continuations.map((steps) => ({ start, steps })));

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

async function openTracker() {
  process.env.REVIEW_TRACKER_REX = "0";
  const { setupTestEnv } = await load("test/helpers/env.mjs");
  const helpers = await load("test/helpers/realign.mjs");
  const env = setupTestEnv("replay-ki14-");
  const { tools, ToolError } = await load("server/review-tracker.mjs");
  const docker = helpers.installFakeDocker(env.stateDir);
  return { env, helpers, tools, ToolError, docker, drive: helpers.drivers(tools) };
}

/** From here on the stand-in Docker gives `answer` to every run of a reproduction. */
function answerReproductions({ docker, helpers }, answer) {
  docker.setControl({
    model: { services: { web: { build: { context: "." } } } },
    exec: [
      ...helpers.execRules(Object.values(CRITERION)),
      ...REPRODUCTIONS.flatMap((name) => [
        { when: `sha256sum -- ${reproductionFile(name)}`, stdout: `${sha256(reproductionText(name))}  ${reproductionFile(name)}\n` },
        { when: `readlink -f -- ${reproductionFile(name)}`, stdout: `/app/${reproductionFile(name)}\n` },
        { when: `pytest ${reproductionFile(name)}`, ...answer, ...(answer.stdoutOf && { stdout: answer.stdoutOf(name) }) },
      ]),
    ],
  });
}

function writeExecutor({ env, helpers }, name, work) {
  const file = path.join(env.root, `${name}.sh`);
  helpers.write(file, `#!/bin/sh
mkdir -p src
echo ${name} > src/f1.txt
echo ${name} > src/f2.txt
${work === "undone" ? `mv src/f1.txt src/${name}.txt` : ":"}
git add -A
git -c commit.gpgsign=false commit -qm ${name}
`);
  fs.chmodSync(file, 0o755);
  return file;
}

function writeBlock(task, name, { cites = CRITERION[task], realism = "EXPECTED", alsoNames = "" }) {
  return `REPRO R-1: ${name}
FILE: ${reproductionFile(name)}
CMD: python -m pytest ${[reproductionFile(name), alsoNames].filter(Boolean).join(" ")}
CITES: ${cites}
REALISM: ${realism} — trigger: a rare input; signal: a log line
\`\`\`py
${reproductionText(name)}\`\`\`

`;
}

const writeAnswer = (task, { v, block, name, answered = [] }) => [
  ...(block === "none" ? [] : [writeBlock(task, name, BLOCKS[block])]),
  ...answered.map((finding) => `PRIOR ${finding}: FIXED — looked at the change`),
  "PLAN: FOLLOWS",
  `ATTEST ${task}: ${v} — looked at the change`,
  "",
].join("\n");

function creditOnHead(reproductions, head) {
  const last = reproductions.map(({ runs = [] }) => runs.findLast(({ phase, heads }) => phase === "fix" && heads?.["."] === head));
  if (last.length === 0 || last.includes(undefined)) return "none";
  return last.every((run) => run.class === "passed") ? "pass" : "fail";
}

function hasFindingSinceFixed(history) {
  const last = history.findLast(({ attest }) => attest !== undefined);
  return last !== undefined && last.attest !== "FIXED";
}

function readView({ helpers }, build) {
  const state = helpers.read(build.state_file);
  const task = state.tasks.find(({ id }) => id === TASK);
  const lane = state.lanes.findLast(({ task_id }) => task_id === TASK);
  const verified = (task.repros ?? []).filter(({ status }) => status === "verified");
  return {
    iter: lane?.iterations ?? 0,
    laneStatus: lane?.status ?? "checking",
    taskStatus: task.status === "done" ? "done" : "open",
    verified: verified.length > 0,
    unsettled: (task.repros ?? []).some(({ status, unresolved_kind }) => status === "unresolved" && unresolved_kind === "infra"),
    credit: creditOnHead(verified, lane?.last_head_sha),
    earlierFinding: hasFindingSinceFixed(lane?.history ?? []),
  };
}

function otherHoldsConfirmed({ helpers }, build) {
  const { repros = [] } = helpers.read(build.state_file).tasks.find(({ id }) => id === OTHER_TASK);
  return repros.some(({ status }) => status === "verified");
}

function lastRecordedReview({ helpers }, build, laneId) {
  return helpers.read(build.state_file).lanes.find(({ id }) => id === laneId).history.findLast(({ attest }) => attest !== undefined);
}

/** Whether a PARTIAL with only notes, which nothing else kept open, left the task open for want of a confirmed reproduction's pass. */
function isHeldForCredit({ v, others, before, after, recorded: { attest, repros } }) {
  const isOnlyNotes = v === "PARTIAL" && attest === "PARTIAL" && repros?.filed?.length > 0 && repros.stored.length === 0;
  return isOnlyNotes && others && !before.unsettled && before.verified && before.credit !== "pass" && after.taskStatus === "open";
}

/** `earlier` is what the driver did to the build before: the lane it works in, its iterations, its reviews since the last FIXED, the last answer and `notesHeld`. */
function stepsOf(tracker, build, emit, earlier = { lane: null, iterations: 0, findings: [], lastReview: null, notesHeld: false }) {
  let { lane, iterations, findings, lastReview, notesHeld } = earlier;
  const { drive, helpers, ToolError } = tracker;
  const view = () => ({ ...readView(tracker, build), notesHeld });
  const onBuild = { run_id: build.run_id };

  const step = async (action, inputs, call, onAnswer = () => {}) => {
    let refused = false;
    let answer = null;
    try {
      answer = await call();
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      refused = true;
    }
    if (!refused) onAnswer();
    emit({ action, inputs, state: view(), ...(refused ? { refused } : {}) });
    return answer;
  };

  /** `others`: the answer says FIXED for every earlier finding, also when there is none. */
  const recordInputs = ({ v, block, answered }) => ({ v, b: BLOCKS[block].b, others: findings.every((finding) => answered.includes(finding)) });
  const record = () => {
    answerReproductions(tracker, BLOCKS[lastReview.block].container ?? PASS);
    const inputs = recordInputs(lastReview);
    const before = view();
    const noteNotesHeld = () => {
      notesHeld ||= isHeldForCredit({ ...inputs, before, after: view(), recorded: lastRecordedReview(tracker, build, lane) });
    };
    return step("Record", inputs, () => drive.call("record_lane_attest", { ...onBuild, lane_id: lane }), noteNotesHeld);
  };

  const taken = {
    iterate: async ({ container, work }) => {
      answerReproductions(tracker, container);
      const executor = writeExecutor(tracker, `iteration-${iterations + 1}`, work);
      const done = await step("Iterate", {}, () => drive.iterate(build, TASK, executor));
      if (!done) return;
      iterations += 1;
      lane = done.lane.lane_id;
    },
    review: async ({ v, block, answersEarlier }) => {
      const { output_file } = await drive.call("assign_lane_attest", { ...onBuild, lane_id: lane });
      lastReview = { v, block, answered: answersEarlier ? findings : [] };
      helpers.write(output_file, writeAnswer(TASK, { ...lastReview, name: `review_${iterations}` }));
      const recorded = await record();
      if (recorded) findings = recorded.stance === "FIXED" ? [] : [...findings, `${lane}#${iterations}`];
    },
    takeOver: () => step("TakeOver", {}, () => drive.call("resolve_task", {
      ...onBuild, task_id: OTHER_TASK, resolution: "superseded_by", by_task: TASK, reason: "both steps fix the same defect",
    })),
  };

  /** Asks for the steps that the tracker has to refuse in the state the run is in. */
  const askTooEarlyOrTooLate = async () => {
    const { laneStatus, taskStatus } = view();
    if (["attesting", "done"].includes(laneStatus)) await step("Iterate", {}, () => drive.call("assign_lane_iteration", { ...onBuild, task_id: TASK }));
    if (laneStatus !== "attesting" && lastReview) await record();
    if (taskStatus === "done" && otherHoldsConfirmed(tracker, build)) await taken.takeOver();
  };

  const isPossible = (one) => {
    const { laneStatus, taskStatus } = view();
    if (one.iterate) return laneStatus === "checking";
    return one.review ? laneStatus === "attesting" : taskStatus === "open";
  };

  /** Takes the steps in order, and stops where the lane or the task is not where the next one needs it. */
  const takeAll = async (steps, afterEach = () => {}) => {
    for (const one of steps) {
      if (!isPossible(one)) return;
      const [[name, how]] = Object.entries(one);
      await taken[name](how);
      await afterEach();
    }
  };

  return { view, takeAll, askTooEarlyOrTooLate, soFar: () => ({ lane, iterations, findings, lastReview, notesHeld }) };
}

/** Leaves the other task without a lane at work and with a reproduction that the container confirmed on its own head. */
async function confirmOnOtherTask(tracker, build) {
  const { drive, helpers } = tracker;
  answerReproductions(tracker, BLOCKS.confirmed.container);
  const { lane } = await drive.iterate(build, OTHER_TASK, writeExecutor(tracker, "other", "done"));
  const onLane = { run_id: build.run_id, lane_id: lane.lane_id };
  const { output_file } = await drive.call("assign_lane_attest", onLane);
  helpers.write(output_file, writeAnswer(OTHER_TASK, { v: "PARTIAL", block: "confirmed", name: "other" }));
  await drive.call("record_lane_attest", onLane);
  await drive.call("reset_lane", onLane);
}

const isLeftAlone = (file) => path.basename(file) === "worktrees";
const copyFolder = (from, to) => fs.cpSync(from, to, { recursive: true, filter: (file) => !isLeftAlone(file) });

function saveFolders(folders, target) {
  const saved = folders.map((folder, n) => [folder, path.join(target, String(n))]);
  for (const [folder, copy] of saved) copyFolder(folder, copy);
  return () => {
    for (const [folder, copy] of saved) {
      for (const name of fs.readdirSync(folder)) if (!isLeftAlone(name)) fs.rmSync(path.join(folder, name), { recursive: true, force: true });
      copyFolder(copy, folder);
    }
  };
}

async function makeStart(tracker, name) {
  const { env, helpers, tools, drive } = tracker;
  const { hasOther, steps: startSteps } = STARTS[name];
  const repo = helpers.makeRepo(env.root, name, { stateDir: env.stateDir });
  answerReproductions(tracker, PASS);
  const build = await helpers.createNewRulesBuild(tools, env.root, {
    name,
    repo,
    plan_opts: { steps: 2 },
    unprovable: { [CRITERION[OTHER_TASK]]: "it needs a machine that is not here" },
    params: { monotonic_gate: true, plan_adherence: true, lane_iter_cap: MOST_ITERATIONS },
  });
  const lines = [];
  const steps = stepsOf(tracker, build, (line) => lines.push(line));
  await drive.call("route_wave", { run_id: build.run_id, candidates: [TASK, OTHER_TASK] });
  if (hasOther) await confirmOnOtherTask(tracker, build);
  lines.push({ action: "Init", inputs: {}, state: steps.view() });
  await steps.takeAll(startSteps, steps.askTooEarlyOrTooLate);
  const restore = saveFolders([path.dirname(build.state_file), env.stateDir], path.join(env.root, `${name}.saved`));
  return { build, lines, restore, soFar: steps.soFar() };
}

async function makeShare(tracker, first, last, emit) {
  const starts = new Map();
  for (let run = first; run <= last; run++) {
    const { start: name, steps: continuation } = SCENARIOS[run - 1];
    if (!starts.has(name)) {
      process.env.REPLAY_RUN = `start ${starts.size + 1}`;
      starts.set(name, await makeStart(tracker, name));
    }
    const start = starts.get(name);
    process.env.REPLAY_RUN = String(run);
    start.restore();
    for (const line of start.lines) emit({ run, ...line });
    const steps = stepsOf(tracker, start.build, (line) => emit({ run, ...line }), start.soFar);
    await steps.takeAll(continuation);
    await steps.askTooEarlyOrTooLate();
    emit({ run, end: true });
  }
}

async function makeRuns(first, last, emit) {
  if (last > SCENARIOS.length) throw new Error(`there are only ${SCENARIOS.length} scenarios`);
  const tracker = await openTracker();
  try {
    await makeShare(tracker, first, last, emit);
  } finally {
    tracker.env.cleanup();
  }
}

await runDriver(fileURLToPath(import.meta.url), makeRuns);
