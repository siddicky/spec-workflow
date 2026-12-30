import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { diffFacts, runGroup } from "../bin/lane-iter.mjs";
import { runMutations } from "../bin/mutation-run.mjs";
import { runTwins, runWithReport } from "../bin/twin-run.mjs";
import { LEFT_OUT, filesOf, launchIdentity, recordedRow } from "../server/check-identity.mjs";
import { KNOWN_PLAYWRIGHT_CLAIM_SHA256, buildPhpAssertArgv, buildPlaywrightRunnerArgv } from "../server/runtime-proof-batch.mjs";
import { containerEnvironment, containerRuns, lifecycleOn, reportLines, runsOf, runsOfTry } from "../server/test-lifecycle.mjs";
import { TRACKER_ROOT, putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { claimsOf, createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeRepo, planText, read, receiptsOf, refused, runtimeFor, write } from "./helpers/realign.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-lifecycle-records-");
putRealGitFirstOnPath();

const { tools } = await import("../server/review-tracker.mjs");
const { deploymentStore } = await import("../server/orbstack.mjs");
const D = drivers(tools);
const VERIFY = "test -f README.md";
const PINS = ["P-1.1", "P-1.2", "P-1.3"];
const CLAIMS = ["AC-2", ...claimsOf({ steps: 1, verification: [VERIFY] }), ...PINS];
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });

const BY_DEFAULT = { test_lifecycle: undefined };
let builds = 0;

async function startBuild({ plan, claims, files, params = BY_DEFAULT, tasks = ["T-1"], setup_cmds = ["true"] }) {
  const name = `records-${++builds}`;
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files, recipeOverrides: { setup_cmds } });
  const planFile = path.join(T.root, `${name}.plan.md`);
  write(planFile, plan);
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan: planFile, runtime: runtimeFor(claims), params });
  await D.call("route_wave", { run_id: run.run_id, candidates: tasks });
  return { ...run, repo, planFile };
}

/** One recorded try of `task` whose executor writes `files` and hands over `twins`. `meanwhile` runs beside the lane. */
async function recordTry(run, files, { twins = {}, task = "T-1", meanwhile = () => {} } = {}) {
  const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  const twinFiles = Object.entries(twins).map(([pin, edits]) => [path.join(path.dirname(lane.qa_dir), "twins", `${pin}.json`), JSON.stringify({ edits })]);
  const executor = path.join(T.root, `executor-${lane.attempt_id}.mjs`);
  write(executor, `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
for (const [file, text] of ${JSON.stringify([...Object.entries(files), ...twinFiles])}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
`);
  fs.chmodSync(executor, 0o755);
  await Promise.all([D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor }), meanwhile()]);
  const answer = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  const [stored] = read(run.state_file).lanes.find(({ id }) => id === lane.lane_id).history;
  return { lane, executor, answer, stored, result: read(path.join(lane.out_dir, "result.json")) };
}

const recordFieldsOf = (receipt) => ["duration_ms", "started_at", "stage", "files", "executions"].filter((field) => field in receipt);
const RERUN = { without: "web", exit: 0, timed_out: false, gone: true, run: "rerun-1", stage: "merge", cmd: VERIFY, started_at: "2026-12-29T00:00:00.000Z", duration_ms: 7, files: { tree: "t", loose: "l" }, environment_fingerprint: "e" };

const commitAll = (repo, files) => {
  for (const [file, content] of Object.entries(files)) {
    if (content === null) fs.rmSync(path.join(repo, file));
    else write(path.join(repo, file), content);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", "change");
  return git(repo, "rev-parse", "HEAD");
};
const treeAt = (repo, commit) => git(repo, "rev-parse", `${commit}^{tree}`);

const CHECK = "node --test test/adult.test.mjs";
const ADULT_PLAN = `# Tell adults
> Status: APPROVED by user on 2026-12-29

## Steps

1. **Tell adults.**
   Files: \`src/adult.mjs\`, \`test/adult.test.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`${CHECK}\` |
| AC-2 | 1 | [behavioral_test] [new] \`${CHECK}\` |

## Verification

- \`${VERIFY}\`

## Pins

- P-1.1 a person of 18 is an adult
  Wrong answer: 18 is too young
- P-1.2 a person of 17 is no adult
  Wrong answer: 17 is enough
- P-1.3 nobody has to be 19
  Wrong answer: 18 is too young
`;
const fromAge = (age) => [{ file: "src/adult.mjs", before: ">= 18", after: `>= ${age}` }];

/** One merge of a workspace of the repos a and b, whose lanes each add new.txt. The first check fails with the change of a only. */
async function mergeWorkspace(name, testLifecycle) {
  const root = path.join(T.root, name);
  const repos = ["a", "b"].map((alias) => {
    const repo = makeRepo(path.join(root, "checkouts"), alias, { recipe: "none" });
    const base = git(repo, "rev-parse", "HEAD");
    git(repo, "branch", "integration");
    git(repo, "checkout", "-q", "-b", "lane");
    commitAll(repo, { "new.txt": `${alias}\n`, ...(alias === "a" && { "package.json": "{}\n" }) });
    return { alias, repo, base, worktree: path.join(root, "ws", alias), branch: "integration", lanes: [{ id: `L-${alias}`, branch: "lane" }] };
  });
  const verification = ["SR_REPO=a test ! -e new.txt", "test -d a"].map((cmd) => ({ cmd }));
  write(path.join(root, "manifest.json"), { wave: 1, lanes: [], repos, setup: [{ cmd: "true" }], baseline: true, checks: { verification }, ...(testLifecycle && { test_lifecycle: true }) });
  await new Promise((resolve, reject) => spawn(process.execPath, [path.join(TRACKER_ROOT, "bin", "wave-merge.mjs"), "--manifest", path.join(root, "manifest.json"),
    "--out-dir", path.join(root, "out"), "--path-env", process.env.PATH, "--workspace-root", path.join(root, "ws")], { stdio: "ignore" }).on("error", reject).on("exit", resolve));
  return { repos, result: read(path.join(root, "out", "result.json")) };
}

const adults = await startBuild({ setup_cmds: [], plan: ADULT_PLAN, claims: CLAIMS, files: { "src/adult.mjs": "export const adult = () => null;\n" } });
const testCase = (name) => `test("${name}", () => {\n  check("${name}");\n});\n`;
const [grows, shrinks] = ["grows", "shrinks"].map((name) => (language) => `test/${name}.test.${language}`);
const LANGUAGES = ["mjs", "lua"];
const languageFiles = Object.fromEntries(LANGUAGES.flatMap((language) => [[grows(language), testCase("a")], [shrinks(language), testCase("b") + testCase("c")]]));
let besideTheTry;
let offBuild;
let otherTries;
const tryOtherBuilds = async () => {
  const languageBuild = await startBuild({ plan: planText({ steps: 2 }), claims: claimsOf({ steps: 2 }), files: languageFiles, tasks: ["T-1", "T-2"] });
  const languageTries = LANGUAGES.map((language, i) => {
    const change = { [grows(language)]: testCase("a") + testCase("d") + testCase("e"), [shrinks(language)]: testCase("b"), [`src/f${i + 1}.txt`]: "1\n2\n3\n" };
    return recordTry(languageBuild, change, { task: `T-${i + 1}` });
  });
  offBuild = await startBuild({ plan: planText({ steps: 1 }), claims: claimsOf({ steps: 1 }), files: {}, params: { test_lifecycle: false, health_audit: "flagged" } });
  otherTries = await Promise.allSettled([recordTry(offBuild, { "src/f1.txt": "1\n" }), ...languageTries]);
};

const flagRuns = async () => {
  const repo = makeRepo(T.root, "flag", { recipe: "none" });
  const base = git(repo, "rev-parse", "HEAD");
  const headSha = commitAll(repo, {
    "src/flag.mjs": "export const flag = () => true;\nexport const other = () => true;\n",
    "test/flag.test.mjs": 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { flag } from "../src/flag.mjs";\ntest("flag", () => assert.equal(flag(), true));\n',
    "test/red.test.mjs": 'import test from "node:test";\ntest("red", () => { throw new Error("red"); });\n',
    "test/slow.test.mjs": 'import test from "node:test";\ntest("slow", { timeout: 5 }, () => new Promise((resolve) => setTimeout(resolve, 200)));\n',
  });
  const checkOf = (name) => [{ ac: "AC-1", cmd: `node --test test/${name}.test.mjs`, check_kind: "behavioral_test" }];
  const options = { repo, worktree: repo, base, headSha, pathEnv: process.env.PATH, outDir: path.join(T.root, "flag-out"), checkTimeoutSec: 60, setupTimeoutSec: 60 };
  const twins = { ...options, checks: checkOf("flag"), dir: path.join(T.root, "no-twins"), twins: [{ pin: "P-1", ac: "AC-1", cmd: checkOf("flag")[0].cmd, files: ["src/flag.mjs"] }] };
  const [[bare], [listed]] = [await runTwins(twins), await runTwins({ ...twins, testLifecycle: true })];
  const conflict = await runMutations({ ...options, checks: checkOf("flag"), conflict: true, testLifecycle: true });
  const runSlow = (kind, more) => runWithReport(checkOf("slow")[0], { cwd: repo, logs: T.root, kind, pathEnv: process.env.PATH, timeoutSec: 60, ...more });
  const [red, ...slow] = await Promise.all([runMutations({ ...options, checks: checkOf("red"), testLifecycle: true }), runSlow("slow"), runSlow("slow-fails", { timeoutsFail: true })]);
  const unrecorded = await runMutations({ ...options, checks: checkOf("flag") });
  return { checkOf, options, bare, listed, conflict, red, slow, unrecorded };
};

const groupRuns = Promise.all([["exit 3", 20], ["kill -TERM $$", 20], ["exec sleep 20", 0.1]].map(async ([script, timeoutSec], i) => {
  const started = performance.now();
  const run = await runGroup("/bin/sh", ["-c", script], { cwd: T.root, stdout: path.join(T.root, `group-${i}.log`), timeoutSec });
  return { ...run, took: performance.now() - started };
}));
const workspaceMerges = Promise.allSettled([mergeWorkspace("ws-on", true), mergeWorkspace("ws-off", false)]);
const adultsTry = await recordTry(adults, {
  "src/adult.mjs": "export const adult = (age) => age >= 18;\n",
  "test/adult.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { adult } from "../src/adult.mjs";
test("adults", () => assert.deepEqual([17, 18, 19].map(adult), [false, true, true]));
`,
}, { twins: { "P-1.1": fromAge(19), "P-1.2": fromAge(17), "P-1.3": fromAge(19) }, meanwhile: async () => { besideTheTry = await Promise.allSettled([tryOtherBuilds(), flagRuns()]); } });
const stateOfTry = read(adults.state_file);
const review = await D.call("assign_lane_attest", { run_id: adults.run_id, lane_id: adultsTry.lane.lane_id });
write(review.output_file, [...PINS.map((pin) => `TWIN ${pin}: OK — the edit gives the wrong answer`), "ATTEST T-1: FIXED — read the diff and ran it", ""].join("\n"));
await D.call("record_lane_attest", { run_id: adults.run_id, lane_id: adultsTry.lane.lane_id });
const mergeStarted = performance.now();
await within({ SPEC_RALPH_EXECUTOR_CMD: adultsTry.executor }, () => D.assignMerge(adults));
const stateOfMerge = read(adults.state_file);
const { result_path: mergeResult } = stateOfMerge.waves[0].merge_assigned;
const resultOfMerge = read(mergeResult);
// what the runner says in a workspace of a check that newly fails
resultOfMerge.verification[0].attribution = { changed: ["web"], introduced_by: ["web"], method: "bisect", reruns: [RERUN] };
write(mergeResult, resultOfMerge);
const merged = await D.call("record_wave_merge", { run_id: adults.run_id });
const mergeTook = performance.now() - mergeStarted;

const ORACLE = { path: "tests/test_bug.py", sha256: "0".repeat(64) };
/** A deployment of run `run` whose `docker` is a short script: it knows one claim, the timed Vitest files a to d, the pin P-1.1 of a claim wrapper, one PHP and one pytest run. */
function containerStore(run, target = "lane:L-1", settings = {}) {
  const deployment_id = "a".repeat(32);
  const dir = path.join(T.stateDir, "orbstack", run, deployment_id);
  write(path.join(dir, "deployment.json"), { deployment_id, project: "specwf-test", status: "ready", target, source: { digest: "source-1" },
    recipe_digest: "recipe-1", environment_sha256: "e".repeat(64), overlay: { [ORACLE.path]: ORACLE.sha256 }, ...settings });
  const list = path.join(dir, "changed-files.txt");
  write(list, "a.txt\n");
  write(path.join(dir, "compose.json"), { services: { web: { image: "web", volumes: [{ type: "bind", source: list, target: "/spec-ralph/changed-files.txt" }] } } });
  write(path.join(dir, "source", ORACLE.path), "def test_bug():\n    assert True\n");
  const bin = path.join(T.root, "short-docker");
  write(path.join(bin, "docker"), `#!/bin/sh
here=\${0%/*}
case "$*" in
  *" inspect "*) echo "c-web sha256:image";;
  *" ps --all "*) echo '[{"ID":"c-web","Service":"web","State":"running","Health":"healthy"}]';;
  *" echo ok") echo ok;;
  *__SR_CLAIM_PROBE__*) echo "__SR_CLAIM_PROBE__ /usr/local/bin/claim $(cat "$here/claim-digest") 1";;
  *"playwright test"*) echo '{"config":{"rootDir":"/app/web"},"errors":[],"specs":[{"title":"P-1.1 it holds","tests":[{"status":"expected","expectedStatus":"passed","results":[{"status":"passed","duration":1}]}]}]}';;
  *" claim e2e P-1.1") echo "P-1.1: pass";;
  *" php "*) echo "1 assertions, 0 failures";;
  *"vitest run"*)
    tests=
    for timed in a:300 b:500 c:100 d:200; do
      case "$*" in *"\${timed%:*}.test.ts"*) tests="$tests,{\\"name\\":\\"\${timed%:*}.test.ts\\",\\"status\\":\\"passed\\",\\"startTime\\":0,\\"endTime\\":\${timed#*:},\\"assertionResults\\":[{\\"status\\":\\"passed\\"}]}";; esac
    done
    echo "{\\"testResults\\":[\${tests#,}]}";;
  *" sha256sum "*) cat "$here/oracle";;
  *" readlink "*) echo /app/${ORACLE.path};;
  *" cat "*) echo "cat: no such file" >&2; exit 1;;
  *pytest*) if [ -e "$here/vanishes" ]; then rm "$here/oracle"; fi; echo "1 passed in 0.02s";;
esac
`);
  fs.chmodSync(path.join(bin, "docker"), 0o755);
  const store = deploymentStore(T.stateDir);
  const claim = { deployment_id, service: "web", expected: "ok", observation: "it holds" };
  return {
    bin,
    list,
    check: (params, batch) => store.check(run, { ...claim, claim: "AC-1", ...params }, undefined, batch),
    prewarm: (checks, batch) => store.prewarmFileBatch(run, { deployment_id, service: "web", checks }, batch),
    repro: async () => (await store.runRepro(run, { deployment_id, task: "T-1", id: "R-1", oracle: ORACLE, service: "web", cmd: "pytest tests/test_bug.py", phase: "fix", attempt: 1 })).receipt,
  };
}

async function within(env, run) {
  const before = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  try {
    return await run();
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("P-1.1 every run of a try and a merge is stored with its duration, its stage and the files it ran on", async (t) => {
  assert.equal(adultsTry.answer.all_passed, true, JSON.stringify(adultsTry.answer.failing));
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged.failing));
  const { result } = adultsTry;
  const state = read(adults.state_file);
  const { merge } = state.waves[0];
  const assertRecorded = (rows, stage, commit) => {
    assert.ok(rows.length > 0, `no run of the stage ${stage}`);
    for (const row of rows) {
      assert.ok(Number.isInteger(row.duration_ms) && row.duration_ms >= 0, JSON.stringify(row));
      assert.equal(row.stage, stage);
      assert.equal(row.files.tree, treeAt(adults.repo, commit));
      for (const digest of [row.files.loose, row.environment_fingerprint]) assert.match(digest, /^[0-9a-f]{64}$/);
      assert.equal(new Date(row.started_at).toISOString(), row.started_at);
    }
  };
  assertRecorded(result.base_checks, "base", result.base_sha);
  assertRecorded(state.lanes[0].base_checks, "base", result.base_sha);
  assertRecorded(result.checks, "lane", result.head_sha);
  assertRecorded(result.twins.flatMap(({ runs }) => runs), "twin", result.head_sha);
  assertRecorded([...result.mutation.checks, ...result.mutation.rows.flatMap(({ runs }) => runs)], "mutation", result.head_sha);
  assertRecorded(state.verification_baseline.checks, "baseline", state.base_sha);
  assertRecorded(merge.verification, "merge", merge.head_sha);
  assertRecorded(merge.local_checks, "merge", merge.head_sha);
  assert.deepEqual(merge.local_checks.map(({ ac }) => ac), ["AC-1", "AC-2"]);
  assert.equal(merge.local_checks[0].run, merge.local_checks[1].run, "two criteria with one check share its run");

  const startOf = ({ files, environment_fingerprint }) => ({ files, environment_fingerprint });
  assert.deepEqual(startOf(merge.local_checks[0]), startOf(result.checks[0]), "a merge check repeats the lane's check on the same files");
  for (const { runs: [control, , confirm] } of result.twins) {
    assert.deepEqual(startOf(confirm), startOf(control), "where the harness keeps a report makes no difference");
    assert.notEqual(control.environment_fingerprint, result.checks[0].environment_fingerprint, "a twin is asked for a report");
  }

  const [tooHigh, tooLow, tooHighAgain] = result.twins.map(({ runs }) => runs.find(({ kind }) => kind === "patched").files);
  assert.notDeepEqual(tooHigh, tooLow);
  assert.deepEqual(tooHigh, tooHighAgain);

  for (const { runs } of result.twins) assert.deepEqual(runs.map(({ kind }) => kind), ["control", "patched", "confirm"]);
  assert.equal(new Set(result.twins.map(({ runs }) => runs[0].run)).size, 1, "the twins of one check share its control run");
  assert.deepEqual(merge.verification[0].attribution.reruns, [RERUN]);

  assert.ok(Number.isInteger(otherTries[1].value.result.setup[0].duration_ms));
  const { runs } = adultsTry.stored;
  assert.deepEqual([...new Set(runs.map(({ stage }) => stage))], ["base", "lane", "twin", "mutation"]);
  for (const run of runs) assert.ok(run.cmd && run.environment && run.started_at, JSON.stringify(run));

  const claims = receiptsOf(T.stateDir, adults.run_id).filter(({ target }) => target.startsWith("merge:"));
  assert.ok(claims.length > 0);
  for (const { duration_ms, stage, files, source } of claims) {
    assert.ok(Number.isInteger(duration_ms) && duration_ms >= 0 && duration_ms <= mergeTook, `${duration_ms} ms in a merge of ${mergeTook} ms`);
    assert.equal(stage, "merge");
    assert.deepEqual(files, { source: source.digest });
  }
  const inContainers = receiptsOf(T.stateDir, adults.run_id).flatMap(({ executions, target }) => executions.map(({ run }) => [run, target.split(":")[0]]));
  assert.deepEqual(new Map(state.container_runs.map(({ run, stage }) => [run, stage])), new Map(inContainers));

  await t.test("a timeout, a signal and a check that never ran", async () => {
    const runs = await groupRuns;
    assert.deepEqual(runs.map(({ exit, timed_out }) => [exit, timed_out]), [[3, false], [143, false], [124, true]]);
    for (const { duration_ms, took, timed_out } of runs) assert.ok(Number.isInteger(duration_ms) && duration_ms <= took && duration_ms >= (timed_out ? 90 : 0), `${duration_ms} ms of ${took} ms`);
    const recorded = { exit: 0, run: "run-1", stage: "lane", started_at: "now", duration_ms: 0, files: { tree: "t", loose: "l" }, environment_fingerprint: null };
    assert.deepEqual(recordedRow(recorded), recorded);
    assert.deepEqual([recordedRow({ exit: 0, duration_ms: 5 }), recordedRow({ not_run: true })], [{ exit: 0 }, { not_run: true }]);
  });

  await t.test("a workspace's checks name the files of every repo, and a rerun without one repo's change those it ran on", async () => {
    const [{ value: on }, { value: off }] = await workspaceMerges;
    const trees = ({ files: { siblings, ...own } }) => ({ ...("tree" in own && { own: own.tree }), siblings: Object.fromEntries(Object.entries(siblings).map(([alias, { tree }]) => [alias, tree])) });
    const [a, b] = on.repos.map(({ repo, base, branch }) => ({ before: treeAt(repo, base), after: treeAt(repo, branch) }));
    const [inA, inRoot] = on.result.verification;
    assert.deepEqual(on.result.baseline.map(trees), [{ own: a.before, siblings: { b: b.before } }, { siblings: { a: a.before, b: b.before } }]);
    assert.deepEqual(trees(inA), { own: a.after, siblings: { b: b.after } });
    assert.deepEqual(Object.keys(inRoot.files), ["siblings"]);
    assert.deepEqual(inA.attribution.introduced_by, ["a"]);
    assert.deepEqual(inA.attribution.reruns.map((row) => [row.without, row.stage, row.cmd, Number.isInteger(row.duration_ms), row.started_at > inA.started_at, trees(row)]), [
      ["a", "merge", inA.cmd, true, true, { own: a.before, siblings: { b: b.after } }],
      ["b", "merge", inA.cmd, true, true, { own: a.after, siblings: { b: b.before } }],
    ]);
    const [withoutA, withoutB] = inA.attribution.reruns.map(({ environment_fingerprint }) => environment_fingerprint);
    assert.deepEqual([withoutA, withoutB], [on.result.baseline[0].environment_fingerprint, inA.environment_fingerprint]);
    assert.match(inRoot.environment_fingerprint, /^[0-9a-f]{64}$/);
    assert.notEqual(withoutA, withoutB, "a changes its package.json");
    assert.deepEqual([on, off].map((merge) => Number.isInteger(merge.result.setup[0].duration_ms)), [true, false]);
    for (const row of [...off.result.baseline, ...off.result.verification]) assert.deepEqual([row.run, row.stage, row.files, row.duration_ms], [undefined, undefined, undefined, undefined]);
    for (const rerun of off.result.verification[0].attribution.reruns) assert.deepEqual(Object.keys(rerun), ["without", "exit", "timed_out", "log", "gone"]);
  });

  await t.test("a receipt has the time of the steps it ran itself, and a shared run its owner's", async () => {
    const runId = "i-00000000-0000-0000-0000-000000000001";
    const box = containerStore(runId);
    const { check, prewarm, repro } = box;
    await within({ PATH: `${box.bin}${path.delimiter}${process.env.PATH}` }, async () => {
      const started = performance.now();
      const argv = ["echo", "ok"];
      const alone = await check({ argv });
      assert.deepEqual([alone.outcome, alone.stage, alone.files, "observation_log" in alone], ["verified", "lane", { source: "source-1" }, false]);
      const unlogged = await within({ TMPDIR: path.join(T.root, "no-such-folder") }, () => check({ argv }));
      assert.deepEqual([unlogged.outcome, unlogged.observation_log, Number.isInteger(unlogged.duration_ms)], ["verified", "unavailable", true]);

      const unobserved = await within({ TMPDIR: path.join(T.root, "no-such-folder") }, () => check({ argv, lifecycle: true }));
      assert.deepEqual([unobserved.outcome, Number.isInteger(unobserved.duration_ms), typeof unobserved.started_at], ["blocked", true, "string"], "the command ended before its log failed");

      const ofReview = (settings) => containerStore("i-00000000-0000-0000-0000-000000000002", "run:1", settings).check({ argv });
      const [noBuild, onBuild] = [await ofReview(), await ofReview({ test_lifecycle: true })];
      assert.deepEqual([recordFieldsOf(noBuild), onBuild.stage, onBuild.executions.length], [[], null, 1]);

      const batch = new Map();
      const first = await check({ argv }, batch);
      const second = await check({ argv, claim: "AC-2" }, batch);
      assert.deepEqual([second.reused_from, second.started_at, second.duration_ms, second.executions], [first.evidence_id, first.started_at, first.duration_ms, first.executions]);
      assert.deepEqual(first.executions.map(({ service, cmd, stage, files, duration_ms }) => ({ service, cmd, stage, files, duration_ms })),
        [{ service: "web", cmd: argv, stage: "lane", files: first.files, duration_ms: first.duration_ms }]);

      const runVitest = (...names) => check({ runner: "vitest", files: names.map((name) => `${name}.test.ts`) }, batch);
      const [both, more, again] = [await runVitest("a", "b"), await runVitest("b", "c", "d"), await runVitest("b")];
      const vitestRuns = () => containerRuns(receiptsOf(T.stateDir, runId)).filter(({ cmd }) => cmd.includes("vitest"));
      const [ab, cd] = vitestRuns();
      assert.equal(vitestRuns().length, 2, "three claims were served by two processes");
      assert.deepEqual([both, more, again].map(({ duration_ms }) => duration_ms), [ab.duration_ms, ab.duration_ms + cd.duration_ms, ab.duration_ms]);
      const [[a, b], [bAgain, c, d]] = [both, more].map(({ file_proofs }) => file_proofs.map(({ batch_execution_id }) => batch_execution_id));
      assert.deepEqual([a, bAgain, d], [b, b, c], "files that one process served name it");
      assert.ok(b && c && b !== c);
      await check({ runner: "vitest", files: ["a.test.ts", "b.test.ts"] }, new Map());
      assert.deepEqual([vitestRuns().length, vitestRuns()[2].cmd], [3, ab.cmd]);
      const missing = await check({ runner: "vitest", files: ["a.test.ts", "x.test.ts"] }, new Map());
      assert.deepEqual([missing.outcome, missing.file_proofs.filter(({ batch_execution_id }) => batch_execution_id).length], ["blocked", 2]);
      assert.equal(vitestRuns().length, 5, "x was run with a, and again alone");

      const digest = path.join(box.bin, "claim-digest");
      const wrapped = { argv: ["claim", "e2e", "P-1.1"], expected: "P-1.1: pass" };
      const php = { runner: "php-assert", files: ["a.php"] };
      const withoutIds = (argv) => argv.map((arg) => arg.replace(/[0-9a-f]{12}/g, "id"));
      const [pinRun, phpRun] = [buildPlaywrightRunnerArgv({ pins: ["P-1.1"] }), buildPhpAssertArgv({ cwd: "/repo", file: "a.php" })].map(withoutIds);
      const listedBy = ({ executions }) => executions.map(({ cmd, duration_ms }) => [cmd, duration_ms]);
      write(digest, [...KNOWN_PLAYWRIGHT_CLAIM_SHA256][0]);
      const byRunner = await check(wrapped, new Map());
      assert.deepEqual(listedBy(byRunner), [[pinRun, byRunner.duration_ms]], "the probe of the wrapper is no run of the build");
      assert.equal(byRunner.duration_ms, byRunner.file_proofs[0].wall_ms);

      write(digest, "another wrapper");
      const prewarmed = new Map();
      await prewarm([php, wrapped], prewarmed);
      const asWritten = await check(wrapped, prewarmed);
      const phpReceipt = await check(php, prewarmed);
      assert.deepEqual(listedBy(asWritten), [[phpRun, phpReceipt.duration_ms], [wrapped.argv, asWritten.duration_ms]]);
      assert.deepEqual(phpReceipt.executions, [], "a process is listed once, by the first receipt after it");

      const bash = "cd /app;t(){ rm -f /tmp/r.json;CI=true encore test $1 --reporter=json --outputFile=/tmp/r.json>/tmp/l 2>&1;node -e 'r=require(process.argv[1]);process.exit(r.numTotalTests>0&&r.numTotalTests==r.numPassedTests?0:1)' /tmp/r.json;};bash a.sh >/tmp/b 2>&1&&echo ok";
      assert.equal((await check({ argv: ["sh", "-c", bash] }, new Map())).file_proofs[0].runner, "bash-script");
      const inBatches = receiptsOf(T.stateDir, runId);
      const listed = new Set(inBatches.flatMap(({ executions }) => executions.map(({ run }) => run)));
      const unlistedProofs = inBatches.flatMap(({ file_proofs = [] }) => file_proofs).filter(({ batch_execution_id }) => !listed.has(batch_execution_id));
      assert.deepEqual(unlistedProofs, [], "a file proof names its process as the receipts list it");

      const oracle = path.join(box.bin, "oracle");
      const unread = await repro();
      assert.deepEqual([unread.outcome, unread.duration_ms, unread.executions, unread.repro.executed], ["blocked", null, [], 0]);
      write(oracle, `${ORACLE.sha256}  ${ORACLE.path}\n`);
      const passed = await repro();
      assert.deepEqual([passed.outcome, passed.stage, passed.files, passed.repro.executed], ["verified", "lane", { source: "source-1", test: ORACLE.sha256 }, 1]);
      const [ranTest] = passed.executions;
      assert.deepEqual([ranTest.cmd, ranTest.files, ranTest.duration_ms], ["pytest tests/test_bug.py", passed.files, passed.duration_ms]);
      write(digest, [...KNOWN_PLAYWRIGHT_CLAIM_SHA256][0]);
      const off = containerStore("i-00000000-0000-0000-0000-000000000003", "lane:L-1", { test_lifecycle: false });
      const unrecorded = [await off.check({ argv }), await off.check({ runner: "vitest", files: ["a.test.ts", "x.test.ts"] }, new Map()), await off.check(wrapped, new Map()), await off.repro()];
      assert.deepEqual(unrecorded.map((receipt) => [receipt.outcome, recordFieldsOf(receipt)]), [["verified", []], ["blocked", []], ["verified", []], ["verified", []]]);
      const [, { file_proofs: [ofVitest, ofMissing] }, { file_proofs: [ofPin] }] = unrecorded;
      assert.deepEqual([ofVitest, ofMissing].map((proof) => "batch_execution_id" in proof), [false, false]);
      assert.ok(Number.isInteger(ofVitest.wall_ms) && /^PW-[0-9a-f]{16}$/.test(ofPin.batch_execution_id));

      const environments = [alone, unlogged, byRunner, passed].map(({ executions }) => executions[0].environment_fingerprint);
      assert.match(environments[0], /^[0-9a-f]{64}$/);
      assert.deepEqual(environments, Array(4).fill(environments[0]));
      fs.rmSync(box.list);
      const unlisted = await check({ argv });
      assert.deepEqual([unlisted.outcome, unlisted.executions[0].environment_fingerprint], ["verified", null]);
      write(path.join(box.bin, "vanishes"), "");
      const vanished = await repro();
      assert.deepEqual([vanished.outcome, vanished.repro.executed], ["blocked", 0]);
      const took = performance.now() - started;
      assert.ok(alone.started_at < unlogged.started_at && unlogged.started_at < first.started_at && first.started_at < passed.started_at && passed.started_at < vanished.started_at);
      for (const { duration_ms } of [alone, unlogged, first, passed, vanished]) assert.ok(Number.isInteger(duration_ms) && duration_ms <= took, `${duration_ms} ms of ${took} ms`);
    });
  });

  await t.test("the environment a run starts with", async (t) => {
    const workspace = path.join(T.root, "environment");
    const [api, web] = ["api", "libs/web"].map((name) => makeRepo(path.join(workspace, path.dirname(name)), path.basename(name), { recipe: "none", files: { "package.json": "{}\n" } }));
    const lists = ["a.txt\n", "b.txt\n", "a.txt\n"].map((text, i) => {
      const list = path.join(T.root, `list-${i}.txt`);
      write(list, text);
      return list;
    });
    const handed = { PATH: "/no/tools", SPEC_RALPH_CHANGED_FILES: lists[0] };
    const start = (env, { cwd = api, setup, ...more } = {}) => launchIdentity("lane", setup)({ cwd, env: { ...handed, ...env }, shell: ["/bin/sh", "-c"], ...more });
    const environmentWith = (...args) => start(...args).environment_fingerprint;
    const first = environmentWith();
    assert.match(first, /^[0-9a-f]{64}$/);
    assert.deepEqual([...LEFT_OUT].sort(), ["PORT", "PYTHONDONTWRITEBYTECODE", "SPEC_RALPH_CHANGED_FILES", "SPEC_RALPH_PG_TAG", "SPEC_RALPH_PORT", "SPEC_RALPH_QA_DIR", "SPEC_RALPH_WS", "TEMP", "TMP", "TMPDIR"]);
    const elsewhere = Object.fromEntries(LEFT_OUT.filter((name) => name !== "SPEC_RALPH_WS").map((name) => [name, "2"]));
    assert.equal(environmentWith({ ...elsewhere, SPEC_RALPH_CHANGED_FILES: lists[2] }), first, "another address");
    const reported = (reportPath) => environmentWith({ NODE_OPTIONS: `--import ${reportPath}/a.mjs` }, { reportPath });
    assert.equal(reported("/logs-1"), reported("/logs-2"));
    const others = [environmentWith({ SPEC_RALPH_CHANGED_FILES: lists[1] }), environmentWith({ TZ: "UTC" }), environmentWith({ TZ: "EST" }), reported("/logs-1"),
      environmentWith({}, { reportPath: "/logs-1" }), environmentWith({}, { shell: ["/bin/bash", "-c"] }), environmentWith({}, { setup: ["npm ci"] })];
    assert.equal(new Set([first, ...others]).size, 8);
    assert.deepEqual([environmentWith({ SPEC_RALPH_CHANGED_FILES: "/no/such/list" }), environmentWith({}, { cwd: T.root })], [null, null], "a part that cannot be read");

    const { readFileSync } = fs;
    for (const file of ["package.json", ".node-version"].map((name) => path.join(api, name))) {
      write(file, '{"private":true}\n');
      t.mock.method(fs, "readFileSync", (from, ...args) => {
        if (from === file) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        return readFileSync(from, ...args);
      });
      assert.equal(environmentWith(), null, `${file} cannot be read`);
      t.mock.restoreAll();
      write(file, "{}\n");
    }
    let launched;
    await runWithReport({ cmd: "pytest test_a.py" }, { cwd: api, logs: T.root, kind: "junit", pathEnv: "/no/tools", timeoutSec: 20, identify: (launch) => { launched = launch; } });
    assert.equal(launched.reportPath, path.join(T.root, "junit.xml"));

    const inWorkspace = { SPEC_RALPH_WS: workspace };
    const before = start(inWorkspace);
    assert.deepEqual(before.files, { ...filesOf(api), siblings: { "libs/web": filesOf(web) } });
    write(path.join(web, "package.json"), '{"name":"web"}\n');
    const after = start(inWorkspace);
    assert.notEqual(after.environment_fingerprint, before.environment_fingerprint, "another repo of the workspace changed its dependencies");
    write(path.join(workspace, "stray.txt"), "");
    const beside = start(inWorkspace);
    assert.deepEqual([beside.files.siblings, beside.environment_fingerprint], [null, null]);
    assert.deepEqual(start({ SPEC_RALPH_WS: path.join(workspace, "none") }).files.siblings, {});
  });

  await t.test("the files of a worktree", async (t) => {
    const repo = makeRepo(T.root, "worktree", { recipe: "none", files: { "a.txt": "one\n", "gone.txt": "", ".gitignore": "*.log\n" } });
    const at = (file) => path.join(repo, file);
    write(at("run.log"), "123");
    const clean = filesOf(repo);
    assert.deepEqual(clean, { tree: treeAt(repo, "HEAD"), loose: clean.loose });
    const nested = at("nested");
    const digests = [clean.loose];
    for (const [what, change] of Object.entries({
      "an edit": () => write(at("a.txt"), "two\n"),
      "another edit of the same length": () => write(at("a.txt"), "ten\n"),
      "the mode": () => fs.chmodSync(at("a.txt"), 0o755),
      "a deleted file": () => fs.rmSync(at("gone.txt")),
      "an untracked file": () => write(at("new.txt"), "new\n"),
      "a link": () => fs.symlinkSync("a.txt", at("link")),
      "another target of the link": () => { fs.rmSync(at("link")); fs.symlinkSync("new.txt", at("link")); },
      "an ignored file of another size": () => write(at("run.log"), "1234"),
      "an untracked repo": () => { makeRepo(repo, "nested", { recipe: "none" }); },
      "an edit in the untracked repo": () => write(path.join(nested, "README.md"), "edit\n"),
    })) {
      change();
      const { tree, loose } = filesOf(repo);
      assert.equal(tree, clean.tree);
      assert.match(String(loose), /^[0-9a-f]{64}$/, what);
      assert.ok(!digests.includes(loose), `${what} makes no difference`);
      digests.push(loose);
    }
    write(at("run.log"), "4321");
    assert.equal(filesOf(repo).loose, digests.at(-1), "an ignored file is compared by size");

    const { lstatSync } = fs;
    t.mock.method(fs, "lstatSync", (file, options) => {
      if (String(file).endsWith("run.log")) fs.unlinkSync(file);
      return lstatSync(file, options);
    });
    assert.match(String(filesOf(repo).loose), /^[0-9a-f]{64}$/, "an ignored file that goes away while the folder is read");
    t.mock.restoreAll();

    git(nested, "init", "-q", "inner");
    write(path.join(nested, "inner", "file.txt"), "no commit yet\n");
    assert.deepEqual(filesOf(path.join(nested, "inner")), { tree: null, loose: null });
    assert.deepEqual(filesOf(nested), { tree: treeAt(nested, "HEAD"), loose: null });
    assert.deepEqual(filesOf(repo), { tree: clean.tree, loose: null });
    assert.deepEqual(filesOf(T.root), { tree: null, loose: null });

    const bin = path.join(T.root, "long-git");
    write(path.join(bin, "git"), `#!/bin/sh\ncase "$*" in *rev-parse*) echo; exec head -c "$ANSWER" /dev/zero;; esac\nexit 1\n`);
    fs.chmodSync(path.join(bin, "git"), 0o755);
    const readable = (bytes) => within({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, ANSWER: String(bytes - 1) }, () => filesOf(repo).tree !== null);
    assert.deepEqual([await readable(256 * 1024 * 1024), await readable(256 * 1024 * 1024 + 1)], [true, false]);
  });
});

test("test_lifecycle and health_audit are checked, stored at creation and kept on a resume", async (t) => {
  const stored = { test_lifecycle: true, health_audit: "every" };
  const settingsOf = ({ test_lifecycle, health_audit }) => ({ test_lifecycle, health_audit });
  assert.deepEqual(settingsOf(adults), stored);
  assert.deepEqual(settingsOf(await D.call("impl_status", { run_id: adults.run_id })), stored);
  const again = { plan_path: adults.planFile, repo: adults.repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(CLAIMS) };
  const resumed = await D.call("create_impl_run", { ...again, test_lifecycle: false, health_audit: "off" });
  assert.equal(resumed.resumed, true);
  assert.deepEqual(settingsOf(resumed), stored);
  assert.match(await refused(D.call("create_impl_run", { ...again, test_lifecycle: "yes" })), /test_lifecycle must be a boolean/);
  assert.match(await refused(D.call("create_impl_run", { ...again, health_audit: "never" })), /health_audit must be one of every\|flagged\|off/);
  assert.deepEqual([{ test_lifecycle: true }, { test_lifecycle: false }, { test_lifecycle: "true" }, {}, null].map(lifecycleOn), [true, false, false, false, false]);

  await t.test("a build with the switch off stores none of the records", async () => {
    assert.deepEqual(settingsOf(offBuild), { test_lifecycle: false, health_audit: "flagged" });
    const { stored: tried, result } = otherTries[0].value;
    const state = read(offBuild.state_file);
    const receipts = receiptsOf(T.stateDir, offBuild.run_id);
    assert.ok(receipts.length > 0);
    assert.deepEqual(receipts.flatMap(recordFieldsOf), []);
    assert.deepEqual([tried.runs, tried.test_change, result.test_change, state.container_runs], [undefined, undefined, undefined, undefined]);
    assert.deepEqual(result.setup.map((row) => ["cmd" in row, "duration_ms" in row]), [[true, false]]);
    const rows = [...result.base_checks, ...result.checks, ...state.lanes[0].base_checks];
    assert.equal(rows.length, 3);
    for (const row of rows) assert.deepEqual([row.run, row.stage, row.files, row.duration_ms], [undefined, undefined, undefined, undefined]);

    const now = read(adults.state_file);
    write(adults.state_file, { ...stateOfMerge, test_lifecycle: false });
    await D.call("record_wave_merge", { run_id: adults.run_id });
    const { attribution } = read(adults.state_file).waves[0].merge.verification[0];
    write(adults.state_file, now);
    assert.deepEqual(attribution, { changed: ["web"], introduced_by: ["web"], method: "bisect" });
  });

  await t.test("twins and small changes list their runs only when they are asked to", async (t) => {
    const [, { value: { checkOf, options, bare, listed, conflict, red, slow, unrecorded } }] = besideTheTry;
    assert.deepEqual(["runs" in bare, listed.runs], [false, []]);
    assert.deepEqual([conflict.ran, Object.keys(conflict)], [false, ["ran", "why"]]);
    assert.deepEqual([red.ran, red.runs.map(({ cmd, stage }) => [cmd, stage])], [false, [["node --test test/red.test.mjs", "mutation"]]]);
    assert.deepEqual(slow.map(({ exit, tests }) => [exit, tests.map(({ result }) => result)]), [[1, ["error"]], [1, ["failed"]]], "a time limit of the test itself is a failure only when asked for");

    const { now } = performance;
    const { toISOString } = Date.prototype;
    let identityMs = 0;
    t.mock.method(performance, "now", () => now.call(performance) + identityMs);
    t.mock.method(Date.prototype, "toISOString", function () {
      identityMs += 11 * 60_000;
      return toISOString.call(this);
    });
    const verdictOf = ({ ran, rows, checks: [{ limit_sec }], not_run, not_run_reason }) => ({ ran, outcomes: rows.map(({ outcome }) => outcome).sort(), limit_sec, not_run, not_run_reason });
    assert.deepEqual(verdictOf(unrecorded), { ran: true, outcomes: ["caught", "survived"], limit_sec: 20, not_run: 0, not_run_reason: null });
    assert.equal("runs" in unrecorded, false);
    for (const row of [unrecorded.checks[0], ...unrecorded.rows[0].runs]) assert.deepEqual([row.run, row.stage, row.duration_ms], [undefined, undefined, undefined]);
    const recorded = await runMutations({ ...options, checks: checkOf("flag"), testLifecycle: true });
    assert.ok(identityMs > 0);
    assert.deepEqual(verdictOf(recorded), verdictOf(unrecorded), "reading what a run starts with costs neither the check's limit nor the selection's budget");
    const { took_sec } = recorded.checks[0];
    assert.ok(took_sec > 0 && took_sec < 5, `${took_sec} s`);
  });

  await t.test("the prompt after a try names its unnoticed change, and a rerun of a rerun keeps the runs of both", async () => {
    const now = read(adults.state_file);
    const state = structuredClone(stateOfTry);
    const [lane] = state.lanes;
    lane.status = "interrupted";
    const [change] = lane.history[0].mutation.rows;
    Object.assign(lane.history[0], { failing: [{ ac: "mutation" }], mutation: { ...lane.history[0].mutation, rows: [{ ...change, outcome: "survived", cmds: [CHECK] }] } });
    write(adults.state_file, state);
    const { out_dir, lane_id } = await D.call("assign_lane_iteration", { run_id: adults.run_id, task_id: "T-1" });
    assert.ok(fs.readFileSync(path.join(out_dir, "prompt.md"), "utf8").includes(`src/adult.mjs:${change.line}, change \`${change.id}\``));
    assert.equal(read(path.join(out_dir, "mutation.json")).test_lifecycle, true);

    const { iter } = read(adults.state_file).lanes[0].history[0];
    const resultWith = (run, more) => ({ ...adultsTry.result, iter: iter + 1, base_checks: null, twins: [], mutation: null, checks: [{ ...adultsTry.result.checks[0], run, exit: 1, execution_status: "infrastructure_failure" }], all_passed: false, ...more });
    write(path.join(out_dir, "result.json"), resultWith("spoiled"));
    for (const run of ["spoiled again", "last"]) {
      const rerun = await D.call("rerun_lane_checks", { run_id: adults.run_id, lane_id, reason: "the database was down" });
      write(path.join(rerun.out_dir, "result.json"), resultWith(run, { checks_only: true }));
    }
    await D.call("record_lane_iteration", { run_id: adults.run_id, lane_id });
    assert.deepEqual(read(adults.state_file).lanes[0].history.at(-1).runs.map(({ run }) => run), ["spoiled", "spoiled again", "last"]);
    write(adults.state_file, now);
  });
});

test("P-1.2 a try stores the tests, the test lines and the code lines it added and removed", () => {
  const [mjs, lua] = otherTries.slice(1).map(({ value }) => value.stored.test_change);
  const lines = { test_files: { added: 0, deleted: 0 }, test_lines: { added: 6, removed: 3 }, code_lines: { added: 3, removed: 0 } };
  assert.deepEqual(mjs, { ...lines, tests: { added: 2, removed: 1 } });
  assert.deepEqual(lua, { ...lines, tests: { added: null, removed: null } });

  const repo = makeRepo(T.root, "languages", { recipe: "none", files: { "test/old.test.mjs": testCase("old") } });
  let from = git(repo, "rev-parse", "HEAD");
  const counts = (added, removed = 0) => ({ added, removed });
  for (const [what, files, expected] of [
    ["nothing", {}, {}],
    ["a new and a deleted test file", { "test/new.test.mjs": testCase("a") + testCase("b"), "test/old.test.mjs": null },
      { test_files: { added: 1, deleted: 1 }, test_lines: counts(6, 3), tests: counts(2, 1) }],
    ["a data file of a test", { "test/data.json": '[\n"test("\n]\n' }, { test_files: { added: 1, deleted: 0 }, test_lines: counts(3), tests: counts(0) }],
    ["code that calls test()", { "src/run.mjs": 'test("a");\n' }, { code_lines: counts(1) }],
    ["Rust tests beside the code", { "src/lib.rs": "#[test]\nfn adds() {}\n" }, { code_lines: counts(2), tests: counts(1) }],
    ["a language that is not read between two that are", { "test/a.test.mjs": testCase("a"), "test/b.test.lua": "test()\n", "test/c.test.mjs": testCase("c") },
      { test_files: { added: 3, deleted: 0 }, test_lines: counts(7), tests: counts(null, null) }],
    ["a binary file", { "test/shot.test.mjs": "\0\0" }, { test_files: { added: 1, deleted: 0 } }],
    ["the other languages", { "test/test_a.py": "def test_a():\n  pass\n", "tests/ATest.php": "<?php\npublic function testA() {}\n", "a_test.go": "func TestA(t *testing.T) {}\n", "test/a.test.ts": 'it("a", () => {});\n' },
      { test_files: { added: 4, deleted: 0 }, test_lines: counts(6), tests: counts(4) }],
  ]) {
    const to = commitAll(repo, files);
    const nothing = { test_files: { added: 0, deleted: 0 }, test_lines: counts(0), code_lines: counts(0), tests: counts(0) };
    assert.deepEqual(diffFacts(repo, from, to, []).test_change, { ...nothing, ...expected }, what);
    from = to;
  }
});

const tableOf = (state) => reportLines(state).filter((line) => line.startsWith("| ") && !/^\| (?:stage|lane \| task) /.test(line)).map((line) => line.slice(2, -2).split(" | "));

test("P-1.3 the report shows the runs and the time of each stage, and how much repeated an identical run", () => {
  let runs = 0;
  const row = (seconds, { cmd = "npm test", tree = "tree-1", fingerprint = "env-1" } = {}) => ({
    cmd, exit: 0, stage: "merge", run: `run-${++runs}`, duration_ms: seconds * 1000, files: { tree, loose: "none" }, environment: { fingerprint },
  });
  const receipt = (n, content) => ({
    evidence_id: `E-${n}`, stage: "base", duration_ms: 9000, environment_sha256: `env-${n}`,
    executions: [{ run: `R-${n}`, stage: "merge", service: "web", cmd: "npm test", started_at: `2026-12-29T00:00:0${n}Z`, duration_ms: 1000,
      files: { source: "source-1", test: content }, environment_fingerprint: "env-1" }],
  });
  const lines = reportLines({
    test_lifecycle: true,
    waves: [{ n: 1, merge: { verification: [row(4), row(6), row(5, { tree: "tree-2" }), row(3, { cmd: "npm run lint" }), row(2, { fingerprint: "env-2" })] } }],
    lanes: [{ id: "L-1", task_id: "T-1", wave: 1, base_checks: [{ cmd: "npm test", exit: 1, stage: "base" }], history: [{ failing: [], runs: [], test_change: null }] }],
    container_runs: containerRuns([receipt(1, "test-1"), receipt(2, "test-1"), receipt(3, "test-2")]),
  });
  assert.equal(lines[0], "## Tests and check time");
  assert.ok(lines.includes("| merge | 8 | 23 s | 2 | 7 s |"), lines.join("\n"));
  assert.ok(lines.includes("| base | 1 | not recorded | not recorded | not recorded |"), lines.join("\n"));
  assert.ok(lines.includes("| L-1 | T-1 | not recorded | not recorded | not recorded |"), lines.join("\n"));

  const none = "not recorded";
  const on = (...checks) => ({ test_lifecycle: true, waves: [{ n: 1, merge: { verification: checks } }] });
  const ran = (duration_ms, more = {}) => ({ ...row(0), duration_ms, ...more });
  const other = (duration_ms) => ran(duration_ms, { cmd: `command ${duration_ms}` });
  for (const [what, checks, cells] of [
    ["no time at all", [ran(0)], ["1", "0 s", "0", "0 s"]],
    ["the shortest time", [ran(1)], ["1", "under 0.1 s", "0", "0 s"]],
    ["just under 50 ms", [ran(49)], ["1", "under 0.1 s", "0", "0 s"]],
    ["50 ms", [ran(50)], ["1", "0.1 s", "0", "0 s"]],
    ["just under 10 minutes", [ran(599_900)], ["1", "599.9 s", "0", "0 s"]],
    ["10 minutes", [ran(600_000)], ["1", "10 min", "0", "0 s"]],
    ["a time that is no whole number from 0 up", [ran(-1), ran(1.5), ran("5")], ["3", none, "2", none]],
    ["one of two times", [other(5000), other(null)], ["2", "5 s, 1 of 2 runs not recorded", "0", "0 s"]],
    ["files of which a part is unknown", [ran(1000, { files: { tree: "t", loose: null } }), ran(1000, { files: { tree: "t", loose: null } })], ["2", "2 s", none, none]],
    ["no files", [ran(1000, { files: null })], ["1", "1 s", none, none]],
    ["no environment", [ran(1000, { environment: null })], ["1", "1 s", none, none]],
    ["files, but no time", [ran(null)], ["1", none, "0", none]],
    ["comparable runs beside one that is not", [ran(1000), ran(2000), ran(4000, { files: null })], ["3", "7 s", "1, 1 of 3 runs not recorded", "2 s, 1 of 3 runs not recorded"]],
    ["one of two timed runs that cannot be compared", [ran(1000, { files: null }), other(5000)], ["2", "6 s", "0, 1 of 2 runs not recorded", "0 s, 1 of 2 runs not recorded"]],
    ["a repeat without a time beside one with it", [ran(1000), ran(2000), ran(null)], ["3", "3 s, 1 of 3 runs not recorded", "2", "2 s, 1 of 3 runs not recorded"]],
    ["only a repeat without a time", [ran(1000), ran(null)], ["2", "1 s, 1 of 2 runs not recorded", "1", none]],
    ["an environment that could not be read before the runs", [1000, 2000].map((ms) => ran(ms, { environment_fingerprint: null })), ["2", "3 s", none, none]],
    ["entries that share a run", [ran(1000, { run: "shared" }), ran(1000, { run: "shared" })], ["1", "1 s", "0", "0 s"]],
    ["a run listed before the one it repeats", [ran(1000, { started_at: "2026-12-29T00:00:02.000Z" }), ran(2000, { started_at: "2026-12-29T00:00:01.000Z" })], ["2", "3 s", "1", "1 s"]],
    ["a run without a start time after one that has it", [ran(1000, { started_at: "2026-12-29T00:00:01.000Z" }), ran(2000)], ["2", "3 s", "1", "1 s"]],
    ["runs without a name", [ran(1000, { run: null }), ran(1000, { run: null })], ["2", "2 s", "1", "1 s"]],
    ["an entry that never ran", [ran(1000), { cmd: "npm test", exit: null, not_run: true }], ["1", "1 s", "0", "0 s"]],
  ]) assert.deepEqual(tableOf(on(...checks)), [["merge", ...cells]], what);

  const older = { cmd: "npm test", exit: 0 };
  for (const [check, counts] of [
    [older, true],
    [{ ...older, property: { binding: { ok: true } } }, true],
    [{ ...older, execution_status: "did_not_run", log: "check.log" }, true],
    [{ ...older, not_run: true }, false],
    [{ ...older, host_skipped: true }, false],
    [{ ...older, property: { binding: { ok: false } } }, false],
    [{ ...older, execution_status: "did_not_run" }, false],
  ]) assert.deepEqual(tableOf({ waves: [{ n: 1, merge: { verification: [check] } }] }), counts ? [["merge", "1", none, none, none]] : [], JSON.stringify(check));

  const change = (n) => ({ test_lines: { added: n, removed: 0 }, code_lines: { added: n, removed: null }, tests: { added: null, removed: n } });
  const tried = (n) => ({ failing: [], test_change: change(n) });
  assert.deepEqual(tableOf({ lanes: [{ id: "L-2", task_id: "T-2", wave: 1, history: [tried(1), tried(2), tried(3), { reset: true }] }, { id: "L-3", history: [{ reset: true }] }] }),
    [["lane", none, none, none, none], ["L-2", "T-2", "+3 -0", none, none]]);
  assert.deepEqual(tableOf({ test_lifecycle: true, lanes: [{ id: "L-2", task_id: "T-2", history: [{ failing: [], runs: [], test_change: null }] }] }), [["L-2", "T-2", none, none, none]]);
  assert.deepEqual(tableOf({}), []);

  const short = (name, stage) => ({ stage, cmd: "npm test", started_at: null, duration_ms: 1, files: { tree: "t", loose: "l" }, environment: "env-1", run: name });
  const named = (name, stage) => ({ ...short(name, stage), environment: { fingerprint: "env-1" } });
  assert.deepEqual(runsOf({
    test_lifecycle: true, environments: { e1: { fingerprint: "env-1" } },
    verification_baseline: { checks: [named("baseline", "baseline")] },
    waves: [{ n: 1, verification_attempts: [{ merge: { verification: [named("first merge", "merge")] } }, {}],
      merge: { verification: [{ ...named("merge", "merge"), attribution: { reruns: [short("rerun", "merge")] } }], local_checks: [{ ...named("local", undefined), environment: undefined, environment_ref: "e1" }] } }],
    lanes: [{ wave: 2, history: [{ runs: [short("open lane", undefined)] }] }, { wave: 1, base_checks: [named("base", "base")], history: [{ runs: [short("lane", "lane"), short("base", "base")] }, {}] }],
    container_runs: [short("container", "merge"), { cmd: "npm test" }],
  }), [["lane", "lane"], ["base", "base"], ["baseline", "baseline"], ["first merge", "merge"], ["merge", "merge"], ["local", "merge"], ["rerun", "merge"], ["open lane", "lane"], ["container", "merge"]].map((args) => short(...args)));
  assert.deepEqual(runsOfTry({
    runs_before_rerun: ["text", null, short("replaced", "lane")], review_baseline: named("agreed", "base"), base_checks: null,
    repros: [{ start_run: named("repro", "reviewer test") }, {}], checks: ["text", null, named("lane", "lane"), { cmd: "npm test", not_run: true }],
    twins: [{ runs: [named("twin", "twin")] }, {}], mutation: { runs: [named("mutation", "mutation"), named("twin", "twin")] },
  }), [["replaced", "lane"], ["agreed", "base"], ["repro", "reviewer test"], ["lane", "lane"], ["twin", "twin"], ["mutation", "mutation"]].map((args) => short(...args)));
  const withRun = (n, more) => ({ executions: receipt(n, "test-1").executions.map((execution) => ({ ...execution, ...more })) });
  assert.deepEqual(containerRuns([withRun(2), withRun(1), withRun(1), withRun(3, { stage: null }), withRun(4, { duration_ms: null }), { executions: [] }])
    .map(({ run, cmd, environment }) => [run, cmd, environment]), [["R-1", '["web","npm test"]', "env-1"], ["R-2", '["web","npm test"]', "env-1"]]);

  const [web, db] = [{ service: "web", image: "image-1" }, { service: "db", image: "image-2" }];
  const facts = { environment_sha256: "env-1", changed_files_sha256: null, images: { c1: web, c2: db } };
  const environmentWith = (more) => containerEnvironment({ ...facts, ...more });
  for (const [what, more] of Object.entries({ "no live service": { images: {} }, "one image could not be read": { images: { c1: web, c2: { ...db, image: "" } } }, "no recipe": { environment_sha256: undefined } }))
    assert.equal(environmentWith(more), null, what);
  assert.equal(environmentWith({ images: { c3: db, c4: web } }), environmentWith());
  const environments = [{}, { images: { c1: web } }, { images: { c1: web, c2: { ...db, image: "image-3" } } }, { environment_sha256: "env-2" }, { changed_files_sha256: "list-1" }, { environment_sha256: undefined, recipe_digest: "recipe-1" }].map(environmentWith);
  assert.equal(new Set(environments).size, environments.length, "another recipe, image or changed-file list is another environment");

  const unlisted = (n, more) => ({ evidence_id: `E-${n}`, finished_at: `2026-12-29T00:00:0${n}Z`, stage: "merge", service: "web", argv: ["npm"], duration_ms: 1000, files: { source: "s" }, environment_sha256: "env-1", ...more });
  const inBatch = { file_proofs: [{ batch_execution_id: "PW-1", wall_ms: 1500 }, { runner: "vitest" }] };
  assert.deepEqual(containerRuns([unlisted(4, inBatch), unlisted(3, { images: null }), unlisted(2, { reused_from: "E-1" }), unlisted(1), unlisted(5, inBatch)])
    .map(({ run, cmd, duration_ms, environment }) => [run, JSON.parse(cmd)[1], duration_ms, environment]),
  [["E-1", ["npm"], 1000, "env-1"], ["E-3", ["npm"], 1000, null], ["PW-1", "PW-1", 1500, "env-1"]], "receipts that list no process");
});

test("P-1.4 the records change neither the next step nor a completion blocker nor the gate's scope", async () => {
  const run = { stage: "lane", cmd: CHECK, duration_ms: 600_000, files: { tree: "tree", loose: "loose" }, environment: "env" };
  const records = {
    runs: Array.from({ length: 40 }, (_, i) => ({ ...run, run: `run-${i}` })),
    test_change: { test_lines: { added: 9000, removed: 0 }, code_lines: { added: 1, removed: 0 }, tests: { added: 900, removed: 0 } },
  };
  const withRecords = read(adults.state_file);
  const bothStates = () => {
    const bare = read(adults.state_file);
    delete bare.container_runs;
    const [{ runs, test_change, ...tried }] = bare.lanes[0].history;
    bare.lanes[0].history[0] = tried;
    const repeated = structuredClone(bare);
    Object.assign(repeated.lanes[0].history[0], records);
    return [bare, repeated];
  };
  const statusOf = async (state) => {
    write(adults.state_file, state);
    const { next, completion_blockers } = await D.call("impl_status", { run_id: adults.run_id });
    return { next, completion_blockers };
  };
  const withScope = async (state) => ({ ...await statusOf(state), gate_scope: (await D.call("open_wave_gate", { run_id: adults.run_id })).gate_scope });

  const [bare, repeated] = bothStates();
  assert.ok(reportLines(repeated).includes("| lane | 40 | 400 min | 39 | 390 min |"), reportLines(repeated).join("\n"));
  const beforeGate = await withScope(bare);
  assert.ok(beforeGate.gate_scope);
  assert.deepEqual(await withScope(repeated), beforeGate);

  await D.gateReview(adults);
  const whole = { ...read(adults.state_file), lanes: withRecords.lanes, container_runs: withRecords.container_runs };
  const [bareAfter, repeatedAfter] = bothStates();
  const afterGate = await statusOf(bareAfter);
  assert.deepEqual(afterGate.completion_blockers, []);
  assert.deepEqual(await statusOf(repeatedAfter), afterGate);

  write(adults.state_file, whole);
  await D.call("close_impl_run", { run_id: adults.run_id, outcome: "complete" });
  const closed = read(adults.state_file);
  const rows = tableOf(closed);
  assert.deepEqual(rows.map(([first]) => first), ["base", "lane", "twin", "mutation", "baseline", "merge", "L-1"]);
  assert.ok(rows.flat().every((cell) => !cell.includes("not recorded")), JSON.stringify(rows));
  assert.ok(fs.readFileSync(path.join(path.dirname(adults.state_file), "report.md"), "utf8").includes(reportLines(closed).join("\n")));
});
