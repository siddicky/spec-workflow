import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  createNewRulesBuild,
  drivers,
  execRules,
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
env = setupTestEnv("rt-accepted-flags-");

const { tools } = await import("../server/review-tracker.mjs");
const { IMPL_TOOLS } = await import("../server/orchestration.mjs");
const { DENIED_TOOLS } = await import("../bin/decider.mjs");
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
const GOOD = testFile("test", "  assert.equal(1, 1);", "  assert.equal(2, 2);");
const WEAK = testFile("test", "  assert.equal(1, 1);");
const DISABLED = `${testFile("test.skip", "  assert.equal(1, 1);", "  assert.equal(2, 2);")}test("runs", () => {});\n`;
const REPO_FILES = { [A]: GOOD, [B]: GOOD };
const ownFile = (n) => `src/f${n}.txt`;

const MAX_STEPS = 4;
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
async function createBuild(steps, { repos, iterations = 1 } = {}) {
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
  const run = await createNewRulesBuild(tools, dir, { ...place, plan, runtime, params: { lane_iter_cap: iterations } });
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

async function review(run, lane, ...lines) {
  const attest = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane });
  write(attest.output_file, `${lines.join("\n")}\n`);
  return D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane });
}

const acceptTask = (run, task) =>
  D.call("resolve_task", { run_id: run.run_id, task_id: task, resolution: "accepted", reason: "ship it" });

async function acceptAfterProblem(run, task, lane, flags) {
  await review(run, lane, ...flags.map(([id, words]) => `FLAG ${id}: PROBLEM — ${words}`), `ATTEST ${task}: PARTIAL — restore the tests`);
  return acceptTask(run, task);
}

async function mergeWave(run) {
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged.failing));
  D.gateOpen(run);
}

async function deliver(run, task) {
  await route(run, task);
  const lane = await writeInLane(run, task, { [ownFile(task.slice(2))]: "ok\n" });
  await D.attest(run, lane, task, "FIXED");
}

const RULING = "the operator said: ship it";
const settle = async (run, flags, reason = RULING) => D.call("accept_test_flags", { run_id: run.run_id, flags, reason });
async function settledFor(reason, run, ...flags) {
  let answer;
  await assert.doesNotReject(async () => { answer = await settle(run, flags, reason); });
  return answer;
}
const settled = (run, ...flags) => settledFor(RULING, run, ...flags);

async function refusedUnwritten(run, call, message) {
  const before = fs.readFileSync(run.state_file);
  await assert.rejects(call, message);
  assert.ok(before.equals(fs.readFileSync(run.state_file)), "the state file changed");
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

const WORDS = "an assertion | was dropped";
const closedBuild = once(async () => {
  const run = await createBuild([{ files: [A], cmd: `node ${A}` }, { dependsOn: 1, cmd: `test -f ${ownFile(2)} && node ${A}` }]);
  await route(run, "T-1");
  const lane = await writeInLane(run, "T-1", { [ownFile(1)]: "ok\n", [A]: WEAK });
  await acceptAfterProblem(run, "T-1", lane, [["J-1", WORDS]]);
  await mergeWave(run);
  const held = await clausesOf(run);
  const head = read(run.state_file).lanes[0].last_head_sha;
  const answer = await settled(run, "T-1/L-1/J-1", "T-1/L-1/J-1");
  const stored = read(run.state_file).accepted_test_flags;
  const blocked = await blockedClauses(run);
  await refusedUnwritten(run, () => settle(run, ["T-1/L-1/J-1"]), /not an open test flag of this run: T-1\/L-1\/J-1 \(open: none\)/);
  await deliver(run, "T-2");
  await mergeWave(run);
  let closed;
  await assert.doesNotReject(async () => { closed = await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" }); });
  return { held, head, answer, stored, blocked, closed, report: fs.readFileSync(closed.report, "utf8") };
});

test("P-2.1 a flag of a done task is accepted by its name and the build closes as complete", async () => {
  const { held, head, answer, stored, blocked, closed } = await closedBuild();
  for (const id of ["AC-1.E1", "AC-2.E1"]) {
    assert.equal(held[id].status, "blocked");
    assert.equal(held[id].reason, `pending_review: J-1 ${A}: likely_weakened (T-1/L-1/J-1)`);
  }
  assert.deepEqual(blocked, []);
  assert.equal(closed.outcome, "complete");

  const [{ at, why, ...entry }, ...others] = answer.accepted;
  assert.deepEqual(others, []);
  assert.ok(!Number.isNaN(Date.parse(at)));
  assert.match(why, /assert/);
  assert.deepEqual(entry, {
    name: "T-1/L-1/J-1", task: "T-1", lane: "L-1", iteration: 1, head, id: "J-1", kind: "likely_weakened", file: A,
    answer: "PROBLEM", words: WORDS, reason: RULING, clauses: ["AC-1.E1", "AC-2.E1"],
  });
  assert.deepEqual(stored, answer.accepted);
  assert.ok(answer.next.some((hint) => hint.includes("outstanding: AC-2.E1 (pending)")), JSON.stringify(answer.next));
});

test("P-2.4 the report lists the accepted flag with the reviewer's words, the operator's reason and the clauses", async () => {
  const { report } = await closedBuild();
  const section = report.split("## Test flags accepted by the operator (not checked)\n")[1]?.split("\n## ")[0];
  assert.ok(section, report);
  assert.deepEqual(section.split("\n").filter((line) => line.startsWith("| T-")), [
    `| T-1/L-1/J-1 | ${A} | likely_weakened | PROBLEM | an assertion \\| was dropped | ${RULING} | AC-1.E1, AC-2.E1 |`,
  ]);
});

const twoFlagBuild = once(async () => {
  const run = await createBuild([
    { files: [A, B], cmd: `node ${A}` },
    { dependsOn: 1, cmd: `test -f ${ownFile(2)} && node ${A}` },
    { dependsOn: 1, cmd: `test -f ${ownFile(3)} && node ${B}` },
  ]);
  await route(run, "T-1");
  const lane = await writeInLane(run, "T-1", { [ownFile(1)]: "ok\n", [A]: WEAK, [B]: DISABLED });
  await refusedUnwritten(run, () => settle(run, ["T-1/L-1/J-1"]), /done or skipped task can be accepted: T-1\/L-1\/J-1 \(T-1 is active\)/);
  const acceptance = await acceptAfterProblem(run, "T-1", lane, [["J-1", "an assertion was dropped"], ["J-2", "the test is skipped"]]);
  const { branch, last_head_sha: head } = read(run.state_file).lanes[0];
  return { run, acceptance, landing: `${lane} (${branch} at ${head.slice(0, 10)})` };
});

test("P-2.3 accepting a task returns its open flags with the reviewer's answer and words", async () => {
  const { acceptance, landing } = await twoFlagBuild();
  assert.deepEqual(acceptance.open_flags, [
    { name: "T-1/L-1/J-1", kind: "likely_weakened", file: A, answer: "PROBLEM", words: "an assertion was dropped" },
    { name: "T-1/L-1/J-2", kind: "test_disabled", file: B, answer: "PROBLEM", words: "the test is skipped" },
  ]);
  assert.ok(acceptance.note.startsWith(`${landing} was accepted by the operator`), acceptance.note);
  assert.match(acceptance.note, /accept_test_flags/);
});

test("P-2.2 naming one flag of a task settles that flag only", async () => {
  const { run } = await twoFlagBuild();
  await mergeWave(run);
  assert.match((await clausesOf(run))["AC-1.E1"].reason, /T-1\/L-1\/J-1.*T-1\/L-1\/J-2/);
  assert.deepEqual(await blockedClauses(run), ["AC-1.E1", "AC-2.E1", "AC-3.E1"]);

  await refusedUnwritten(run, () => settle(run, ["T-1/L-1/J-1", "T-1/L-1/J-9"]), /not an open test flag of this run: T-1\/L-1\/J-9 \(open: T-1\/L-1\/J-1, T-1\/L-1\/J-2\)/);
  await refusedUnwritten(run, () => settle(run, []), /flags is empty/);
  await refusedUnwritten(run, async () => D.call("accept_test_flags", { run_id: run.run_id, reason: RULING }), /flags is empty/);
  for (const reason of [null, "", "  "]) await refusedUnwritten(run, () => settle(run, ["T-1/L-1/J-1"], reason), /reason must be a non-empty string/);
  await refusedUnwritten(run, () => settle(run, ["T-1/L-1/J-1"], "x".repeat(2001)), /reason exceeds 2000 chars/);

  await settled(run, "T-1/L-1/J-1");
  for (const task of ["T-2", "T-3"]) {
    await deliver(run, task);
    await mergeWave(run);
  }
  const clauses = await clausesOf(run);
  assert.equal(clauses["AC-2.E1"].status, "satisfied");
  for (const id of ["AC-1.E1", "AC-3.E1"]) {
    assert.equal(clauses[id].status, "blocked");
    assert.equal(clauses[id].reason, `pending_review: J-2 ${B}: test_disabled (T-1/L-1/J-2)`);
  }
  await assert.rejects(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" }), /contract obligations outstanding: AC-1\.E1 \(blocked\), AC-3\.E1 \(blocked\)/);
});

test("P-2.2 naming J-1 of one task leaves J-1 of another task open", async () => {
  const run = await createBuild([{ files: [A], cmd: `node ${A}` }, { files: [B], cmd: `node ${B}` }]);
  await route(run, "T-1", "T-2");
  for (const [task, file] of [["T-1", A], ["T-2", B]]) {
    const lane = await writeInLane(run, task, { [ownFile(task.slice(2))]: "ok\n", [file]: WEAK });
    await acceptAfterProblem(run, task, lane, [["J-1", "an assertion was dropped"]]);
  }
  await mergeWave(run);
  assert.deepEqual(await blockedClauses(run), ["AC-1.E1", "AC-2.E1"]);

  await settled(run, "T-1/L-1/J-1");
  const clauses = await clausesOf(run);
  assert.equal(clauses["AC-1.E1"].status, "satisfied");
  assert.equal(clauses["AC-2.E1"].status, "blocked");
  assert.match(clauses["AC-2.E1"].reason, /T-2\/L-2\/J-1/);
  await assert.rejects(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" }), /contract obligations outstanding: AC-2\.E1 \(blocked\)/);

  await withState(run, (state) => {
    delete state.accepted_test_flags;
    state.lanes[0].facts.integrity_flags.likely_weakened[0].file = null;
  }, async () => assert.deepEqual(await blockedClauses(run), ["AC-1.E1", "AC-2.E1"], "a flag without a file holds its own task"));

  const OTHER = { task: "T-2", lane: "L-2", iteration: 2, id: "J-2", kind: "test_disabled", file: B };
  for (const [key, value] of Object.entries(OTHER)) {
    await withState(run, (state) => { state.accepted_test_flags[0][key] = value; }, async () => {
      assert.deepEqual(await blockedClauses(run), ["AC-1.E1", "AC-2.E1"], `an entry with another ${key}`);
    });
  }
  await withState(run, (state) => { state.lanes[0].facts.iter = 2; }, async () => {
    assert.deepEqual(await blockedClauses(run), ["AC-1.E1", "AC-2.E1"], "a new iteration of the lane");
  });
});

const listedFileBuild = once(async () => {
  const run = await createBuild([{ files: [A], cmd: `node ${A}` }, { dependsOn: 1, files: [A], cmd: `node ${B}` }]);
  await route(run, "T-1");
  const lane = await writeInLane(run, "T-1", { [ownFile(1)]: "ok\n", [A]: WEAK });
  await acceptAfterProblem(run, "T-1", lane, [["J-1", "an assertion was dropped"]]);
  return run;
});

test("P-2.1 a flag holds and releases the clause of another task that lists the flagged file but does not check it", async () => {
  const run = await listedFileBuild();
  const clause = (await clausesOf(run))["AC-2.E1"];
  assert.equal(clause.status, "blocked");
  assert.match(clause.reason, /\(T-1\/L-1\/J-1\)/);

  const { accepted: [entry] } = await settled(run, "T-1/L-1/J-1");
  assert.deepEqual(entry.clauses, ["AC-1.E1", "AC-2.E1"]);
  assert.deepEqual(await blockedClauses(run), []);
});

test("P-2.2 a flag without a file holds the clauses of its own task only", async () => {
  const run = await listedFileBuild();
  // No tracker writes a flag without a file today, so this test edits the state file by hand.
  await withState(run, (state) => {
    delete state.accepted_test_flags;
    state.lanes[0].facts.integrity_flags.likely_weakened[0].file = null;
  }, async () => assert.deepEqual(await blockedClauses(run), ["AC-1.E1"]));
});

test("P-2.5 a clause whose flag was settled is stale, violated or pending by its checks", async () => {
  const run = await createBuild([
    { files: [A], cmd: `test ! -f ${ownFile(2)} && node ${A}` },
    { dependsOn: 1 },
    { dependsOn: 2, cmd: `test -f ${ownFile(3)} && node ${A}` },
  ]);
  await route(run, "T-1");
  const lane = await writeInLane(run, "T-1", { [ownFile(1)]: "ok\n", [A]: WEAK });
  await acceptAfterProblem(run, "T-1", lane, [["J-1", "an assertion was dropped"]]);
  await mergeWave(run);
  await deliver(run, "T-2");
  await D.assignMerge(run);
  assert.deepEqual(await blockedClauses(run), ["AC-1.E1", "AC-3.E1"]);

  await settled(run, "T-1/L-1/J-1");
  const unrecorded = await statusesOf(run);
  assert.equal(unrecorded["AC-1.E1"], "stale");
  assert.equal(unrecorded["AC-3.E1"], "pending");

  const merged = await D.call("record_wave_merge", { run_id: run.run_id });
  assert.equal(merged.all_checks_passed, false);
  const recorded = await statusesOf(run);
  assert.equal(recorded["AC-1.E1"], "violated");
  assert.equal(recorded["AC-3.E1"], "pending");
});

test("P-2.3 a task whose flag was answered OK on its last iteration returns no open flags", async () => {
  const run = await createBuild([{ files: [A], cmd: `node ${A}` }]);
  await route(run, "T-1");
  const lane = await writeInLane(run, "T-1", { [ownFile(1)]: "ok\n", [A]: WEAK });
  assert.deepEqual(await blockedClauses(run), ["AC-1.E1"]);
  await review(run, lane, "FLAG J-1: OK — the other assertion covers it", "ATTEST T-1: PARTIAL — add a test");
  const acceptance = await acceptTask(run, "T-1");
  assert.equal(Object.hasOwn(acceptance, "open_flags"), false);
  assert.doesNotMatch(acceptance.note, /accept_test_flags/);
  assert.equal((await statusesOf(run))["AC-1.E1"], "pending");
  await refusedUnwritten(run, () => settle(run, ["T-1/L-1/J-1"]), /not an open test flag/);

  const reviewOf = (state) => state.lanes[0].history.findLast((row) => row.attest);
  await withState(run, (state) => { delete reviewOf(state).reviewed_iter; }, async () => {
    assert.deepEqual(await blockedClauses(run), []);
  });
  await withState(run, (state) => { Object.assign(reviewOf(state), { reviewed_iter: null, snapshot: "0".repeat(40) }); }, async () => {
    assert.deepEqual(await blockedClauses(run), ["AC-1.E1"]);
  });
  for (const [key, value] of Object.entries({ id: "J-2", file: B, kind: "test_disabled" })) {
    await withState(run, (state) => { reviewOf(state).flags[0][key] = value; }, async () => {
      assert.deepEqual(await blockedClauses(run), ["AC-1.E1"], `an answer for another ${key}`);
    });
  }
});

test("P-2.3 an answer to an earlier iteration does not count for the flag of the last one", async () => {
  const run = await createBuild([{ files: [A], cmd: `node ${A}` }], { iterations: 2 });
  await route(run, "T-1");
  const lane = await writeInLane(run, "T-1", { [ownFile(1)]: "ok\n", [A]: WEAK });
  await review(run, lane, "FLAG J-1: OK — the other assertion covers it", "ATTEST T-1: PARTIAL — say more in the file");
  await writeInLane(run, "T-1", { [ownFile(1)]: "ok, and more\n" });
  await D.call("reset_lane", { run_id: run.run_id, lane_id: lane, reason: "the operator decides" });
  const acceptance = await acceptTask(run, "T-1");
  assert.deepEqual(acceptance.open_flags, [{ name: "T-1/L-1/J-1", kind: "likely_weakened", file: A, answer: null, words: null }]);

  const longest = "x".repeat(2000);
  const { accepted: [entry] } = await settledFor(longest, run, "T-1/L-1/J-1");
  assert.equal(entry.iteration, 2);
  const { report } = await D.call("close_impl_run", { run_id: run.run_id, outcome: "aborted", reason: "the test is over" });
  const row = `| T-1/L-1/J-1 | ${A} | likely_weakened | none | - | ${longest} | AC-1.E1 |`;
  assert.ok(fs.readFileSync(report, "utf8").split("\n").includes(row));
});

test("P-2.2 in a workspace a flag of a skipped task holds and releases the clauses whose checks run the flagged file", async () => {
  const runsWebFile = `node "$SPEC_RALPH_WS/web/${A}"`;
  const run = await createBuild([
    { repo: "web", files: [A] },
    { repo: "api", cmd: runsWebFile },
    { repo: "api", cmd: `node ${A}` },
    { repo: "api", cmd: runsWebFile },
  ], { repos: ["api", "web"] });
  await route(run, "T-1");
  const lane = await writeInLane(run, "T-1", { [ownFile(1)]: "ok\n", [A]: WEAK });
  await D.call("reset_lane", { run_id: run.run_id, lane_id: lane, reason: "the operator decides" });
  for (const task of ["T-1", "T-4"]) {
    await D.call("resolve_task", { run_id: run.run_id, task_id: task, resolution: "on_base", reason: "it is there" });
  }
  const held = await blockedClauses(run);
  assert.ok(held.includes("AC-2.E1") && held.includes("AC-4.E1"), held.join());
  assert.ok(!held.includes("AC-3.E1"), held.join());
  const { accepted: [entry] } = await settled(run, "T-1/L-1/J-1");
  assert.deepEqual(entry.clauses, held);
  assert.deepEqual(await blockedClauses(run), []);
});

test("P-2.2 the call is the operator's: a headless session is denied it", () => {
  assert.ok(IMPL_TOOLS.includes("accept_test_flags"));
  assert.ok(DENIED_TOOLS.includes("mcp__plugin_spec-workflow_review-tracker__accept_test_flags"));
});
