import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeRepo, read, runtimeFor, write } from "./helpers/realign.mjs";
import { mutationReportSection } from "../server/mutation.mjs";

const T = setupTestEnv("rt-mutation-report-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const HEADING = "## Small wrong changes";
const CLAIMS = [1, 2, 3, 4].flatMap((n) => [`AC-${n}`, `P-${n}.1`]);
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });

const FIRST_LINE = "export const unit = \"years\";\n";
const testOf = (name, ...asserts) => `import test from "node:test";
import assert from "node:assert/strict";
import { ${name} } from "../src/${name}.mjs";
test("gives ${name}", () => {
${asserts.map(([input, expected]) => `  assert.equal(${name}(${input}), ${expected});`).join("\n")}
});
`;
const adultFiles = (...asserts) => ({ "src/adult.mjs": `${FIRST_LINE}export const adult = (age) => age >= 18;\n`, "test/adult.test.mjs": testOf("adult", ...asserts) });
const WEAK = adultFiles([30, true], [17, false]);
const STRONG = adultFiles([30, true], [18, true], [17, false]);
const CAPPED = {
  "src/capped.mjs": `${FIRST_LINE}export const capped = (n) => (n > 10 ? 10 : n);\n`,
  "test/capped.test.mjs": testOf("capped", [20, 10], [10.5, 10], [9.5, 9.5]),
};
const CLAIM = { file: "src/capped.mjs", change: "comparison@2:33", reason: "for n = 10 both branches give 10" };
const CONFIRMED = "CLAIM 1: EQUIVALENT — at n = 10 both branches return 10";

const STEPS = [
  { files: ["src/adult.mjs", "test/adult.test.mjs"], check: "[behavioral_test] [new] `node --test test/adult.test.mjs`" },
  { files: ["docs/adult.md"], check: "[static_assertion] `grep -q eighteen docs/adult.md`" },
  { files: ["docs/later.md"], check: "[static_assertion] `grep -q later docs/later.md`" },
  { files: ["src/capped.mjs", "test/capped.test.mjs"], check: "[behavioral_test] [new] `node --test test/capped.test.mjs`" },
];
const planText = (steps) => `# Return the values
> Status: APPROVED by user on 2026-12-26

## Steps

${steps.map(({ files }, i) => `${i + 1}. **Deliver part ${i + 1}.**
   Files: ${files.map((file) => `\`${file}\``).join(", ")}.
   Depends on: none`).join("\n")}

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
${steps.map(({ check }, i) => `| AC-${i + 1} | ${i + 1} | ${check} |`).join("\n")}

## Pins

${steps.map((_, i) => `- P-${i + 1}.1 part ${i + 1} is there\n  no twin: the changes are what is tried here`).join("\n")}
`;

const stateOf = (run) => read(run.state_file);
const lastLaneOf = (run, task) => stateOf(run).lanes.findLast(({ task_id }) => task_id === task);
const claimsFileOf = (lane) => path.join(path.dirname(lane.qa_dir), "mutation", "claims.json");

async function startBuild(name, { steps = STEPS, params = {} } = {}) {
  const base = { "src/adult.mjs": `${FIRST_LINE}export const adult = () => null;\n`, "src/capped.mjs": `${FIRST_LINE}export const capped = (n) => n;\n` };
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: base });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, planText(steps));
  const claims = steps.flatMap((_, i) => [`AC-${i + 1}`, `P-${i + 1}.1`]);
  return { ...await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(claims), params }), repo, plan };
}

async function iterate(run, task, files, claims) {
  const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  const written = { ...files, ...(claims ? { [claimsFileOf(lane)]: JSON.stringify({ claims }) } : {}) };
  const executor = path.join(T.root, `executor-${lane.attempt_id}.mjs`);
  write(executor, `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
for (const [file, text] of Object.entries(${JSON.stringify(written)})) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
`);
  fs.chmodSync(executor, 0o755);
  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  const rec = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  return { lane, rec, result: read(path.join(lane.out_dir, "result.json")) };
}

async function attestFixed(run, task, claimLines = []) {
  const lane_id = lastLaneOf(run, task).id;
  const assigned = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id });
  write(assigned.output_file, [...claimLines, `ATTEST ${task}: FIXED — read the diff and ran the check`, ""].join("\n"));
  const rec = await D.call("record_lane_attest", { run_id: run.run_id, lane_id });
  assert.equal(rec.task_status, "done", JSON.stringify(rec));
  return assigned;
}

async function closeWith(run, outcome) {
  const { report } = await D.call("close_impl_run", { run_id: run.run_id, outcome });
  return fs.readFileSync(report, "utf8");
}

async function landAndClose(run) {
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
  await D.gateReview(run);
  return closeWith(run, "complete");
}

function sectionOf(report) {
  const [, rest] = report.split(`\n${HEADING}\n`);
  assert.ok(rest !== undefined, `${HEADING} is missing in:\n${report}`);
  return rest.split(/\n(?=## )/)[0].split("\n").filter(Boolean);
}

const outcomesOf = ({ result }) => result.mutation.rows.map(({ outcome }) => outcome).sort();

const landed = await startBuild("landed");
await D.call("route_wave", { run_id: landed.run_id, candidates: ["T-1", "T-2", "T-4"] });
const weak = await iterate(landed, "T-1", WEAK);
const strong = await iterate(landed, "T-1", STRONG);
await attestFixed(landed, "T-1");
const documented = await iterate(landed, "T-2", { "docs/adult.md": "eighteen\n" });
await attestFixed(landed, "T-2");
const claimed = await iterate(landed, "T-4", CAPPED, [CLAIM]);
await attestFixed(landed, "T-4", [CONFIRMED]);
await D.call("resolve_task", { run_id: landed.run_id, task_id: "T-3", resolution: "waived", reason: "the operator's ruling" });
const landedReport = await landAndClose(landed);
const landedState = stateOf(landed);
const headOf = (task) => landedState.lanes.find(({ task_id }) => task_id === task).last_head_sha;

test("P-7.1 the report has one line per step with the numbers of the head that landed, or why none ran", () => {
  assert.deepEqual(outcomesOf(weak), ["caught", "survived", "survived"]);
  assert.equal(weak.rec.lane_status, "checking");
  assert.deepEqual(outcomesOf(strong), ["caught", "caught", "caught"]);
  assert.notEqual(weak.result.head_sha, strong.result.head_sha);
  assert.deepEqual(outcomesOf(claimed), ["caught", "caught", "caught", "caught", "survived"]);
  assert.equal(documented.result.mutation.ran, false);
  assert.deepEqual(sectionOf(landedReport), [
    `- T-1: 3 caught, 0 confirmed equivalent, 0 timed out, 0 did not load, 0 not run, at ${strong.result.head_sha.slice(0, 12)}: all caught`,
    "- T-2: none run (no acceptance check is a test with a report that names its tests)",
    "- T-3: none run (closed by hand)",
    `- T-4: 4 caught, 1 confirmed equivalent, 0 timed out, 0 did not load, 0 not run, at ${claimed.result.head_sha.slice(0, 12)}: all caught`,
  ]);
  for (const { result } of [strong, claimed]) git(landed.repo, "merge-base", "--is-ancestor", result.head_sha, landedState.integration_branch);
});

function lineAfter(change, task = "T-1") {
  const state = structuredClone(landedState);
  change({ state, task: state.tasks.find(({ id }) => id === task), lane: state.lanes.find(({ task_id }) => task_id === task) });
  const line = mutationReportSection(state).find((each) => each.startsWith(`- ${task}: `));
  return line.slice(`- ${task}: `.length);
}

const iterationsOf = (lane) => lane.history.filter(({ failing }) => failing);
const OTHER_HEAD = "b".repeat(40);

test("P-7.1 a step whose head did not land, was not attested or is still open shows no numbers but the reason", () => {
  const head = headOf("T-1").slice(0, 12);
  const { id } = landedState.lanes.find(({ task_id }) => task_id === "T-1");
  const cases = [
    [({ lane }) => { lane.merged = false; }, `${id} has not landed`],
    [({ lane }) => { Object.assign(lane, { merged: false, status: "superseded", superseded_by: "conflict lane" }); }, `${id} did not land by itself: conflict lane`],
    [({ lane }) => { lane.last_head_sha = OTHER_HEAD; }, `${id} landed at bbbbbbbbbbbb, and its last attested head is ${head}`],
    [({ lane }) => { lane.history = iterationsOf(lane); }, `${id} landed at ${head}, and it was not attested`],
    [({ lane }) => { delete iterationsOf(lane).at(-1).mutation; }, `${id} recorded no changes for ${head}`],
    [({ lane, task }) => { lane.status = "returned"; lane.merged = false; task.status = "returned"; }, "T-1 was still open when the build closed: returned"],
    [({ lane, task }) => { lane.task_id = "T-9"; Object.assign(task, { gate_closed: { cycle: 1 }, resolution: { kind: "landed_by", by_task: "T-2", auto: true } }); }, "T-1 was closed without a lane of its own: landed_by T-2"],
    [({ lane }) => { iterationsOf(lane).at(-1).mutation = { ran: false, why: "setup failed:\n## exit 1" }; }, "setup failed: ## exit 1"],
  ];
  for (const [change, why] of cases) assert.equal(lineAfter(change), `none run (${why})`);
});

test("P-7.1 a task closed by hand reads so also when its lane had judged changes", () => {
  for (const kind of ["waived", "on_base", "accepted"])
    assert.equal(lineAfter(({ task }) => { task.resolution = { kind, by_task: null }; }), "none run (closed by hand)");
});

test("P-7.1 a later task gets a line, and a task with several lanes shows the one that landed last", () => {
  const laterLane = (change) => ({ state, lane }) => {
    const later = { ...structuredClone(lane), id: "L-9", last_head_sha: OTHER_HEAD };
    for (const row of later.history) {
      if (row.attest) row.snapshot = OTHER_HEAD;
      else if (row.failing) Object.assign(row, { head_sha: OTHER_HEAD, mutation: { ...row.mutation, head_sha: OTHER_HEAD, not_run: 7 } });
    }
    state.lanes.push({ ...later, ...change });
  };
  assert.match(lineAfter(laterLane({})), /, 7 not run, at bbbbbbbbbbbb$/);
  assert.equal(lineAfter(laterLane({ merged: false, status: "returned" })), lineAfter(() => {}));

  const state = structuredClone(landedState);
  state.tasks.push({ ...state.tasks[0], id: "T-5", plan_step: null, source: "gate-finding" });
  state.lanes.push({ ...state.lanes[0], id: "L-9", task_id: "T-5" });
  assert.equal(mutationReportSection(state).filter(Boolean).at(-1), `- T-5: ${lineAfter(() => {})}`);
});

const lastMutationOf = (lane) => iterationsOf(lane).at(-1).mutation;
const addRows = (count, outcome) => ({ lane }) => {
  const { rows } = lastMutationOf(lane);
  rows.push(...Array.from({ length: count }, (_, i) => ({ ...rows[0], id: `number@9:${i}`, line: 9, outcome })));
};

test("P-7.4 all caught stands only behind the numbers of a step whose every change was caught or confirmed", () => {
  const at = `at ${headOf("T-1").slice(0, 12)}`;
  const cases = [
    [() => {}, `3 caught, 0 confirmed equivalent, 0 timed out, 0 did not load, 0 not run, ${at}: all caught`],
    [addRows(1, "timed out"), `3 caught, 0 confirmed equivalent, 1 timed out, 0 did not load, 0 not run, ${at}`],
    [({ lane }) => { lastMutationOf(lane).not_run = 12; }, `3 caught, 0 confirmed equivalent, 0 timed out, 0 did not load, 12 not run, ${at}`],
    [addRows(2, "unproven"), `3 caught, 0 confirmed equivalent, 0 timed out, 0 did not load, 0 not run, 2 unproven, ${at}`],
    [({ lane }) => { lastMutationOf(lane).unproven = "the checks do not pass again on the unchanged code"; }, `3 caught, 0 confirmed equivalent, 0 timed out, 0 did not load, 0 not run, ${at}`],
    [addRows(3, "did not load"), `3 caught, 0 confirmed equivalent, 0 timed out, 3 did not load, 0 not run, ${at}`],
    [addRows(1, "survived"), `3 caught, 0 confirmed equivalent, 0 timed out, 0 did not load, 0 not run, 1 not noticed, ${at}`],
    [({ lane }) => { lastMutationOf(lane).rows = []; }, `0 caught, 0 confirmed equivalent, 0 timed out, 0 did not load, 0 not run, ${at}`],
  ];
  for (const [change, line] of cases) assert.equal(lineAfter(change), line);
});

test("P-7.4 a claim counts as confirmed only for the change and the text of the file that the reviewer confirmed", () => {
  assert.match(lineAfter(() => {}, "T-4"), /^4 caught, 1 confirmed equivalent, .*: all caught$/);
  for (const change of [
    ({ task }) => { delete task.confirmed_claims; },
    ({ task }) => { task.confirmed_claims[0].file_sha256 = "c".repeat(64); },
    ({ task }) => { task.confirmed_claims[0].change = "comparison@9:1"; },
  ]) assert.match(lineAfter(change, "T-4"), /^4 caught, 0 confirmed equivalent, 0 timed out, 0 did not load, 0 not run, 1 not noticed, at [0-9a-f]{12}$/);
});

const NEW_PROMPT_SECTIONS = /^## (?:Changes no test noticed|Small wrong changes failed|Changes claimed as equivalent)/m;

async function completeWithoutChanges(run) {
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const { lane, rec, result } = await iterate(run, "T-1", WEAK);
  assert.ok(!lane.command.includes("--mutation-file"));
  assert.ok(!lastLaneOf(run, "T-1").launch_spec.args.includes("--mutation-file"));
  assert.ok(!Object.hasOwn(result, "mutation"));
  assert.deepEqual([rec.failing, rec.lane_status], [[], "attesting"]);
  const { prompt_file } = await attestFixed(run, "T-1");
  for (const file of [lane.prompt_file, prompt_file]) assert.doesNotMatch(fs.readFileSync(file, "utf8"), NEW_PROMPT_SECTIONS);
  const report = await landAndClose(run);
  assert.equal(stateOf(run).outcome, "complete");
  return report;
}

test("P-7.2 a build made with mutation: false runs no change and its report says mutation: off", async () => {
  const run = await startBuild("switched-off", { steps: STEPS.slice(0, 1), params: { mutation: false } });
  assert.deepEqual(sectionOf(await completeWithoutChanges(run)), ["mutation: off"]);
});

test("P-7.3 an open build whose state has no mutation field is resumed, closes as complete and has no new section", async () => {
  const run = await startBuild("open-build", { steps: STEPS.slice(0, 1) });
  const { mutation, ...before } = stateOf(run);
  assert.equal(mutation, true);
  write(run.state_file, before);
  const resumed = await D.call("create_impl_run", { plan_path: run.plan, repo: run.repo, path_env: process.env.PATH });
  assert.deepEqual([resumed.resumed, resumed.run_id], [true, run.run_id]);
  const report = await completeWithoutChanges(run);
  assert.ok(!Object.hasOwn(stateOf(run), "mutation"));
  assert.doesNotMatch(report, /Small wrong changes|mutation: off/);
});

test("AC-7 list_runs names the capability mutation", async () => {
  assert.ok((await D.call("list_runs", {})).capabilities.includes("mutation"));
});
