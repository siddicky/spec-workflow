import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { containerRuns, reportLines } from "../server/test-lifecycle.mjs";
import { setupTestEnv } from "./helpers/env.mjs";
import { claimsOf, createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeRepo, planText, read, receiptsOf, refused, runtimeFor, write } from "./helpers/realign.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-lifecycle-records-");

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const VERIFY = "test -f README.md";
const PINS = ["P-1.1", "P-1.2", "P-1.3"];
const CLAIMS = ["AC-2", ...claimsOf({ steps: 1, verification: [VERIFY] }), ...PINS];
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });

const BY_DEFAULT = { test_lifecycle: undefined };
let builds = 0;

async function startBuild({ plan, claims, files }) {
  const name = `records-${++builds}`;
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files });
  const planFile = path.join(T.root, `${name}.plan.md`);
  write(planFile, plan);
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan: planFile, runtime: runtimeFor(claims), params: BY_DEFAULT });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  return { ...run, repo, planFile };
}

/** One recorded try whose executor writes `files` and hands over `twins`. */
async function recordTry(run, files, twins = {}) {
  const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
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
  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  const answer = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  const [stored] = read(run.state_file).lanes[0].history;
  return { lane, answer, stored, result: read(path.join(lane.out_dir, "result.json")) };
}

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

const adults = await startBuild({ plan: ADULT_PLAN, claims: CLAIMS, files: { "src/adult.mjs": "export const adult = () => null;\n" } });
const adultsTry = await recordTry(adults, {
  "src/adult.mjs": "export const adult = (age) => age >= 18;\n",
  "test/adult.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { adult } from "../src/adult.mjs";
test("adults", () => assert.deepEqual([17, 18, 19].map(adult), [false, true, true]));
`,
}, { "P-1.1": fromAge(19), "P-1.2": fromAge(17), "P-1.3": fromAge(19) });
const review = await D.call("assign_lane_attest", { run_id: adults.run_id, lane_id: adultsTry.lane.lane_id });
write(review.output_file, [...PINS.map((pin) => `TWIN ${pin}: OK — the edit gives the wrong answer`), "ATTEST T-1: FIXED — read the diff and ran it", ""].join("\n"));
await D.call("record_lane_attest", { run_id: adults.run_id, lane_id: adultsTry.lane.lane_id });
const merged = await D.merge(adults);

test("P-1.1 every run of a try and a merge is stored with its duration, its stage and the files it ran on", () => {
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
      assert.equal(row.files.tree, git(adults.repo, "rev-parse", `${commit}^{tree}`));
      assert.match(row.files.loose, /^[0-9a-f]{64}$/);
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

  const [tooHigh, tooLow, tooHighAgain] = result.twins.map(({ runs }) => runs.find(({ kind }) => kind === "patched").files);
  assert.notDeepEqual(tooHigh, tooLow);
  assert.deepEqual(tooHigh, tooHighAgain);

  const { runs } = adultsTry.stored;
  assert.deepEqual([...new Set(runs.map(({ stage }) => stage))], ["base", "lane", "twin", "mutation"]);
  for (const run of runs) assert.ok(run.cmd && run.environment, JSON.stringify(run));

  const claims = receiptsOf(T.stateDir, adults.run_id).filter(({ target }) => target.startsWith("merge:"));
  assert.ok(claims.length > 0);
  for (const { duration_ms, stage, files, source } of claims) {
    assert.ok(Number.isInteger(duration_ms) && duration_ms >= 0);
    assert.equal(stage, "merge");
    assert.deepEqual(files, { source: source.digest });
  }
});

test("P-1.4 the records change neither the next step nor a completion blocker nor the gate's scope", async () => {
  const run = { stage: "lane", cmd: CHECK, duration_ms: 600_000, files: { tree: "tree", loose: "loose" }, environment: "env" };
  const records = {
    runs: Array.from({ length: 40 }, (_, i) => ({ ...run, run: `run-${i}` })),
    test_change: { test_lines: { added: 9000, removed: 0 }, code_lines: { added: 1, removed: 0 }, tests: { added: 900, removed: 0 } },
  };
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
  const [bareAfter, repeatedAfter] = bothStates();
  const afterGate = await statusOf(bareAfter);
  assert.deepEqual(afterGate.completion_blockers, []);
  assert.deepEqual(await statusOf(repeatedAfter), afterGate);
});

test("P-1.2 a try stores the tests, the test lines and the code lines it added and removed", async () => {
  const testCase = (name) => `test("${name}", () => {\n  check("${name}");\n});\n`;
  const changeIn = async (language) => {
    const [grows, shrinks] = [`test/grows.test.${language}`, `test/shrinks.test.${language}`];
    const run = await startBuild({ plan: planText({ steps: 1 }), claims: claimsOf({ steps: 1 }), files: { [grows]: testCase("a"), [shrinks]: testCase("b") + testCase("c") } });
    const { stored } = await recordTry(run, { [grows]: testCase("a") + testCase("d") + testCase("e"), [shrinks]: testCase("b"), "src/f1.txt": "1\n2\n3\n" });
    return stored.test_change;
  };
  const lines = { test_files: { added: 0, deleted: 0 }, test_lines: { added: 6, removed: 3 }, code_lines: { added: 3, removed: 0 } };
  assert.deepEqual(await changeIn("mjs"), { ...lines, tests: { added: 2, removed: 1 } });
  assert.deepEqual(await changeIn("lua"), { ...lines, tests: { added: null, removed: null } });
});

test("P-1.3 the report shows the runs and the time of each stage, and how much repeated an identical run", () => {
  let runs = 0;
  const row = (seconds, { cmd = "npm test", tree = "tree-1", fingerprint = "env-1" } = {}) => ({
    cmd, exit: 0, stage: "merge", run: `run-${++runs}`, duration_ms: seconds * 1000, files: { tree, loose: "none" }, environment: { fingerprint },
  });
  const receipt = (n, content) => ({
    evidence_id: `E-${n}`, finished_at: `2026-12-29T00:00:0${n}Z`, service: "web", cmd: "npm test", stage: "merge", duration_ms: 1000,
    files: { source: "source-1", test: content }, environment_sha256: "env-1",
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
});

test("test_lifecycle and health_audit are checked, stored at creation and kept on a resume", async () => {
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
});
