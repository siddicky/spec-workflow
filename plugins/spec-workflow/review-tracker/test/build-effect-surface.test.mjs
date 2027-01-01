import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { PLUGIN_ROOT, cleanChildEnv, initGitRepo, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { drivers, git, makeRepo, makeWorkspace, read, refused, write } from "./helpers/realign.mjs";

// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
let env;
after(() => env.cleanup());
env = setupTestEnv("rt-build-effects-");
putRealGitFirstOnPath();

const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
const { autoPlanReading, parsePlan, STEP_CLIP } = await import("../server/impl.mjs");
const D = drivers(tools);

const lines = (...text) => `${text.join("\n")}\n`;
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const packageJson = (dependencies) => json({ name: "fixture", dependencies });
const packageLock = (version) => json({ name: "fixture", version, lockfileVersion: 3, packages: {} });
const testFile = (...assertions) => lines('import test from "node:test";', 'import assert from "node:assert/strict";', 'test("holds", () => {', ...assertions, "});");
const BASE_FILES = {
  "package.json": packageJson({ left: "^1.0.0" }),
  "package-lock.json": packageLock("1.0.0"),
  "test/a.test.mjs": testFile("  assert.equal(1, 1);", "  assert.equal(2, 2);"),
};
const WEAKENED_TEST = { "test/a.test.mjs": testFile("  assert.equal(1, 1);") };
const WITH_LODASH = { "package.json": packageJson({ left: "^1.0.0", lodash: "^4.17.21" }) };
const FS_AND_NET = lines('import { readFile } from "node:fs/promises";', "export const load = async (file, url) => [await readFile(file), await fetch(url)];");

const planText = (steps, { repos = false, extra = [] } = {}) => lines(
  "# fixture plan",
  "> Status: APPROVED by user on 2026-12-30",
  "",
  ...(repos ? ["## Repos", "", ...steps.map(({ repo }) => `- \`${repo}\` the ${repo} repo`), ""] : []),
  "## Steps",
  "",
  ...steps.flatMap(({ effects, repo, file, dependsOn = "none", body = [], below = [] }, i) => [
    `### Step ${i + 1}. Step ${i + 1}`,
    `Depends on: ${dependsOn}`,
    ...(repo ? [`Repo: ${repo}`] : []),
    `Files: \`${file}\``,
    ...body,
    ...(effects === undefined ? [] : [effects]),
    ...below,
    "",
  ]),
  "## AC trace table",
  "",
  "| AC | Delivering step | Verified by |",
  "|---|---|---|",
  ...steps.flatMap(({ file, check = `test -f ${file}` }, i) => (check ? [`| AC-${i + 1} | ${i + 1} | [static_assertion] [new] \`${check}\` |`] : [])),
  "",
  ...extra,
);

async function createBuild(name, text, place) {
  const plan = path.join(env.root, `${name}.plan.md`);
  write(plan, text);
  setLegacyRules(true);
  try {
    return await D.call("create_impl_run", { plan_path: plan, ...place, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, setup_cmds: [], mutation: false, test_lifecycle: false });
  } finally {
    setLegacyRules(false);
  }
}

const stateOf = (run) => read(run.state_file);
const laneOf = (run, task) => stateOf(run).lanes.findLast((lane) => lane.task_id === task);
const taskIn = (state, task) => state.tasks.find(({ id }) => id === task);
function previewOf(plan, root) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, "skills/spec-flow/scripts/preview_plan.mjs"), plan, root], { encoding: "utf8", env: cleanChildEnv() });
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout);
}
const savedState = (run) => fs.readFileSync(run.state_file, "utf8");
function changeState(run, saved, change = () => {}) {
  const state = JSON.parse(saved);
  change(state);
  write(run.state_file, state);
}

const withoutSurfaces = ({ lanes: [lane] }) => { for (const row of [lane.facts, ...lane.history]) delete row.effect_surface; };

const assign = (run, task) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
const record = (run, { lane_id: lane }) => D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane, jev: false, jev_skip_reason: "no network in a test" });
const answers = (rec) => [rec.lane_status, rec.failing.map(({ exit, path: file }) => [exit, file])];

/** Commits `files` (null deletes one) as the lane's only change, and writes a result.json that claims no effect and another diff base. */
function commitInLane(run, { lane_id: id, out_dir: out }, files) {
  const state = stateOf(run);
  const { worktree, branch, start_from: start, repo, task_id: task, current_iter: iter } = state.lanes.find((lane) => lane.id === id);
  if (fs.existsSync(worktree)) git(worktree, "checkout", "-q", "-f", "-B", branch, start);
  else git(repo ? state.repos[repo].path : state.repo, "worktree", "add", "-q", "-B", branch, worktree, start);
  for (const [file, text] of Object.entries(files)) {
    if (text === null) fs.rmSync(path.join(worktree, file));
    else write(path.join(worktree, file), text);
  }
  git(worktree, "add", "-A");
  git(worktree, "commit", "-qm", "lane work");
  writeResult(out, { iter, base: git(worktree, "rev-parse", start), head: git(worktree, "rev-parse", "HEAD"), checks: taskIn(state, task).local_checks });
}

function writeResult(out, { iter, base, head, checks }) {
  write(path.join(out, "result.json"), {
    iter, base_sha: base, head_sha: head, committed: true, executor_exit: 0, executor_timed_out: false, all_passed: true,
    checks: checks.map(({ ac, cmd }) => ({ ac, cmd, exit: 0 })), changed_files: [], check_inputs_modified: [], diff_base: "0".repeat(40),
    effect_surface: { base: head, head, files: [], unscanned_files: [], effects: [], new_deps: [], undeclared: [], undeclared_deps: [] },
  });
}

async function runByHand(run, task, files) {
  const lane = await assign(run, task);
  commitInLane(run, lane, files);
  return { lane, rec: await record(run, lane) };
}

async function assignReview(run, lane) {
  const review = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane });
  return { ...review, prompt: fs.readFileSync(review.prompt_file, "utf8") };
}
async function answerReview(run, lane, { output_file: file }, ...text) {
  write(file, lines(...text));
  return D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane });
}

const EFFECTS_HEADING = "## Effect surface (measured by harness)";
const sectionFrom = (text, heading) => `${heading}${text.split(heading)[1]?.split(/\n## /)[0] ?? " is missing"}`.trimEnd();
const boundaryIn = ({ prompt_file: file }) => sectionFrom(fs.readFileSync(file, "utf8"), "## Declared effect boundary");
const boundary = (allowed, ...below) => [
  "## Declared effect boundary",
  `Allowed effects: ${allowed}. The harness measures which effects (fs, net, clock, env, process, db, deps) the production code you change reaches, and the reviewer has to rule on every one outside this list.`,
  ...below,
].join("\n");
const DEPS_STOP = "A change to a package manifest's dependencies or to a lockfile fails the iteration unless the operator approved it for that file.";
const fixed = (task) => `ATTEST ${task}: FIXED — read the diff`;

const STEPS = [
  { file: "src/f1.mjs", effects: "Effects: none" },
  { file: "src/f2.mjs", effects: "Effects: fs" },
  { file: "src/f3.mjs" },
];
const SEEN_BY_T3 = {
  "src/f3.mjs": FS_AND_NET, "src/clean.mjs": "export const one = 1;\n", "checks/probe.mjs": "await fetch(url);\n", ...WITH_LODASH,
};

const once = (make) => {
  let made;
  return () => (made ??= make());
};

const openBuild = once(async () => {
  const repo = makeRepo(env.root, "solo", { recipe: "none", files: BASE_FILES });
  const run = await createBuild("solo", planText(STEPS, { extra: ["## Test paths", "", "- `checks/**`", ""] }), { repo });
  const unrouted = savedState(run);
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1", "T-2", "T-3"] });
  return { run, repo, base: git(repo, "rev-parse", "HEAD"), unrouted, routed: savedState(run) };
});

test("P-2.1 a plan's Effects lines become each task's declared effects, a wrong name is a problem and an effect under an oracle a warning", async () => {
  const filler = Array.from({ length: Math.ceil(STEP_CLIP / 80) }, () => "a ".repeat(40).trim());
  const beforeBody = "Step 4\nDepends on: none\nFiles: `src/f4.mjs`\n";
  const filledToTheLimit = "a".repeat(STEP_CLIP - beforeBody.length);
  const text = planText([
    { file: "src/f1.mjs", effects: "Effects: none", below: ["- `src/unlisted.mjs`"] },
    { file: "src/f2.mjs", effects: "- **Effects:** `fs`, clock", body: filler },
    { file: "src/f3.mjs", effects: "Effects: env, teleport" },
    { file: "src/f4.mjs", body: [filledToTheLimit, "past the limit"] },
    { file: "oracle/harness.mjs", check: null },
    { file: "src/f6.mjs", effects: "Effects: env, net", dependsOn: "step 5", check: "node oracle/harness.mjs" },
    { file: "src/f7.mjs", effects: "Effects: env, db, deps", dependsOn: "step 5", body: ["Depends on: step 1"], check: "node oracle/harness.mjs" },
  ], { extra: ["## Reference oracles", "", "- AC-6: reference step 5; files `oracle/reference.mjs`, `oracle/harness.mjs`; corpus `oracle/corpus/`; interface `price(x)`", "- AC-7: reference step 5; files `oracle/reference.mjs`, `oracle/harness.mjs`; corpus `oracle/corpus/`; interface `cost(x)`", ""] });
  const { dir: repo } = initGitRepo(path.join(env.root, "plan-repo"));
  const plan = path.join(repo, "effects.plan.md");
  write(plan, text);
  const preview = previewOf(plan, repo);

  const parsed = parsePlan(text, process.env.PATH, repo);
  assert.ok(parsed.tasks[1].step_text.endsWith("\n- **Effects:** `fs`, clock"), "the line survives the cut of a long step");
  for (const { tasks, problems, warnings } of [parsed, preview]) {
    assert.deepEqual(tasks.map((task) => task.declared_effects), [[], ["clock", "fs"], ["env"], null, null, ["env", "net"], ["db", "deps", "env"]]);
    assert.deepEqual(problems.filter((problem) => /effect/i.test(problem)), ['step 3: Effects: unknown effect "teleport": use none, or some of fs, net, clock, env, process, db, deps']);
    assert.deepEqual(warnings.filter((warning) => /effects/.test(warning)).map((warning) => warning.split(",")[0]), ["step 6: declares the effects net and delivers AC-6"]);
    assert.deepEqual(tasks[6].depends_on, ["T-1", "T-5"]);
  }
  assert.deepEqual(parsed.tasks[0].files_line, ["src/f1.mjs"], "a path below the Effects line is not one of the step's Files");
  assert.equal(parsed.tasks[3].step_text, `${beforeBody}${filledToTheLimit}`);
  assert.match(preview.tasks[3].clipped, new RegExp(`^step text cut at ${STEP_CLIP} chars`));
  assert.equal(preview.tasks[0].clipped, undefined);

  const WRITTEN = {
    "**Effects**: fs, `net`": ["fs", "net"],
    "* _Effects:_ **fs**, `net`": ["fs", "net"],
    "_**Effects:**_ fs net": ["fs", "net"],
    "**Effects: `fs, net`**": ["fs", "net"],
    "Effects: `fs`, `net`": ["fs", "net"],
    "Effects: _fs_, _net_": ["fs", "net"],
    "Effects: **`none`**": [],
    "Effects: `fs": null,
    "Effects: _dep_s_": null,
    "**Effects: n**one**": null,
  };
  const titled = planText([{ file: "src/t1.mjs" }, { file: "src/t2.mjs" }])
    .replace(/^(### Step \d\.) .*$/gm, "$1 Effects: fs").replace(/^### Step 2\..*$/m, "$&\nEffects: net");
  for (const layout of [titled, titled.replace(/^### Step /gm, "")]) {
    const { tasks, problems } = parsePlan(layout, process.env.PATH, repo);
    assert.deepEqual([tasks.map((task) => task.declared_effects), problems], [[null, ["net"]], []], "a step's title declares nothing, and the line right below it does");
  }
  const forms = parsePlan(planText(Object.keys(WRITTEN).map((effects, i) => ({ file: `src/w${i}.mjs`, effects }))), process.env.PATH, repo);
  const isUnknown = (step) => forms.problems.some((problem) => problem.startsWith(`step ${step}: Effects: unknown effect`));
  assert.deepEqual(forms.tasks.map((task, i) => (isUnknown(i + 1) ? null : task.declared_effects)), Object.values(WRITTEN));

  const prose = planText([
    { file: "src/p1.mjs", body: filler, below: ["- Effects: while any change is blocked, `close` refuses"] },
    { file: "src/p2.mjs", effects: "**Effects:**", below: ["- `src/unlisted.mjs`"] },
    { file: "src/p3.mjs", effects: "Effects: fs", below: ["Effects: the reader sees the new file"] },
    { file: "src/p4.mjs", effects: "Effects: filesystem" },
  ]);
  const prosePlan = path.join(repo, "prose.plan.md");
  write(prosePlan, prose);
  const parsedProse = parsePlan(prose, process.env.PATH, repo);
  assert.doesNotMatch(parsedProse.tasks[0].step_text, /while any change/, "a prose line past the cut is not kept");
  assert.deepEqual(parsedProse.tasks[1].files_line, ["src/p2.mjs"], "a prose line ends the Files list as any text line does");
  for (const { tasks, problems, warnings } of [parsedProse, previewOf(prosePlan, repo)]) {
    assert.deepEqual(tasks.map((task) => task.declared_effects), [null, null, ["fs"], []]);
    assert.deepEqual(problems.filter((problem) => /effect/i.test(problem)), ['step 4: Effects: unknown effect "filesystem": use none, or some of fs, net, clock, env, process, db, deps']);
    const read = warnings.filter((warning) => /effects/i.test(warning));
    assert.deepEqual(read.map((warning) => warning.match(/^step \d+: /)?.[0]), ["step 1: ", "step 2: ", "step 3: "]);
    ["- Effects: while any change is blocked", "**Effects:**", "Effects: the reader sees"].forEach((start, i) => assert.ok(read[i].includes(start), read[i]));
    for (const warning of read) assert.match(warning, /read as text.*Effects: none/);
  }
});

test("P-2.2 an undeclared dependency change stops the iteration on git's facts, and an approval of the file lets it through", async () => {
  const { run, base, unrouted, routed } = await openBuild();
  const own = { "src/f2.mjs": "export const two = 2;\n" };
  const attempt = async (files, { from = routed, declared } = {}) => {
    changeState(run, from, (state) => { if (declared) taskIn(state, "T-2").declared_effects = declared; });
    if (from === unrouted) await D.call("route_wave", { run_id: run.run_id, candidates: ["T-2"] });
    return (await runByHand(run, "T-2", { ...own, ...files })).rec;
  };
  const stopped = (...files) => ["checking", files.map((file) => ["undeclared-deps", file])];
  const STOPPED = {
    "an added dependency": WITH_LODASH,
    "a changed version": { "package.json": packageJson({ left: "^2.0.0" }) },
    "a removed dependency": { "package.json": packageJson({}) },
    "a new requirements file": { "requirements-dev.txt": "pytest==8.0.0\n" },
    "a deleted lockfile": { "package-lock.json": null },
    "the root version of a lockfile": { "package-lock.json": packageLock("1.0.1") },
  };
  for (const [what, files] of Object.entries(STOPPED)) assert.deepEqual(answers(await attempt(files)), stopped(...Object.keys(files)), what);
  assert.deepEqual(answers(await attempt(WITH_LODASH, { declared: [] })), stopped("package.json"), "Effects: none");
  assert.deepEqual(answers(await attempt(WITH_LODASH, { declared: ["deps"] })), ["attesting", []]);

  const { failing: [first] } = await attempt({ ...WITH_LODASH, ...STOPPED["a new requirements file"] });
  assert.equal(first.reason, "package.json: added lodash ^4.17.21 (dependencies), and the step does not declare deps");
  const retry = fs.readFileSync((await assign(run, "T-2")).prompt_file, "utf8");
  assert.ok(retry.includes(`Restore it: \`git checkout ${base} -- package.json\`. A dependency change needs`), retry);
  assert.ok(retry.includes("Remove it: `git rm -f -- requirements-dev.txt`. A dependency change needs"), retry);

  const approve = (file, change) => {
    changeState(run, unrouted, change);
    return D.call("approve_protected_edit", {
      run_id: run.run_id, task_id: "T-2", path: file, base_sha: base, reason: "the operator wants it", decision_ref: "chat", expected_revision: stateOf(run).revision,
    });
  };
  const declareAll = (effects) => (state) => { for (const task of state.tasks) task.declared_effects = effects; };
  for (const [file, change] of [["src/f2.mjs"], ["package.json", declareAll(null)], ["package.json", declareAll(["deps"])]]) {
    assert.match(await refused((async () => approve(file, change))()), /outside the run's protected paths/);
  }
  await assert.doesNotReject(async () => approve("package.json"));
  const approved = savedState(run);
  assert.deepEqual(answers(await attempt(WITH_LODASH, { from: unrouted })), stopped("package.json"), "without the approval");
  changeState(run, approved);
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-2"] });
  const withApproval = savedState(run);
  assert.deepEqual(answers((await runByHand(run, "T-2", { ...own, ...WITH_LODASH })).rec), ["attesting", []]);
  changeState(run, withApproval);
  assert.deepEqual(answers((await runByHand(run, "T-2", { ...own, ...WITH_LODASH, "package-lock.json": null })).rec), stopped("package-lock.json"), "the approval holds for its file alone");
});

test("P-2.4 a step without an Effects line is only observed, and a scan that cannot run stops a declared step alone", async () => {
  const { run, base, routed } = await openBuild();
  const asSaved = () => {};
  const withoutDeclaredEffects = (state) => { for (const task of state.tasks) delete task.declared_effects; };
  const prompts = [];
  for (const changeTasks of [asSaved, withoutDeclaredEffects]) {
    changeState(run, routed, changeTasks);
    const { lane, rec } = await runByHand(run, "T-3", SEEN_BY_T3);
    assert.deepEqual(answers(rec), ["attesting", []]);
    assert.doesNotMatch(fs.readFileSync(lane.prompt_file, "utf8"), /Declared effect boundary/);
    assert.deepEqual(laneOf(run, "T-3").facts.effect_surface.effects.map(({ kind }) => kind), ["fs", "fs", "net"]);
    const recorded = savedState(run);
    for (const changeLane of [asSaved, withoutSurfaces]) {
      changeState(run, recorded, changeLane);
      const { prompt } = await assignReview(run, lane.lane_id);
      assert.deepEqual(laneOf(run, "T-3").attest.flags ?? [], []);
      prompts.push(prompt.replaceAll(laneOf(run, "T-3").last_head_sha, "HEAD"));
    }
  }
  assert.doesNotMatch(prompts[0], /^## .* flags|FLAG line\(s\)/m);
  assert.deepEqual(prompts.slice(1), [prompts[0], prompts[0], prompts[0]]);

  const acceptAtBase = async (task) => {
    await D.call("reset_lane", { run_id: run.run_id, lane_id: "L-1" });
    changeState(run, savedState(run), (state) => {
      const [lane] = state.lanes;
      Object.assign(lane, { branch: "main", last_head_sha: base });
      lane.history[0].head_sha = base;
      taskIn(state, task).last_branch = "main";
    });
    const before = savedState(run);
    const accepting = (async () => D.call("resolve_task", { run_id: run.run_id, task_id: task, resolution: "accepted", reason: "the operator read the diff" }))();
    return { before, accepting };
  };

  const unreadable = "1".repeat(40);
  const recordUnreadable = async (task) => {
    changeState(run, routed);
    const lane = await assign(run, task);
    const state = stateOf(run);
    state.lanes[0].branch = "never-made";
    write(run.state_file, state);
    writeResult(lane.out_dir, { iter: 1, base: state.base_sha, head: unreadable, checks: taskIn(state, task).local_checks });
    return record(run, lane);
  };
  assert.deepEqual(answers(await recordUnreadable("T-3")), ["attesting", []]);
  const notMeasured = { not_measured: `${unreadable} is no commit of the repository` };
  const { facts, history } = laneOf(run, "T-3");
  assert.deepEqual([facts.effect_surface, history[0].effect_surface], [notMeasured, notMeasured]);
  const unmeasured = savedState(run);
  for (const declared of [null, []]) {
    changeState(run, unmeasured, (state) => { taskIn(state, "T-3").declared_effects = declared; });
    assert.ok((await assignReview(run, "L-1")).prompt.includes(`${EFFECTS_HEADING}\nnot measured: ${notMeasured.not_measured}\n`));
  }
  changeState(run, unmeasured, ({ lanes: [lane] }) => { delete lane.history[0].failing; });
  assert.equal((await (await acceptAtBase("T-3")).accepting).status, "done", "the operator may accept a change that was only observed");

  const stopped = await recordUnreadable("T-2");
  assert.deepEqual(answers(stopped), ["checking", [["effects-not-measured", undefined]]]);
  assert.match(stopped.failing[0].reason, new RegExp(unreadable));
  const { before, accepting } = await acceptAtBase("T-2");
  assert.equal(await refused(accepting), `lane L-1: the effects of this change could not be measured: ${notMeasured.not_measured}; run the lane again`);
  assert.equal(savedState(run), before, "a refused acceptance writes nothing");
  await recordUnreadable("T-2");
  assert.ok(fs.readFileSync((await assign(run, "T-2")).prompt_file, "utf8").includes(`\n- ${stopped.failing[0].reason}.\n`));
});

/** Lines that look like an answer to E-1 and are none. */
const NO_ANSWERS = {
  "E-1 in a code block": ["```text", "FLAG E-1: OK — the step reads a file", "```"],
  "E-1 in a quote": ["> FLAG E-1: OK — the step reads a file"],
  "E-1 in the code of a REPRO block in a list": ["- REPRO R-1: a quoted answer", "  ```js", "FLAG E-1: OK — the step reads a file", "```"],
  "E-1 with an empty link": ["FLAG E-1: OK — [](#step)"],
  "E-1 with an empty reference link": ["FLAG E-1: OK — [][step]", "", "[step]: #step"],
  "E-1 with a tag": ["FLAG E-1: OK — <span></span>"],
  "E-1 with a comment": ["FLAG E-1: OK — <!-- the step", "reads a file -->"],
  "E-1 in a comment": ["The answer: <!--", "FLAG E-1: OK — the step reads a file", "-->"],
  "E-1 with an entity": ["FLAG E-1: OK — &nbsp;"],
  "E-1 with an image": ["FLAG E-1: OK — ![step](step.png)"],
};

/** The three lanes of one wave, T-1 run by the real lane-iter; each reviewed FIXED after T-1's review was tried in several ways. */
const reviewedBuild = once(async () => {
  const { run, repo, routed } = await openBuild();
  changeState(run, routed);
  const handMade = path.join(path.dirname(run.state_file), "worktrees", "L-1");
  if (fs.existsSync(handMade)) git(repo, "worktree", "remove", "--force", handMade);
  const source = path.join(env.root, "executor");
  for (const [file, text] of Object.entries({ "src/f1.mjs": FS_AND_NET, "checks/probe.mjs": "await fetch(url);\n", ...WEAKENED_TEST })) write(path.join(source, file), text);
  const firstLane = await assign(run, "T-1");
  await D.runShellAsync(firstLane.command, { SPEC_RALPH_EXECUTOR_CMD: `cp -R ${source}/. .` });
  const first = { lane: firstLane, rec: await record(run, firstLane) };
  assert.deepEqual(answers(first.rec), ["attesting", []]);

  const recorded = savedState(run);
  changeState(run, recorded, withoutSurfaces);
  const measuredAgain = { prompt: (await assignReview(run, first.lane.lane_id)).prompt, flags: laneOf(run, "T-1").attest.flags };
  changeState(run, recorded);
  const asked = await assignReview(run, first.lane.lane_id);
  const beforeAnswer = savedState(run);
  const answered = {};
  const J = "FLAG J-1: OK";
  const E1 = "FLAG E-1: OK — the step reads a file";
  const E2 = "FLAG E-2: OK — the step loads a page";
  const ANSWERS = {
    "E-2 left out": [J, E1],
    "E-1 OK without a reason": [J, "FLAG E-1: OK", E2],
    "E-1 PROBLEM without a reason": [J, "FLAG E-1: PROBLEM —", E2],
    "E-1 PROBLEM": [J, "FLAG E-1: PROBLEM — unauthorized file access", E2],
    "J-1 left out again": [E1, E2],
    "E-1 OK without a reason again": ["FLAG E-1: OK", E2],
    "E-1 OK without a reason again beside a PROBLEM": [J, "FLAG E-1: OK", "FLAG E-2: PROBLEM — unauthorized request"],
    "a PROBLEM before an OK": [J, "FLAG E-1: PROBLEM — not read yet", E1, E2],
    "after a REPRO line without code": [J, "REPRO R-1 passes now", E1, E2],
    "a reason in code": [J, "FLAG E-1: OK — `readFile`", E2],
    "a reason in a link": [J, "- flag e-1: ok — [the step](#step)", E2],
    "J-1 in code": ["```", J, "```", E1, E2],
    ...Object.fromEntries(Object.entries(NO_ANSWERS).map(([name, flag]) => [name, [J, E2, ...flag]])),
    "all OK": [J, E1, E2],
  };
  changeState(run, beforeAnswer);
  answered["E-1 after the verdict"] = await answerReview(run, first.lane.lane_id, asked, J, E2, fixed("T-1"), E1);
  for (const [name, flags] of Object.entries(ANSWERS)) {
    changeState(run, beforeAnswer, ({ lanes: [lane] }) => { if (name.includes("again")) lane.attest.flag_misses = 1; });
    answered[name] = await answerReview(run, first.lane.lane_id, asked, ...flags, fixed("T-1"));
  }

  const rejectedHeads = [];
  for (const draft of ["one", "two"]) {
    const { lane } = await runByHand(run, "T-2", { "src/f2.mjs": `${FS_AND_NET}export const draft = "${draft}";\n` });
    const { stance } = await answerReview(run, lane.lane_id, await assignReview(run, lane.lane_id), "FLAG E-1: PROBLEM — the store is local", fixed("T-2"));
    assert.equal(stance, "PARTIAL");
    rejectedHeads.push(laneOf(run, "T-2").last_head_sha);
  }
  const second = await runByHand(run, "T-2", { "src/f2.mjs": FS_AND_NET });
  const secondReview = await assignReview(run, second.lane.lane_id);
  const { flags: secondFlags } = laneOf(run, "T-2").attest;
  const secondAnswer = await answerReview(run, second.lane.lane_id, secondReview, "FLAG E-1: OK — the store is remote", fixed("T-2"));

  const third = await runByHand(run, "T-3", SEEN_BY_T3);
  const thirdReview = await assignReview(run, third.lane.lane_id);
  await answerReview(run, third.lane.lane_id, thirdReview, fixed("T-3"));
  return { run, first, asked, measuredAgain, beforeAnswer, answered, rejectedHeads, second: { ...second, flags: secondFlags, answer: secondAnswer }, thirdReview };
});

test("P-2.3 every undeclared effect is a flag that the attester answers with a reason, and a PROBLEM is not FIXED", async () => {
  const { first, asked, measuredAgain, beforeAnswer, answered, second } = await reviewedBuild();
  const { attest: { flags }, facts, history } = JSON.parse(beforeAnswer).lanes[0];
  const why = (match, kind) => `\`${match}\` reaches ${kind}, and the step declares no effects`;
  const E = [
    { id: "E-1", kind: "undeclared_effect", effect: "fs", file: "src/f1.mjs", line: 1, why: why("node:fs/promises", "fs") },
    { id: "E-2", kind: "undeclared_effect", effect: "net", file: "src/f1.mjs", line: 2, why: why("fetch(", "net") },
  ];
  assert.deepEqual(flags.map(({ id }) => id), ["J-1", "E-1", "E-2"]);
  assert.deepEqual(flags.slice(1), E);
  assert.deepEqual(measuredAgain, { prompt: asked.prompt, flags }, "a surface measured at the assignment asks for the same answers");
  assert.ok(asked.prompt.includes("\n- J-1: assertion likely weakened or removed in `test/a.test.mjs` ("), asked.prompt);
  assert.deepEqual(read(path.join(first.lane.out_dir, "result.json")).effect_surface, facts.effect_surface, "lane-iter and the server measure the same");
  assert.deepEqual(history[0].effect_surface, facts.effect_surface);
  assert.deepEqual(facts.effect_surface.undeclared.map(({ id, kind }) => [id, kind]), [["E-1", "fs"], ["E-2", "net"]]);

  for (const { id, effect, file, line, why: reason } of E) assert.ok(asked.prompt.includes(`\n- ${id}: ${effect} in \`${file}:${line}\` (${reason})\n`), asked.prompt);
  assert.match(sectionFrom(asked.prompt, "## Undeclared-effect flags"), /`FLAG E-n: OK — <.+>` or `FLAG E-n: PROBLEM — <.+>`/);
  assert.doesNotMatch(sectionFrom(asked.prompt, "## Test-integrity flags"), /E-1/);
  assert.match(asked.prompt, /the 3 FLAG line\(s\)/);
  assert.deepEqual([first, second].map(({ lane }) => boundaryIn(lane)), [boundary("none", DEPS_STOP), boundary("fs", DEPS_STOP)]);

  const reattest = (id) => [true, [id]];
  const outcome = ({ needs_reattest: again, unanswered_flags: unanswered }) => [again, unanswered];
  assert.deepEqual(outcome(answered["E-2 left out"]), reattest("E-2"));
  assert.deepEqual(outcome(answered["E-1 OK without a reason"]), reattest("E-1"));
  assert.deepEqual(outcome(answered["E-1 PROBLEM without a reason"]), reattest("E-1"));
  assert.equal(answered["E-1 PROBLEM"].stance, "PARTIAL");
  assert.match(answered["E-1 PROBLEM"].evidence, /FLAG E-1 \(src\/f1\.mjs\) was answered PROBLEM — unauthorized file access/);
  assert.equal(answered["J-1 left out again"].stance, "FIXED");
  assert.equal(answered["E-1 OK without a reason again"].stance, "PARTIAL");
  assert.match(answered["E-1 OK without a reason again"].evidence, /effect flag\(s\) E-1 were left .* \| attester: read the diff$/);
  const besideProblem = answered["E-1 OK without a reason again beside a PROBLEM"];
  assert.deepEqual([besideProblem.stance, besideProblem.unanswered_flags], ["PARTIAL", ["E-1"]]);
  assert.match(besideProblem.evidence, /FLAG E-2 \(src\/f1\.mjs\) was answered PROBLEM — unauthorized request \| attester: read the diff$/);
  for (const name of [...Object.keys(NO_ANSWERS), "E-1 after the verdict"]) assert.deepEqual(outcome(answered[name]), reattest("E-1"), name);
  for (const name of ["all OK", "a PROBLEM before an OK", "after a REPRO line without code", "a reason in code", "a reason in a link", "J-1 in code"]) assert.equal(answered[name].stance, "FIXED", name);

  assert.deepEqual(second.flags, [{ ...E[1], id: "E-1", file: "src/f2.mjs", why: "`fetch(` reaches net, and the step declares only fs" }]);
  assert.equal(second.answer.stance, "FIXED");

  const rated = (...flagLines) => autoPlanReading(lines(...flagLines, "PLAN: DEVIATES FAILS-CLOSED — another name", fixed("T-1")), null).planRated?.[1];
  assert.equal(rated("FLAG J-1: OK", "FLAG E-1: OK — needed"), "FAILS-CLOSED");
  assert.equal(rated("FLAG E-1: OK", "FLAG E-1: OK — needed"), undefined, "two answers to one flag are no clean answer");

  const { repairEffects, proposalEffects, bundleEffects } = await mergedBuild();
  assert.deepEqual(repairEffects, [[], ["fs"], null, null], "a merge-conflict task keeps its step's declaration, and has none where the step has none");
  assert.deepEqual(proposalEffects, { "step 1": [], "step 2": ["fs"], "step 3": null, "step 9": null, "no step": null });
  assert.deepEqual(bundleEffects, { "step 1": [], "step 2": ["fs"], "step 3": null, "no step": null });
});

const effectsByTitle = (run, source) => Object.fromEntries(stateOf(run).tasks.filter((task) => task.source === source)
  .map((task) => [/(step \d|no step)$/.exec(task.title)[0], task.declared_effects]));

/** Proposes a task for each step, for a step that the plan does not have and for none; step 3 was saved without the field. */
async function proposeTasks(run, unrouted) {
  changeState(run, unrouted, (state) => { delete taskIn(state, "T-3").declared_effects; });
  const proposal = (title, step) => ({ new: { title, ...step, ac_refs: [], rationale: "the step needs more work" } });
  const steps = ["1", "2", "3", "9"].map((step) => proposal(`step ${step}`, { plan_step: step }));
  await D.call("route_wave", { run_id: run.run_id, candidates: [...steps, proposal("no step")] });
  return effectsByTitle(run, "proposed");
}

/** Adopts four findings in the open gate and bundles each; the task of step 3 is none of the plan's. */
async function bundleFindings(run, { gate_run_id: gateRun, gate_lanes: lanes, cycle, snapshot }) {
  for (const { lane, role, prompt_skeleton: skeleton } of lanes) {
    const prompt = path.join(env.root, `gate-${cycle}-${lane}.md`);
    write(prompt, skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
    const { output_file: output } = await D.call("assign_task", { run_id: gateRun, lane, prompt_file: prompt });
    write(output, lines(`SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: snapshot, findings: [] })}`, role === "attack" ? "" : "VERDICT: SHIP"));
    await D.call("record_result", { run_id: gateRun, lane, exit_code: 0 });
  }
  const bundles = [["step 1", { plan_step: 1 }], ["step 2", { plan_step: "2" }], ["step 3", { plan_step: "3" }], ["no step", {}]]
    .map(([title, step], i) => ({ title, ...step, finding_ids: [`F-00${i + 1}`] }));
  for (const { title, finding_ids: [id] } of bundles) {
    await D.call("ledger_add", {
      run_id: gateRun, lane: lanes[0].lane, severity: "MAJOR", scope_kind: "requirement", scope_ref: "AC-1",
      trigger: "routine input", consequence: "wrong output", evidence: "src/f1.mjs:1", description: `defect of ${title}`, ref: "src/f1.mjs:1",
    });
    await D.call("adjudicate", { run_id: gateRun, finding_id: id, disposition: "ADOPTED", evidence: "read src/f1.mjs" });
  }
  changeState(run, savedState(run), (state) => { Object.assign(taskIn(state, "T-3"), { source: "proposed", declared_effects: ["deps"] }); });
  await D.call("record_wave_gate", { run_id: run.run_id, bundles });
  return effectsByTitle(run, "gate-finding");
}

const mergedBuild = once(async () => {
  const reviewed = await reviewedBuild();
  const { run } = reviewed;
  const { result_path: resultFile } = await D.assignMerge(run);
  const unmerged = savedState(run);
  const result = read(resultFile);
  const branches = [...JSON.parse(unmerged).lanes.map(({ branch }) => branch), "of-no-lane"];
  write(resultFile, { ...result, merged: [], conflicts: branches.map((branch) => ({ branch, files: ["src/f1.mjs"] })) });
  changeState(run, unmerged, (state) => { delete taskIn(state, "T-3").declared_effects; });
  await D.call("record_wave_merge", { run_id: run.run_id });
  const repairEffects = stateOf(run).tasks.filter(({ source }) => source === "merge-conflict").map((task) => task.declared_effects);
  write(resultFile, result);
  changeState(run, unmerged);
  const merged = await D.call("record_wave_merge", { run_id: run.run_id });
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
  const ungated = savedState(run);
  const { base, unrouted } = await openBuild();
  changeState(run, ungated, ({ waves: [wave] }) => { wave.merge.head_sha = base; });
  const emptyGates = [await D.call("open_wave_gate", { run_id: run.run_id }), await D.call("open_wave_gate", { run_id: run.run_id })];
  const proposalEffects = await proposeTasks(run, unrouted);
  changeState(run, ungated);
  const gate = await D.call("open_wave_gate", { run_id: run.run_id });
  const gateFile = path.join(path.dirname(run.state_file), run.run_id.slice(2, 10), "gate", "review-run", "tracker.json");
  const [opened, openedGate] = [savedState(run), fs.readFileSync(gateFile, "utf8")];
  const bundleEffects = await bundleFindings(run, gate);
  fs.writeFileSync(gateFile, openedGate);
  changeState(run, opened);
  return { ...reviewed, repairEffects, proposalEffects, bundleEffects, emptyGates, gate };
});

const FS_AND_NET_AT = (file) => `- \`${file}\`: fs (lines 1, 2: \`node:fs/promises\`, \`readFile(\`); net (line 2: \`fetch(\`)`;
const LODASH_ROW = "- `package.json`: added lodash ^4.17.21 (dependencies)";
const LISTED = "Changed production files and the capabilities on their changed lines:";

test("P-3.1 the attester and the gate reviewers read the exact files, effects and dependencies of their diff", async () => {
  const { thirdReview, gate, emptyGates } = await mergedBuild();
  assert.equal(sectionFrom(thirdReview.prompt, EFFECTS_HEADING), [
    EFFECTS_HEADING, "Declared effects: not declared (observe-only)", LISTED, "- `src/clean.mjs`: none", FS_AND_NET_AT("src/f3.mjs"), "Dependency changes (new_deps):", LODASH_ROW,
  ].join("\n"));
  assert.match(gate.ac_list, /^- AC-1: /);
  assert.equal(sectionFrom(gate.ac_list, EFFECTS_HEADING), [
    EFFECTS_HEADING, LISTED, "- `src/clean.mjs`: none", ...["src/f1.mjs", "src/f2.mjs", "src/f3.mjs"].map(FS_AND_NET_AT), "Dependency changes (new_deps):", LODASH_ROW,
  ].join("\n"));
  assert.deepEqual(gate.effect_surface.files, ["src/clean.mjs", "src/f1.mjs", "src/f2.mjs", "src/f3.mjs"]);
  assert.deepEqual(gate.effect_surface.undeclared, [], "a wave declares no effects, so none is undeclared");
  assert.deepEqual(gate.effect_surface.new_deps.map(({ name, after: version }) => [name, version]), [["lodash", "^4.17.21"]]);

  const { base } = await openBuild();
  const nothing = { base, head: base, files: [], unscanned_files: [], effects: [], new_deps: [], undeclared: [], undeclared_deps: [] };
  assert.deepEqual(emptyGates.map(({ no_review: none, effect_surface: surface }) => [none, surface]), [[true, nothing], [true, nothing]]);
});

async function reportOf(run, outcome = "complete") {
  D.gateOpen(run);
  const { report } = await D.call("close_impl_run", { run_id: run.run_id, outcome });
  return fs.readFileSync(report, "utf8");
}
const headingsOf = (report) => [...report.matchAll(/^## .*$/gm)].map(([heading]) => heading);

test("P-3.2 the report states the effect surface between the run's own lines and the waves", async () => {
  const { run, rejectedHeads, beforeAnswer } = await mergedBuild();
  const gated = savedState(run);
  const at = (...heads) => `L-2@${heads.map((head) => head.slice(0, 10)).join(",")}`;
  const ANSWERED = [
    "- FLAG L-1/E-1 fs `src/f1.mjs:1`: OK — the step reads a file",
    "- FLAG L-1/E-2 net `src/f1.mjs:2`: OK — the step loads a page",
    `- FLAG ${at(...rejectedHeads)}/E-1 net \`src/f2.mjs:2\`: PROBLEM — the store is local`,
    `- FLAG ${at(laneOf(run, "T-2").last_head_sha)}/E-1 net \`src/f2.mjs:2\`: OK — the store is remote`,
  ];
  const legacy = await reportOf(run);
  changeState(run, gated, (state) => { state.rules = 2; delete state.rules_note; });
  const current = await reportOf(run);

  for (const [report, before] of [[legacy, []], [current, ["## Proof"]]]) {
    assert.deepEqual(headingsOf(report).slice(0, before.length + 4), [...before, "## Effect surface", "## Pull request", "## Waves", "## Lanes"]);
    assert.ok(headingsOf(report).includes("## Evidence by class"));
    const ahead = report.split("## Effect surface")[0].split("## Proof").at(-1);
    assert.deepEqual(["run", "plan", "outcome", "plan_adherence", "repo", "base"].filter((name) => !ahead.includes(`\n- ${name}: `)), [], ahead);
    assert.equal(sectionFrom(report, "## Effect surface"), [
      "## Effect surface",
      "",
      "- pure changed production files: `src/clean.mjs`",
      "- fs: `src/f1.mjs`, `src/f2.mjs`, `src/f3.mjs`",
      "- net: `src/f1.mjs`, `src/f2.mjs`, `src/f3.mjs`",
      "- deps: `package.json` added lodash ^4.17.21 (dependencies)",
      ...ANSWERED,
    ].join("\n"));
  }

  const unreadable = "1".repeat(40);
  changeState(run, gated, (state) => {
    state.base_sha = unreadable;
    state.lanes[0].attest = JSON.parse(beforeAnswer).lanes[0].attest;
    delete state.lanes.at(-1).attest;
  });
  const [, , notMeasured, ...flags] = sectionFrom(await reportOf(run, "aborted"), "## Effect surface").split("\n");
  assert.match(notMeasured, new RegExp(`^- not measured: .*${unreadable}`));
  assert.deepEqual(flags, [
    ...ANSWERED.slice(0, 2), "- FLAG L-1/E-1 fs `src/f1.mjs:1`: UNANSWERED", "- FLAG L-1/E-2 net `src/f1.mjs:2`: UNANSWERED", ...ANSWERED.slice(2),
  ], "a review without a record and a lane without a review, in a report that cannot measure the build");
});

test("P-3.2 a build of two repos that changed the same path reports each repo's own effects, dependencies and answers", async () => {
  const { ws } = makeWorkspace(env.root, "two", ["api", "web"], { recipe: "none", files: BASE_FILES });
  const steps = ["api", "web"].map((repo) => ({ repo, file: "src/price.mjs", effects: "Effects: deps" }));
  const run = await createBuild("two", planText(steps, { repos: true }), { workspace: ws });
  assert.deepEqual(previewOf(path.join(env.root, "two.plan.md"), ws).tasks.map(({ repo }) => repo), ["api", "web"]);
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1", "T-2"] });
  const CHANGES = {
    "T-1": { "src/price.mjs": 'import "node:fs";\n', "tools/run.sh": "true\n", ...WITH_LODASH },
    "T-2": { "src/price.mjs": "export const at = Date.now();\n", "package.json": packageJson({}) },
  };
  for (const [task, files] of Object.entries(CHANGES)) {
    const { lane, rec } = await runByHand(run, task, files);
    assert.equal(boundaryIn(lane), boundary("deps"));
    assert.deepEqual(answers(rec), ["attesting", []]);
    await answerReview(run, lane.lane_id, await assignReview(run, lane.lane_id), `FLAG E-1: OK — ${task} needs it`, fixed(task));
  }
  assert.equal((await D.merge(run)).all_checks_passed, true);
  const gate = await D.call("open_wave_gate", { run_id: run.run_id });
  assert.equal(sectionFrom(gate.ac_list, EFFECTS_HEADING), [
    EFFECTS_HEADING, LISTED,
    "- `api: src/price.mjs`: fs (line 1: `node:fs`)", "- `web: src/price.mjs`: clock (line 1: `Date.now`)",
    "Changed files in a language the scan does not read:", "- `api: tools/run.sh`",
    "Dependency changes (new_deps):", "- `api: package.json`: added lodash ^4.17.21 (dependencies)", "- `web: package.json`: removed left ^1.0.0 (dependencies)",
  ].join("\n"));

  const merged = savedState(run);
  const { bases, merge: { heads } } = JSON.parse(merged).waves[0];
  assert.deepEqual([gate.effect_surface.base, gate.effect_surface.head], [bases, heads]);
  changeState(run, merged, (state) => { state.waves[0].merge.heads = { api: "1".repeat(40), web: null }; });
  const { effect_surface: unmeasured } = await D.call("open_wave_gate", { run_id: run.run_id });
  assert.match(unmeasured.not_measured, /^api: git rev-parse .*; web: no head commit to compare$/);
  changeState(run, merged);

  const report = await reportOf(run);
  assert.match(report, /\n\| web \|.*\|\n\n## Effect surface\n/);
  assert.equal(sectionFrom(report, "## Effect surface"), [
    "## Effect surface",
    "",
    "- pure changed production files: none",
    "- fs: `api: src/price.mjs`",
    "- not scanned (language not read): `api: tools/run.sh`",
    "- deps: `api: package.json` added lodash ^4.17.21 (dependencies)",
    "- FLAG L-1/E-1 fs `api: src/price.mjs:1`: OK — T-1 needs it",
    "- pure changed production files: none",
    "- clock: `web: src/price.mjs`",
    "- deps: `web: package.json` removed left ^1.0.0 (dependencies)",
    "- FLAG L-2/E-1 clock `web: src/price.mjs:1`: OK — T-2 needs it",
  ].join("\n"));
});

test("P-3.3 the command the PR review documents reports the pull request's own effects on a diverged base", () => {
  const skillDir = path.join(PLUGIN_ROOT, "skills/spec-pr-review");
  const skill = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
  const sectionOf = (number) => skill.split(new RegExp(`^## ${number}\\. `, "m"))[1].split(/^## /m)[0];
  const command = /^\s*(node \S*effect-surface\.mjs.*)$/m.exec(sectionOf(1))?.[1];
  assert.ok(command, "section 1 gives the command");
  const pr = initGitRepo(path.join(env.root, "pr/head"), { "src/shared.mjs": 'import "node:fs";\nexport const shared = 1;\n' });
  const commit = (file, text) => {
    write(path.join(pr.dir, file), text);
    pr.git("add", "-A");
    pr.git("commit", "-qm", file);
    return pr.head();
  };
  pr.git("checkout", "-q", "-b", "feature");
  const head = commit("src/own.mjs", "await fetch(url);\n");
  pr.git("checkout", "-q", "main");
  const base = commit("src/shared.mjs", "export const shared = 1;\n");
  const filled = command.replaceAll("<base_dir>", path.dirname(pr.dir)).replaceAll("<baseRefOid>", base).replaceAll("<headRefOid>", head);
  const { status, stdout, stderr } = spawnSync("/bin/sh", ["-c", `${filled} --json`], { encoding: "utf8", env: cleanChildEnv({ CLAUDE_SKILL_DIR: skillDir }) });
  assert.equal(status, 0, stderr);
  const { files, effects, base: comparedWith } = JSON.parse(stdout);
  assert.deepEqual([files, effects.map(({ kind }) => kind)], [["src/own.mjs"], ["net"]]);
  assert.equal(comparedWith, pr.git("merge-base", base, head));
  assert.match(sectionOf(1), /pr-brief\.md.*effect surface/);
  assert.match(sectionOf(8), /effect surface.*pr-brief\.md.*--merge-base/is);
});
