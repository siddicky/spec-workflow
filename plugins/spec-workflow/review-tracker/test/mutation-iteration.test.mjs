import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeRepo, makeWorkspace, read, runtimeFor, write } from "./helpers/realign.mjs";

const T = setupTestEnv("rt-mutation-iteration-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1", "P-1.1"];
const CHECK = "node --test test/value.test.mjs";
const DOCKER = { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) };
const dock = installFakeDocker(T.root, DOCKER);
const containerRuns = () => dock.calls().filter((call) => call.sub === "exec").length;

const FIRST_LINE = "export const unit = \"years\";\n";
const BASE = `${FIRST_LINE}export const value = (n) => n;\n`;
const ADULT = `${FIRST_LINE}export const value = (age) => age >= 18;\n`;
const CAPPED = `${FIRST_LINE}export const value = (n) => (n > 10 ? 10 : n);\n`;
const testFile = (...asserts) => `import test from "node:test";
import assert from "node:assert/strict";
import { value } from "../src/value.mjs";
test("gives the value", () => {
${asserts.map(([input, expected]) => `  assert.equal(value(${input}), ${expected});`).join("\n")}
});
`;
const WEAK_ADULT = { "src/value.mjs": ADULT, "test/value.test.mjs": testFile([30, true], [10, false]) };
const STRONG_ADULT = { "src/value.mjs": ADULT, "test/value.test.mjs": testFile([30, true], [10, false], [18, true], [17, false]) };
const ONE_EQUIVALENT = { "src/value.mjs": CAPPED, "test/value.test.mjs": testFile([20, 10], [10.5, 10], [9.5, 9.5]) };
const EQUIVALENT = { file: "src/value.mjs", change: "comparison@2:32" };
const REASON = "for n = 10 both give 10";

const planText = (alias) => `# Return the value
> Status: APPROVED by user on 2026-12-26

${alias ? `## Repos\n\n- \`${alias}\` the only repo it changes\n\n` : ""}## Steps

1. **Return the value.**
   Files: \`src/value.mjs\`, \`test/value.test.mjs\`.
   Depends on: none${alias ? `\n   Repo: ${alias}` : ""}

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`${CHECK}\` |

## Pins

- P-1.1 the function gives the value
  no twin: the changes are what is tried here
`;

let builds = 0;
async function startBuild(params = {}) {
  const name = `mutation-${++builds}`;
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: { "src/value.mjs": BASE } });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, planText());
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(CLAIMS), params });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  return { ...run, repo, plan };
}

const assign = (run) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
const record = (run, lane) => D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
const laneOf = (run, lane) => read(run.state_file).lanes.find(({ id }) => id === lane.lane_id);
const claimsFileOf = (lane) => path.join(path.dirname(lane.qa_dir), "mutation", "claims.json");
const promptOf = ({ prompt_file }) => fs.readFileSync(prompt_file, "utf8");
const survivorsSection = (lane) => promptOf(lane).split(/^(?=## )/m).find((part) => part.startsWith("## Changes no test noticed\n")) ?? "";
const itemOf = (lane, id) => survivorsSection(lane).split(/^(?=\d+\. )/m).find((item) => item.split("\n")[0].includes(`\`${id}\``)) ?? "";
const entriesOf = (rec) => rec.failing.map(({ ac }) => ac);

/** One iteration up to its result file; the executor writes `files` in the worktree and `claims` in the lane's claims file. */
async function iterate(run, { files = {}, claims, assigned } = {}) {
  const lane = assigned ?? await assign(run);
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
  const resultFile = path.join(lane.out_dir, "result.json");
  return { ...lane, resultFile, result: read(resultFile) };
}

const outcomesOf = ({ result }) => result.mutation.rows.map(({ id, outcome }) => [id, outcome]).sort();

/** Records `lane` with its result changed by `change`, gives the answer to `body`, and puts the build's state and the result back. */
async function recordedWith({ run, lane }, change, body = (rec) => rec) {
  const state = read(run.state_file);
  const result = structuredClone(lane.result);
  change(result);
  write(lane.resultFile, result);
  try {
    return await body(await record(run, lane));
  } finally {
    write(run.state_file, state);
    write(lane.resultFile, lane.result);
  }
}

const rowsWith = (counts) => Object.entries(counts).flatMap(([outcome, count]) =>
  Array.from({ length: count }, (_, i) => ({ ...ROW, id: `comparison@${i + 1}:9`, line: i + 1, outcome, reason: `it ended as ${outcome}` })));

const weakRun = await startBuild();
const strongRun = await startBuild();
const cappedRun = await startBuild();
const runsBeforeRecording = containerRuns();
const [weakLane, strongLane, cappedLane] = await Promise.all([
  iterate(weakRun, { files: WEAK_ADULT }), iterate(strongRun, { files: STRONG_ADULT }), iterate(cappedRun, { files: ONE_EQUIVALENT })]);
const weakAnswer = await record(weakRun, weakLane);
const afterWeak = await assign(weakRun);
const cappedAnswer = await record(cappedRun, cappedLane);
const claimed = await iterate(cappedRun, { claims: [{ ...EQUIVALENT, reason: REASON }] });
const capped = { run: cappedRun, lane: claimed };
const runsAfterRecording = containerRuns();
const strong = { run: strongRun, lane: strongLane };
const [ROW] = strongLane.result.mutation.rows;

test("P-4.1 an iteration whose test passes with a change is failed and does not reach the attester; a stronger test does", async () => {
  assert.equal(weakRun.mutation, true);
  assert.equal(read(weakRun.state_file).mutation, true);
  assert.equal(weakLane.result.all_passed, true, JSON.stringify(weakLane.result.checks));
  assert.deepEqual(outcomesOf(weakLane), [["comparison@2:35", "survived"], ["number@2:38.1", "survived"], ["number@2:38.2", "survived"]]);
  assert.equal(weakAnswer.all_passed, false);
  assert.equal(weakAnswer.lane_status, "checking");
  assert.deepEqual(weakAnswer.failing.map(({ ac, cmd, exit }) => [ac, cmd, exit]), Array(3).fill(["mutation", CHECK, null]));
  for (const { reason } of weakAnswer.failing) assert.ok(reason.includes("src/value.mjs:2"), reason);
  assert.equal(runsAfterRecording, runsBeforeRecording, "the container checks are held back");

  const second = await iterate(weakRun, { assigned: afterWeak, files: STRONG_ADULT });
  assert.ok(second.result.mutation.rows.every(({ outcome }) => outcome === "caught"), JSON.stringify(outcomesOf(second)));
  const passed = await record(weakRun, second);
  assert.deepEqual(passed.failing, []);
  assert.equal(passed.lane_status, "attesting");
  assert.ok(containerRuns() > runsAfterRecording);
});

test("P-4.1 a result without mutation, for another head or whose checks did not pass again on the unchanged code is failed", async () => {
  const before = containerRuns();
  const changes = [
    [(r) => { delete r.mutation; }, /has no `mutation`/],
    [(r) => { r.mutation = null; }, /has no `mutation`/],
    [(r) => { r.mutation.head_sha = "f".repeat(40); }, /for another head/],
    [(r) => { delete r.mutation.rows; }, /cannot be read/],
    [(r) => { r.mutation.rows[0].outcome = "noticed"; }, /no known outcome/],
    [(r) => { r.mutation.rows[0].outcome = "unproven"; r.mutation.unproven = "the checks do not pass again on the unchanged code: exit 1"; }, /do not pass again on the unchanged code/],
  ];
  for (const [change, reason] of changes) {
    const rec = await recordedWith(strong, change);
    assert.deepEqual(rec.failing.map(({ ac, cmd, exit }) => [ac, cmd, exit]), [["mutation", CHECK, null]], String(reason));
    assert.match(rec.failing[0].reason, reason);
    assert.equal(rec.lane_status, "checking");
  }
  assert.equal(containerRuns(), before, "the container checks are held back");
  assert.equal((await recordedWith(strong, () => {})).lane_status, "attesting");
});

async function rerunAfterOutage(run, files) {
  const down = path.join(T.root, `${path.basename(run.repo)}-service-down`);
  write(down, "");
  const connects = `import fs from "node:fs";
test("connects", () => { if (fs.existsSync(${JSON.stringify(down)})) throw new Error("connect ECONNREFUSED 127.0.0.1:5432"); });
`;
  const lane = await iterate(run, { files: { ...files, "test/value.test.mjs": files["test/value.test.mjs"] + connects } });
  assert.equal(lane.result.all_passed, false);
  assert.equal(lane.result.mutation, undefined);
  const spoiled = { ran: true, head_sha: lane.result.head_sha, rows: [{ file: "src/spoiled.mjs", line: 9, id: "number@9:1", outcome: "survived" }], not_run: 0 };
  write(lane.resultFile, { ...lane.result, mutation: spoiled });
  fs.rmSync(down);
  const rerun = await D.call("rerun_lane_checks", { run_id: run.run_id, lane_id: lane.lane_id, reason: "the database was down", accept_unclassified: true });
  await D.runShellAsync(rerun.command);
  return record(run, lane);
}

test("P-4.1 a rerun of spoiled checks replaces the rows: with a survivor it is failed and names it, without one it is passed", async () => {
  const runs = [await startBuild(), await startBuild()];
  const [survived, clean] = await Promise.all([rerunAfterOutage(runs[0], WEAK_ADULT), rerunAfterOutage(runs[1], STRONG_ADULT)]);
  assert.equal(survived.lane_status, "checking");
  assert.deepEqual(entriesOf(survived), ["mutation", "mutation", "mutation"]);
  for (const { reason } of survived.failing) assert.ok(reason.includes("src/value.mjs:2"), reason);
  assert.deepEqual(clean.failing, []);
  assert.equal(clean.lane_status, "attesting");
});

test("P-4.1 a second lane of the task still judges the lines that the first one added", async () => {
  const run = await startBuild({ lane_iter_cap: 1 });
  const base = git(run.repo, "rev-parse", "HEAD");
  const first = await iterate(run, { files: WEAK_ADULT });
  assert.equal((await record(run, first)).lane_status, "returned");
  const second = await iterate(run, { files: { "docs/value.md": "eighteen\n" } });
  assert.notEqual(second.lane_id, first.lane_id);
  const { args } = laneOf(run, second).launch_spec;
  assert.deepEqual(read(args[args.indexOf("--mutation-file") + 1]), { base, claims_file: claimsFileOf(second), confirmed: [] });
  assert.deepEqual(outcomesOf(second), outcomesOf(first));
});

test("P-4.1 a workspace build judges the changes too", async () => {
  const services = { "web-api": { build: { context: "." } } };
  const { ws } = makeWorkspace(T.root, "ws", ["api"], { stateDir: T.stateDir, files: { "src/value.mjs": BASE } });
  const plan = path.join(T.root, "ws.plan.md");
  write(plan, planText("api"));
  const { checks } = runtimeFor(CLAIMS);
  for (const check of Object.values(checks)) check.service = "web-api";
  dock.setControl({ ...DOCKER, model: { services } });
  const run = await createNewRulesBuild(tools, T.root, { name: "ws", workspace: ws, plan, runtime: { checks } });
  assert.equal(run.mutation, true);
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const rec = await record(run, await iterate(run, { files: WEAK_ADULT }));
  dock.setControl(DOCKER);
  assert.deepEqual(entriesOf(rec), ["mutation", "mutation", "mutation"]);
});

test("P-4.2 the next prompt shows each survivor with its place, both lines and both ways out", async () => {
  assert.equal(survivorsSection(weakLane), "", "the first prompt has no such section");
  const section = survivorsSection(afterWeak);
  const items = section.split(/^(?=\d+\. )/m).slice(1);
  assert.equal(items.length, 3, section);
  const newLines = {
    "comparison@2:35": "export const value = (age) => age > 18;",
    "number@2:38.1": "export const value = (age) => age >= 19;",
    "number@2:38.2": "export const value = (age) => age >= 17;",
  };
  for (const [id, newLine] of Object.entries(newLines)) {
    const at = items.findIndex((item) => item.includes(`\`${id}\``));
    assert.ok(at >= 0, `${id} is missing in:\n${section}`);
    assert.ok(items[at].startsWith(`${at + 1}. src/value.mjs:2`), items[at]);
    for (const text of ["export const value = (age) => age >= 18;", newLine, `\`${CHECK}\``]) assert.ok(items[at].includes(text), `${id} lacks ${text}:\n${items[at]}`);
  }
  for (const text of ["Add or strengthen a test so that it fails with this change", "when no input can tell the two apart, claim it with the reason",
    claimsFileOf(afterWeak), "Never change the production code only to remove the place", "At most 20 percent"])
    assert.ok(section.includes(text), `the section lacks ${text}:\n${section}`);
  const [, example] = /```json\n(.*)\n```/.exec(section);
  assert.deepEqual(JSON.parse(example).claims.map(Object.keys), [["file", "change", "reason"]]);
  assert.ok(fs.existsSync(path.dirname(claimsFileOf(afterWeak))), "the folder of the claims file is there");
});

test("P-4.3 more than two changes that timed out twice fail the iteration, or more than a tenth of the judged ones when that is more", async () => {
  for (const [judged, timedOut, passes] of [[10, 2, true], [10, 3, false], [20, 2, true], [20, 3, false], [40, 4, true], [40, 5, false]]) {
    const name = `${timedOut} of ${judged}`;
    const rows = rowsWith({ caught: judged - timedOut, "timed out": timedOut, "did not load": 7 });
    const rec = await recordedWith(strong, (r) => { r.mutation.rows = rows; });
    assert.equal(rec.lane_status, passes ? "attesting" : "checking", name);
    assert.deepEqual(entriesOf(rec), passes ? [] : ["mutation"], name);
    if (!passes) assert.ok(rec.failing[0].reason.includes(`${name} judged changes`), rec.failing[0].reason);
  }
});

test("P-4.3 the next prompt says that too many changes timed out", async () => {
  const next = await recordedWith(strong, (r) => { r.mutation.rows = rowsWith({ caught: 7, "timed out": 3 }); }, () => assign(strong.run));
  assert.match(promptOf(next), /3 of 10 judged changes ran into their time limit twice/);
  assert.equal(survivorsSection(next), "");
});

test("P-4.4 changes that were not run, did not load or timed out within the limit fail nothing, and nothing calls them caught", async () => {
  const mutation = { rows: rowsWith({ caught: 5, "did not load": 3, "timed out": 2 }), not_run: 12, not_run_reason: "the 10 minutes" };
  await recordedWith(strong, (r) => Object.assign(r.mutation, mutation), async (rec) => {
    assert.deepEqual(rec.failing, []);
    assert.equal(rec.lane_status, "attesting");
    assert.doesNotMatch(JSON.stringify(rec), /caught/i);
    const kept = laneOf(strong.run, strong.lane).history.at(-1).mutation;
    assert.equal(kept.rows.filter(({ outcome }) => outcome === "caught").length, 5);
    assert.deepEqual([kept.not_run, kept.not_run_reason], [12, "the 10 minutes"]);
    await D.attest(strong.run, strong.lane.lane_id, "T-1", "PARTIAL");
    assert.doesNotMatch(promptOf(await assign(strong.run)), /caught/i);
  });
});

test("P-4.4 a step on which no change could be made is passed", async () => {
  const run = await startBuild();
  const lane = await iterate(run, { files: { "test/value.test.mjs": testFile([3, 3]) } });
  assert.equal(lane.result.mutation.ran, false);
  const rec = await record(run, lane);
  assert.deepEqual(rec.failing, []);
  assert.equal(rec.lane_status, "attesting");
});

test("P-4.5 after an iteration that failed only by survivors, claims with a reason and no commit let the lane go to its attester", async () => {
  assert.equal(cappedLane.result.mutation.rows.length, 5);
  assert.deepEqual(outcomesOf(cappedLane).filter(([, outcome]) => outcome !== "caught"), [[EQUIVALENT.change, "survived"]]);
  assert.deepEqual(entriesOf(cappedAnswer), ["mutation"]);
  assert.equal(claimed.result.committed, false);
  assert.equal(claimed.result.head_sha, cappedLane.result.head_sha);
  await recordedWith(capped, () => {}, (rec) => {
    assert.deepEqual(rec.failing, []);
    assert.equal(rec.lane_status, "attesting");
    const row = laneOf(cappedRun, claimed).history.at(-1).mutation.rows.find(({ outcome }) => outcome === "survived");
    assert.deepEqual([row.id, row.claim.reason], [EQUIVALENT.change, REASON]);
  });
});

test("P-4.5 an iteration without a commit fails as before when no survivor got a new claim with a reason", async () => {
  const kept = read(claimsFileOf(claimed));
  const failsAsBefore = async (name, claims, claimOnRow) => {
    write(claimsFileOf(claimed), { claims });
    const rec = await recordedWith(capped, (r) => {
      const row = r.mutation.rows.find(({ outcome }) => outcome === "survived");
      delete row.claim;
      if (claimOnRow) row.claim = claimOnRow;
    });
    assert.deepEqual(entriesOf(rec), ["mutation", "executor"], name);
    assert.ok(rec.failing[0].reason.includes("src/value.mjs:2"), name);
    assert.equal(rec.lane_status, "checking", name);
  };
  await failsAsBefore("no claim", []);
  await failsAsBefore("an empty reason", [{ ...EQUIVALENT, reason: "" }], { reason: "" });
  await failsAsBefore("a blank reason", [{ ...EQUIVALENT, reason: " \n" }], { reason: " \n" });
  await failsAsBefore("no reason", [EQUIVALENT], {});
  await failsAsBefore("another change", [{ ...EQUIVALENT, change: "comparison@1:1", reason: REASON }]);
  await failsAsBefore("another file", [{ ...EQUIVALENT, file: "src/other.mjs", reason: REASON }]);
  write(claimsFileOf(claimed), kept);
});

test("P-4.5 an iteration without a commit fails as before when the last iteration also failed by a check", async () => {
  const state = read(cappedRun.state_file);
  const changed = structuredClone(state);
  changed.lanes[0].history.at(-1).failing.push({ ac: "AC-1", cmd: CHECK, exit: 1 });
  write(cappedRun.state_file, changed);
  const rec = await recordedWith(capped, () => {});
  write(cappedRun.state_file, state);
  assert.deepEqual(entriesOf(rec), ["executor"]);
  assert.equal(rec.lane_status, "checking");
});

test("P-4.5 a claim with an empty reason and one that is not new do not stand in for a commit", async () => {
  const run = await startBuild();
  const files = { ...ONE_EQUIVALENT, "test/value.test.mjs": testFile([20, 10], [10.5, 10]) };
  const lane = await iterate(run, { files, claims: [{ ...EQUIVALENT, reason: REASON }, { file: "src/value.mjs", change: "number@2:34.2", reason: "" }] });
  const rec = await record(run, lane);
  assert.deepEqual(entriesOf(rec), ["mutation"]);
  assert.match(rec.failing[0].reason, /number@2:34\.2.*its claim has no reason/);
  const next = await iterate(run);
  const item = itemOf(next, EQUIVALENT.change);
  assert.match(item, /the claim stays in the claims file/);
  assert.ok(item.includes(REASON), item);
  assert.deepEqual(entriesOf(await record(run, next)), ["mutation", "executor"]);
});

test("P-4.5 on a new lane, an iteration with claims and no commit is judged by the last iteration of the lane before it", async () => {
  const claim = { ...EQUIVALENT, reason: REASON };
  const twoSurvivors = { ...ONE_EQUIVALENT, "test/value.test.mjs": testFile([20, 10], [10.5, 10]) };
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push(await startBuild({ lane_iter_cap: 1 }));
  const onNewLane = async (run, first, claims) => {
    const firstLane = await iterate(run, first);
    const returned = await record(run, firstLane);
    assert.deepEqual([returned.lane_status, entriesOf(returned)], ["returned", ["mutation"]]);
    const lane = await iterate(run, { claims });
    assert.notEqual(lane.lane_id, firstLane.lane_id);
    assert.deepEqual([lane.result.committed, lane.result.head_sha], [false, firstLane.result.head_sha]);
    return { lane, answer: await record(run, lane) };
  };
  const [claimed, blank, claimedAgain] = await Promise.all([
    onNewLane(runs[0], { files: ONE_EQUIVALENT }, [claim]),
    onNewLane(runs[1], { files: ONE_EQUIVALENT }, [{ ...claim, reason: " " }]),
    onNewLane(runs[2], { files: twoSurvivors, claims: [claim] }, [claim]),
  ]);
  assert.deepEqual([claimed.answer.lane_status, entriesOf(claimed.answer)], ["attesting", []]);
  assert.deepEqual(entriesOf(blank.answer), ["mutation", "executor"]);
  assert.deepEqual(entriesOf(claimedAgain.answer), ["mutation"]);
  assert.match(claimedAgain.answer.failing[0].reason, /number@2:34\.2/);
  const item = itemOf(claimedAgain.lane, EQUIVALENT.change);
  assert.match(item, /Still to do/);
  assert.ok(item.includes(REASON), item);
  assert.ok(survivorsSection(claimedAgain.lane).includes(claimsFileOf(claimedAgain.lane)));
});

const claimedRows = (count, judged) => rowsWith({ survived: count, caught: judged - count, "did not load": 5 })
  .map((row) => (row.outcome === "survived" ? { ...row, claim: { reason: REASON } } : row));

test("P-4.5 more claims than a fifth of the judged changes are refused, and the next prompt shows them again", async () => {
  for (const [count, judged, passes] of [[1, 5, true], [2, 5, false], [4, 20, true], [5, 20, false]]) {
    const name = `${count} of ${judged}`;
    const rec = await recordedWith(strong, (r) => { r.mutation.rows = claimedRows(count, judged); });
    assert.equal(rec.lane_status, passes ? "attesting" : "checking", name);
    assert.deepEqual(entriesOf(rec), passes ? [] : ["mutation"], name);
    if (!passes) assert.ok(rec.failing[0].reason.includes(`the claims are refused: ${name} judged changes`), rec.failing[0].reason);
  }
  const section = survivorsSection(await recordedWith(strong, (r) => { r.mutation.rows = claimedRows(2, 5); }, () => assign(strong.run)));
  assert.match(section, /^2\. src\/value\.mjs:2/m);
  assert.match(section, /the claims are refused: 2 of 5 judged changes/);
});

test("P-4.5 claims are refused before the attester when it would be of the executor's model family or of an unknown one", async () => {
  const refusedWith = async (change) => {
    const state = read(strong.run.state_file);
    const changed = structuredClone(state);
    change(changed);
    write(strong.run.state_file, changed);
    const rec = await recordedWith(strong, (r) => { r.mutation.rows = claimedRows(1, 5); });
    write(strong.run.state_file, state);
    assert.deepEqual(entriesOf(rec), ["mutation"]);
    assert.equal(rec.lane_status, "checking");
    return rec.failing[0].reason;
  };
  const attestedBy = (attester, attester_model) => (state) => Object.assign(state, { attester, attester_model });
  assert.match(await refusedWith(attestedBy("agy", "claude-opus-5-6")), /claude-opus-5-6 \(claude\) would be of the executor's model family/);
  assert.match(await refusedWith(attestedBy("agy", "mystery-1")), /family of mystery-1 \(unknown family\) is not known/);
  assert.match(await refusedWith((state) => { state.lanes[0].attempts[0].execution.model = "mystery-1"; }), /family of mystery-1 \(unknown family\) is not known/);
});

async function assertRunsNone(run) {
  const lane = await iterate(run, { files: WEAK_ADULT });
  assert.ok(!lane.command.includes("--mutation-file"));
  assert.equal(lane.result.mutation, undefined);
  const rec = await record(run, lane);
  assert.deepEqual(rec.failing, []);
  assert.equal(rec.lane_status, "attesting");
}

const resume = (run, params) => D.call("create_impl_run", { plan_path: run.plan, repo: run.repo, path_env: process.env.PATH, ...params });

test("P-4.1 a build made with mutation: false keeps that when it is resumed and runs no changes", async () => {
  const run = await startBuild({ mutation: false });
  assert.equal(run.mutation, false);
  assert.equal((await resume(run, { mutation: true })).mutation, false);
  await assertRunsNone(run);
});

test("P-4.1 a build whose state has no mutation field stays without one when it is resumed and runs no changes", async () => {
  const run = await startBuild();
  const state = read(run.state_file);
  delete state.mutation;
  write(run.state_file, state);
  const resumed = await resume(run);
  assert.equal(resumed.resumed, true);
  assert.ok(!Object.hasOwn(resumed, "mutation"));
  assert.ok(!Object.hasOwn(read(run.state_file), "mutation"));
  await assertRunsNone(run);
});
