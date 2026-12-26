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

const reply = (v, a, note = false) => ({ v, a, note });
const repliesWith = (answers) => VERDICTS.flatMap((v) => answers.flatMap((a) => [false, true].map((note) => reply(v, a, note))));
const answered = repliesWith(["OK", "PROBLEM"]).map((one) => [one]);
const unflagged = repliesWith(["NONE"]).map((one) => [one]);
const afterMiss = (missed) => repliesWith(ANSWERS).map((one) => [reply(missed, "NONE"), one]);

const weaken = { executor: WEAKENED_TEST };
const keep = { executor: WHOLE_TEST };
const STARTS = {
  flagged: [weaken],
  unflagged: [keep],
  flaggedTwice: [weaken, reply("NOT-FIXED", "OK"), weaken],
  restoredAfterMiss: [weaken, reply("FIXED", "NONE"), reply("FIXED", "NONE", true), keep],
  flaggedAfterMiss: [weaken, reply("PARTIAL", "NONE"), reply("PARTIAL", "NONE"), weaken],
};
const SCENARIOS = [
  ["flagged", [...answered, ...VERDICTS.flatMap(afterMiss)]],
  ["unflagged", unflagged],
  ["flaggedTwice", [...answered, ...afterMiss("FIXED")]],
  ["restoredAfterMiss", unflagged],
  ["flaggedAfterMiss", [...answered, ...afterMiss("FIXED")].slice(0, 12)],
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
  };
}

function stepsOf(tracker, build, emit) {
  const { drive, helpers, ToolError } = tracker;
  const view = () => readView(tracker, build);
  const onBuild = { run_id: build.run_id };

  const step = async (action, inputs, call) => {
    let refused = false;
    let answer = null;
    try {
      answer = await call();
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      refused = true;
    }
    emit({ action, inputs, state: view(), ...(refused ? { refused } : {}) });
    return answer;
  };

  const assignAttest = () => step("AssignAttest", {}, () => drive.call("assign_lane_attest", { ...onBuild, lane_id: FIRST_LANE }));
  const iterate = (executor) => step("Iterate", {}, () => drive.iterate(build, TASK, executor));

  const attest = async ({ v, a, note }) => {
    const assigned = await assignAttest();
    if (!assigned) return;
    const before = view();
    const flagLine = a === "NONE" ? "" : `FLAG J-1: ${a} — looked at the change\n`;
    helpers.write(assigned.output_file, `${note ? REPRODUCTION_FOR_A_NOTE : ""}${flagLine}PLAN: FOLLOWS\nATTEST ${TASK}: ${v} — looked at the change\n`);
    const isFirstMiss = before.flagged && a === "NONE" && before.misses === 0;
    const [action, inputs] = isFirstMiss ? ["FirstMiss", { v }] : ["Record", { v, a, converges: note }];
    await step(action, inputs, () => drive.call("record_lane_attest", { ...onBuild, lane_id: FIRST_LANE }));
  };

  /** Asks for the step that the tracker has to refuse in the state the run is in. */
  const askTooEarlyOrTooLate = async (executor) => {
    const { laneStatus } = view();
    if (laneStatus === "checking") await assignAttest();
    else if (["attesting", "done"].includes(laneStatus)) await iterate(executor);
  };

  return { view, iterate, attest, askTooEarlyOrTooLate, isAttesting: () => view().laneStatus === "attesting" };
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
  return { build, lines, executor, restore };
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
    const steps = stepsOf(tracker, start.build, (line) => emit({ run, ...line }));
    for (const one of replies) if (steps.isAttesting()) await steps.attest(one);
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
