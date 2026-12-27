/**
 * Runs the tracker of the commit in the working directory through KI-20's scenarios and prints what it did.
 * Each logged value is read from the state file after the call, and a line is refused when the tracker threw.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runDriver } from "./processes.mjs";

const TRACKER = path.resolve("plugins/spec-workflow/review-tracker");
const load = (file) => import(pathToFileURL(path.join(TRACKER, file)));

const TASK = "T-1";
const FIRST_LANE = "L-1";
const TEST_FILE = "test/a.test.mjs";
const testFile = (values) => `import { test } from "node:test";
import assert from "node:assert";
test("a", () => {
${values.map((value) => `  assert.equal(${value}, ${value});\n`).join("")}});
`;
const WHOLE_TEST = testFile([1, 2, 3]);
const WEAKENED_TEST = testFile([2, 3]);

const VERDICTS = ["FIXED", "PARTIAL", "NOT-FIXED"];
const ANSWERS = ["NONE", "OK", "PROBLEM"];
const REPRODUCTION_FOR_A_NOTE = `REPRO R-1: a remark
FILE: test/remark.test.mjs
CMD: node test/remark.test.mjs
CITES: none
REALISM: EDGE — trigger: a rare input; signal: a log line
\`\`\`js
throw new Error("remark");
\`\`\`

`;

const PLAIN = { note: false, priorFixed: false };
const NOTE = { note: true, priorFixed: false };
const PRIOR_FIXED = { note: false, priorFixed: true };
const NOTE_AND_PRIOR_FIXED = { note: true, priorFixed: true };
const FIRST_REVIEW = [PLAIN, NOTE];
const LATER_REVIEW = [NOTE, NOTE_AND_PRIOR_FIXED];

const reply = (v, a, { note, priorFixed } = PLAIN) => ({ v, a, note, priorFixed, assignments: 1 });
const assignedTwice = (one) => ({ ...one, assignments: 2 });
const repliesWith = (answers, forms) => VERDICTS.flatMap((v) => answers.flatMap((a) => forms.map((form) => reply(v, a, form))));
const answered = (forms) => repliesWith(["OK", "PROBLEM"], forms).map((one) => [one]);
const unflagged = (forms) => repliesWith(["NONE"], forms).map((one) => [one]);
const afterMiss = (missed, forms) => repliesWith(ANSWERS, forms).map((one) => [reply(missed, "NONE"), one]);
const reassigned = VERDICTS.flatMap((v) => [
  [assignedTwice(reply(v, "OK"))],
  [reply(v, "NONE"), assignedTwice(reply(v, "OK"))],
  [reply(v, "NONE"), assignedTwice(reply(v, "NONE")), reply(v, "NONE")],
]);

const withoutBlock = [
  [reply("PARTIAL", "OK", PRIOR_FIXED)],
  [reply("PARTIAL", "OK")],
  [reply("PARTIAL", "NONE"), reply("PARTIAL", "NONE", PRIOR_FIXED)],
  [reply("PARTIAL", "PROBLEM", PRIOR_FIXED)],
];

const weaken = { executor: WEAKENED_TEST };
const keep = { executor: WHOLE_TEST };
const STARTS = {
  flagged: [weaken],
  unflagged: [keep],
  flaggedTwice: [weaken, reply("NOT-FIXED", "OK"), weaken],
  restoredAfterMiss: [weaken, reply("FIXED", "NONE"), reply("FIXED", "NONE", NOTE), keep],
  flaggedAfterMiss: [weaken, reply("PARTIAL", "NONE"), reply("PARTIAL", "NONE"), weaken],
};
const SCENARIOS = [
  ["flagged", [...answered(FIRST_REVIEW), ...VERDICTS.flatMap((v) => afterMiss(v, FIRST_REVIEW)), ...reassigned]],
  ["unflagged", unflagged(FIRST_REVIEW)],
  ["flaggedTwice", [...answered(LATER_REVIEW), ...afterMiss("FIXED", LATER_REVIEW)]],
  ["restoredAfterMiss", unflagged(LATER_REVIEW)],
  ["flaggedAfterMiss", [...answered(LATER_REVIEW), ...withoutBlock]],
].flatMap(([start, continuations]) => continuations.map((replies) => ({ start, replies })));

async function openTracker() {
  process.env.REVIEW_TRACKER_REX = "0";
  const { setupTestEnv } = await load("test/helpers/env.mjs");
  const helpers = await load("test/helpers/realign.mjs");
  const env = setupTestEnv("replay-ki20-");
  const { tools, ToolError } = await load("server/review-tracker.mjs");
  helpers.installFakeDocker(env.root, {
    model: { services: { web: { build: { context: "." } } } },
    exec: helpers.execRules(["AC-1"]),
  });
  return { env, helpers, tools, ToolError, drive: helpers.drivers(tools) };
}

function writeExecutor({ env, helpers }, name, testText) {
  const file = path.join(env.root, `${name}.sh`);
  helpers.write(`${file}.test`, testText);
  helpers.write(file, `#!/bin/sh
mkdir -p src
echo ${name} > src/f1.txt
cp '${file}.test' ${TEST_FILE}
git add -A
git -c commit.gpgsign=false commit -qm ${name}
`);
  fs.chmodSync(file, 0o755);
  return file;
}

function readView({ helpers }, build) {
  const state = helpers.read(build.state_file);
  const task = state.tasks.find(({ id }) => id === TASK);
  const lane = state.lanes.findLast(({ task_id }) => task_id === TASK);
  const flags = lane?.facts?.integrity_flags;
  const recorded = lane?.history.findLast(({ attest }) => attest);
  return {
    iter: lane?.iterations ?? 0,
    laneStatus: lane?.status ?? "checking",
    taskStatus: task.status === "done" ? "done" : "open",
    flagged: Boolean(flags?.likely_weakened?.length || flags?.test_disabled?.length),
    misses: lane?.attest?.flag_misses ?? 0,
    lastUnanswered: Boolean(recorded?.unanswered_flags?.length),
    reviewRule: Boolean(task.review_rule),
    repeatMiss: (lane?.history ?? []).some(({ attest, unanswered_flags: unanswered }) => attest && unanswered?.length > 0),
  };
}

/** `earlier` is what the driver did to the build before: the iterations it ran and the reviews it gave that left the task open. */
function stepsOf(tracker, build, emit, earlier = { iterations: 0, findings: [] }) {
  let { iterations, findings } = earlier;
  const { drive, helpers, ToolError } = tracker;
  const view = () => readView(tracker, build);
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
    if (!refused) onAnswer(answer);
    emit({ action, inputs, state: view(), ...(refused ? { refused } : {}) });
    return answer;
  };

  const assignAttest = () => step("AssignAttest", {}, () => drive.call("assign_lane_attest", { ...onBuild, lane_id: FIRST_LANE }));
  const iterate = async (executor) => {
    if (await step("Iterate", {}, () => drive.iterate(build, TASK, executor))) iterations += 1;
  };

  const recordAttest = () => drive.call("record_lane_attest", { ...onBuild, lane_id: FIRST_LANE });

  /** The tracker refuses an unassigned review before it reads an answer, so its refusal holds for both actions. */
  const recordUnassigned = async (record, firstMiss) => {
    if (await step("Record", record, recordAttest)) throw new Error("the tracker took a review that was not assigned");
    emit({ action: "FirstMiss", inputs: firstMiss, state: view(), refused: true });
  };

  const attest = async ({ v, a, note, priorFixed, assignments }) => {
    const answeredFixed = priorFixed ? findings : [];
    const converges = findings.every((finding) => answeredFixed.includes(finding)) && (note || findings.length > 0);
    const inputsOf = { Record: { v, a, converges }, FirstMiss: { v } };
    await recordUnassigned(inputsOf.Record, inputsOf.FirstMiss);
    let assigned;
    for (let n = 0; n < assignments; n++) assigned = await assignAttest();
    if (!assigned) return;
    const before = view();
    const answer = [
      ...(note ? [REPRODUCTION_FOR_A_NOTE] : []),
      ...answeredFixed.map((finding) => `PRIOR ${finding}: FIXED — looked at the change`),
      ...(a === "NONE" ? [] : [`FLAG J-1: ${a} — looked at the change`]),
      "PLAN: FOLLOWS",
      `ATTEST ${TASK}: ${v} — looked at the change`,
    ];
    helpers.write(assigned.output_file, `${answer.join("\n")}\n`);
    const isFirstMiss = before.flagged && a === "NONE" && before.misses === 0;
    const action = isFirstMiss ? "FirstMiss" : "Record";
    const logActionNotTaken = ({ needs_reattest: isAskedAgain }) => {
      const other = isAskedAgain ? "Record" : "FirstMiss";
      if (isAskedAgain || a === "NONE") emit({ action: other, inputs: inputsOf[other], state: before, refused: true });
    };
    const recorded = await step(action, inputsOf[action], recordAttest, logActionNotTaken);
    if (recorded && action === "Record") findings = [...findings, `${FIRST_LANE}#${iterations}`];
  };

  /** Asks for the step that the tracker has to refuse in the state the run is in. */
  const askTooEarlyOrTooLate = async (executor) => {
    const { laneStatus } = view();
    if (laneStatus === "checking") await assignAttest();
    else if (["attesting", "done"].includes(laneStatus)) await iterate(executor);
  };

  const soFar = () => ({ iterations, findings });

  return { view, iterate, attest, askTooEarlyOrTooLate, soFar, isAttesting: () => view().laneStatus === "attesting" };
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
  const repo = helpers.makeRepo(env.root, name, { stateDir: env.stateDir, files: { [TEST_FILE]: WHOLE_TEST } });
  const build = await helpers.createNewRulesBuild(tools, env.root, {
    name,
    repo,
    plan_opts: { steps: 1 },
    params: { monotonic_gate: true, plan_adherence: true, lane_iter_cap: 2 },
  });
  const lines = [];
  const steps = stepsOf(tracker, build, (line) => lines.push(line));
  lines.push({ action: "Init", inputs: {}, state: steps.view() });
  await drive.call("route_wave", { run_id: build.run_id, candidates: [TASK] });

  let executor;
  for (const [n, part] of STARTS[name].entries()) {
    const wanted = part.executor ? "checking" : "attesting";
    if (steps.view().laneStatus !== wanted) break;
    if (part.executor) {
      await steps.askTooEarlyOrTooLate();
      executor = writeExecutor(tracker, `${name}-${n}`, part.executor);
      await steps.iterate(executor);
      await steps.askTooEarlyOrTooLate(executor);
    } else await steps.attest(part);
  }
  const restore = saveFolders([path.dirname(build.state_file), env.stateDir], path.join(env.root, `${name}.saved`));
  return { build, lines, executor, restore, soFar: steps.soFar() };
}

async function makeShare(tracker, first, last, emit) {
  const starts = new Map();
  for (let run = first; run <= last; run++) {
    const { start: name, replies } = SCENARIOS[run - 1];
    if (!starts.has(name)) {
      process.env.REPLAY_RUN = `start ${starts.size + 1}`;
      starts.set(name, await makeStart(tracker, name));
    }
    const start = starts.get(name);
    process.env.REPLAY_RUN = String(run);
    start.restore();
    for (const line of start.lines) emit({ run, ...line });
    const steps = stepsOf(tracker, start.build, (line) => emit({ run, ...line }), start.soFar);
    for (const one of replies) {
      if (!steps.isAttesting()) break;
      await steps.attest(one);
    }
    await steps.askTooEarlyOrTooLate(start.executor);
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
