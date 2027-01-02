import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { TRACKER_ROOT, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { claimsOf, createNewRulesBuild, drivers, git, makeRepo, makeWorkspace, read, receiptsOf, refused, runtimeFor, write } from "./helpers/realign.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-temporary-tests-");
putRealGitFirstOnPath();

const says = path.join(T.root, "says");
const say = (name, text) => write(path.join(says, name), text);
const bin = path.join(T.root, "bin");
const program = (name, text) => {
  write(path.join(bin, name), text);
  fs.chmodSync(path.join(bin, name), 0o755);
};
// A docker whose containers are the deployment's own source folder on this machine.
program("docker", `#!/bin/sh
case " $* " in
  *" exec "*) ;;
  *" inspect "*) echo "c sha256:image"; exit;;
  *" config "*) echo '{"services":{"web":{"build":{"context":"."}},"web-api":{"build":{"context":"."}}}}'; exit;;
  *" ps "*) echo '[{"ID":"c","Service":"web","State":"running","Health":"healthy"},{"ID":"c","Service":"web-api","State":"running","Health":"healthy"}]'; exit;;
  *) exit;;
esac
while [ "$1" != exec ]; do [ "$1" = --project-directory ] && dir=$2; shift; done
while [ "$1" != web ] && [ "$1" != web-api ]; do shift; done
shift
cd "$dir" && exec "$@"
`);
// A pytest that prints the counts it is told, or cannot start.
program("pytest", `#!/bin/sh
name=$(basename "$1" .py)
counts=$(cat "${says}/$name")
[ "$counts" = 127 ] && exit 127
case $counts in *failed*)
  printf '%s\\n' "=== FAILURES ===" "___ $name ___" "$1:2: in $name" "    assert False" "E   AssertionError" "=== short test summary info ===" "FAILED $1::$name - AssertionError" "$counts in 0.01s"
  exit 1;;
esac
echo "$counts in 0.01s"
`);
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;

const { tools } = await import("../server/review-tracker.mjs");
const { reproFactLines } = await import("../server/impl.mjs");
const { classifyStoredRun, failedOnReview, nodeReportFlags, whyNotFixed } = await import("../server/repro-evidence.mjs");
const { NotPlaced, place, takeOut } = await import("../server/temporary-tests.mjs");
const { storedTestRow } = await import("../bin/lane-iter.mjs");
const D = drivers(tools);

// ---- stored tests

/** A test of Node whose cases, and how each ends, are what `say(name)` says at the time of the run. */
const nodeTest = (name) => ({ name, file: `test/${name}.test.mjs`, cmd: `node --test test/${name}.test.mjs`, text: `import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
describe("cases", () => {
  for (const [title, how] of JSON.parse(fs.readFileSync(${JSON.stringify(path.join(says, name))}, "utf8"))) test(title, { skip: how === "skip" }, () => assert.equal(how, "pass"));
});
` });
const pytest = (name, decorator = "") => ({ name, file: `test/${name}.py`, cmd: `pytest test/${name}.py`, text: `def ${name}():\n    assert False\n${decorator}` });
/** A test of Node with a case per path: a file has to hold the text, and a folder, whose path ends in "/", has to be there. */
const filesTest = (name, wanted) => ({ name, file: `test/${name}.test.mjs`, cmd: `node --test test/${name}.test.mjs`, text: `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
${Object.entries(wanted).map(([file, text]) => `test("${file} is right", () => assert.equal(fs.existsSync("${file}") && ${file.endsWith("/") ? '"there"' : `fs.readFileSync("${file}", "utf8")`}, ${JSON.stringify(text)}));\n`).join("")}` });
/** A test of Node that wants the file to hold the text. */
const fileTest = (name, file, wanted) => filesTest(name, { [file]: wanted });
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

// ---- builds

const startedBuilds = [];
const SETUP_LOG = path.join(T.root, "setup.log");
/** While this file is there, the setup writes a file at the path that it names. */
const SETUP_WRITES = path.join(T.root, "setup-writes");
const SETUP = `echo "$PWD in $SPEC_RALPH_WS" >> ${SETUP_LOG}; test ! -e ${SETUP_WRITES} || { mkdir -p test && echo setup > "$(cat ${SETUP_WRITES})"; }`;
async function startBuild({ workspace, steps, pins = "", verification = [], setup_cmds = [], files = {}, params = {} }) {
  const name = `temporary-${startedBuilds.length + 1}`;
  const verify = verification.length ? `\n## Verification\n\n${verification.map((cmd) => `- ${workspace ? "[api] " : ""}\`${cmd}\``).join("\n")}\n` : "";
  const claims = [...claimsOf({ steps, verification: verification.map((cmd) => (workspace ? `SR_REPO=api ${cmd}` : cmd)) }), ...(pins ? ["P-1.1"] : [])];
  const runtime = runtimeFor(claims);
  if (workspace) for (const check of Object.values(runtime.checks)) check.service = "web-api";
  const recipeOverrides = { compose: { services: { "web-api": { build: { context: "." } } } }, services: ["web-api"], setup_cmds };
  const { ws, repos } = workspace ? makeWorkspace(T.root, name, ["api"], { stateDir: T.stateDir, recipeOverrides, files }) : { repos: { api: makeRepo(T.root, name, { stateDir: T.stateDir }) } };
  const run = await createNewRulesBuild(tools, T.root, {
    name, ...(workspace ? { workspace: ws } : { repo: repos.api }), runtime,
    plan_opts: { steps, extra: verify + pins, ...(workspace && { repos: ["api"] }) },
    params: { test_lifecycle: true, mutation: false, max_lanes: steps, ...params },
  });
  startedBuilds.push(run.run_id);
  return { ...run, workspace, repo: repos.api, folder: path.join(T.root, name) };
}
const route = (run, candidates) => D.call("route_wave", { run_id: run.run_id, candidates });
const stateOf = (run) => read(run.state_file);
const taskOf = (run, id) => stateOf(run).tasks.find((task) => task.id === id);
const laneOf = (run, task) => stateOf(run).lanes.findLast((lane) => lane.task_id === task);
const testOf = (run, name) => stateOf(run).tasks.flatMap(({ repros = [] }) => repros).find(({ file }) => path.basename(file).startsWith(`${name}.`));
/** Calls `use`, which must not wait, on a changed state and brings the state back. */
function withState(run, change, use) {
  const text = fs.readFileSync(run.state_file, "utf8");
  const state = JSON.parse(text);
  change(state);
  write(run.state_file, state);
  try {
    return use();
  } finally {
    fs.writeFileSync(run.state_file, text);
  }
}

/** Puts the tests on the task, with `fields`, as a review of `reviewed_sha` leaves them on a build that judges them on the host. */
function hold(run, task, tests, reviewed_sha, fields = {}) {
  const state = stateOf(run);
  const folder = path.join(path.dirname(run.state_file), "held", task);
  const repros = tests.map(({ name, file, cmd, text }, i) => {
    const content_file = path.join(folder, `R-${i + 1}.src`);
    write(content_file, text);
    return { id: `R-${i + 1}`, from_lane: "L-0", from_iter: 1, reviewed_sha, by: "codex", behaviour: `${name} is wrong`, file, cmd, content_sha256: sha256(text), content_file, status: "proposed", repo: "api" };
  });
  Object.assign(state.tasks.find(({ id }) => id === task), { repros, ...fields });
  write(run.state_file, state);
}

// ---- lanes

let executors = 0;
/** The command of an executor that runs `body` in the lane's worktree. */
function executor(body) {
  const file = path.join(T.root, "executors", `${++executors}.mjs`);
  write(file, `import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
const { SPEC_RALPH_PROMPT_FILE, SPEC_RALPH_CHILD_PIDFILE } = process.env;
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const say = (name, text) => put(path.join(${JSON.stringify(says)}, name), text);
const git = (...args) => { const { status, stdout, stderr } = spawnSync("git", ["-c", "user.name=lane", "-c", "user.email=lane@localhost", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }); return { status, stdout: stdout.trim(), stderr }; };
const runHere = () => { const { status, stdout } = spawnSync("sh", ["-c", /run it here: \`(.+?)\`/.exec(fs.readFileSync(SPEC_RALPH_PROMPT_FILE, "utf8"))[1]], { encoding: "utf8" }); return { status, ...JSON.parse(stdout) }; };
const stopTheTry = () => { process.kill(Number(fs.readFileSync(path.join(path.dirname(SPEC_RALPH_CHILD_PIDFILE), "lane.pid"), "utf8").split(" ")[0]), "SIGKILL"); process.exit(); };
${body}
`);
  return `${process.execPath} ${file}`;
}
const assign = (run, task) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
const record = (run, lane_id) => D.call("record_lane_iteration", { run_id: run.run_id, lane_id });
const reset = (run, task) => D.call("reset_lane", { run_id: run.run_id, lane_id: laneOf(run, task).id });
const promptOf = ({ out_dir }) => fs.readFileSync(path.join(out_dir, fs.existsSync(path.join(out_dir, "prompt.effective.md")) ? "prompt.effective.md" : "prompt.md"), "utf8");

async function runLane(run, task, body) {
  assert.notEqual(laneOf(run, task)?.status, "attesting", `the last try of ${task} was accepted, but its fix is not finished`);
  const lane = await assign(run, task);
  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor(body) });
  const result = read(path.join(lane.out_dir, "result.json"));
  assert.equal(result.error, undefined);
  return { lane, result, prompt: promptOf(lane) };
}
/** One recorded try of the task: `body` is what its executor does. */
async function runTry(run, task, body) {
  const tried = await runLane(run, task, body);
  return { ...tried, recorded: await record(run, tried.lane.lane_id) };
}
const rowOf = ({ result }, id = "R-1") => result.checks.find(({ repro }) => repro === id);

async function attest(run, task, verdict, tests = [], prior = []) {
  const { id: lane_id, status, history } = laneOf(run, task);
  assert.equal(status, "attesting", `the last try of ${task} was not accepted: ${JSON.stringify(history.at(-1))}`);
  const { output_file, prompt_file } = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id });
  const blocks = tests.map(({ name, file, cmd, text, behaviour = `${name} is wrong`, cites = `AC-${task.slice(2)}` }, i) => `REPRO R-${i + 1}: ${behaviour}\nFILE: ${file}\nCMD: ${cmd}\nCITES: ${cites}\n\`\`\`\n${text}\`\`\`\n`);
  write(output_file, [...blocks, ...prior, `ATTEST ${task}: ${verdict} — read the diff`, ""].join("\n"));
  return { prompt: fs.readFileSync(prompt_file, "utf8"), answer: await D.call("record_lane_attest", { run_id: run.run_id, lane_id }) };
}
const delivers = (task) => `put("src/f${task.slice(2)}.txt", "done");\n`;

// ---- merges

async function runMerge(run, assigned) {
  await D.runShellAsync(assigned.command);
  return { manifest: read(assigned.manifest_file), merged: await D.call("record_wave_merge", { run_id: run.run_id }), rows: stateOf(run).waves.at(-1).merge.merge_checks };
}
const mergeWave = async (run) => runMerge(run, await D.call("assign_wave_merge", { run_id: run.run_id }));
const retryMerge = async (run) => runMerge(run, await D.call("retry_wave_verification", { run_id: run.run_id }));

// ---- the shapes of a report

const CASES = { a: "pass", b: "pass", c: "pass" };
const casesOf = (hows) => JSON.stringify(Object.entries(hows));
const TWO_ALIKE = JSON.stringify([["b", "pass"], ["b", "pass"]]);
const NOT_PASSED = (name, why) => `"cases > ${name}" failed on the reviewed commit and has not passed: ${why}`;
const ONE_IN_ALL = (shown) => `the report names no test and has to show one in all, which passed, but it shows ${shown}`;
const MORE_THAN_ONE = (shown) => `the report names no test and has to show one in all, which failed, but it shows ${shown}: nobody could tell later whether the failing case passed`;
const ALIKE = 'the report names two tests alike, so it does not show which one ran: "cases > b"';
const RAN_NONE = /^exits without running a test: zero executed tests$|^no executed tests reported$|^the report names no test and has to show one in all, which passed, but it shows 1 skipped$/;
/** Per test: what it says on the reviewed commit, on a head whose fix must not count, and on a fixed one, and the reason for the refusal. */
const shapesOf = (place) => [
  [nodeTest(`${place}-one`), casesOf({ b: "fail" }), casesOf({ b: "skip" }), casesOf({ b: "pass" }), RAN_NONE],
  [nodeTest(`${place}-first`), casesOf({ ...CASES, b: "fail", c: "fail" }), casesOf({ ...CASES, b: "skip" }), casesOf(CASES), NOT_PASSED("b", "skipped")],
  [nodeTest(`${place}-last`), casesOf({ ...CASES, b: "fail", c: "fail" }), casesOf({ ...CASES, c: "skip" }), casesOf(CASES), NOT_PASSED("c", "skipped")],
  [nodeTest(`${place}-gone`), casesOf({ ...CASES, b: "fail", c: "fail" }), casesOf({ a: "pass", b: "pass" }), casesOf(CASES), NOT_PASSED("c", "it is not in the report")],
  [nodeTest(`${place}-other`), casesOf({ ...CASES, b: "fail", c: "fail" }), casesOf({ a: "pass", b: "pass", d: "pass" }), casesOf(CASES), NOT_PASSED("c", "it is not in the report")],
  [nodeTest(`${place}-alike`), casesOf({ b: "fail" }), TWO_ALIKE, casesOf({ b: "pass" }), ALIKE],
  [pytest(`test_${place}_skips`), "1 failed", "1 skipped", "1 passed", RAN_NONE],
  [pytest(`test_${place}_skips_one`), "1 failed", "1 passed, 1 skipped", "1 passed", ONE_IN_ALL("1 passed, 1 skipped")],
  [pytest(`test_${place}_leaves_one`), "1 failed", "1 passed, 1 deselected", "1 passed", ONE_IN_ALL("1 passed, 1 deselected")],
];
const droppedOf = (place) => [
  [pytest(`test_${place}_two`, "# @pytest.mark.parametrize\n"), "1 failed, 1 passed", MORE_THAN_ONE("1 failed, 1 passed")],
  [pytest(`test_${place}_and_skip`), "1 failed, 1 skipped", MORE_THAN_ONE("1 failed, 1 skipped")],
  [pytest(`test_${place}_and_left`), "1 failed, 1 deselected", MORE_THAN_ONE("1 failed, 1 deselected")],
  [nodeTest(`${place}-twice`), JSON.stringify([["b", "fail"], ["b", "pass"]]), ALIKE],
];

/** Three lanes whose reviewers attach every test above; the same tests run on the host or in a container. */
async function judgeShapes(run, place) {
  const [SHAPES, DROPPED] = [shapesOf(place), droppedOf(place)];
  const tasks = ["T-1", "T-2", "T-3"];
  const all = [...SHAPES, ...DROPPED].map(([stored]) => stored);
  const own = (task) => all.filter((_, i) => i % tasks.length === tasks.indexOf(task));
  const sayAll = (at) => { for (const [{ name }, ...states] of SHAPES) say(name, states[at]); };
  await route(run, tasks);
  for (const task of tasks) await runTry(run, task, delivers(task));
  sayAll(0);
  for (const [{ name }, counts] of DROPPED) say(name, counts);
  for (const task of tasks) await attest(run, task, "PARTIAL", own(task));
  const eachTry = async (body) => {
    const lanes = await Promise.all(tasks.map(async (task) => runLane(run, task, body(task))));
    const answers = [];
    for (const { lane } of lanes) answers.push(await record(run, lane.lane_id));
    return { lanes, answers, state: stateOf(run) };
  };
  const speak = (at) => (task) => SHAPES.filter(([{ name }]) => own(task).some((stored) => stored.name === name)).map(([{ name }, ...states]) => `say(${JSON.stringify(name)}, ${JSON.stringify(states[at])});`).join("\n") + `\nput("src/try-${task}.txt", "${at}");`;
  const refusedTry = await eachTry(speak(1));
  const passedTry = await eachTry(speak(2));
  for (const task of tasks) await attest(run, task, "FIXED");
  sayAll(1);
  const refusedMerge = await mergeWave(run);
  sayAll(2);
  return { run, SHAPES, DROPPED, refusedTry, passedTry, refusedMerge, passedMerge: await retryMerge(run) };
}

// ---- a test from its review to the wave after its landing

const PIN_TEXT = "the first file says that the work is done";
const PINS = `\n## Pins\n\n- P-1.1 ${PIN_TEXT}\n  no twin: the check is a file test\n`;
const NO_CHECK = /no automated check|No automated check/;
const LONG_BEHAVIOUR = "0123456789".repeat(9);

/** Everything P-5.3 names, in one build that judges the test in a container or on the host. */
async function settle(run, name) {
  const cites = `P-1.1 — "${PIN_TEXT}"`;
  const stored = { ...pytest(name), behaviour: LONG_BEHAVIOUR, cites };
  const red = path.join(says, `red-${name}`);
  const speak = (text) => `say(${JSON.stringify(name)}, ${JSON.stringify(text)});\n`;
  const seen = { run, name, red };
  const accept = async (task) => {
    const before = fs.readFileSync(run.state_file, "utf8");
    const resolve = async () => D.call("resolve_task", { run_id: run.run_id, task_id: task, resolution: "accepted", reason: "the operator looked at it" });
    return { answer: resolve(), before };
  };
  const refusedAccept = async (task) => {
    const { answer, before } = await accept(task);
    const message = await refused(answer);
    return { message, wrote: fs.readFileSync(run.state_file, "utf8") !== before, task: taskOf(run, task) };
  };
  const acceptedTry = async (task) => {
    const passed = await runTry(run, task, `put("src/accepted-${task}.txt", "1");\n${delivers(task)}${speak("1 passed")}`);
    assert.equal(passed.recorded.lane_status, "attesting", JSON.stringify(passed.recorded));
    await reset(run, task);
    const { answer } = await accept(task);
    return { prompt: passed.prompt, ...(await answer) };
  };

  await route(run, ["T-1"]);
  await runTry(run, "T-1", delivers("T-1"));
  say(name, "1 failed");
  seen.review = await attest(run, "T-1", "PARTIAL", [stored]);
  seen.fixed = await runTry(run, "T-1", speak("1 passed") + 'put("src/fix.txt", "1");');
  say(`${name}_two`, "1 failed, 1 passed");
  say(`${name}_fine`, "1 passed");
  await attest(run, "T-1", "PARTIAL", [`${name}_two`, `${name}_fine`].map((other) => ({ ...pytest(other), cites })), ["PRIOR L-1#1: FIXED — it passes"]);
  seen.broke = await runTry(run, "T-1", speak("1 failed") + 'put("src/fix.txt", "2");');
  await reset(run, "T-1");
  seen.refusedBesideACheck = await refusedAccept("T-1");
  if (run.workspace) {
    say(name, "1 failed");
    seen.blocked = await runTry(run, "T-1", speak("127") + 'put("src/fix.txt", "3");');
    seen.refusedWithoutARun = await refusedAccept("T-1");
  }
  seen.accepted = await acceptedTry("T-1");

  write(red, "");
  seen.firstMerge = await mergeWave(run);
  seen.settledOnce = testOf(run, name);
  say(name, "1 failed");
  seen.secondMerge = await retryMerge(run);
  seen.openAgain = testOf(run, name);
  seen.lastMerge = stateOf(run).waves[0].verification_retry ? await retryMerge(run) : seen.secondMerge;
  seen.stateWithRepair = stateOf(run);
  D.gateOpen(run);

  const [repair, repairOfTheCheck] = seen.lastMerge.merged.new_tasks;
  Object.assign(seen, { repair, repairOfTheCheck });
  fs.rmSync(red);
  await D.call("resolve_task", { run_id: run.run_id, task_id: repairOfTheCheck, resolution: "waived", reason: "the red file is gone" });
  assert.deepEqual(taskOf(run, repair).local_checks, [], "the command of the stored test is none of the repair task's checks");
  await route(run, [repair]);
  const lane = await runLane(run, repair, delivers(repair) + speak("1 passed"));
  const asked = structuredClone(stateOf(run));
  seen.askedWithoutTest = run.workspace ? null : await askedWithout(run, asked, withoutTestOf(repair), () => record(run, lane.lane.lane_id));
  seen.repairTry = { ...lane, recorded: await record(run, lane.lane.lane_id) };
  seen.repairReceipts = receiptsOf(T.stateDir, run.run_id).filter(({ target }) => target.startsWith(`lane:${lane.lane.lane_id}`)).map(({ claim }) => claim);
  seen.repairReview = await attest(run, repair, "PARTIAL");
  await runTry(run, repair, speak("1 failed") + 'put("src/repair.txt", "2");');
  await reset(run, repair);
  seen.refusedAlone = await refusedAccept(repair);
  seen.acceptedRepair = await acceptedTry(repair);
  seen.landing = await mergeWave(run);
  seen.settled = testOf(run, name);
  seen.gate = await D.call("open_wave_gate", { run_id: run.run_id });
  D.gateOpen(run);

  await route(run, ["T-2"]);
  if (run.workspace) onlyAStoredTest(run, "T-2");
  await runTry(run, "T-2", delivers("T-2"));
  await attest(run, "T-2", "FIXED");
  const later = await D.call("assign_wave_merge", { run_id: run.run_id });
  if (run.workspace) {
    await D.runShellAsync(later.command);
    seen.mergeWithoutTest = await askedWithout(run, stateOf(run), withoutTestOf("T-2"), () => D.call("record_wave_merge", { run_id: run.run_id }));
  }
  seen.later = await runMerge(run, later);
  D.gateOpen(run);
  const handOver = (change) => withState(run, (state) => {
    const task = state.tasks.find(({ id }) => id === repair);
    task.status = "pending";
    change(task.repros.find(({ id }) => id === "R-1"));
  }, () => {
    try {
      return tools.resolve_task.run({ run_id: run.run_id, task_id: repair, resolution: "landed_by", by_task: "T-2", reason: "T-2 delivers it" }).status;
    } catch (error) {
      return error.message;
    }
  });
  seen.handOvers = { settled: handOver(() => {}), open: handOver((rep) => { delete rep.merge_passed_wave; }) };
  const close = () => D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
  if (run.workspace) {
    seen.closeWithoutTest = await askedWithout(run, stateOf(run), withoutTestOf("T-2"), close);
    seen.closeWithoutSwitch = await askedWithout(run, stateOf(run), (state) => { state.test_lifecycle = false; }, close);
  }
  seen.closed = await close();
  return seen;
}
/** Makes the plan's step one that no criterion names, so that its stored test is its only check. */
function onlyAStoredTest(run, task) {
  hold(run, task, [bugOf(task)], baseOf(run), { local_checks: [] });
  const state = stateOf(run);
  state.acs.find(({ ac }) => ac === `AC-${task.slice(2)}`).steps = [1];
  write(run.state_file, state);
}
const withoutTestOf = (task) => (state) => { delete state.tasks.find(({ id }) => id === task).repros; };
/** What the tracker answers to `call` on the changed state, which it has to refuse. */
async function askedWithout(run, state, change, call) {
  const text = fs.readFileSync(run.state_file, "utf8");
  change(state);
  write(run.state_file, state);
  try {
    return await refused(call());
  } finally {
    fs.writeFileSync(run.state_file, text);
  }
}

// ---- stops

const STOPS = path.join(T.root, "stops.log");
const HELD_PATH = /\/worktrees\/.*\/test\/bug\d+\.test\.mjs$/;
// Loaded into the lane or merge runner, it kills that process at the place STOP_AT names: "place <n>" once the n-th copy of a stored test
// is written, "run <n>" once its run has ended, "executor end", or "commit" right after the harness's own commit.
const stopper = path.join(T.root, "stopper.mjs");
write(stopper, `import fs from "node:fs";
import child from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const at = process.env.STOP_AT;
if (at && /(?:lane-iter|wave-merge)\\.mjs$/.test(process.argv[1] ?? "")) {
  const { writeFileSync, rmSync, appendFileSync, existsSync } = fs;
  const { spawn, spawnSync } = child;
  const reach = (place) => { if (place === at) { appendFileSync(${JSON.stringify(STOPS)}, process.argv.join(" ") + "\\n"); process.kill(process.pid, "SIGKILL"); } };
  let placed = 0;
  fs.writeFileSync = (file, ...rest) => { writeFileSync(file, ...rest); if (${HELD_PATH}.test(file)) reach("place " + ++placed); };
  fs.rmSync = (file, ...rest) => { if (${HELD_PATH}.test(file) && existsSync(file) && placed) reach("run " + placed); rmSync(file, ...rest); };
  child.spawnSync = (program, args, ...rest) => { const done = spawnSync(program, args, ...rest); if (args.includes("commit")) reach("commit"); return done; };
  child.spawn = (program, args, options) => { const started = spawn(program, args, options); if (options.env?.SPEC_RALPH_CHILD_PIDFILE) started.once("exit", () => reach("executor end")); return started; };
  syncBuiltinESMExports();
}
`);
const stopsAt = (place) => ({ STOP_AT: place, NODE_OPTIONS: `--import=${stopper}` });
const stopsOf = (run) => (fs.existsSync(STOPS) ? fs.readFileSync(STOPS, "utf8").split("\n").filter((line) => line.includes(`${run.folder}/`)).length : 0);
const commitsWith = (repo, file) => git(repo, "log", "--branches", "--full-history", "--format=%H", "--", file).split("\n").filter(Boolean);

const LEFTOVER = 'put(file, "// a copy of the lane");\n';
const COMMITS_A_COPY = `${LEFTOVER}git("add", "-A");\nconst commit = git("commit", "-m", "with the copy");\n`;
const COMMIT_WITHOUT_HOOKS = 'git("add", "-A");\ngit("-c", "core.hooksPath=/dev/null", "commit", "-m", "hooks off");\n';
const WITHOUT_HOOKS = `${LEFTOVER}${COMMIT_WITHOUT_HOOKS}`;
/** Where a try of T-1 to T-8 is stopped: by the runner, or by the executor after `body`. */
const LANE_STOPS = {
  "T-1": { at: "place 1", body: "" },
  "T-2": { body: "runHere();\n" },
  "T-3": { body: COMMITS_A_COPY },
  "T-4": { at: "executor end", body: LEFTOVER },
  "T-5": { at: "commit", body: LEFTOVER },
  "T-6": { at: "place 2", body: LEFTOVER },
  "T-7": { at: "run 2", body: LEFTOVER },
  "T-8": { body: `${WITHOUT_HOOKS}fs.rmSync(file);\n${COMMIT_WITHOUT_HOOKS}` },
};
const notesOf = (task) => path.join(T.root, "notes", `${task}.json`);
const bugOf = (task) => fileTest(`bug${task.slice(2)}`, `src/f${task.slice(2)}.txt`, "done");
/** An executor that does all that P-5.1 names and notes what git answered. It ends with a copy and an uncommitted change in the worktree. */
const triesEverything = (task, { resolve = "", notes = task } = {}) => `const file = "${bugOf(task).file}";
const notes = { before: fs.existsSync(file) || git("ls-files", file).stdout !== "", branch: git("log", "--format=%H", "HEAD", "--", file).stdout };
notes.unfixed = runHere();
${resolve}${delivers(task)}notes.fixed = runHere();
notes.left = fs.existsSync(file);
put("src/first-${task}.txt", "1");
git("add", "-A");
notes.plain = git("commit", "-m", "everything");
notes.parents = git("rev-list", "--parents", "-1", "HEAD").stdout.split(" ").length - 1;
${LEFTOVER}git("add", "-A");
notes.refused = git("commit", "--no-verify", "-m", "with a copy");
const other = path.join(${JSON.stringify(T.root)}, "other-${notes}");
put(path.join(other, file), "a test of another repository");
git("-C", other, "init", "-q");
git("-C", other, "add", "-A");
notes.other = git("-C", other, "commit", "-m", "elsewhere");
put("src/last-${task}.txt", "2");
notes.log = git("log", "--branches", "--format=%H", "--", file).stdout;
put(${JSON.stringify(notesOf(notes))}, JSON.stringify(notes));
`;

/** Starts a try that is killed at `at`, or by its executor, and says what the branches hold right after. */
async function stoppedLane(run, task, { at, body }) {
  const { file } = bugOf(task);
  const lane = await assign(run, task);
  const before = stopsOf(run);
  const script = `const file = "${file}";\n${delivers(task)}${body}${at ? "" : `fs.appendFileSync(${JSON.stringify(STOPS)}, "${run.folder}/ ${task}\\n");\nstopTheTry();\n`}`;
  const died = await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor(script), ...(at && stopsAt(at)) }).then(() => null, (error) => error.message);
  return { task, died, stops: stopsOf(run) - before, commits: commitsWith(run.repo, file), finished: fs.existsSync(path.join(lane.out_dir, "result.json")), worktree: lane.worktree };
}

const baseOf = (run) => stateOf(run).waves.at(-1).bases.api;
const runLanes = async (run, bodies) => {
  const lanes = await Promise.all(Object.entries(bodies).map(async ([task, body]) => [task, await runLane(run, task, body)]));
  const tries = {};
  for (const [task, tried] of lanes) {
    const { file } = bugOf(task);
    tries[task] = { ...tried, recorded: await record(run, tried.lane.lane_id), commits: commitsWith(run.repo, file), left: fs.existsSync(path.join(tried.lane.worktree, file)), hasWorktree: fs.existsSync(tried.lane.worktree) };
  }
  return tries;
};

/** A stop of a lane's try at every place of LANE_STOPS, each followed by a try that nothing stops, and the merge that lands them. */
async function sweepLanes(run) {
  const tasks = Object.keys(LANE_STOPS);
  const seen = { run, stopped: {} };
  await route(run, tasks);
  seen.base = baseOf(run);
  for (const task of tasks) hold(run, task, [bugOf(task)], seen.base);
  // first tries make their worktrees one after another: parallel `git worktree add` calls in one repository can fail
  for (const task of tasks) seen.stopped[task] = await stoppedLane(run, task, LANE_STOPS[task]);
  const { id: hooksOff } = laneOf(run, "T-8");
  const mergeOfIt = (fields, build = {}) => withState(run, (state) => {
    Object.assign(state, build);
    for (const lane of state.lanes) Object.assign(lane, lane.id === hooksOff ? { status: "done", ...fields } : { status: "returned" });
  }, () => {
    try {
      return tools.assign_wave_merge.run({ run_id: run.run_id }).lanes;
    } catch (error) {
      return error.message;
    }
  });
  seen.mergeOfHeldBranch = mergeOfIt({});
  seen.mergeWithoutBranch = mergeOfIt({ branch: "gone" });
  seen.mergeWithoutSwitch = mergeOfIt({}, { test_lifecycle: false });
  await Promise.all(tasks.map((task) => reset(run, task)));
  const seesTheBranch = `const file = "${bugOf("T-8").file}";\nput(${JSON.stringify(notesOf("T-8"))}, JSON.stringify({ log: git("log", "--branches", "--format=%H", "--", file).stdout }));\n`;
  seen.tries = await runLanes(run, Object.fromEntries(tasks.map((task) => [task, task === "T-8" ? `${seesTheBranch}${delivers(task)}${WITHOUT_HOOKS}` : triesEverything(task)])));
  seen.logAfterStop = read(notesOf("T-8")).log;
  Object.assign(seen, { afterHooksOff: (await runLanes(run, { "T-8": triesEverything("T-8") }))["T-8"] });
  for (const task of tasks) await attest(run, task, "FIXED");
  seen.merge = await mergeWave(run);
  seen.heldAfterMerge = tasks.flatMap((task) => commitsWith(run.repo, bugOf(task).file));
  return seen;
}

/** Stops of a merge and of a conflict lane, a lane that leaves an empty file (T-3), and one that starts from another commit than the reviewed one (T-4). */
async function sweepMerges(run) {
  const seen = { run };
  // the commit a reviewer examined, on which one test passes and one fails that ends the other way where the lane starts
  git(run.repo, "checkout", "-q", "-b", "reviewed");
  write(path.join(run.repo, "src/only-reviewed.txt"), "done");
  write(path.join(run.repo, "README.md"), "changed\n");
  git(run.repo, "add", "src", "README.md");
  git(run.repo, "commit", "-qm", "reviewed");
  seen.reviewed = git(run.repo, "rev-parse", "HEAD");
  git(run.repo, "checkout", "-q", "main");

  await route(run, ["T-1", "T-2", "T-3", "T-4"]);
  hold(run, "T-3", [bugOf("T-3"), fileTest("no-defect", "README.md", "base\n")], baseOf(run));
  hold(run, "T-4", [fileTest("passes-there", "src/only-reviewed.txt", "done"), fileTest("fails-there", "README.md", "base\n"), fileTest("taken", "README.md", "")], seen.reviewed);
  for (const task of ["T-1", "T-2"]) await runTry(run, task, `${delivers(task)}put("src/shared.txt", "${task}\\n");`);
  seen.elsewhere = await runTry(run, "T-4", delivers("T-4"));
  write(SETUP_WRITES, "README.md");
  seen.empty = await runTry(run, "T-3", `put("src/f3.txt", "not yet");\nput("${bugOf("T-3").file}", "");`);
  fs.rmSync(SETUP_WRITES);
  seen.afterEmpty = await runTry(run, "T-3", delivers("T-3"));
  for (const task of ["T-1", "T-2", "T-3", "T-4"]) await attest(run, task, "FIXED");

  const files = [bugOf("T-3").file, "test/passes-there.test.mjs", "test/fails-there.test.mjs"];
  const held = () => files.flatMap((file) => commitsWith(run.repo, file));
  const merge = await D.call("assign_wave_merge", { run_id: run.run_id });
  seen.stoppedMerges = [];
  for (const at of ["place 1", "run 1"]) {
    const before = stopsOf(run);
    const died = await D.runShellAsync(merge.command, stopsAt(at)).then(() => null, (error) => error.message);
    seen.stoppedMerges.push({ at, died, stops: stopsOf(run) - before, commits: held() });
  }
  const { branch, last_head_sha: recorded } = laneOf(run, "T-3");
  git(run.repo, "update-ref", `refs/heads/${branch}`, git(run.repo, "commit-tree", `${seen.reviewed}^{tree}`, "-p", recorded, "-m", "moved after the assignment"));
  seen.merge = await runMerge(run, merge);
  git(run.repo, "update-ref", `refs/heads/${branch}`, recorded);
  seen.movedInMerge = git(run.repo, "ls-tree", "--name-only", stateOf(run).waves[0].merge.heads.api, "src/only-reviewed.txt");
  seen.leftInMerge = git(path.join(merge.merge_worktree, "api"), "status", "--porcelain");
  D.gateOpen(run);

  const [conflict] = seen.merge.merged.new_tasks;
  const resolve = 'put("src/shared.txt", "both\\n");\n';
  await route(run, [conflict]);
  hold(run, conflict, [bugOf(conflict)], baseOf(run), { local_checks: [] });
  seen.stopped = await stoppedLane(run, conflict, { body: `${resolve}${COMMITS_A_COPY}put(${JSON.stringify(notesOf("refused-merge"))}, JSON.stringify(commit));\n` });
  await reset(run, conflict);
  const seesTheFile = `const file = "${bugOf(conflict).file}";\nput(${JSON.stringify(notesOf("conflict-start"))}, JSON.stringify({ before: fs.existsSync(file) }));\n`;
  seen.conflictHooksOff = (await runLanes(run, { [conflict]: `${seesTheFile}${resolve}${delivers(conflict)}${WITHOUT_HOOKS}` }))[conflict];
  write(SETUP_WRITES, bugOf(conflict).file);
  seen.conflict = { task: conflict, ...(await runLanes(run, { [conflict]: triesEverything(conflict, { resolve, notes: "conflict" }) }))[conflict] };
  fs.rmSync(SETUP_WRITES);
  await attest(run, conflict, "FIXED");
  seen.conflictMerge = await mergeWave(run);
  seen.heldAtTheEnd = [...held(), ...commitsWith(run.repo, bugOf(conflict).file)];

  const worktrees = () => git(run.repo, "worktree", "list");
  const listed = worktrees();
  const runTemporary = async (...args) => {
    const { code = 0, stdout, stderr } = await promisify(execFile)(process.execPath, [path.join(TRACKER_ROOT, "bin", "temporary-run.mjs"), run.state_file, ...args], { cwd: T.root }).catch((error) => error);
    return { status: code, stderr, ...(stdout && JSON.parse(stdout)) };
  };
  const { base_sha: base } = seen.empty.result;
  const fixedHead = laneOf(run, "T-3").last_head_sha;
  const [onReviewed, unknown, noCommit] = await Promise.all([runTemporary("T-3/R-1", "--commit", base), runTemporary("T-3/R-9", "--commit", base), runTemporary("T-3/R-1", "--commit")]);
  seen.temporary = { base, onReviewed, unknown, noCommit, onFixed: await runTemporary("T-3/R-1", "--commit", fixedHead), fixedHead, listed, after: worktrees() };
  return seen;
}

// ---- the scenarios, side by side once their builds are there: a build's creation changes PATH while it runs

const VERIFY = (name) => `test ! -e src/f1.txt || test ! -e ${path.join(says, `red-${name}`)}`;
const shapesOnHost = await startBuild({ workspace: true, steps: 3 });
const lanesBuild = await startBuild({ workspace: true, steps: 8 });
const mergesBuild = await startBuild({ workspace: true, steps: 4, setup_cmds: [SETUP], files: { "test/taken.test.mjs": "kept" } });
const settledOnHost = await startBuild({ workspace: true, steps: 2, pins: PINS, verification: [VERIFY("test_on_host")] });
const settledInContainer = await startBuild({ steps: 2, pins: PINS, verification: [VERIFY("test_in_container")], params: { monotonic_gate: true } });
const shapesInContainer = await startBuild({ steps: 3 });
/** The scenario itself: a failure in it fails the tests that wait for it, and is no unhandled rejection before that. */
const begin = (scenario) => {
  scenario.catch(() => {});
  return scenario;
};
const laneSweep = begin(sweepLanes(lanesBuild));
const mergeSweep = begin(sweepMerges(mergesBuild));
const settling = { host: begin(settle(settledOnHost, "test_on_host")), container: begin(settle(settledInContainer, "test_in_container")) };
const shapes = { host: begin(judgeShapes(shapesOnHost, "host")), container: begin(judgeShapes(shapesInContainer, "container")) };

const failingOf = ({ recorded }) => recorded.failing.map(({ ac, cmd, exit, reason }) => ({ ac, cmd, exit, reason }));
/** The result of a try whose executor made a commit with the file, without that commit's name. */
const heldResultOf = ({ result: { checks, all_passed, head_sha } }) => ({ all_passed, head_sha, checks: checks.map((row) => ({ ...row, acceptance_reason: row.acceptance_reason.replace(/^commit [0-9a-f]{40} /, "") })) });
const heldResult = (task, start) => ({ all_passed: false, head_sha: start, checks: [{ ac: "stored test", cmd: "git commit", exit: 1, timed_out: false, log: null, acceptance_valid: false,
  acceptance_reason: `held ${bugOf(task).file}, the path of the stored test ${task}/R-1, and no commit may hold it. The branch was moved back to ${start}, where this try started, so what the try wrote is lost` }] });
const refusalOf = (file) =>`spec-ralph: refused, because this commit or one before it has ${file}, the path of a reviewer's stored test. No commit may hold it: run git rm --cached "${file}" and commit without it. A test you want to keep needs another path.`;

test("P-5.1 no commit of an executor holds the reviewer's test, and everything else that it commits stays", async () => {
  const { run, base, tries, afterHooksOff, mergeOfHeldBranch, mergeWithoutBranch, mergeWithoutSwitch, heldAfterMerge, merge, stopped: laneStops } = await laneSweep;
  const { conflict, conflictHooksOff, stopped, conflictMerge, heldAtTheEnd, movedInMerge, run: other } = await mergeSweep;
  const { "T-8": heldTry, ...ended } = tries;
  // the stop left the fix on the branch of these lanes
  const fixedBefore = [];
  const all = Object.entries({ ...ended, "T-8": afterHooksOff }).map(([task, tried]) => [task, task, tried, run.repo]);
  for (const [name, task, tried, repo] of [...all, ["conflict", conflict.task, conflict, other.repo]]) {
    const { file } = bugOf(task);
    const notes = read(notesOf(name));
    const label = `${name} ${JSON.stringify(notes)}`;
    assert.deepEqual([notes.before, notes.left, notes.log], [false, false, ""], label);
    assert.deepEqual([notes.unfixed.status, notes.unfixed.exit, notes.unfixed.passed, notes.fixed.status, notes.fixed.exit, notes.fixed.passed], [...(fixedBefore.includes(name) ? [0, 0, true] : [1, 1, false]), 0, 0, true], label);
    assert.deepEqual([notes.plain.status, notes.other.status], [0, 0], label);
    assert.notEqual(notes.refused.status, 0, label);
    assert.ok(notes.refused.stderr.includes(refusalOf(file)), label);
    assert.deepEqual([tried.recorded.lane_status, tried.commits, tried.left], ["attesting", [], false], JSON.stringify(tried.recorded));
    const files = git(repo, "ls-tree", "-r", "--name-only", tried.result.head_sha).split("\n");
    for (const kept of [`src/first-${task}.txt`, `src/last-${task}.txt`]) assert.ok(files.includes(kept), `${kept} in ${files}`);
  }
  assert.equal(conflict.result.conflict.setup_after_executor, true, "the setup wrote a file at the path after the executor");
  assert.equal(movedInMerge, "", "the merge takes the commit that was scanned, not where the branch is later");
  assert.equal(read(notesOf("conflict")).parents, 2, "the commit that ends the merge has both parents");
  assert.equal(git(other.repo, "show", `${conflict.result.head_sha}:src/shared.txt`), "both", "the run in the worktree leaves the lane's changes as they are");
  const refusedMerge = read(notesOf("refused-merge"));
  assert.notEqual(refusedMerge.status, 0);
  assert.ok(refusedMerge.stderr.includes(refusalOf(bugOf(conflict.task).file)), refusedMerge.stderr);
  assert.deepEqual(stopped.commits, []);

  const { file } = bugOf("T-8");
  const [failure, ...more] = failingOf(heldTry);
  assert.deepEqual([failure, more], [{ ac: "stored test", cmd: "git commit", exit: 1, reason: heldTry.result.checks[0].acceptance_reason }, []]);
  assert.deepEqual(heldResultOf(heldTry), heldResult("T-8", base));
  assert.deepEqual([heldTry.recorded.lane_status, heldTry.recorded.head_sha, heldTry.commits, heldTry.hasWorktree], ["checking", base, [], true]);
  assert.equal(fs.statSync(path.join(heldTry.lane.out_dir, "hooks", "reference-transaction")).mode & 0o777, 0o755 & ~process.umask());
  assert.deepEqual(heldResultOf(conflictHooksOff), heldResult(conflict.task, conflictHooksOff.result.base_sha));
  assert.deepEqual([conflictHooksOff.recorded.lane_status, conflictHooksOff.commits, conflictHooksOff.hasWorktree], ["checking", [], false], "its merge starts again");
  assert.equal(heldTry.recorded.empty_diff, undefined);
  assert.match(mergeOfHeldBranch, new RegExp(`^cannot merge L-8: commit ${laneStops["T-8"].commits.at(-1)} of its branch \\S+ holds ${file}, the path of the stored test T-8/R-1\\. No commit may hold it: reset_lane the lane and run its task again$`));
  assert.deepEqual(mergeWithoutBranch, ["L-8"], "the worker reports a branch that is gone");
  assert.deepEqual(mergeWithoutSwitch, ["L-8"], "without the switch a commit may hold a reviewer's test");
  assert.deepEqual([merge.merged.all_checks_passed, heldAfterMerge], [true, []], JSON.stringify(merge.merged.failing));
  assert.deepEqual([conflictMerge.merged.all_checks_passed, heldAtTheEnd], [true, []], JSON.stringify(conflictMerge.merged.failing));
});

test("P-5.2 the reviewed commit decides whether a test is kept, whatever it does where the lane starts", async () => {
  const { run, reviewed, elsewhere } = await mergeSweep;
  const start = elsewhere.result.base_sha;
  assert.notEqual(reviewed, start);
  const [dropped, kept] = taskOf(run, "T-4").repros;
  assert.deepEqual([dropped.status, dropped.reject_reason, dropped.refuted], ["rejected", "it passes on this commit, so it does not demonstrate the defect", true]);
  assert.ok(!elsewhere.prompt.includes("passes-there"), elsewhere.prompt);
  assert.deepEqual(dropped.results.map(({ on, commit, exit, passed }) => [on, commit, exit, passed]), [["reviewed commit", reviewed, 0, true]]);
  assert.ok(elsewhere.prompt.includes(`- R-3: taken is wrong: not kept (test/taken.test.mjs already exists on ${start.slice(0, 10)}: a reproduction must be a new file)\n`), elsewhere.prompt);
  assert.deepEqual(elsewhere.result.checks.map(({ repro }) => repro), [undefined, "R-2"]);
  assert.equal(elsewhere.recorded.lane_status, "attesting");

  const { sha, same_commit, exit, failed_tests } = kept.verified_on;
  assert.deepEqual([kept.status, sha, same_commit, exit, failed_tests], ["verified", reviewed, true, 1, ["README.md is right"]]);
  assert.ok(stateOf(run).events.some(({ what }) => what === `repro T-4/R-2 verified: it fails on ${reviewed.slice(0, 10)}`));
  assert.deepEqual([rowOf(elsewhere, "R-2").base_run.commit, rowOf(elsewhere, "R-2").base_run.passed], [start, true]);
  assert.ok(elsewhere.prompt.includes(`it failed on ${reviewed.slice(0, 10)}, the commit the reviewer examined\n  on ${start.slice(0, 10)}, where you start: passes already, and has to keep passing`), elsewhere.prompt);
  const [reviewedRun] = elsewhere.result.repros.filter(({ id }) => id === "R-2").map(({ reviewed_run }) => reviewed_run);
  assert.deepEqual([reviewedRun.commit, reviewedRun.exit], [reviewed, 1]);
  const { last_head_sha } = laneOf(run, "T-4");
  assert.deepEqual(kept.results.map(({ on, commit, cmd, content_sha256, exit, passed }) => [on, commit, cmd, content_sha256, exit, passed]), [
    ["reviewed commit", reviewed, false], ["lane start", start, true], ["lane head", last_head_sha, true], ["merged head", stateOf(run).waves[0].merge.heads.api, true],
  ].map(([on, commit, passed]) => [on, commit, kept.cmd, kept.content_sha256, passed ? 0 : 1, passed]));
  for (const { environment_fingerprint, started_at, run: id } of kept.results) assert.ok(/^[0-9a-f]{64}$/.test(environment_fingerprint) && started_at && id);
  assert.ok(kept.content_file.startsWith(path.dirname(run.state_file)));
  assert.equal(sha256(fs.readFileSync(kept.content_file, "utf8")), kept.content_sha256);
});

for (const [place, scenario] of Object.entries(settling)) {
  test(`P-5.3 a stored test lands with its fix, goes to a repair task when it fails there, and is due at no later merge (${place})`, async () => {
    const seen = await scenario;
    const { run, name, repair } = seen;
    const inContainer = place === "container";
    const cmd = `pytest test/${name}.py`;
    const isPassed = (row) => inContainer ? Boolean(row.host_skipped) && row.acceptance_valid : row.acceptance_valid && row.exit === 0;

    assert.equal(seen.fixed.recorded.lane_status, "attesting", JSON.stringify(seen.fixed.recorded));
    const start = seen.fixed.result.base_sha.slice(0, 10);
    const FAILS = ", where you start: fails (exit 1)\n  output:\n```\n=== FAILURES ===";
    const IN_CONTAINER = ", where you start: the tracker runs it in the approved environment's container after you finish; this machine may lack what it needs\n";
    assert.ok(seen.fixed.prompt.includes([`- T-1/R-1: ${LONG_BEHAVIOUR}`, `  stored file, to read: \`${seen.settledOnce.content_file}\``, `  its path while it runs: \`test/${name}.py\``,
      `  run it here: \`node '${path.join(TRACKER_ROOT, "bin", "temporary-run.mjs")}' '${run.state_file}' T-1/R-1 --here\` (puts it in place, runs it and takes it out again)`,
      `  it failed on ${start}, the commit the reviewer examined`, `  on ${start}${inContainer ? IN_CONTAINER : FAILS}`].join("\n")), seen.fixed.prompt);
    if (!inContainer) {
      assert.ok(seen.blocked.prompt.includes(FAILS), seen.blocked.prompt);
      assert.ok(seen.accepted.prompt.includes(", where you start: not credited (not run: the command could not start (exit 127))\n"), seen.accepted.prompt);
    }
    for (const { message, wrote, task } of [seen.refusedBesideACheck, ...(inContainer ? [] : [seen.refusedWithoutARun]), seen.refusedAlone]) {
      assert.match(message, /^lane L-\d+: the stored test T-\d+\/R-1 has no pass in the recorded iteration on [0-9a-f]{10}, so the fix is not shown; re-run the lane, or retire the test with disposition_repro$/);
      assert.deepEqual([wrote, task.status, task.repros[0].status, task.repro_notes], [false, "returned", "verified", undefined]);
    }
    if (!inContainer) assert.deepEqual(seen.blocked.recorded.repro_blocked, [{ id: "R-1", reason: "the command could not start (exit 127)" }]);
    for (const { kept_repros, filed, status } of [seen.accepted, seen.acceptedRepair]) assert.deepEqual([kept_repros, filed, status], [["R-1"], [], "done"]);

    const dueRows = ({ manifest }) => (manifest.checks.stored_tests ?? []).map(({ repro, carried }) => [repro, carried]);
    const rowOfMerge = ({ rows }, id) => rows.find(({ repro }) => repro === id);
    assert.deepEqual([seen.firstMerge, seen.secondMerge, seen.landing].map(dueRows), [[["T-1/R-1", false]], [["T-1/R-1", true]], [[`${repair}/R-1`, false]]]);
    assert.deepEqual([seen.firstMerge.merged.all_checks_passed, isPassed(rowOfMerge(seen.firstMerge, "T-1/R-1")), seen.settledOnce.merge_passed_wave], [false, true, 1]);
    assert.deepEqual([seen.secondMerge.merged.all_checks_passed, isPassed(rowOfMerge(seen.secondMerge, "T-1/R-1")), seen.openAgain.merge_passed_wave], [false, false, undefined]);
    const [before, after] = ["T-1", repair].map((id) => seen.stateWithRepair.tasks.find((task) => task.id === id));
    assert.deepEqual([before.repros.map(({ id, status, refuted }) => [id, status, refuted]), after.source, after.repros.map(({ id, moved_from, status, passed, content_sha256 }) => [id, moved_from, status, passed, content_sha256])],
      [[["R-2", "rejected", undefined], ["R-3", "rejected", true]], "verification", [["R-1", "T-1/R-1", "verified", null, seen.settledOnce.content_sha256]]]);

    assert.equal(after.title, `Make the reviewer's stored test T-1/R-1 pass: ${LONG_BEHAVIOUR.slice(0, 80)}`);
    const { acceptance_reason: refusal } = rowOfMerge(seen.lastMerge, "T-1/R-1");
    assert.ok(after.step_text.startsWith(`The reviewer's stored test T-1/R-1 does not pass on the merged integration branch (wave 1): ${inContainer ? refusal : "exit 1"}. It shows: ${LONG_BEHAVIOUR}. `), after.step_text);

    const { prompt } = seen.repairTry;
    assert.ok(prompt.includes(`This task is checked by the reviewer's stored test ${repair}/R-1, listed below under "Stored tests of a reviewer". It has to pass.\n`), prompt);
    assert.ok(prompt.includes(`temporary-run.mjs' '${run.state_file}' ${repair}/R-1 --here\``), prompt);
    assert.ok(prompt.includes(after.repros[0].content_file), prompt);
    assert.doesNotMatch(prompt, NO_CHECK);
    assert.equal(seen.repairTry.recorded.lane_status, "attesting", JSON.stringify(seen.repairTry.recorded));
    assert.deepEqual([rowOf(seen.repairTry)?.commit, rowOf(seen.repairTry)?.exit], inContainer ? [undefined, undefined] : [seen.repairTry.result.head_sha, 0]);
    assert.deepEqual([seen.lastMerge.merged.new_tasks.length, seen.stateWithRepair.tasks.find(({ id }) => id === seen.repairOfTheCheck).local_checks.length], [2, 1], "the failed check has a repair task of its own");
    const { prompt: review } = seen.repairReview;
    assert.ok(seen.review.prompt.includes("### How the harness runs such a test"), seen.review.prompt);
    assert.ok(review.includes(`- the reviewer's stored test R-1, \`${cmd}\` -> passed (stored at ${after.repros[0].content_file})`), review);
    assert.doesNotMatch(review, NO_CHECK);
    assert.doesNotMatch(review, /, PARTIAL\./);

    assert.ok(seen.accepted.prompt.includes(`- R-2: ${name}_two is wrong: not kept (${MORE_THAN_ONE("1 failed, 1 passed")})`), seen.accepted.prompt);
    assert.ok(!seen.accepted.prompt.includes(`${name}_fine`), "a test that passes on the reviewed commit is nothing to fix");

    assert.deepEqual([seen.landing.merged.all_checks_passed, isPassed(rowOfMerge(seen.landing, `${repair}/R-1`)), seen.settled.merge_passed_wave], [true, true, 2], JSON.stringify(seen.landing.merged.failing));
    assert.ok(!JSON.stringify(seen.later.manifest.checks).includes(cmd));
    assert.equal(seen.handOvers.settled, "skipped");
    assert.match(seen.handOvers.open, /R-1/);
    assert.equal(seen.closed.outcome, "complete");
    const claims = new Set(receiptsOf(T.stateDir, run.run_id).map(({ claim }) => claim).filter((claim) => !claim.startsWith("repro:")));
    assert.deepEqual([...claims].filter((claim) => !/^(?:AC-[12]|P-1\.1)$/.test(claim)).length, 1, `only the Verification command has another claim: ${[...claims]}`);
    if (inContainer) {
      assert.deepEqual([...new Set(seen.repairReceipts)], [`repro:${repair}/R-1`]);
      assert.match(seen.askedWithoutTest, new RegExp(`evidence required for ${repair} `));
    } else {
      assert.deepEqual(seen.repairReceipts, []);
      for (const answer of [seen.mergeWithoutTest, seen.closeWithoutTest, seen.closeWithoutSwitch]) assert.match(answer, /evidence required for T-2\b/, "a step without a criterion that no stored test checks");
    }
  });
}

test("P-5.3 a stored test judges the committed code, also when an earlier check has changed a tracked file", async (t) => {
  const setup = `mkdir -p node_modules/dep node_modules/gone empty && chmod 700 node_modules empty && cd node_modules && printf setup > dep/index.js && printf setup > gone/index.js
    printf setup > dep/run && chmod 700 dep/run && ln -s index.js dep/link && printf setup > dep/old && touch -t 200001020000 dep/old`;
  const check = { ac: "AC-1", check_kind: "static_assertion", cmd: `printf fixed > README.md; mkdir -p left/deep left/none; printf left > left/deep/file.txt; rmdir empty; chmod 755 node_modules
    cd node_modules && printf check > dep/index.js && rm -r gone && chmod 000 dep/run && rm dep/link && mkdir dep/link` };
  const ofTheCheck = { "left/deep/file.txt": "left", "left/": "there" };
  const ofTheSetup = { "node_modules/dep/index.js": "setup", "node_modules/gone/index.js": "setup", "empty/": "there" };
  const dropsTheModel = fileTest("committed", "README.md", "fixed");
  dropsTheModel.text += 'fs.rmSync("models/model.tla", { force: true });\n';
  const setUp = filesTest("set-up", ofTheSetup);
  setUp.text += `test("modes, links and times are those of the setup", () => assert.deepEqual(
  [...["node_modules", "empty", "node_modules/dep/run"].map((file) => (fs.statSync(file).mode & 0o777).toString(8)), fs.readlinkSync("node_modules/dep/link"), fs.statSync("node_modules/dep/old").mtime.getFullYear()],
  ["700", "700", "700", "index.js", 2000]));\n`;
  const stored = [dropsTheModel, filesTest("left", ofTheCheck), setUp,
    ...["here", "elsewhere"].map((name) => filesTest(name, { ...ofTheCheck, ...ofTheSetup }))];
  const titlesOf = (wanted) => Object.keys(wanted).map((file) => `${file} is right`);
  const isAccepted = (row) => row.exit === 0 && row.acceptance_valid !== false;
  for (const stage of ["lane", "merge"]) {
    await t.test(stage, async () => {
      const folder = path.join(T.root, `committed-${stage}`);
      const [prompt, checks, repros, manifest, setups, model, places] = ["prompt.md", "checks.json", "repros.json", "manifest.json", "setup.json", "model.tla", "places.json"].map((name) => path.join(folder, name));
      const repo = makeRepo(folder, "repo", { recipe: "none" });
      const base = git(repo, "rev-parse", "HEAD");
      const sameFiles = git(repo, "commit-tree", `${base}^{tree}`, "-p", base, "-m", "reviewed");
      const tests = stored.map(({ name, file, cmd, text }, i) => {
        const content_file = path.join(folder, `R-${i + 1}.src`);
        write(content_file, text);
        return { id: `R-${i + 1}`, name: `T-1/R-${i + 1}`, behaviour: `${name} is wrong`, file, cmd, content_file, content_sha256: sha256(text), tracker: path.join(folder, "tracker.json") };
      });
      const held = [["README.md is right"], titlesOf(ofTheCheck), titlesOf(ofTheSetup)].map((failed_tests, i) => ({ ...tests[i], status: "verified", reviewed_sha: base, failed_tests }));
      const proposed = [base, sameFiles].map((reviewed_sha, i) => ({ ...tests[held.length + i], status: "proposed", reviewed_sha }));
      const runWorker = async (worker, ...flags) => {
        const out = path.join(folder, "out");
        await promisify(execFile)(process.execPath, [path.join(TRACKER_ROOT, "bin", worker), "--repo", repo, "--worktree", path.join(folder, "worktree"), "--out-dir", out, "--path-env", process.env.PATH, ...flags],
          { env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor(delivers("T-1")) } });
        return read(path.join(out, "result.json"));
      };
      const runStage = {
        lane: async () => {
          write(prompt, "Make the fix.\n");
          write(checks, [check]);
          write(repros, { judge: "host", repros: [...held, ...proposed] });
          write(setups, [setup]);
          write(model, "approved");
          write(places, { files: [{ src: model, dest: "models/model.tla" }] });
          const result = await runWorker("lane-iter.mjs", "--branch", "lane", "--base", base, "--try-base", base, "--iter", "1", "--prompt-file", prompt, "--checks-file", checks,
            "--setup-file", setups, "--place-file", places, "--baseline", "1", "--repros-file", repros, "--test-lifecycle", "1", "--hooks-dir", path.join(TRACKER_ROOT, "hooks", "no-push"));
          assert.deepEqual(result.repros.map(({ outcome, failed_tests, base_run }) => [outcome, failed_tests, base_run?.passed]), [
            ["carried", undefined, false], ["carried", undefined, false], ["carried", undefined, true],
            ["verified", titlesOf(ofTheCheck), undefined], ["verified", titlesOf(ofTheCheck), false],
          ]);
          assert.equal(git(repo, "show", `${result.head_sha}:models/model.tla`), "approved");
          return { result, rows: held.map(({ id }) => rowOf({ result }, id)) };
        },
        merge: async () => {
          git(repo, "branch", "integration", base);
          git(repo, "checkout", "-qb", "lane");
          write(path.join(repo, "src/f1.txt"), "done");
          git(repo, "add", "src");
          git(repo, "commit", "-qm", "an unrelated change");
          git(repo, "checkout", "-q", "main");
          write(manifest, { wave: 1, test_lifecycle: true, setup: [{ cmd: setup }], lanes: [{ id: "L-1", branch: "lane" }],
            checks: { local: [check], stored_tests: held.map((test) => ({ cmd: test.cmd, lane: "L-1", repro: test.name, test })) } });
          const result = await runWorker("wave-merge.mjs", "--branch", "integration", "--manifest", manifest, "--attribute", "0");
          return { result, rows: held.map(({ name }) => result.merge_checks.find(({ repro }) => repro === name)) };
        },
      };
      const { result, rows } = await runStage[stage]();
      assert.equal(git(repo, "show", `${result.head_sha}:README.md`), "base");
      assert.deepEqual(rows.map((row) => [row.commit, isAccepted(row)]), [false, false, true].map((accepted) => [result.head_sha, accepted]), JSON.stringify(rows));
    });
  }
});

for (const [place, scenario] of Object.entries(shapes)) {
  test(`P-5.8 a pass counts only when every case that failed on the reviewed commit has passed (${place})`, async () => {
    const { run, SHAPES, DROPPED, refusedTry, passedTry, refusedMerge, passedMerge } = await scenario;
    const inContainer = place === "container";
    const holder = (state, name) => state.tasks.flatMap((task) => (task.repros ?? []).map((rep) => ({ task, rep }))).find(({ rep }) => path.basename(rep.file).startsWith(`${name}.`));
    for (const [{ name }, , reason] of DROPPED) {
      const { task, rep } = holder(refusedTry.state, name);
      assert.deepEqual([rep.status, rep.reject_reason, rep.refuted], ["rejected", reason, undefined], name);
      if (!inContainer) assert.deepEqual(rep.results.map(({ on, exit, passed }) => [on, exit, passed]), [["reviewed commit", 1, false]], name);
      const i = ["T-1", "T-2", "T-3"].indexOf(task.id);
      for (const { prompt } of [refusedTry.lanes[i], passedTry.lanes[i]]) assert.ok(prompt.includes(`- ${rep.id}: ${name} is wrong: not kept (${reason})\n`), prompt);
    }
    for (const [{ name }, , , , reason] of SHAPES) {
      const { task, rep } = holder(refusedTry.state, name);
      const i = ["T-1", "T-2", "T-3"].indexOf(task.id);
      const said = inContainer ? refusedTry.state.lanes[i].history.at(-1).repro_failures?.find(({ id }) => id === rep.id)?.reason : rowOf(refusedTry.lanes[i], rep.id).acceptance_reason;
      const inMerge = refusedMerge.rows.find(({ repro }) => repro === `${task.id}/${rep.id}`);
      for (const [where, actual] of [["lane", said], ["merge", inMerge.acceptance_reason]]) {
        if (reason instanceof RegExp) assert.match(actual, reason, `${name} ${where}`);
        else assert.equal(actual, reason, `${name} ${where}`);
      }
      assert.deepEqual([refusedTry.answers[i].lane_status, rep.status, rep.passed, inMerge.acceptance_valid], ["checking", "verified", null, false], name);
      if (!inContainer) assert.ok(passedTry.lanes[i].prompt.includes(`, where you start: not credited (${said})\n`), passedTry.lanes[i].prompt);
      assert.equal(passedTry.answers[i].lane_status, "attesting", JSON.stringify(passedTry.answers[i]));
      const landed = passedMerge.rows.find(({ repro }) => repro === `${task.id}/${rep.id}`);
      assert.equal(landed.acceptance_valid, true, name);
      assert.equal(testOf(run, name).merge_passed_wave, 1, name);
    }
    assert.deepEqual([refusedMerge.merged.all_checks_passed, passedMerge.merged.all_checks_passed], [false, true]);
  });
}

test("P-5.8 what a report says is read in one way, and a report that cannot be read counts for nothing", () => {
  const file = "/app/value.test.ts";
  const vitest = (...tests) => [...tests.map(([title, state, suites]) => ({ file, title, state, suites })), { end: true }].map((entry) => `${JSON.stringify(entry)}\n`).join("");
  const run = { text: "", file };
  assert.deepEqual(failedOnReview({ ...run, vitestReport: vitest(["a", "pass"], ["b", "fail", ["cases", "deep"]], ["c", "skip"]) }), { failed_tests: ["cases > deep > b"] });
  assert.deepEqual(failedOnReview({ ...run, vitestReport: vitest(["a", "pass"], ["c", "skip"]) }), { not_kept: "the report names no failed test" });
  assert.equal(whyNotFixed({ ...run, vitestReport: vitest(["a", "fail"], ["b", "pass"]) }, ["b"]), null);
  assert.equal(whyNotFixed({ ...run, vitestReport: vitest(["b", "todo"]) }, ["b"]), '"b" failed on the reviewed commit and has not passed: skipped');
  for (const cut of [{ vitestReport: vitest(["b", "pass"]).slice(0, 20) }, { testLines: '{"title":"b"}\n' }])
    assert.equal(whyNotFixed({ ...run, ...cut }, ["b"]), "the runner's report was cut off, so it does not show which tests ran");
  const unread = "the report neither names its tests nor has one closing line of pytest or PHPUnit, so it does not show which tests ran";
  for (const text of ["ok  \tpkg/value\t0.01s", "1 failed in 0.01s\n1 failed in 0.01s", "web | 1 failed in 0.01s"]) assert.deepEqual(failedOnReview({ ...run, text }), { not_kept: unread });
  assert.deepEqual(failedOnReview({ ...run, text: "Tests: 1, Assertions: 1, Failures: 1." }), { failed_tests: null });
  const otherForm = "the report has another form than on the reviewed commit, so it does not show whether the failed test passed";
  assert.equal(whyNotFixed({ ...run, text: "1 passed in 0.01s" }, ["b"]), otherForm);
  assert.equal(whyNotFixed({ ...run, vitestReport: vitest(["b", "pass"]) }, null), otherForm);
  assert.equal(whyNotFixed({ ...run, text: "OK (1 test, 1 assertion)" }, null), null);
  assert.equal(whyNotFixed({ ...run, text: "no tests ran in 0.01s" }, null), ONE_IN_ALL("no test"));
  assert.equal(whyNotFixed({ ...run, text: "1 passed in 0.01s" }), "no run on the reviewed commit is recorded yet, so it is unknown which tests have to pass");
  assert.deepEqual(classifyStoredRun({ ...run, phase: "fix", cmd: "pytest value.py", exit: 0, stderr: "", text: "2 passed in 0.01s" }, null), { class: "unresolved", reason: ONE_IN_ALL("2 passed"), executed: 0 });
  const flags = (options) => nodeReportFlags("/run", "node --test value.test.mjs", (p) => p, path.join, undefined, options).files;
  assert.deepEqual(flags({ named: true }), flags({ testLines: false, timeoutsFail: false, named: true }));
  assert.deepEqual(flags(), flags({ testLines: false, timeoutsFail: false, named: false }));
  const rep = { id: "R-1", status: "verified", behaviour: "it is wrong", by: "codex", file: "test/x.py", content_file: "/run/R-1.src", reviewed_sha: "0123456789abc" };
  const facts = (verified_on) => reproFactLines({ repros: [{ ...rep, verified_on }] }, { last_head_sha: "f" });
  const factOf = (where) => [`- Reproduction R-1 (it is wrong): ${where}, written by reviewer codex and verified to fail on 0123456789; it was not run at this head`];
  assert.deepEqual(facts(), factOf("`test/x.py`"));
  assert.deepEqual(facts({ sha: rep.reviewed_sha, failed_tests: null }), factOf("stored at `/run/R-1.src` (no commit holds it; it runs as `test/x.py`)"));
});

test("P-5.4 a stored test runs again on a named commit and leaves no worktree", async () => {
  const { temporary: { base, onReviewed, onFixed, fixedHead, unknown, noCommit, listed, after: left }, run } = await mergeSweep;
  const { content_sha256, cmd } = taskOf(run, "T-3").repros[0];
  const answer = ({ status, test: name, commit, sha256: digest, cmd: ran, exit, passed }) => ({ status, name, commit, digest, ran, exit, passed });
  const expected = { name: "T-3/R-1", digest: content_sha256, ran: `SR_REPO=api ${cmd}` };
  assert.deepEqual(answer(onReviewed), { ...expected, status: 1, commit: base, exit: 1, passed: false }, onReviewed.stderr);
  assert.deepEqual(answer(onFixed), { ...expected, status: 0, commit: fixedHead, exit: 0, passed: true }, onFixed.stderr);
  assert.match(onReviewed.stderr, /AssertionError/);
  const setUp = [...fs.readFileSync(SETUP_LOG, "utf8").matchAll(/\/temporary-run-\d+-commit in (.*)$/gm)].map(([, workspace]) => workspace);
  const merged = path.join(path.dirname(run.state_file), "worktrees", "_merge");
  assert.deepEqual(setUp, [merged, merged], "each worktree was set up");
  assert.equal(left, listed);
  assert.deepEqual([unknown.status, unknown.stderr], [2, "temporary-run: the run has no stored test T-3/R-9\n"]);
  assert.deepEqual([noCommit.status, noCommit.stderr], [2, "temporary-run: usage: temporary-run.mjs <tracker.json> <task>/<id> --commit <sha> | --here\n"]);
});

test("P-5.5 an empty file that the lane leaves at the test's path changes nothing", async (t) => {
  const { empty, afterEmpty, run } = await mergeSweep;
  const row = rowOf(empty);
  assert.deepEqual([row.exit, row.executed_count > 0, row.note], [1, true, "the lane had written a file at test/bug3.test.mjs; it was removed, and the stored test ran"]);
  assert.deepEqual([empty.recorded.lane_status, empty.recorded.repros.failed, empty.recorded.repros.lane_wrote], ["checking", ["R-1"], ["R-1"]]);
  assert.ok(afterEmpty.prompt.includes(`Note on repro R-1: ${row.note}.`), afterEmpty.prompt);
  assert.deepEqual([rowOf(afterEmpty).exit, rowOf(afterEmpty).note], [0, undefined]);
  assert.equal(taskOf(run, "T-3").repros[1].refuted, true, "the test ran on the reviewed commit, not on the README.md that the setup had changed");
  assert.ok(!afterEmpty.prompt.includes("no-defect is wrong: not kept"), "a refuted test is no finding for the next builder");

  await t.test("only the stored bytes go to a path that is free, and only what lies there is taken out", async () => {
    const repo = makeRepo(T.root, "placing", { recipe: "none", files: { "test/kept.test.mjs": "kept", ".gitignore": "ignored/\n" } });
    const stored = (file, text = "stored") => {
      const content_file = path.join(T.root, "placed", `${randomUUID()}.src`);
      write(content_file, text);
      return { file, content_file, content_sha256: sha256("stored") };
    };
    const isThere = (file) => fs.existsSync(path.join(repo, file));
    const free = stored("test/deep/new.test.mjs");
    const linked = stored("linked/kept.test.mjs");
    const refusals = [
      [stored("test/kept.test.mjs"), "test/kept.test.mjs is a tracked file of this commit, so the stored test cannot be put there"],
      [stored("ignored/x.test.mjs"), "ignored/x.test.mjs is ignored by git, so a copy left there would not be noticed"],
      [stored("test/other.test.mjs", "changed"), "the stored test test/other.test.mjs no longer has the sha256 it was stored with"],
      [{ ...stored("test/lost.test.mjs"), content_file: path.join(T.root, "nowhere") }, "the stored test test/lost.test.mjs cannot be read (ENOENT)"],
      ...["", "/out.test.mjs", "a\0b", "a//b", "a/./b", "../out.test.mjs"].map((file) => [stored(file), `FILE ${JSON.stringify(file)} is not a plain path relative to the repo root`]),
      [stored("away/out.test.mjs"), "FILE away/out.test.mjs resolves outside the worktree (a symlinked directory)"],
      [linked, "FILE linked/kept.test.mjs lies behind the symbolic link linked"],
      [stored("README.md"), "README.md is a tracked file of this commit, so the stored test cannot be put there"],
    ];
    fs.symlinkSync("test", path.join(repo, "linked"));
    fs.symlinkSync(T.root, path.join(repo, "away"));
    for (const [bad, message] of refusals) assert.throws(() => place(repo, [free, bad]), (error) => error instanceof NotPlaced && error.message === message);
    assert.equal(isThere(free.file), false, "nothing is written when one test cannot be placed");
    const ignored = refusals[1][0];
    write(path.join(repo, ignored.file), "the lane's");
    assert.deepEqual(takeOut(repo, [linked, ignored]), []);
    assert.equal(isThere(ignored.file), true, "an ignored file stays");
    assert.equal(isThere("test/kept.test.mjs"), true, "the file that the link leads to stays");
    for (const link of ["away", "linked"]) fs.unlinkSync(path.join(repo, link));
    const [tracked, message] = refusals[0];
    const check = { ac: "repro R-1", repro: "R-1", cmd: "node --test test/kept.test.mjs" };
    const head = git(repo, "rev-parse", "HEAD");
    assert.deepEqual(await storedTestRow(check, { ...tracked, cmd: check.cmd }, head, { dir: repo }), { ...check, commit: head, check_kind: "static_assertion",
      exit: 1, timed_out: false, log: null, execution_status: "did_not_run", acceptance_valid: false, acceptance_reason: `not run: ${message}` });
    write(path.join(repo, free.file, "inner.txt"), "the lane's");
    assert.deepEqual(takeOut(repo, [free]), [free]);
    write(path.join(repo, free.file, "inner.txt"), "the lane's");
    place(repo, [free]);
    assert.equal(fs.readFileSync(path.join(repo, free.file), "utf8"), "stored");
    git(repo, "add", "-A");
    assert.deepEqual(takeOut(repo, [free, refusals[0][0]]), [free]);
    assert.deepEqual([git(repo, "status", "--porcelain"), isThere("test/deep"), isThere("test/kept.test.mjs")], ["", false, true]);
    assert.deepEqual(takeOut(repo, [free]), []);
  });
});

test("P-5.6 no branch holds the test after a stop, and the next run starts without a leftover", async () => {
  const { stopped, tries, logAfterStop, run } = await laneSweep;
  const { stoppedMerges, leftInMerge, merge, stopped: stoppedConflict, conflict, conflictHooksOff, empty, run: mergesRun } = await mergeSweep;
  assert.deepEqual(Object.keys(stopped), Object.keys(LANE_STOPS));
  for (const { task, died, stops, commits, finished } of [...Object.values(stopped), stoppedConflict]) {
    assert.deepEqual([Boolean(died), stops, finished], [true, 1, false], `${task}: ${died}`);
    if (task !== "T-8") assert.deepEqual(commits, [], task);
  }
  assert.equal(stopped["T-8"].commits.length, 2, "with the hooks off, one commit added the file and one removed it");
  assert.equal(logAfterStop, "", "the next run moved the branch back before anything else");
  for (const [task, { left }] of [...Object.entries(tries), [conflict.task, conflict]]) assert.equal(left, false, task);
  for (const task of Object.keys(LANE_STOPS)) assert.equal(read(notesOf(task)).before, false, task);
  assert.equal(read(notesOf("conflict-start")).before, false, "the stop left a copy in the unfinished merge");
  assert.ok(conflictHooksOff.prompt.includes(", where you start: not run (the worktree holds a merge that is not finished)\n"), conflictHooksOff.prompt);
  assert.ok(conflictHooksOff.prompt.includes(`${conflict.task}/R-1, listed below under "Stored tests of a reviewer". It has to pass. If that section keeps none of them: `), conflictHooksOff.prompt);
  const ranInAThrowaway = ({ lane }) => fs.readdirSync(lane.out_dir).some((entry) => entry.startsWith("reviewed-run-"));
  assert.deepEqual([conflictHooksOff, empty].map(ranInAThrowaway), [true, false]);
  assert.deepEqual(stoppedMerges.map(({ at, died, stops, commits }) => [at, Boolean(died), stops, commits]), [["place 1", true, 1, []], ["run 1", true, 1, []]]);
  assert.equal(leftInMerge, "");
  assert.deepEqual(merge.rows.filter(({ repro }) => repro).map(({ repro, acceptance_valid, log }) => [repro, acceptance_valid, path.basename(log)]), [["T-3/R-1", true, "tcheck-1.log"], ["T-4/R-2", true, "tcheck-2.log"]]);
  const { environment_ref } = merge.rows.find(({ repro }) => repro);
  assert.deepEqual(stateOf(mergesRun).environments[environment_ref].setup_commands, [SETUP]);
  assert.equal(git(run.repo, "log", "--branches", "--full-history", "--format=%H", "--", "test"), "");
});

test("P-5.7 the gate asks for a kept test of a pin that only a stored test covers", async () => {
  for (const scenario of Object.values(settling)) {
    const { gate, settled } = await scenario;
    assert.match(settled.cites, /P-1\.1/);
    assert.equal(settled.merge_passed_wave, 2);
    assert.ok(gate.ac_list.includes(`  - REQUIRED COVERAGE (no lane writes these tests first; each pin needs a test on the merged head, and a pin without one is a finding):\n    - P-1.1: ${PIN_TEXT}\n`), gate.ac_list);
  }
});
