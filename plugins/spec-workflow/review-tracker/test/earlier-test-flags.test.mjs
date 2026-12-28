import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { setupTestEnv } from "./helpers/env.mjs";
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

const MAX_STEPS = 6;
const claimsOfStep = (n) => [`AC-${n}`, `P-${n}.1`, `T-${n}`];
installFakeDocker(env.root, {
  model: { services: Object.fromEntries(["web", "web-api", "web-web"].map((name) => [name, { build: { context: "." } }])) },
  exec: execRules(Array.from({ length: MAX_STEPS }, (_, i) => claimsOfStep(i + 1)).flat()),
});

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
  const place = repos
    ? { workspace: makeWorkspace(dir, "ws", repos, { stateDir: env.stateDir, files: REPO_FILES }).ws }
    : { repo: makeRepo(dir, "repo", { stateDir: env.stateDir, files: REPO_FILES }) };
  const plan = path.join(dir, "build.plan.md");
  write(plan, planText(steps, repos));
  write(path.join(dir, "build.md"), specText(steps));
  const runtime = runtimeFor(steps.flatMap((_, i) => claimsOfStep(i + 1).slice(0, 2)));
  if (repos) for (const check of Object.values(runtime.checks)) check.service = `web-${repos[0]}`;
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
async function acceptWithProblem(run, task, lane) {
  await answerReview(run, lane, await assignReview(run, lane), `FLAG J-1: PROBLEM — ${WORDS}`, `ATTEST ${task}: PARTIAL — restore the tests`);
  const { open_flags: open } = await D.call("resolve_task", { run_id: run.run_id, task_id: task, resolution: "accepted", reason: "ship it" });
  assert.deepEqual(open.map(({ name, answer }) => [name, answer]), [[`${task}/${lane}/J-1`, "PROBLEM"]]);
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
  const { base_sha: base } = state.waves.find((wave) => wave.n === lane.wave);
  return git(state.repo, "diff", `${base}..${lane.last_head_sha}`, "--", file);
}

async function startTask(run, task, files) {
  await route(run, task);
  return writeInLane(run, task, { [ownFile(task.slice(2))]: "ok\n", ...files });
}

async function flaggedBuild(steps, options) {
  const run = await createBuild(steps, options);
  await acceptWithProblem(run, "T-1", await startTask(run, "T-1", { [A]: WEAK }));
  await mergeWave(run);
  return run;
}

const repairedBuild = once(async () => {
  const run = await flaggedBuild([{ files: [A], cmd: `node ${A}` }, { dependsOn: 1 }, { dependsOn: 2, files: [A] }]);
  const untouched = await startTask(run, "T-2", {});
  const plain = await assignReview(run, untouched);
  await answerReview(run, untouched, plain, `EARLIER ${FLAG}: OK — restored`, fixed("T-2"));
  await mergeWave(run);
  const afterUnasked = { answers: answersOf(run, "T-2"), blocked: await blockedClauses(run) };

  const lane = await startTask(run, "T-3", { [A]: GOOD });
  const asked = await assignReview(run, lane);
  const askedState = fs.readFileSync(run.state_file);
  const { lane_status: status } = await answerReview(run, lane, asked, `EARLIER ${FLAG}: OK — restored`, fixed("T-3"));
  const beforeMerge = { status, answers: answersOf(run, "T-3"), blocked: await blockedClauses(run) };
  await mergeWave(run);
  const landedState = fs.readFileSync(run.state_file);
  const afterMerge = await blockedClauses(run);
  return { run, plain, afterUnasked, lane, asked, askedState, beforeMerge, afterMerge, landedState };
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

test("P-3.1 a review that was not asked has no section, and its answer clears nothing", async () => {
  const { plain, afterUnasked } = await repairedBuild();
  assert.doesNotMatch(plain.prompt, /## Earlier test flags|EARLIER/);
  assert.deepEqual(afterUnasked, { answers: null, blocked: ["AC-1.E1", "AC-3.E1"] });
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

test("P-3.1 a task of the same wave does not contain the flagged change and is not asked", async () => {
  const run = await createBuild([{ files: [A], cmd: `node ${A}` }, {}]);
  await route(run, "T-1", "T-2");
  const flagged = await writeInLane(run, "T-1", { [ownFile(1)]: "ok\n", [A]: WEAK });
  const beside = await writeInLane(run, "T-2", { [ownFile(2)]: "ok\n", [A]: `// said twice\n${GOOD}` });
  await acceptWithProblem(run, "T-1", flagged);
  const attest = await assignReview(run, beside);
  assert.doesNotMatch(attest.prompt, /EARLIER/);
  await answerReview(run, beside, attest, `EARLIER ${FLAG}: OK — restored`, fixed("T-2"));
  assert.equal(answersOf(run, "T-2"), null);
});

test("P-3.1 a task that changes only a file named like the flagged file after a space is not asked", async () => {
  const run = await flaggedBuild([{ files: [A], cmd: `node ${A}` }, { dependsOn: 1, cmd: `node ${A}` }]);
  await route(run, "T-2");
  const lane = await writeInLane(run, "T-2", { [` ${A}`]: GOOD });
  const state = stateOf(run);
  const { worktree, last_head_sha: head } = laneIn(state, "T-2");
  const { stdout: changed } = spawnSync("git", ["diff", "--name-only", "-z", `${state.waves.at(-1).base_sha}..${head}`], { cwd: worktree, encoding: "utf8" });
  assert.equal(changed, ` ${A}\0`);
  assert.equal(await heldByFlag(run), true);
  assert.doesNotMatch((await assignReview(run, lane)).prompt, /EARLIER/);
  assert.equal(laneIn(stateOf(run), "T-2").attest.earlier_flags, undefined);
});

test("P-3.1 in a workspace only a task of the flagged repo is asked", async () => {
  const run = await flaggedBuild([
    { repo: "web", files: [A] },
    { repo: "web", files: [A], dependsOn: 1 },
    { repo: "api", files: [A], dependsOn: 1 },
  ], { repos: ["api", "web"] });
  await route(run, "T-2", "T-3");
  const sections = {};
  for (const task of ["T-2", "T-3"]) {
    const lane = await writeInLane(run, task, { [ownFile(task.slice(2))]: "ok\n", [A]: `${GOOD}// ${task}\n` });
    sections[task] = sectionOf((await assignReview(run, lane)).prompt);
  }
  assert.ok(sections["T-2"]?.includes(`\n-${DROPPED}\n`), sections["T-2"]);
  assert.equal(sections["T-3"], null);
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

test("P-3.3 an OK to the later task's own flag on the same file leaves the earlier flag open", async () => {
  const run = await flaggedBuild([{ files: [A], cmd: `node ${A}` }, { dependsOn: 1, files: [A] }]);
  const lane = await startTask(run, "T-2", { [A]: testFile("test") });
  const first = await assignReview(run, lane);
  const own = laneIn(stateOf(run), "T-2").attest.flags.map(({ id, kind, file }) => ({ id, kind, file }));
  assert.deepEqual(own, [{ id: "J-1", kind: "likely_weakened", file: A }]);
  assert.doesNotMatch(first.prompt, /T-2\/L-2\/J-1/);

  const repeated = await answerReview(run, lane, first, `EARLIER ${FLAG}: OK — restored`, fixed("T-2"));
  assert.deepEqual(repeated.unanswered_flags, ["J-1"]);
  const second = await assignReview(run, lane);
  assert.notEqual(sectionOf(first.prompt), null);
  assert.equal(sectionOf(second.prompt), sectionOf(first.prompt));

  const { lane_status: status } = await answerReview(run, lane, second, "FLAG J-1: OK — the step asks for it", fixed("T-2"));
  assert.equal(status, "done");
  assert.deepEqual(answersOf(run, "T-2"), [{ name: FLAG, answer: null, words: null }]);
  await mergeWave(run);
  const clauses = await clausesOf(run);
  for (const id of ["AC-1.E1", "AC-2.E1"]) {
    assert.equal(clauses[id].status, "blocked");
    assert.equal(clauses[id].reason, `pending_review: J-1 ${A}: likely_weakened (${FLAG})`);
  }
  await assert.rejects(complete(run), /contract obligations outstanding: AC-1\.E1 \(blocked\), AC-2\.E1 \(blocked\)/);
});

const OK = `EARLIER ${FLAG}: OK — restored`;
const PROBLEM = `EARLIER ${FLAG}: PROBLEM — one case is still missing`;
const RESTORED = { answer: "OK", words: "restored" };
const STILL_WEAK = { answer: "PROBLEM", words: "one case is still missing" };
const MISSING = { answer: null, words: null };
const KEEPS_OPEN = [
  { task: "T-2", review: "no answer", lines: [], said: MISSING },
  { task: "T-3", review: "an OK inside a code block", lines: ["```", OK, "```"], said: MISSING },
  { task: "T-4", review: "an OK followed by a PROBLEM", lines: [OK, PROBLEM], said: STILL_WEAK },
  { task: "T-5", review: "a PROBLEM", lines: [PROBLEM], said: STILL_WEAK },
];
const READINGS = [
  { lines: [OK], said: RESTORED },
  { lines: [`EARLIER ${FLAG}: OK - restored`], said: RESTORED },
  { lines: [OK, `EARLIER ${FLAG}: OK — and stricter`], said: RESTORED },
  { lines: [OK, `EARLIER ${FLAG}: not sure`], said: MISSING },
  { lines: [`EARLIER ${FLAG}: not sure`], said: MISSING },
  { lines: [`EARLIER ${FLAG}: OK`], said: MISSING },
  { lines: [`I think EARLIER ${FLAG}: OK — restored`], said: MISSING },
  { lines: [`EARLIER ${FLAG}0: OK — restored`], said: MISSING },
  { lines: ["EARLIER T-1/L-2/J-1: OK — restored", "EARLIER J-1: OK — restored"], said: MISSING },
  { lines: [`> ${OK}`], said: MISSING },
  { lines: ["REPRO R-1: it is still weak", OK], said: MISSING },
  { lines: [OK, `- **EARLIER \`${FLAG}\`: PROBLEM — one case is still missing**`], said: STILL_WEAK },
  { lines: [PROBLEM, OK], said: STILL_WEAK },
  { lines: [`EARLIER ${FLAG}: PROBLEM`], said: { answer: "PROBLEM", words: null } },
];

const keptOpenBuild = once(async () => {
  const run = await flaggedBuild([{ files: [A], cmd: `node ${A}` }, ...[1, 2, 3, 4, 5].map((dependsOn) => ({ dependsOn, files: [A] }))]);
  const later = {};
  const reviewAndMerge = async (task, lines, probe = () => {}) => {
    const lane = await startTask(run, task, { [A]: `${GOOD}// ${task}\n` });
    const attest = await assignReview(run, lane);
    await probe(lane, attest);
    const { lane_status: status } = await answerReview(run, lane, attest, ...lines, fixed(task));
    const { attest: verdict } = reviewIn(stateOf(run), task);
    await mergeWave(run);
    later[task] = { asked: sectionOf(attest.prompt) !== null, status, verdict, said: answersOf(run, task), held: await heldByFlag(run) };
  };
  const readings = [];
  for (const { task, lines } of KEEPS_OPEN) await reviewAndMerge(task, lines);
  await reviewAndMerge("T-6", [OK], async (lane, attest) => {
    for (const { lines } of READINGS) {
      await withState(run, () => {}, async () => {
        const { lane_status: status } = await answerReview(run, lane, attest, ...lines, fixed("T-6"));
        readings.push({ status, said: answersOf(run, "T-6") });
      });
    }
  });
  return { run, later, readings };
});

for (const { task, review, said } of KEEPS_OPEN) {
  test(`P-3.4 the flag stays open after a review with ${review}, and the task is done`, async () => {
    const { later } = await keptOpenBuild();
    assert.deepEqual(later[task], { asked: true, status: "done", verdict: "FIXED", said: [{ name: FLAG, ...said }], held: true });
  });
}

test("P-3.4 after a PROBLEM a later task is asked again, and its OK clears the flag", async () => {
  const { run, later } = await keptOpenBuild();
  assert.deepEqual(later["T-6"], { asked: true, status: "done", verdict: "FIXED", said: [{ name: FLAG, ...RESTORED }], held: false });
  assert.deepEqual(await blockedClauses(run), []);
});

test("P-3.4 only a whole line in the asked form is an OK, and a PROBLEM in any form outweighs it", async () => {
  const { readings } = await keptOpenBuild();
  for (const [i, { lines, said }] of READINGS.entries()) {
    assert.deepEqual(readings[i], { status: "done", said: [{ name: FLAG, ...said }] }, lines.join("\n"));
  }
});

test("P-3.4 the newest wave with an answer decides, and every answer in it has to be OK", async () => {
  const { run } = await keptOpenBuild();
  const say = (state, task, answer) => { reviewIn(state, task).earlier_flags[0].answer = answer; };
  await withState(run, (state) => { say(state, "T-5", "OK"); say(state, "T-6", "PROBLEM"); }, async () => {
    assert.equal(await heldByFlag(run), true, "a newer PROBLEM opens the flag again");
  });
  await withState(run, (state) => { say(state, "T-5", "OK"); say(state, "T-6", null); }, async () => {
    assert.equal(await heldByFlag(run), false, "a missing answer is no answer");
  });
  const landTogether = (state) => {
    const landed = laneIn(state, "T-5").id;
    const [earlier, newest] = state.waves.slice(-2);
    for (const merge of [earlier.merge, ...(earlier.verification_attempts ?? []).map((attempt) => attempt.merge)]) {
      merge.merged = merge.merged.filter((id) => id !== landed);
    }
    newest.merge.merged.push(landed);
  };
  for (const [answer, held] of [["PROBLEM", true], ["OK", false]]) {
    await withState(run, (state) => { say(state, "T-5", answer); landTogether(state); }, async () => {
      assert.equal(await heldByFlag(run), held, `beside an OK of the same wave: ${answer}`);
    });
  }
});

const SHOWN_LINES = 200;
const OTHER_LINES_OF_THE_DIFF = 10;
const weakAndLong = (diffLines, ...first) => {
  const added = Array.from({ length: diffLines - OTHER_LINES_OF_THE_DIFF }, (_, i) => first[i] ?? `// line ${i}`);
  return `${WEAK}${added.join("\n")}\n`;
};

test("P-3.4 a task that changes two flagged files is asked about both J-1 by full name, and its one OK clears one", async () => {
  const run = await createBuild([{ files: [A], cmd: `node ${A}` }, { files: [B], cmd: `node ${B}` }, { dependsOn: 1, files: [A, B] }]);
  await route(run, "T-1", "T-2");
  for (const [task, file, text] of [["T-1", A, weakAndLong(SHOWN_LINES)], ["T-2", B, weakAndLong(SHOWN_LINES + 1, "// ````")]]) {
    await acceptWithProblem(run, task, await writeInLane(run, task, { [ownFile(task.slice(2))]: "ok\n", [file]: text }));
  }
  await mergeWave(run);

  const lane = await startTask(run, "T-3", { [A]: GOOD, [B]: GOOD });
  const attest = await assignReview(run, lane);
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

  await answerReview(run, lane, attest, OK, fixed("T-3"));
  assert.deepEqual(answersOf(run, "T-3"), [{ name: FLAG, ...RESTORED }, { name: "T-2/L-2/J-1", ...MISSING }]);
  await mergeWave(run);
  const clauses = await clausesOf(run);
  assert.equal(clauses["AC-1.E1"].status, "satisfied");
  assert.equal(clauses["AC-2.E1"].status, "blocked");
  assert.equal(clauses["AC-2.E1"].reason, `pending_review: J-1 ${B}: likely_weakened (T-2/L-2/J-1)`);
  await assert.rejects(complete(run), /contract obligations outstanding: AC-2\.E1 \(blocked\), AC-3\.E1 \(blocked\)/);
});

async function conflictingRepair(resolution) {
  const run = await flaggedBuild([{ files: [A], cmd: `node ${A}` }, { dependsOn: 1, files: [A] }, { dependsOn: 1 }]);
  await route(run, "T-2", "T-3");
  const beside = await writeInLane(run, "T-2", { [ownFile(2)]: "ok\n", [A]: testFile("test", KEPT, "  assert.equal(3, 3);") });
  const repair = await writeInLane(run, "T-3", { [ownFile(3)]: "ok\n", [A]: GOOD });
  await answerReview(run, beside, await assignReview(run, beside), PROBLEM, fixed("T-2"));
  await answerReview(run, repair, await assignReview(run, repair), OK, fixed("T-3"));
  await mergeWave(run);
  const { id, conflict_branch: branch } = stateOf(run).tasks.at(-1);
  assert.deepEqual([id, branch], ["T-4", laneIn(stateOf(run), "T-3").branch]);

  await route(run, "T-4");
  const { lane, rec } = await D.iterate(run, "T-4", `git checkout --${resolution} -- ${A}`);
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  return { run, lane: lane.lane_id, attest: await assignReview(run, lane.lane_id) };
}

const landedOnlyThroughItsConflictLane = (run) => {
  const state = stateOf(run);
  const { id, superseded_by: by } = laneIn(state, "T-3");
  return by === "conflict lane" && state.waves.at(-1).merge.already.includes(id);
};

test("P-3.2 the OK of a repair that a merge conflict dropped clears nothing", async () => {
  const { run, lane, attest } = await conflictingRepair("ours");
  assert.equal(sectionOf(attest.prompt), null, "the resolution leaves the flagged file as it is");
  await answerReview(run, lane, attest, fixed("T-4"));
  await mergeWave(run);
  assert.equal(landedOnlyThroughItsConflictLane(run), true);
  assert.deepEqual(answersOf(run, "T-3"), [{ name: FLAG, ...RESTORED }]);
  assert.equal(await heldByFlag(run), true);
  await assert.rejects(complete(run), /contract obligations outstanding: AC-1\.E1 \(blocked\)/);
});

test("P-3.2 a conflict lane that keeps the repair is asked itself, and its OK clears the flag", async () => {
  const { run, lane, attest } = await conflictingRepair("theirs");
  assert.ok(sectionOf(attest.prompt)?.includes(`- ${FLAG}: `), attest.prompt);
  await answerReview(run, lane, attest, OK, fixed("T-4"));
  assert.equal(await heldByFlag(run), true, "before the merge");
  await mergeWave(run);
  assert.equal(landedOnlyThroughItsConflictLane(run), true);
  assert.equal(await heldByFlag(run), false);
  for (const [task, answer] of [["T-4", null], ["T-3", "PROBLEM"]]) {
    await withState(run, (state) => { reviewIn(state, task).earlier_flags[0].answer = answer; }, async () => {
      assert.equal(await heldByFlag(run), true, `${task} answers ${answer}`);
    });
  }
});

async function assertHeldAfter(output, readings) {
  const run = await flaggedBuild([{ files: [A], cmd: `node ${A}` }, { dependsOn: 1, files: [A] }]);
  const lane = await startTask(run, "T-2", { [A]: GOOD });
  const attest = await assignReview(run, lane);
  for (const { lines, said } of readings) {
    await withState(run, () => {}, async () => {
      const { lane_status: status } = await answerReview(run, lane, attest, ...lines);
      assert.deepEqual({ status, said: answersOf(run, "T-2") }, { status: "done", said: [{ name: FLAG, ...said }] }, lines.join("\n"));
    });
  }
  await answerReview(run, lane, attest, ...output);
  assert.deepEqual(answersOf(run, "T-2"), [{ name: FLAG, ...MISSING }]);
  await mergeWave(run);
  assert.equal(await heldByFlag(run), true);
}

test("P-3.4 an OK after the ATTEST line that decides the verdict is no answer, and a PROBLEM after it is one", async () => {
  const verdict = fixed("T-2");
  await assertHeldAfter([verdict, OK], [
    { lines: [OK, verdict], said: RESTORED },
    { lines: [OK, verdict, OK], said: RESTORED },
    { lines: ["ATTEST T-2: PARTIAL — a first impression", OK, verdict], said: RESTORED },
    { lines: [verdict, OK, verdict], said: RESTORED },
    { lines: [verdict, OK, fixed("T-1")], said: MISSING },
    { lines: [verdict, OK, "REPRO R-1: a test quotes the verdict", "FILE: test/r.test.mjs", `CMD: node ${A}`, "```js", verdict, "```"], said: MISSING },
    { lines: [verdict, PROBLEM], said: STILL_WEAK },
    { lines: [OK, verdict, PROBLEM], said: STILL_WEAK },
  ]);
});

test("P-3.4 an OK inside a code span over several lines is no answer, and a PROBLEM there is one", async () => {
  const verdict = fixed("T-2");
  const inSpan = (line) => ["The form asked for is `", line, "` and nothing else.", ""];
  await assertHeldAfter([...inSpan(OK), verdict], [
    { lines: ["The form is ``", "one ` tick", OK, "``.", "", verdict], said: MISSING },
    { lines: [...inSpan(PROBLEM), verdict], said: STILL_WEAK },
    { lines: [...inSpan(OK), OK, verdict], said: RESTORED },
    { lines: ["The test runs `node` again.", OK, "It has `both` cases.", verdict], said: RESTORED },
    { lines: ["An escaped \\` tick", OK, "and another ` tick", verdict], said: RESTORED },
    { lines: [`EARLIER ${FLAG}: OK — \`assert.equal(2, 2)\` is back`, verdict], said: { answer: "OK", words: "`assert.equal(2, 2)` is back" } },
    { lines: [`EARLIER ${FLAG}: OK — back is \`assert`, ".equal`", verdict], said: { answer: "OK", words: "back is `assert" } },
  ]);
});
