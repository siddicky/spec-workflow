import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import {
  createNewRulesBuild,
  drivers,
  execRules,
  git,
  installFakeDocker,
  makeRepo,
  makeWorkspace,
  read,
  runtimeFor,
  write,
} from "./helpers/realign.mjs";

// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
// The hook comes first, or `node --test` reports none of this file's tests.
let env;
after(() => env.cleanup());
env = setupTestEnv("rt-earlier-flags-");
putRealGitFirstOnPath();

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);

const A = "test/a.test.mjs";
const B = "test/b.test.mjs";
const testFile = (register, ...assertions) => [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  `${register}("holds", () => {`,
  ...assertions,
  "});",
  "",
].join("\n");
const KEPT = "  assert.equal(1, 1);";
const DROPPED = "  assert.equal(2, 2);";
const GOOD = testFile("test", KEPT, DROPPED);
const WEAK = testFile("test", KEPT);
const REPO_FILES = { [A]: GOOD, [B]: GOOD };
const ownFile = (n) => `src/f${n}.txt`;

const MAX_STEPS = 7;
const claimsOfStep = (n) => [`AC-${n}`, `P-${n}.1`, `T-${n}`];
const docker = installFakeDocker(env.root);
const CHECK_ANSWERS = execRules(Array.from({ length: MAX_STEPS }, (_, i) => claimsOfStep(i + 1)).flat());

const tick = (text) => `\`${text}\``;
const planText = (steps, repos) => [
  "# fixture plan",
  "> Status: APPROVED by user on 2026-12-27",
  "",
  ...(repos ? ["## Repos", "", ...repos.map((alias) => `- ${tick(alias)} the ${alias} repo`), ""] : []),
  "## Steps",
  "",
  ...steps.flatMap(({ repo, files = [], dependsOn }, i) => [
    `### Step ${i + 1}. Step ${i + 1}`,
    `Depends on: ${dependsOn ? `step ${dependsOn}` : "none"}`,
    ...(repo ? [`Repo: ${repo}`] : []),
    `Files: ${[ownFile(i + 1), ...files].map(tick).join(", ")}`,
    "",
  ]),
  "## AC trace table",
  "",
  "| AC | Delivering step | Verified by |",
  "|---|---|---|",
  ...steps.map(({ cmd }, i) => (cmd
    ? `| AC-${i + 1} | ${i + 1} | [behavioral_test] [existing] ${tick(cmd)} |`
    : `| AC-${i + 1} | ${i + 1} | [static_assertion] [new] ${tick(`test -f ${ownFile(i + 1)}`)} |`)),
  "",
  "## Pins",
  "",
  ...steps.map((_, i) => `- P-${i + 1}.1 [AC-${i + 1}.E1] step ${i + 1} holds`),
  "",
].join("\n");

const specText = (steps) => [
  "# fixture spec",
  "",
  "## Acceptance criteria",
  "",
  ...steps.flatMap((_, i) => [
    `- AC-${i + 1} step ${i + 1} holds.`,
    "",
    "```contract",
    `ac: AC-${i + 1}`,
    "ensures:",
    `  E1: "step ${i + 1} holds"`,
    "```",
    "",
  ]),
].join("\n");

let builds = 0;
async function createBuild(steps, { repos } = {}) {
  const dir = path.join(env.root, `b${++builds}`);
  fs.mkdirSync(dir);
  const services = repos?.map((alias) => `web-${alias}`) ?? ["web"];
  docker.setControl({
    model: { services: Object.fromEntries(services.map((name) => [name, { build: { context: "." } }])) },
    exec: CHECK_ANSWERS,
  });
  const place = repos
    ? { workspace: makeWorkspace(dir, "ws", repos, { stateDir: env.stateDir, files: REPO_FILES }).ws }
    : { repo: makeRepo(dir, "repo", { stateDir: env.stateDir, files: REPO_FILES }) };
  const plan = path.join(dir, "build.plan.md");
  write(plan, planText(steps, repos));
  write(path.join(dir, "build.md"), specText(steps));
  const runtime = runtimeFor(steps.flatMap((_, i) => claimsOfStep(i + 1).slice(0, 2)));
  if (repos) for (const check of Object.values(runtime.checks)) [check.service] = services;
  const run = await createNewRulesBuild(tools, dir, { ...place, plan, runtime, params: { lane_iter_cap: 1 } });
  return { ...run, dir };
}

const route = (run, ...tasks) => D.call("route_wave", { run_id: run.run_id, candidates: tasks });

let executors = 0;
async function writeInLane(run, task, files) {
  const source = path.join(run.dir, `executor-${++executors}`);
  for (const [file, text] of Object.entries(files)) write(path.join(source, file), text);
  const { lane, rec } = await D.iterate(run, task, `cp -R ${source}/. .`);
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  return lane.lane_id;
}

async function assignReview(run, lane) {
  const attest = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane });
  return { ...attest, prompt: fs.readFileSync(attest.prompt_file, "utf8") };
}

async function answerReview(run, lane, { output_file: file }, ...lines) {
  write(file, `${lines.join("\n")}\n`);
  return D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane });
}

const WORDS = "an assertion was dropped";
async function acceptWithProblem(run, task, lane, ...unasked) {
  const attest = await assignReview(run, lane);
  await answerReview(run, lane, attest, `FLAG J-1: PROBLEM — ${WORDS}`, ...unasked, `ATTEST ${task}: PARTIAL — restore the tests`);
  const { open_flags: open } = await D.call("resolve_task", { run_id: run.run_id, task_id: task, resolution: "accepted", reason: "ship it" });
  assert.deepEqual(open.map(({ name, answer }) => [name, answer]), [[`${task}/${lane}/J-1`, "PROBLEM"]]);
  return attest;
}

async function mergeWave(run) {
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged.failing));
  D.gateOpen(run);
}

async function clausesOf(run) {
  const { contract_obligations: clauses } = await D.call("impl_status", { run_id: run.run_id });
  return Object.fromEntries(clauses.map((clause) => [clause.id, clause]));
}
async function statusesOf(run) {
  return Object.fromEntries(Object.entries(await clausesOf(run)).map(([id, { status }]) => [id, status]));
}
async function blockedClauses(run) {
  const statuses = await statusesOf(run);
  return Object.keys(statuses).filter((id) => statuses[id] === "blocked");
}

async function withState(run, change, check) {
  const original = fs.readFileSync(run.state_file);
  const state = read(run.state_file);
  change(state);
  write(run.state_file, state);
  try {
    await check();
  } finally {
    fs.writeFileSync(run.state_file, original);
  }
}

const once = (make) => {
  let made;
  return () => (made ??= make());
};

const fixed = (task) => `ATTEST ${task}: FIXED — checked the diff and ran it`;
const FLAG = "T-1/L-1/J-1";
const SECTION = "## Earlier test flags on files this change touches\n";
const sectionOf = (prompt) => prompt.split(SECTION)[1]?.split("\n## ")[0] ?? null;
const stateOf = (run) => read(run.state_file);
const laneIn = (state, task) => state.lanes.findLast((lane) => lane.task_id === task);
const reviewIn = (state, task) => laneIn(state, task).history.findLast((row) => row.attest);
const answersOf = (run, task) => reviewIn(stateOf(run), task).earlier_flags?.map(({ name, answer, words }) => ({ name, answer, words })) ?? null;
const heldByFlag = async (run) => Object.values(await clausesOf(run)).some(({ status, reason }) => status === "blocked" && reason.includes(`(${FLAG})`));
const complete = (run) => D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" });

function originalDiff(run, task, file) {
  const state = stateOf(run);
  const lane = laneIn(state, task);
  const { base_sha: base, bases } = state.waves.find((wave) => wave.n === lane.wave);
  return git(lane.worktree, "diff", `${base ?? bases[lane.repo]}..${lane.last_head_sha}`, "--", file);
}

const changeInLane = (run, task, files) => writeInLane(run, task, { [ownFile(task.slice(2))]: "ok\n", ...files });
async function startTask(run, task, files) {
  await route(run, task);
  return changeInLane(run, task, files);
}

async function flaggedBuild(steps) {
  const run = await createBuild(steps);
  await acceptWithProblem(run, "T-1", await startTask(run, "T-1", { [A]: WEAK }));
  await mergeWave(run);
  return run;
}

const repairedBuild = once(async () => {
  const run = await flaggedBuild([{ files: [A], cmd: `node ${A}` }, { dependsOn: 1 }, { dependsOn: 2, files: [A] }]);
  const untouched = await startTask(run, "T-2", { [` ${A}`]: GOOD });
  const { base_sha: base } = stateOf(run).waves.at(-1);
  const { worktree, last_head_sha: head } = laneIn(stateOf(run), "T-2");
  const { stdout: changed } = spawnSync("git", ["diff", "--name-only", "-z", `${base}..${head}`], { cwd: worktree, encoding: "utf8" });
  const plain = await assignReview(run, untouched);
  const { earlier_flags: names } = laneIn(stateOf(run), "T-2").attest;
  await answerReview(run, untouched, plain, `EARLIER ${FLAG}: OK — restored`, fixed("T-2"));
  await mergeWave(run);
  const unasked = { changed, prompt: plain.prompt, names, answers: answersOf(run, "T-2"), blocked: await blockedClauses(run) };

  const lane = await startTask(run, "T-3", { [A]: GOOD });
  const asked = await assignReview(run, lane);
  const askedState = fs.readFileSync(run.state_file);
  const { lane_status: status } = await answerReview(run, lane, asked, `EARLIER ${FLAG}: OK — restored`, fixed("T-3"));
  const beforeMerge = { status, answers: answersOf(run, "T-3"), blocked: await blockedClauses(run) };
  await mergeWave(run);
  const landedState = fs.readFileSync(run.state_file);
  const afterMerge = await blockedClauses(run);
  return { run, unasked, lane, asked, askedState, beforeMerge, afterMerge, landedState };
});

async function atState(run, saved, change, check) {
  const last = fs.readFileSync(run.state_file);
  fs.writeFileSync(run.state_file, saved);
  try {
    await withState(run, change, check);
  } finally {
    fs.writeFileSync(run.state_file, last);
  }
}

test("P-3.1 the review of a task that changes the flagged file is asked about the flag and shown the original change", async () => {
  const { run, asked, askedState } = await repairedBuild();
  const section = sectionOf(asked.prompt);
  assert.ok(section, asked.prompt);
  const diff = originalDiff(run, "T-1", A);
  assert.ok(diff.split("\n").includes(`-${DROPPED}`), diff);
  assert.ok(section.includes(`:\n\`\`\`\n${diff}\n\`\`\`\n`), section);
  assert.doesNotMatch(section, /its first/);
  assert.match(section, /^- T-1\/L-1\/J-1: likely_weakened in `test\/a\.test\.mjs` \(.*assert.*\)$/m);
  assert.ok(section.includes(`The earlier reviewer's answer: PROBLEM — ${WORDS}\n`), section);
  assert.ok(section.includes("`EARLIER <full name>: OK — <why>` or `EARLIER <full name>: PROBLEM — <what is still weaker>`"), section);
  assert.match(section, /do not change the verdict on this task/);

  const command = /the whole of it: `(git .+)`\)/.exec(section)[1];
  const { status, stdout } = spawnSync("/bin/sh", ["-c", command], { cwd: laneIn(stateOf(run), "T-3").worktree, encoding: "utf8" });
  assert.deepEqual({ status, stdout }, { status: 0, stdout: `${diff}\n` });

  assert.deepEqual(laneIn(JSON.parse(askedState), "T-3").attest.earlier_flags, [
    { name: FLAG, task: "T-1", lane: "L-1", iteration: 1, id: "J-1", kind: "likely_weakened", file: A },
  ]);
});

test("P-3.1 a task that changes only a file named like the flagged file after a space is not asked, and its answer clears nothing", async () => {
  const { unasked: { prompt, ...rest } } = await repairedBuild();
  assert.doesNotMatch(prompt, /## Earlier test flags|EARLIER/);
  assert.deepEqual(rest, { changed: ` ${A}\0${ownFile(2)}\0`, names: undefined, answers: null, blocked: ["AC-1.E1", "AC-3.E1"] });
});

test("P-3.1 without an open flag the prompt keeps its bytes, and only a flag that can be judged is asked", async () => {
  const { run, lane, asked, askedState } = await repairedBuild();
  const promptWhen = async (change) => {
    let prompt;
    await atState(run, askedState, change, async () => {
      ({ prompt } = await assignReview(run, lane));
      const { earlier_flags: names } = laneIn(stateOf(run), "T-3").attest;
      assert.deepEqual(names?.map(({ name }) => name) ?? null, sectionOf(prompt) === null ? null : [FLAG]);
    });
    return prompt;
  };
  assert.equal(await promptWhen(() => {}), asked.prompt, "a repeated assignment asks the same");

  const closing = "Write the 1 EARLIER line(s) asked for above before the lines asked for next.\n";
  const without = asked.prompt.replace(`${SECTION}${sectionOf(asked.prompt)}\n`, "").replace(closing, "");
  assert.doesNotMatch(without, /EARLIER/);
  const raisedIn = (state) => laneIn(state, "T-1").facts.integrity_flags.likely_weakened[0];
  const answerOk = (state) => { reviewIn(state, "T-1").flags[0].answer = "OK"; };
  const NOT_ASKED = {
    "no flag was raised": (state) => { delete laneIn(state, "T-1").facts.integrity_flags; },
    "the operator settled it": (state) => {
      state.accepted_test_flags = [{ task: "T-1", lane: "L-1", iteration: 1, id: "J-1", kind: "likely_weakened", file: A }];
    },
    "its own reviewer answered OK": answerOk,
    "its own reviewer answered OK on the same head": (state) => { answerOk(state); delete reviewIn(state, "T-1").reviewed_iter; },
    "its task is not finished": (state) => { state.tasks[0].status = "returned"; },
    "git cannot show its change": (state) => { state.waves[0].base_sha = "0".repeat(40); },
    "its change is empty": (state) => { state.waves[0].base_sha = laneIn(state, "T-1").last_head_sha; },
    "git does not know its head": (state) => { laneIn(state, "T-1").last_head_sha = "0".repeat(40); },
    "it is about another file": (state) => { raisedIn(state).file = B; },
  };
  for (const [when, change] of Object.entries(NOT_ASKED)) assert.equal(await promptWhen(change), without, when);

  const unreadable = await promptWhen((state) => {
    Object.assign(laneIn(state, "T-3"), { branch: "gone", last_head_sha: "1".repeat(40) });
  });
  assert.equal(sectionOf(unreadable), null, "git cannot say what the lane changes");

  const okForAnother = (key, value) => (state) => { answerOk(state); reviewIn(state, "T-1").flags[0][key] = value; };
  const ASKED = {
    "its task was skipped": (state) => { state.tasks[0].status = "skipped"; },
    "its path is written in another way": (state) => { raisedIn(state).file = `./${A}`; },
    "the OK was for another id": okForAnother("id", "J-2"),
    "the OK was for another file": okForAnother("file", B),
    "the OK was for another kind": okForAnother("kind", "test_disabled"),
    "the OK was for another iteration": (state) => { answerOk(state); reviewIn(state, "T-1").reviewed_iter = 2; },
    "the OK was for another head": (state) => { answerOk(state); Object.assign(reviewIn(state, "T-1"), { reviewed_iter: null, snapshot: "0".repeat(40) }); },
  };
  for (const [when, change] of Object.entries(ASKED)) assert.notEqual(sectionOf(await promptWhen(change)), null, when);
  const unanswered = sectionOf(await promptWhen((state) => {
    const flagged = laneIn(state, "T-1");
    flagged.history = flagged.history.filter((row) => !row.attest);
  }));
  assert.match(unanswered, /The earlier reviewer's answer: none\n/);
});

test("P-3.2 only an OK for exactly this flag, on the last iteration of the lane, clears it", async () => {
  const { run, landedState } = await repairedBuild();
  const heldWhen = async (change) => {
    let held;
    await atState(run, landedState, change, async () => { held = await heldByFlag(run); });
    return held;
  };
  assert.equal(await heldWhen(() => {}), false);
  assert.equal(await heldWhen((state) => { reviewIn(state, "T-3").reviewed_iter = null; }), false, "the same head");
  const OTHER = { task: "T-2", lane: "L-2", iteration: 2, id: "J-10", kind: "test_disabled", file: B };
  const HELD = {
    ...Object.fromEntries(Object.entries(OTHER).map(([key, value]) => [
      `the answer is for another ${key}`, (state) => { reviewIn(state, "T-3").earlier_flags[0][key] = value; },
    ])),
    "the lane has a later iteration": (state) => { laneIn(state, "T-3").facts.iter = 2; },
    "the review was of another head": (state) => { Object.assign(reviewIn(state, "T-3"), { reviewed_iter: null, snapshot: "0".repeat(40) }); },
  };
  for (const [when, change] of Object.entries(HELD)) assert.equal(await heldWhen(change), true, when);
});

test("P-3.2 an OK to the earlier flag releases its clauses only once the lane has landed, and the build completes", async () => {
  const { run, beforeMerge, afterMerge } = await repairedBuild();
  assert.deepEqual(beforeMerge, {
    status: "done", answers: [{ name: FLAG, answer: "OK", words: "restored" }], blocked: ["AC-1.E1", "AC-3.E1"],
  });
  assert.deepEqual(afterMerge, []);
  let closed;
  await assert.doesNotReject(async () => { closed = await complete(run); });
  assert.equal(closed.outcome, "complete");
});

const OK = `EARLIER ${FLAG}: OK — restored`;
const PROBLEM = `EARLIER ${FLAG}: PROBLEM — one case is still missing`;
const RESTORED = { answer: "OK", words: "restored" };
const STILL_WEAK = { answer: "PROBLEM", words: "one case is still missing" };
const MISSING = { answer: null, words: null };
const inSpan = (line) => ["The form asked for is `", line, "` and nothing else.", ""];

const TWELVE_LINES = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} says what was checked.`);
const KEPT_REPAIR_TASK = "T-9";
const VERDICT = fixed(KEPT_REPAIR_TASK);
const READINGS = [
  { lines: [OK, VERDICT], said: RESTORED },
  { lines: [`EARLIER ${FLAG}: OK - restored`, VERDICT], said: RESTORED },
  { lines: [OK, `EARLIER ${FLAG}: OK — and stricter`, VERDICT], said: RESTORED },
  { lines: [OK, `EARLIER ${FLAG}: not sure`, VERDICT], said: MISSING },
  { lines: [`EARLIER ${FLAG}: not sure`, VERDICT], said: MISSING },
  { lines: [`EARLIER ${FLAG}: OK`, VERDICT], said: MISSING },
  { lines: [`I think EARLIER ${FLAG}: OK — restored`, VERDICT], said: MISSING },
  { lines: [`EARLIER ${FLAG}0: OK — restored`, VERDICT], said: MISSING },
  { lines: ["EARLIER T-1/L-2/J-1: OK — restored", "EARLIER J-1: OK — restored", VERDICT], said: MISSING },
  { lines: [`> ${OK}`, VERDICT], said: MISSING },
  { lines: ["```", OK, "```", VERDICT], said: MISSING },
  { lines: ["REPRO R-1: it is still weak", OK, VERDICT], said: MISSING },
  { lines: [OK, `- **EARLIER \`${FLAG}\`: PROBLEM — one case is still missing**`, VERDICT], said: STILL_WEAK },
  { lines: [PROBLEM, OK, VERDICT], said: STILL_WEAK },
  { lines: [`EARLIER ${FLAG}: PROBLEM`, VERDICT], said: { answer: "PROBLEM", words: null } },

  { lines: [VERDICT, OK], said: MISSING },
  { lines: [OK, VERDICT, OK], said: RESTORED },
  { lines: [`ATTEST ${KEPT_REPAIR_TASK}: PARTIAL — a first impression`, OK, VERDICT], said: RESTORED },
  { lines: [VERDICT, OK, VERDICT], said: RESTORED },
  { lines: [VERDICT, OK, fixed("T-1")], said: MISSING },
  { lines: [VERDICT, OK, "REPRO R-1: a test quotes the verdict", "FILE: test/r.test.mjs", `CMD: node ${A}`, "```js", VERDICT, "```"], said: MISSING },
  { lines: [VERDICT, PROBLEM], said: STILL_WEAK },
  { lines: [OK, VERDICT, PROBLEM], said: STILL_WEAK },

  { lines: [...inSpan(OK), VERDICT], said: MISSING },
  { lines: ["The form is ``", "one ` tick", OK, "``.", "", VERDICT], said: MISSING },
  { lines: [...inSpan(PROBLEM), VERDICT], said: STILL_WEAK },
  { lines: [...inSpan(OK), OK, VERDICT], said: RESTORED },
  { lines: ["The test runs `node` again.", OK, "It has `both` cases.", VERDICT], said: RESTORED },
  { lines: ["An escaped \\` tick", OK, "and another ` tick", VERDICT], said: RESTORED },
  { lines: [`EARLIER ${FLAG}: OK — \`assert.equal(2, 2)\` is back`, VERDICT], said: { answer: "OK", words: "`assert.equal(2, 2)` is back" } },
  { lines: [`EARLIER ${FLAG}: OK — back is \`assert`, ".equal`", VERDICT], said: { answer: "OK", words: "back is `assert" } },

  { lines: [OK, "", VERDICT], said: RESTORED },
  { lines: ["The test holds again <code>", OK, "</code> in both cases.", "", VERDICT], said: RESTORED },
  { lines: ['The test holds <i title="`">', OK, '</i> in <i title="`">both</i> cases.', "", VERDICT], said: RESTORED },
  { lines: [`EARLIER ${FLAG}: OK — see [the test](a.mjs)`, "", VERDICT], said: { answer: "OK", words: "see [the test](a.mjs)" } },
  { lines: [...TWELVE_LINES, OK, "", VERDICT], said: RESTORED },
  { lines: [...TWELVE_LINES, "", "My answer:", OK, "", VERDICT], said: RESTORED },
  { lines: ["See [the test](a.mjs)", OK, "", VERDICT], said: RESTORED },
  { lines: ["| a |", "|---|", OK, "", VERDICT], said: RESTORED },
  { lines: ["![Example", `EARLIER ${FLAG}: OK — an example`, "end](shot.png)", "", OK, "", VERDICT], said: RESTORED },
  { lines: ["![Example", PROBLEM, "end](shot.png)", "", VERDICT], said: STILL_WEAK },
  { lines: ["[Example", PROBLEM, "end](shot.png)", "", VERDICT], said: STILL_WEAK },
  { lines: ["**My answer:", OK, "as asked**", "", VERDICT], said: RESTORED },
  { lines: ["*My answer:", OK, "as asked*", "", VERDICT], said: RESTORED },
];

const KEEPS_OPEN = [
  { task: "T-2", review: "no answer", said: MISSING },
  { task: "T-3", review: "an OK only inside a code block, inside a code span over several lines and after the verdict", said: MISSING },
  { task: "T-4", review: "an OK followed by a PROBLEM", said: STILL_WEAK },
  { task: "T-6", review: "a PROBLEM", said: STILL_WEAK },
];

const conflictTaskOf = (run, task) => {
  const state = stateOf(run);
  return state.tasks.find(({ conflict_branch: branch }) => branch === laneIn(state, task).branch)?.id;
};
const landedOnlyThroughItsConflictLane = (run, task) => {
  const state = stateOf(run);
  const { id, superseded_by: by } = laneIn(state, task);
  return by === "conflict lane" && state.waves.at(-1).merge.already.includes(id);
};

const keptOpenBuild = once(async () => {
  const run = await flaggedBuild([
    { files: [A], cmd: `node ${A}` },
    { dependsOn: 1, files: [A] },
    { dependsOn: 1 },
    { dependsOn: 2, files: [A] },
    { dependsOn: 2 },
    { dependsOn: 4, files: [A] },
    { dependsOn: 4 },
  ]);
  const later = {};
  const review = async (task, lane, attest, ...lines) => {
    const { lane_status: status } = await answerReview(run, lane, attest, ...lines);
    const { attest: verdict } = reviewIn(stateOf(run), task);
    later[task] = { asked: sectionOf(attest.prompt) !== null, status, verdict, said: answersOf(run, task) };
  };
  const land = async (...tasks) => {
    await mergeWave(run);
    const held = await heldByFlag(run);
    for (const task of tasks) later[task].held = held;
  };

  await route(run, "T-2", "T-3");
  const weaker = await changeInLane(run, "T-2", { [A]: testFile("test") });
  const beside = await changeInLane(run, "T-3", { [A]: `// T-3\n${WEAK}` });
  const first = await assignReview(run, weaker);
  const { flags } = laneIn(stateOf(run), "T-2").attest;
  const { unanswered_flags: unanswered } = await answerReview(run, weaker, first, OK, fixed("T-2"));
  const second = await assignReview(run, weaker);
  await review("T-2", weaker, second, "FLAG J-1: OK — the step asks for it", fixed("T-2"));
  await review("T-3", beside, await assignReview(run, beside), "```", OK, "```", ...inSpan(OK), fixed("T-3"), OK);
  await land("T-2", "T-3");
  const ownFlag = { flags, unanswered, first, second, clauses: await clausesOf(run) };

  const landConflicting = async (beside, answer, repair, assertion) => {
    await route(run, beside, repair);
    const lanes = [
      [beside, await changeInLane(run, beside, { [A]: testFile("test", KEPT, assertion) }), answer],
      [repair, await changeInLane(run, repair, { [A]: GOOD }), [OK]],
    ];
    for (const [task, lane, lines] of lanes) await review(task, lane, await assignReview(run, lane), ...lines, fixed(task));
    await land(beside, repair);
  };
  const resolveConflict = async (repair, side) => {
    const task = conflictTaskOf(run, repair);
    await route(run, task);
    const { lane: { lane_id: lane }, rec } = await D.iterate(run, task, `git checkout --${side} -- ${A}`);
    assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
    return { task, lane, attest: await assignReview(run, lane) };
  };

  await landConflicting("T-4", [OK, PROBLEM], "T-5", "  assert.equal(3, 3);");
  const dropped = await resolveConflict("T-5", "ours");
  await review(dropped.task, dropped.lane, dropped.attest, fixed(dropped.task));
  await land(dropped.task);
  dropped.onlyThroughConflictLane = landedOnlyThroughItsConflictLane(run, "T-5");

  await landConflicting("T-6", [PROBLEM], "T-7", "  assert.equal(4, 4);");
  const kept = await resolveConflict("T-7", "theirs");
  const readings = [];
  for (const { lines } of READINGS) {
    await withState(run, () => {}, async () => {
      const { lane_status: status } = await answerReview(run, kept.lane, kept.attest, ...lines);
      readings.push({ status, said: answersOf(run, kept.task) });
    });
  }
  await review(kept.task, kept.lane, kept.attest, OK, fixed(kept.task));
  kept.heldBefore = await heldByFlag(run);
  await land(kept.task);
  kept.onlyThroughConflictLane = landedOnlyThroughItsConflictLane(run, "T-7");
  return { run, later, ownFlag, dropped, kept, readings };
});

const doneAfter = (said, held) => ({ asked: true, status: "done", verdict: "FIXED", said: [{ name: FLAG, ...said }], held });

test("P-3.3 an OK to the later task's own flag on the same file leaves the earlier flag open", async () => {
  const { later, ownFlag: { flags, unanswered, first, second, clauses } } = await keptOpenBuild();
  assert.deepEqual(flags.map(({ id, kind, file }) => ({ id, kind, file })), [{ id: "J-1", kind: "likely_weakened", file: A }]);
  assert.doesNotMatch(first.prompt, /T-2\/L-2\/J-1/);
  assert.deepEqual(unanswered, ["J-1"]);
  assert.notEqual(sectionOf(first.prompt), null);
  assert.equal(sectionOf(second.prompt), sectionOf(first.prompt));
  assert.deepEqual(later["T-2"], doneAfter(MISSING, true));
  for (const id of ["AC-1.E1", "AC-2.E1"]) {
    assert.equal(clauses[id].status, "blocked");
    assert.equal(clauses[id].reason, `pending_review: J-1 ${A}: likely_weakened (${FLAG})`);
  }
});

for (const { task, review, said } of KEEPS_OPEN) {
  test(`P-3.4 the flag stays open after a review with ${review}, and the task is done`, async () => {
    const { later } = await keptOpenBuild();
    assert.deepEqual(later[task], doneAfter(said, true));
  });
}

test("P-3.4 after a PROBLEM a later task is asked again, and its OK clears the flag", async () => {
  const { run, later } = await keptOpenBuild();
  assert.equal(later["T-6"].asked, true);
  assert.deepEqual(later[KEPT_REPAIR_TASK], doneAfter(RESTORED, false));
  assert.deepEqual(await blockedClauses(run), []);
});

test("P-3.4 only a whole line in the asked form, before the verdict and in normal text, is an OK, and a PROBLEM in any form and place outweighs it", async () => {
  const { readings } = await keptOpenBuild();
  for (const [i, { lines, said }] of READINGS.entries()) {
    assert.deepEqual(readings[i], { status: "done", said: [{ name: FLAG, ...said }] }, lines.join("\n"));
  }
});

test("P-3.4 the newest wave with an answer decides, and every answer in it has to be OK", async () => {
  const { run } = await keptOpenBuild();
  const say = (state, task, answer) => { reviewIn(state, task).earlier_flags[0].answer = answer; };
  await withState(run, (state) => { say(state, "T-6", "OK"); say(state, KEPT_REPAIR_TASK, "PROBLEM"); }, async () => {
    assert.equal(await heldByFlag(run), true, "a newer PROBLEM opens the flag again");
  });
  await withState(run, (state) => { say(state, "T-6", "OK"); say(state, KEPT_REPAIR_TASK, null); }, async () => {
    assert.equal(await heldByFlag(run), false, "a missing answer is no answer");
  });
  const landTogether = (state) => {
    const landed = laneIn(state, "T-6").id;
    const [earlier, newest] = state.waves.slice(-2);
    for (const merge of [earlier.merge, ...(earlier.verification_attempts ?? []).map((attempt) => attempt.merge)]) {
      merge.merged = merge.merged.filter((id) => id !== landed);
    }
    newest.merge.merged.push(landed);
  };
  for (const [answer, held] of [["PROBLEM", true], ["OK", false]]) {
    await withState(run, (state) => { say(state, "T-6", answer); landTogether(state); }, async () => {
      assert.equal(await heldByFlag(run), held, `beside an OK of the same wave: ${answer}`);
    });
  }
});

test("P-3.2 the OK of a repair that a merge conflict dropped clears nothing", async () => {
  const { later, dropped } = await keptOpenBuild();
  assert.deepEqual(later["T-5"], doneAfter(RESTORED, true));
  assert.equal(dropped.onlyThroughConflictLane, true);
  assert.deepEqual(later[dropped.task], { asked: false, status: "done", verdict: "FIXED", said: null, held: true });
});

test("P-3.2 a conflict lane that keeps the repair is asked itself, and its OK clears the flag", async () => {
  const { run, later, kept } = await keptOpenBuild();
  assert.equal(kept.heldBefore, true, "before the merge");
  assert.equal(kept.onlyThroughConflictLane, true);
  assert.deepEqual([kept.task, later[kept.task]], [KEPT_REPAIR_TASK, doneAfter(RESTORED, false)]);
  for (const [task, answer] of [[kept.task, null], ["T-7", "PROBLEM"]]) {
    await withState(run, (state) => { reviewIn(state, task).earlier_flags[0].answer = answer; }, async () => {
      assert.equal(await heldByFlag(run), true, `${task} answers ${answer}`);
    });
  }
});

const SHOWN_LINES = 200;
const OTHER_LINES_OF_THE_DIFF = 10;
const weakAndLong = (diffLines, ...first) => {
  const added = Array.from({ length: diffLines - OTHER_LINES_OF_THE_DIFF }, (_, i) => first[i] ?? `// line ${i}`);
  return `${WEAK}${added.join("\n")}\n`;
};

const twoFlagsBuild = once(async () => {
  const run = await createBuild([
    { repo: "web", files: [A], cmd: `node ${A}` },
    { repo: "web", files: [B], cmd: `node ${B}` },
    { repo: "web", files: [A, B], dependsOn: 1 },
    { repo: "api", files: [A], dependsOn: 1 },
  ], { repos: ["api", "web"] });
  await route(run, "T-1", "T-2");
  const flagged = await changeInLane(run, "T-1", { [A]: weakAndLong(SHOWN_LINES) });
  const beside = await changeInLane(run, "T-2", { [A]: `// said twice\n${GOOD}`, [B]: weakAndLong(SHOWN_LINES + 1, "// ````") });
  await acceptWithProblem(run, "T-1", flagged);
  const { prompt } = await acceptWithProblem(run, "T-2", beside, OK);
  const sameWave = { prompt, answers: answersOf(run, "T-2") };
  await mergeWave(run);

  await route(run, "T-3", "T-4");
  const lane = await changeInLane(run, "T-3", { [A]: GOOD, [B]: GOOD });
  const other = await changeInLane(run, "T-4", { [A]: `${GOOD}// T-4\n` });
  const attest = await assignReview(run, lane);
  const otherRepo = await assignReview(run, other);
  await answerReview(run, lane, attest, OK, fixed("T-3"));
  await answerReview(run, other, otherRepo, fixed("T-4"));
  const answers = answersOf(run, "T-3");
  await mergeWave(run);
  return { run, sameWave, attest, otherRepo, answers };
});

test("P-3.1 a task of the same wave does not contain the flagged change and is not asked", async () => {
  const { sameWave } = await twoFlagsBuild();
  assert.doesNotMatch(sameWave.prompt, /EARLIER/);
  assert.equal(sameWave.answers, null);
});

test("P-3.1 in a workspace only a task of the flagged repo is asked", async () => {
  const { attest, otherRepo } = await twoFlagsBuild();
  assert.ok(sectionOf(attest.prompt)?.includes(`\n-${DROPPED}\n`), attest.prompt);
  assert.equal(sectionOf(otherRepo.prompt), null);
});

test("P-3.4 a task that changes two flagged files is asked about both J-1 by full name, and its one OK clears one", async () => {
  const { run, attest, answers } = await twoFlagsBuild();
  const section = sectionOf(attest.prompt);
  assert.ok(section, attest.prompt);
  const whole = originalDiff(run, "T-1", A);
  const long = originalDiff(run, "T-2", B).split("\n");
  assert.deepEqual([whole.split("\n").length, long.length], [SHOWN_LINES, SHOWN_LINES + 1]);
  assert.ok(section.includes(`:\n\`\`\`\n${whole}\n\`\`\`\n`), section);
  assert.ok(section.includes(`:\n\`\`\`\`\`\n${long.slice(0, SHOWN_LINES).join("\n")}\n\`\`\`\`\`\n`), section);
  assert.deepEqual(section.match(/The original change.*? \(the whole/g), [
    "The original change (the whole", "The original change, its first 200 of 201 lines (the whole",
  ]);
  assert.match(section, /For each of T-1\/L-1\/J-1, T-2\/L-2\/J-1, write one line/);
  assert.match(attest.prompt, /^Write the 2 EARLIER line\(s\)/m);

  assert.deepEqual(answers, [{ name: FLAG, ...RESTORED }, { name: "T-2/L-2/J-1", ...MISSING }]);
  const clauses = await clausesOf(run);
  assert.equal(clauses["AC-1.E1"].status, "satisfied");
  assert.equal(clauses["AC-2.E1"].status, "blocked");
  assert.equal(clauses["AC-2.E1"].reason, `pending_review: J-1 ${B}: likely_weakened (T-2/L-2/J-1)`);
  await assert.rejects(complete(run), /contract obligations outstanding: AC-2\.E1 \(blocked\), AC-3\.E1 \(blocked\)/);
});
