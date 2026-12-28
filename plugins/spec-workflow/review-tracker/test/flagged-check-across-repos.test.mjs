import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { commandRunsFile } from "../bin/check-delta.mjs";
import { cleanChildEnv, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import {
  createNewRulesBuild,
  drivers,
  execRules,
  installFakeDocker,
  makeRepo,
  makeWorkspace,
  recipeFor,
  refused,
  runtimeFor,
  write,
} from "./helpers/realign.mjs";

const env = setupTestEnv("rt-flag-repos-");
putRealGitFirstOnPath();
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);

const FLAGGED = "test/t.test.mjs";
const HELD_BY_FLAG = `pending_review: J-1 ${FLAGGED}`;
const testFile = (...assertions) => [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'test("holds", () => {',
  ...assertions,
  "});",
  "",
].join("\n");
const GOOD_TEST = testFile("  assert.equal(1, 1);", "  assert.equal(2, 2);");
const WEAK_TEST = testFile("  assert.equal(1, 1);");
const REPO_FILES = { [FLAGGED]: GOOD_TEST, "routes.txt": "x\n" };

const MAX_STEPS = 5;
const claimsOfStep = (n) => [`AC-${n}`, `P-${n}.1`, `T-${n}`];
installFakeDocker(env.root, {
  model: { services: Object.fromEntries(["web", "web-api", "web-web"].map((name) => [name, { build: { context: "." } }])) },
  exec: execRules(Array.from({ length: MAX_STEPS }, (_, i) => claimsOfStep(i + 1)).flat()),
});

const TAGGED = [{ pin: "P-6.1", cmd: `node ${FLAGGED}`, runsIn: "web" }];
const THROUGH_WORKSPACE = [
  { pin: "P-6.2", cmd: `node $SPEC_RALPH_WS/web/${FLAGGED}` },
  { pin: "P-6.2", cmd: `node "\${SPEC_RALPH_WS}/web/${FLAGGED}"` },
  { pin: "P-6.2", cmd: `cd "$SPEC_RALPH_WS/web" && node ${FLAGGED}` },
];
const THROUGH_PARENT = [
  { pin: "P-6.3", cmd: `node ../web/${FLAGGED}`, besideLane: true },
  { pin: "P-6.3", cmd: `cd ../web && node ${FLAGGED}`, besideLane: true },
];
const HELD_FORMS = [...TAGGED, ...THROUGH_WORKSPACE, ...THROUGH_PARENT];

const tick = (text) => `\`${text}\``;
const ownFile = (n) => `src/f${n}.mjs`;

// steps[i] is step i + 1: it delivers AC-(i + 1), which has one clause E1, together with step deliveredWith if that is set
function planText(steps, repos) {
  const section = (title, lines) => [`## ${title}`, "", ...lines, ""];
  return [
    "# fixture plan",
    "> Status: APPROVED by user on 2026-12-24",
    "",
    ...(repos ? section("Repos", repos.map((alias) => `- ${tick(alias)} the ${alias} repo`)) : []),
    ...section("Steps", steps.flatMap(({ repo, files = [], dependsOn }, i) => [
      `### Step ${i + 1}. Step ${i + 1}`,
      `Depends on: ${dependsOn ? `step ${dependsOn}` : "none"}`,
      ...(repo ? [`Repo: ${repo}`] : []),
      `Files: ${[ownFile(i + 1), ...files].map(tick).join(", ")}`,
      "",
    ])),
    ...section("AC trace table", [
      "| AC | Delivering step | Verified by |",
      "|---|---|---|",
      ...steps.map(({ cmd, runsIn, deliveredWith }, i) => (cmd
        ? `| AC-${i + 1} | ${[i + 1, deliveredWith].filter(Boolean).join(", ")} | [behavioral_test] [existing] ${runsIn ? `[${runsIn}] ` : ""}${tick(cmd)} |`
        : `| AC-${i + 1} | ${i + 1} | [static_assertion] [new] ${tick(`test -f ${ownFile(i + 1)}`)} |`)),
    ]),
    ...section("Pins", steps.map((_, i) => `- P-${i + 1}.1 [AC-${i + 1}.E1] step ${i + 1} holds`)),
  ].join("\n");
}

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

const executorWriting = (dir, files) => {
  const source = path.join(dir, `executor-${Object.keys(files).length}-${Math.random().toString(36).slice(2)}`);
  for (const [file, text] of Object.entries(files)) write(path.join(source, file), text);
  return `cp -R ${source}/. .`;
};

let builds = 0;
const newDir = () => {
  const dir = path.join(env.root, `b${++builds}`);
  fs.mkdirSync(dir);
  return dir;
};

async function createBuild(dir, place, steps, repos) {
  const claims = steps.flatMap(({ repo, runsIn = repo, deliveredWith }, i) => claimsOfStep(i + 1).slice(0, runsIn === repo && !deliveredWith ? 2 : 3));
  const runtime = runtimeFor(claims);
  for (const check of Object.values(runtime.checks)) check.service = repos ? `web-${repos[0]}` : "web";
  const plan = path.join(dir, "build.plan.md");
  write(plan, planText(steps, repos));
  write(path.join(dir, "build.md"), specText(steps));
  return createNewRulesBuild(tools, dir, { ...place, plan, runtime, params: { lane_iter_cap: 1 } });
}

async function weakenFlaggedTest(dir, run) {
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const { lane, rec } = await D.iterate(run, "T-1", executorWriting(dir, { [ownFile(1)]: "ok\n", [FLAGGED]: WEAK_TEST }));
  assert.deepEqual(rec.integrity_flags?.likely_weakened?.map(({ file }) => file), [FLAGGED], JSON.stringify(rec));
  return lane.lane_id;
}

// T-1 weakens the flagged test in the repo of step 1 and its flag J-1 is open
async function flaggedWorkspaceBuild(steps) {
  const dir = newDir();
  const { ws } = makeWorkspace(dir, "ws", ["api", "web"], { stateDir: env.stateDir, files: REPO_FILES });
  const run = await createBuild(dir, { workspace: ws }, steps, ["api", "web"]);
  return { dir, run, flaggedLane: await weakenFlaggedTest(dir, run) };
}

async function obligationsOf(run) {
  const { contract_obligations: obligations } = await D.call("impl_status", { run_id: run.run_id });
  return Object.fromEntries(obligations.map((obligation) => [obligation.id, obligation]));
}

function assertHeld(obligation, label) {
  assert.equal(obligation.status, "blocked", label);
  assert.ok(obligation.reason.startsWith(HELD_BY_FLAG), `${label}: ${obligation.reason}`);
}

const heldBuilds = new Map();
function buildOfForm(form) {
  if (!heldBuilds.has(form)) {
    heldBuilds.set(form, flaggedWorkspaceBuild([
      { repo: "web", files: [FLAGGED] },
      { repo: "api", dependsOn: 1, cmd: form.cmd, runsIn: form.runsIn },
    ]));
  }
  return heldBuilds.get(form);
}

for (const form of HELD_FORMS) {
  test(`${form.pin} a flag in web holds the api task's AC checked by ${form.runsIn ? `[${form.runsIn}] ` : ""}${form.cmd}`, async () => {
    const { run } = await buildOfForm(form);
    assertHeld((await obligationsOf(run))["AC-2.E1"], form.cmd);
  });
}

const RUNS_WEB_FILE = `node "$SPEC_RALPH_WS/web/${FLAGGED}"`;

async function resolveTasks(run, resolutions) {
  for (const [task, resolution, byTask] of resolutions) {
    await D.call("resolve_task", {
      run_id: run.run_id,
      task_id: task,
      resolution,
      ...(byTask ? { by_task: byTask } : {}),
      reason: "the operator closed it",
    });
  }
}

async function obligationsAfter(steps, resolutions) {
  const { run } = await flaggedWorkspaceBuild([{ repo: "web", files: [FLAGGED] }, ...steps]);
  await resolveTasks(run, resolutions);
  const obligations = await obligationsOf(run);
  assertHeld(obligations["AC-1.E1"], "the flag is open");
  return obligations;
}

const HANDED_ON = [
  { how: "resolved on_base", resolutions: [["T-2", "on_base"]] },
  { how: "superseded by another api task", resolutions: [["T-2", "superseded_by", "T-3"]] },
  { how: "handed on twice, to a task", resolutions: [["T-2", "superseded_by", "T-3"], ["T-3", "superseded_by", "T-4"]] },
  { how: "handed on twice, to the run", resolutions: [["T-2", "superseded_by", "T-3"], ["T-3", "on_base"]] },
];

for (const { how, resolutions } of HANDED_ON) {
  test(`P-6.1 a flag in web still holds the AC of an api task that was ${how}`, async () => {
    const obligations = await obligationsAfter([{ repo: "api", cmd: RUNS_WEB_FILE }, { repo: "api" }, { repo: "api" }], resolutions);
    assertHeld(obligations["AC-2.E1"], how);
  });
}

test("P-6.1 two ACs with the same command are both held when one task takes over the other's check", async () => {
  const obligations = await obligationsAfter(
    [{ repo: "api", cmd: RUNS_WEB_FILE }, { repo: "api", cmd: RUNS_WEB_FILE }],
    [["T-2", "superseded_by", "T-3"]],
  );
  assertHeld(obligations["AC-2.E1"], "the AC handed over");
  assertHeld(obligations["AC-3.E1"], "the AC of the receiving task");
});

test("P-6.1 an AC checked at the merge is held after both tasks that deliver it are resolved on_base", async () => {
  const obligations = await obligationsAfter(
    [{ repo: "api", cmd: RUNS_WEB_FILE, deliveredWith: 3 }, { repo: "api" }],
    [["T-2", "on_base"], ["T-3", "on_base"]],
  );
  assertHeld(obligations["AC-2.E1"], "the merge check");
  assert.notEqual(obligations["AC-3.E1"].status, "blocked");
});

test("P-6.1 the check of a waived task holds nothing, also when another AC has the same command", async () => {
  const obligations = await obligationsAfter(
    [{ repo: "api", cmd: RUNS_WEB_FILE }, { repo: "api", cmd: RUNS_WEB_FILE }],
    [["T-2", "waived"]],
  );
  assert.notEqual(obligations["AC-2.E1"].status, "blocked");
  assertHeld(obligations["AC-3.E1"], "the AC whose check still runs");
});

test("P-6.5 a check handed over that runs only api's own copy is not held", async () => {
  const obligations = await obligationsAfter(
    [{ repo: "api", cmd: `node ${FLAGGED}` }, { repo: "api", cmd: `node "$SPEC_RALPH_WS/api/${FLAGGED}"` }, { repo: "api" }],
    [["T-2", "on_base"], ["T-3", "superseded_by", "T-4"]],
  );
  for (const id of ["AC-2.E1", "AC-3.E1", "AC-4.E1"]) assert.notEqual(obligations[id].status, "blocked", id);
});

async function acceptFlaggedTask(run, flaggedLane) {
  const attest = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: flaggedLane });
  write(attest.output_file, "FLAG J-1: PROBLEM — an assertion was dropped\nATTEST T-1: PARTIAL — restore the assertion\n");
  await D.call("record_lane_attest", { run_id: run.run_id, lane_id: flaggedLane });
  await D.call("resolve_task", { run_id: run.run_id, task_id: "T-1", resolution: "accepted", reason: "ship it" });
}

async function mergeWave(run) {
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged.failing));
  D.gateOpen(run);
}

function putWebBesideLanes(run) {
  const worktrees = path.join(path.dirname(run.state_file), "worktrees");
  fs.symlinkSync(path.join(worktrees, "_merge", "web"), path.join(worktrees, "web"));
}

for (const form of HELD_FORMS) {
  test(`P-6.4 complete is refused over the flag for ${form.runsIn ? `[${form.runsIn}] ` : ""}${form.cmd}`, async () => {
    const { dir, run, flaggedLane } = await buildOfForm(form);
    await acceptFlaggedTask(run, flaggedLane);
    await mergeWave(run);
    if (form.besideLane) putWebBesideLanes(run);
    await D.call("route_wave", { run_id: run.run_id, candidates: ["T-2"] });
    const { lane, rec } = await D.iterate(run, "T-2", executorWriting(dir, { [ownFile(2)]: "ok\n" }));
    assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
    await D.attest(run, lane.lane_id, "T-2", "FIXED");
    await mergeWave(run);
    const message = await refused(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" }));
    const outstanding = message.slice(message.indexOf("contract obligations outstanding:"));
    assert.match(outstanding, /^contract obligations outstanding: .*AC-2\.E1 \(blocked\)/, message);
  });
}

test("P-6.4 complete is refused over the flag after the api task was resolved on_base", async () => {
  const { run, flaggedLane } = await flaggedWorkspaceBuild([
    { repo: "web", files: [FLAGGED] },
    { repo: "api", dependsOn: 1, cmd: RUNS_WEB_FILE },
  ]);
  await acceptFlaggedTask(run, flaggedLane);
  await resolveTasks(run, [["T-2", "on_base"]]);
  await mergeWave(run);
  const message = await refused(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" }));
  const outstanding = message.slice(message.indexOf("contract obligations outstanding:"));
  assert.match(outstanding, /^contract obligations outstanding: .*AC-2\.E1 \(blocked\)/, message);
});

test("P-6.5 a flag in web does not hold api checks that run api's own file with the same path", async () => {
  const commands = [
    `node ${FLAGGED}`,
    `bash -c 'node ${FLAGGED}'`,
    `node "$SPEC_RALPH_WS/api/${FLAGGED}"`,
    `grep -q x "$SPEC_RALPH_WS/web/routes.txt" && node ${FLAGGED}`,
  ];
  const { run } = await flaggedWorkspaceBuild([{ repo: "web", files: [FLAGGED] }, ...commands.map((cmd) => ({ repo: "api", cmd }))]);
  const obligations = await obligationsOf(run);
  assertHeld(obligations["AC-1.E1"], "the flag is open");
  commands.forEach((cmd, i) => assert.notEqual(obligations[`AC-${i + 2}.E1`].status, "blocked", cmd));
});

test("P-6.5 a flag in api does not hold an api task's check tagged for web", async () => {
  const { run } = await flaggedWorkspaceBuild([
    { repo: "api", files: [FLAGGED] },
    { repo: "api", cmd: `node ${FLAGGED}`, runsIn: "web" },
  ]);
  const obligations = await obligationsOf(run);
  assertHeld(obligations["AC-1.E1"], "the flag is open");
  assert.notEqual(obligations["AC-2.E1"].status, "blocked");
});

const FROM_API = { folder: "api", repo: "web" };
const assertRuns = (expected, commands, workspace) => {
  for (const cmd of commands) assert.equal(commandRunsFile(cmd, FLAGGED, workspace), expected, cmd);
};

test("P-6.6 a command in api that reaches the flagged file, or may reach it, names it", () => {
  assertRuns(true, [
    "(cd ../web && node test/t.test.mjs)",
    `bash -c 'cd "$SPEC_RALPH_WS/web" && node test/t.test.mjs'`,
    'W=$SPEC_RALPH_WS/web; node "$W/test/t.test.mjs"',
    'F=test/t.test.mjs; node "../web/$F"',
    "cd $SPEC_RALPH_WS && cd web && node test/t.test.mjs",
    'node "$SPEC_RALPH_WS/$R/test/t.test.mjs"',
    'node "${SPEC_RALPH_WS:-..}/web/test/t.test.mjs"',
    "node ../../elsewhere/test/t.test.mjs",
    "true || cd ../web; node test/t.test.mjs",
    "pnpm -C ../web exec vitest run test/t.test.mjs",
  ], FROM_API);
});

test("P-6.6 a command in api whose paths resolve to other files does not name it", () => {
  assertRuns(false, [
    "node ../web/other/t.test.mjs",
    "cd ../web && node a.mjs && cd ../api && node test/t.test.mjs",
  ], FROM_API);
});

test("P-6.6 a folder that holds the flagged file counts however the command passes it", () => {
  assertRuns(true, [
    "pnpm -C../web exec vitest run test/t.test.mjs",
    "pnpm --dir=$SPEC_RALPH_WS/web exec vitest run test/t.test.mjs",
    "D=../web; pnpm -C $D exec vitest run test/t.test.mjs",
    "cd .. && pnpm -C web exec vitest run test/t.test.mjs",
    "T=test/t.test.mjs bash -c 'pnpm -C ../web exec vitest run $T'",
    "SPEC_RALPH_WS=../web; node $SPEC_RALPH_WS/test/t.test.mjs",
    'node --import "file://$SPEC_RALPH_WS/web/test/t.test.mjs" a.mjs',
  ], FROM_API);
});

test("P-6.6 a directory option with its value attached counts when it leads to the flagged file", () => {
  assertRuns(true, [
    "pnpm -C./../web exec vitest run test/t.test.mjs",
    'pnpm -C"./../web" exec vitest run test/t.test.mjs',
    "make -C./../web test TEST_FILE=test/t.test.mjs",
    "cd .. && make -Cweb test TEST_FILE=test/t.test.mjs",
  ], FROM_API);
});

test("P-6.6 a directory option that leads through the workspace root's parent counts", () => {
  assertRuns(true, [
    'env -C "$SPEC_RALPH_WS/.." node --test _merge/web/test/t.test.mjs',
    'env -C "${SPEC_RALPH_WS}/../_merge/web" node --test test/t.test.mjs',
    'make --directory="$SPEC_RALPH_WS/../_merge/web" test TEST_FILE=test/t.test.mjs',
  ], FROM_API);
});

test("P-6.6 a quoted path with a space and an expansion in it counts", () => {
  assertRuns(true, [
    'F=test/t.test.mjs; node "../clients/site checkout/$F"',
    'F=test/t.test.mjs; node "$SPEC_RALPH_WS/clients/site checkout/$F"',
    'F=test/t.test.mjs; node "${SPEC_RALPH_WS}/clients/site checkout/$F"',
    'pnpm -C "../clients/site checkout/$PKG" exec vitest run test/t.test.mjs',
    "TEST_FILE=test/t.test.mjs bash -c 'make -C \"../clients/site checkout\" test'",
  ], { folder: "api", repo: "clients/site checkout" });
});

test("P-6.6 a parent folder spelled with quotes, a backslash or a line continuation leaves the repo", () => {
  assertRuns(true, [
    String.raw`node .\./web/test/t.test.mjs`,
    "cd .'.'/web && node test/t.test.mjs",
    "node .\\\n./web/test/t.test.mjs",
  ], FROM_API);
});

test("P-6.6 a word that is not worked out counts once the shell has left its repo", () => {
  assertRuns(true, [
    "cd .. && pnpm -C $D exec vitest run test/t.test.mjs",
    'RUN="pnpm -C web exec vitest run"; cd .. && $RUN test/t.test.mjs',
    "TEST_FILE=test/t.test.mjs bash -c 'make -C./../web test'",
    "pnpm -C ../web/src exec vitest run ../test/t.test.mjs",
  ], FROM_API);
});

test("P-6.6 options and paths worked out to other places do not count", () => {
  assertRuns(false, [
    "cd .. && grep -q x web/routes.txt && node --test api/test/t.test.mjs",
    'grep -q x "$SPEC_RALPH_WS/web/routes.txt" >/dev/null 2>&1 && node --test test/t.test.mjs',
    'test -f "../clients/my lib/routes.txt" && node test/t.test.mjs',
    "pnpm -C ../lib build && node test/t.test.mjs",
    "node ../api/test/t.test.mjs:12",
  ], FROM_API);
});

test("P-6.6 a command that starts in the flag's repo or in the workspace root is followed from there", () => {
  assertRuns(true, ["node test/t.test.mjs", "cd ../api && node ../web/test/t.test.mjs"], { folder: "web", repo: "web" });
  assertRuns(false, ["cd ../api && node test/t.test.mjs"], { folder: "web", repo: "web" });
  assertRuns(true, ["node web/test/t.test.mjs", "cd web && node test/t.test.mjs"], { folder: ".", repo: "web" });
  assertRuns(false, ["node api/test/t.test.mjs", "cd api && node test/t.test.mjs"], { folder: ".", repo: "web" });
});

test("P-6.7 the flagged task and the tasks of its repo that list the file are held, an api task that lists the path is not", async () => {
  const { run } = await flaggedWorkspaceBuild([
    { repo: "web", files: [FLAGGED] },
    { repo: "api", cmd: `node ${FLAGGED}`, runsIn: "web" },
    { repo: "web", files: [FLAGGED] },
    { repo: "api", files: [FLAGGED] },
  ]);
  const obligations = await obligationsOf(run);
  assertHeld(obligations["AC-1.E1"], "the flagged task");
  assertHeld(obligations["AC-2.E1"], "the api task's check tagged for web");
  assertHeld(obligations["AC-3.E1"], "the second web task");
  assert.notEqual(obligations["AC-4.E1"].status, "blocked");
});

test("P-6.8 a single-repo build holds the checks it held before", async () => {
  const dir = newDir();
  const repo = makeRepo(dir, "repo", { stateDir: env.stateDir, files: REPO_FILES });
  const run = await createBuild(dir, { repo }, [
    { files: [FLAGGED] },
    { cmd: "cd ../x && node t.test.mjs" },
    { cmd: "node ../x/t.test.mjs" },
  ]);
  await weakenFlaggedTest(dir, run);
  const obligations = await obligationsOf(run);
  assertHeld(obligations["AC-2.E1"], "cd ../x && node t.test.mjs");
  assert.notEqual(obligations["AC-3.E1"].status, "blocked");
});

test("P-6.8 a single-repo build does not hold the AC of a task resolved on_base, as before", async () => {
  const dir = newDir();
  const repo = makeRepo(dir, "repo", { stateDir: env.stateDir, files: REPO_FILES });
  const run = await createBuild(dir, { repo }, [{ files: [FLAGGED] }, { cmd: `node ${FLAGGED}` }]);
  await weakenFlaggedTest(dir, run);
  assertHeld((await obligationsOf(run))["AC-2.E1"], "before it is resolved");
  await resolveTasks(run, [["T-2", "on_base"]]);
  assert.notEqual((await obligationsOf(run))["AC-2.E1"].status, "blocked");
});

test("P-6.8 the matcher without a workspace keeps its results", () => {
  assertRuns(true, [
    "node test/t.test.mjs",
    'node "test/t.test.mjs"',
    "cd test && node t.test.mjs",
    "(cd pkg && node t.test.mjs)",
    "bash -c 'node test/t.test.mjs'",
    'F=test/t.test.mjs; node "$F"',
    "cd $X && node t.test.mjs",
    "cd ../x && node t.test.mjs",
    "node --test test/t.test.mjs --test-name-pattern=a",
    "npm test -- test/t.test.mjs",
    "echo test/t.test.mjs",
  ]);
  assertRuns(false, [
    "node ../x/t.test.mjs",
    "node other/t.test.mjs",
    "cd other && node t.test.mjs",
    "node test/other.test.mjs",
    "node test/xt.test.mjs",
    "exit 0; node test/t.test.mjs",
  ]);
});

test("P-6.9 an alias mapped to a deeper folder is matched by that folder", async () => {
  const dir = newDir();
  const ws = path.join(dir, "ws");
  write(path.join(ws, ".spec-workspace.json"), { id: "ws", repos: { web: "clients/site" } });
  const repoOptions = (alias) => {
    const { compose, services } = recipeFor({ compose: { services: { [`web-${alias}`]: { build: { context: "." } } } }, services: [`web-${alias}`] });
    return { stateDir: env.stateDir, files: REPO_FILES, recipeOverrides: { compose, services } };
  };
  makeRepo(ws, "api", repoOptions("api"));
  makeRepo(path.join(ws, "clients"), "site", repoOptions("web"));
  const run = await createBuild(dir, { workspace: ws }, [
    { repo: "web", files: [FLAGGED] },
    { repo: "api", cmd: `node "$SPEC_RALPH_WS/clients/site/${FLAGGED}"` },
    { repo: "api", cmd: `node "$SPEC_RALPH_WS/api/${FLAGGED}"` },
  ], ["api", "web"]);
  await weakenFlaggedTest(dir, run);
  const obligations = await obligationsOf(run);
  assertHeld(obligations["AC-2.E1"], "the path in clients/site");
  assert.notEqual(obligations["AC-3.E1"].status, "blocked");
});

function statusesWithoutRunners(run) {
  const server = fileURLToPath(new URL("../server", import.meta.url));
  const copy = path.join(newDir(), "server");
  const modules = path.join(server, "node_modules");
  fs.cpSync(server, copy, { recursive: true, filter: (from) => from !== modules });
  fs.symlinkSync(modules, path.join(copy, "node_modules"));
  fs.symlinkSync(path.join(server, "../companions"), path.join(copy, "../companions"));
  write(path.join(copy, "../bin/check-delta.mjs"), fs.readFileSync(path.join(server, "../bin/check-delta.mjs"), "utf8"));
  const script = `
    const { tools } = await import(${JSON.stringify(path.join(copy, "review-tracker.mjs"))});
    const { contract_obligations } = await tools.impl_status.run({ run_id: ${JSON.stringify(run.run_id)} });
    console.log(JSON.stringify(Object.fromEntries(contract_obligations.map(({ id, status }) => [id, status]))));
    process.exit(0);`;
  const childEnv = cleanChildEnv();
  delete childEnv.SPEC_RALPH_SERVER_ROOT;
  const ran = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: childEnv });
  assert.equal(ran.status, 0, ran.stderr);
  return JSON.parse(ran.stdout.trim().split("\n").at(-1));
}

test("P-6.5 a server without the runners in bin/ matches by name only a command that can leave its repo", async () => {
  const { run } = await flaggedWorkspaceBuild([
    { repo: "web", files: [FLAGGED] },
    { repo: "api", cmd: `node ${FLAGGED}` },
    { repo: "api", cmd: `node "$SPEC_RALPH_WS/web/${FLAGGED}"` },
    { repo: "api", cmd: `node "$SPEC_RALPH_WS/api/${FLAGGED}"` },
  ]);
  const statuses = statusesWithoutRunners(run);
  assert.notEqual(statuses["AC-2.E1"], "blocked");
  assert.equal(statuses["AC-3.E1"], "blocked");
  assert.equal(statuses["AC-4.E1"], "blocked");
});
