import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, makeWorkspace, read, runtimeFor, write } from "./helpers/realign.mjs";
import { failureSignatures } from "../bin/check-delta.mjs";
import { runTwins } from "../bin/twin-run.mjs";
import { owedTwins } from "../server/twins.mjs";

const T = setupTestEnv("rt-twin-iteration-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1", "P-1.1", "P-1.2"];
const DOCKER = { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) };
const dock = installFakeDocker(T.root, DOCKER);
const containerRuns = () => dock.calls().filter((c) => c.sub === "exec").length;

const VALUE = (n) => `export const four = () => ${n};\n`;
const testFile = (...tests) => `import test from "node:test";
import assert from "node:assert/strict";
import { four } from "../src/value.mjs";
${tests.join("\n")}
test("loads", () => assert.equal(typeof four, "function"));
`;
const STRONG = testFile('test("gives 4", () => assert.equal(four(), 4));');
const WEAK = testFile('test("is a number", () => assert.equal(typeof four(), "number"));');
const CHECK = "node --test test/value.test.mjs";
const FIVE = { edits: [{ file: "src/value.mjs", before: "=> 4;", after: "=> 5;" }] };
const TOO_WEAK = "the check passes with the wrong answer, so its test is too weak: strengthen the test, not the twin";

const planText = (alias) => `# Return four
> Status: APPROVED by user on 2026-12-24

${alias ? `## Repos\n\n- \`${alias}\` the only repo it changes\n\n` : ""}## Steps

1. **Return four.**
   Files: \`src/value.mjs\`, \`test/value.test.mjs\`.
   Depends on: none${alias ? `\n   Repo: ${alias}` : ""}

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`${CHECK}\` |

## Pins

- P-1.1 the function gives 4
  Wrong answer: returns 5
- P-1.2 nothing is printed
  no twin: absence, nothing runs
`;

let builds = 0;
async function startBuild() {
  const name = `twins-${++builds}`;
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: { "src/value.mjs": VALUE(0) } });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, planText());
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(CLAIMS) });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  return { ...run, repo };
}

const assign = (run) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
const record = (run, lane) => D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
const twinsDirOf = (lane) => path.join(path.dirname(lane.qa_dir), "twins");
const laneOf = (run, lane) => read(run.state_file).lanes.find((l) => l.id === lane.lane_id);
const wrongAnswers = (lane) =>
  fs.readFileSync(lane.prompt_file, "utf8").split(/^(?=## )/m).find((part) => part.startsWith("## Wrong answers")) ?? "";

/** One iteration whose executor writes `files` in the worktree and `twins` in the lane's twins folder, up to its result file. */
async function iterate(run, { files = {}, twins = {} } = {}) {
  const lane = await assign(run);
  const asText = (twin) => (typeof twin === "string" ? twin : JSON.stringify(twin));
  const written = { ...files, ...Object.fromEntries(Object.entries(twins).map(([pin, twin]) => [path.join(twinsDirOf(lane), `${pin}.json`), asText(twin)])) };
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

test("P-3.1 the first prompt asks for the twin of the pin with a wrong answer and not for the pin with no twin", async () => {
  const run = await startBuild();
  assert.equal(run.twins, true);
  assert.equal(read(run.state_file).twins, true);
  const lane = await assign(run);
  const section = wrongAnswers(lane);
  for (const text of ["P-1.1", "the function gives 4", "returns 5", path.join(twinsDirOf(lane), "P-1.1.json"), '"edits"'])
    assert.ok(section.includes(text), `the section lacks ${text}:\n${section}`);
  assert.match(section, /may change: `src\/value\.mjs`$/m);
  assert.doesNotMatch(section, /P-1\.2|too weak/);
  const { args } = laneOf(run, lane).launch_spec;
  const asked = read(args[args.indexOf("--twins-file") + 1]);
  assert.equal(asked.dir, twinsDirOf(lane));
  assert.deepEqual(asked.twins.map(({ pin, ac, wrong_answer, cmd, files }) => ({ pin, ac, wrong_answer, cmd, files })),
    [{ pin: "P-1.1", ac: "AC-1", wrong_answer: "returns 5", cmd: CHECK, files: ["src/value.mjs", "test/value.test.mjs"] }]);
});

test("P-3.1 a task owes only the twins of the criteria one step delivers and whose check it holds", () => {
  const criterion = (n, steps) => ({ ac: `AC-${n}`, steps, check: { cmd: `node --test ${n}.test.mjs` }, pins: [{ id: `P-${n}.1`, text: "gives 4", wrong_answer: "gives 5" }] });
  const holding = (...ns) => ns.map((n) => ({ ac: `AC-${n}`, cmd: `node --test ${n}.test.mjs` }));
  const planned = { id: "T-1", source: "plan", plan_step: "1", files_line: ["src/one.mjs"], ac_refs: ["AC-1", "AC-2"], local_checks: holding(1) };
  const later = { id: "T-2", source: "plan", plan_step: "2", files_line: ["src/two.mjs"], ac_refs: ["AC-2", "AC-3"], local_checks: holding(3) };
  const repair = { id: "T-3", source: "verification", plan_step: null, ac_refs: ["AC-3", "AC-2"], local_checks: holding(3, 2) };
  const run = { twins: true, acs: [criterion(1, [1]), criterion(2, [1, 2]), criterion(3, [2])], tasks: [planned, later, repair] };
  const owed = (task) => owedTwins(run, task).map(({ pin, files }) => [pin, files]);
  assert.deepEqual(owed(planned), [["P-1.1", ["src/one.mjs"]]]);
  assert.deepEqual(owed(later), [["P-3.1", ["src/two.mjs"]]]);
  assert.deepEqual(owed(repair), [["P-3.1", ["src/two.mjs"]]]);
  assert.deepEqual(owedTwins({ ...run, twins: undefined }, planned), []);
});

test("P-3.5 a workspace build judges a twin in the repo of its step", async () => {
  const services = { "web-api": { build: { context: "." } } };
  dock.setControl({ model: { services }, exec: execRules(CLAIMS) });
  const { ws } = makeWorkspace(T.root, "ws", ["api"], { stateDir: T.stateDir, files: { "src/value.mjs": VALUE(0) } });
  const plan = path.join(T.root, "ws.plan.md");
  write(plan, planText("api"));
  const { checks } = runtimeFor(CLAIMS);
  for (const check of Object.values(checks)) check.service = "web-api";
  const run = await createNewRulesBuild(tools, T.root, { name: "ws", workspace: ws, plan, runtime: { checks } });
  assert.equal(run.twins, true);
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const lane = await iterate(run, GREEN);
  assert.equal(lane.result.twins[0].outcome, "rejected", lane.result.twins[0].reason);
  const rec = await record(run, lane);
  assert.deepEqual(rec.failing, []);
  assert.equal(rec.lane_status, "attesting");
  dock.setControl(DOCKER);
});

test("P-3.4 a test that accepts the wrong answer fails the iteration, and the next prompt says which test is too weak", async () => {
  const run = await startBuild();
  const before = containerRuns();
  const lane = await iterate(run, { files: { "src/value.mjs": VALUE(4), "test/value.test.mjs": WEAK }, twins: { "P-1.1": FIVE } });
  assert.equal(lane.result.all_passed, true, JSON.stringify(lane.result.checks));
  const rec = await record(run, lane);
  assert.equal(rec.all_passed, false);
  assert.equal(rec.lane_status, "checking");
  assert.deepEqual(rec.failing, [{ ac: "twin P-1.1", cmd: CHECK, exit: null, reason: lane.result.twins[0].reason }]);
  assert.equal(containerRuns(), before, "the container checks are held back");
  const section = wrongAnswers(await assign(run));
  assert.ok(section.includes("P-1.1") && section.includes(TOO_WEAK), section);
});

const GREEN = { files: { "src/value.mjs": VALUE(4), "test/value.test.mjs": STRONG }, twins: { "P-1.1": FIVE } };
const OTHER_SHA = "f".repeat(40);

test("P-3.5 a rejected twin lets the lane go to its attester, and the same result with one thing wrong about it does not", async () => {
  const changes = {
    "no twins key": (r) => { delete r.twins; },
    "another head": (r) => { r.twins[0].head_sha = OTHER_SHA; },
    "another command": (r) => { r.twins[0].cmd = "node --test test/other.test.mjs"; },
    "no list": (r) => { r.twins = { 0: r.twins[0] }; },
    "no row": (r) => { r.twins = []; },
    "a row for another pin": (r) => { r.twins[0].pin = "P-1.2"; },
    "two rows": (r) => { r.twins.push({ ...r.twins[0] }); },
    "an unknown outcome": (r) => { r.twins[0].outcome = "REJECTED"; },
    "another twin file": (r) => { r.twins[0].file_sha256 = "0".repeat(64); },
    "no twin file": (r) => { delete r.twins[0].file_sha256; },
  };
  const run = await startBuild();
  const lane = await iterate(run, GREEN);
  assert.equal(lane.result.twins[0].outcome, "rejected", lane.result.twins[0].reason);
  const state = read(run.state_file);
  const before = containerRuns();
  for (const [name, change] of Object.entries(changes)) {
    const result = structuredClone(lane.result);
    change(result);
    write(lane.resultFile, result);
    const rec = await record(run, lane);
    assert.equal(rec.all_passed, false, name);
    assert.deepEqual(rec.failing.map((f) => [f.ac, f.cmd, f.exit]), [["twin P-1.1", CHECK, null]], name);
    assert.ok(rec.failing[0].reason, name);
    assert.equal(rec.lane_status, "checking", name);
    write(run.state_file, state);
  }
  assert.equal(containerRuns(), before, "no container check ran for a twin that was not rejected");
  write(lane.resultFile, lane.result);
  const rec = await record(run, lane);
  assert.equal(rec.all_passed, true, JSON.stringify(rec.failing));
  assert.equal(rec.lane_status, "attesting");
  assert.ok(containerRuns() > before);
});

test("P-3.4 an iteration that changes only the twin file, with no commit, is judged by its twins", async () => {
  const run = await startBuild();
  const sameValue = { edits: [{ file: "src/value.mjs", before: "=> 4;", after: "=> 2 + 2;" }] };
  const first = await iterate(run, { ...GREEN, twins: { "P-1.1": sameValue } });
  assert.deepEqual((await record(run, first)).failing.map((f) => f.ac), ["twin P-1.1"]);
  const state = read(run.state_file);

  const unchanged = await iterate(run, { twins: { "P-1.1": sameValue } });
  assert.equal(unchanged.result.committed, false);
  assert.deepEqual((await record(run, unchanged)).failing.map((f) => f.ac), ["twin P-1.1", "executor"], "the same bytes written again are no change");

  const afterOtherFailure = await iterate(run, { twins: { "P-1.1": FIVE } });
  assert.equal(afterOtherFailure.result.twins[0].outcome, "rejected");
  assert.deepEqual((await record(run, afterOtherFailure)).failing.map((f) => f.ac), ["executor"], "the iteration before it did not fail on twins alone");

  write(run.state_file, state);
  fs.writeFileSync(path.join(twinsDirOf(first), "P-1.1.json"), JSON.stringify(sameValue));
  const corrected = await iterate(run, { twins: { "P-1.1": FIVE } });
  assert.equal(corrected.result.committed, false);
  assert.equal(corrected.result.head_sha, first.result.head_sha);
  const rec = await record(run, corrected);
  assert.deepEqual(rec.failing, []);
  assert.equal(rec.lane_status, "attesting");
});

const outsideService = (name) => {
  const down = path.join(T.root, name);
  fs.writeFileSync(down, "");
  const connect = `import fs from "node:fs";\ntest("connects", () => { if (fs.existsSync(${JSON.stringify(down)})) throw new Error("connect ECONNREFUSED 127.0.0.1:5432"); });\n`;
  return { connect, start: () => fs.rmSync(down) };
};

for (const [outcome, body] of [["rejected", STRONG], ["accepted", WEAK]])
  test(`P-3.7 the rerun of spoiled checks runs the twins, and its ${outcome} row is the one recorded`, async () => {
    const run = await startBuild();
    const service = outsideService(`service-down-${outcome}`);
    const lane = await iterate(run, { files: { ...GREEN.files, "test/value.test.mjs": body + service.connect }, twins: GREEN.twins });
    assert.equal(lane.result.all_passed, false);
    assert.equal(lane.result.twins, undefined);
    service.start();
    const rerun = await D.call("rerun_lane_checks", { run_id: run.run_id, lane_id: lane.lane_id, reason: "the database was down", accept_unclassified: true });
    await D.runShellAsync(rerun.command);
    const [row] = read(path.join(rerun.out_dir, "result.json")).twins;
    assert.equal(row.outcome, outcome, row.reason);
    const rec = await record(run, lane);
    const recorded = laneOf(run, lane).history.at(-1);
    assert.equal(recorded.twins.length, 1);
    assert.equal(recorded.twins[0].outcome, outcome);
    assert.equal(recorded.twins[0].log, row.log);
    assert.deepEqual(read(lane.resultFile).twins, [row]);
    assert.deepEqual(rec.failing, outcome === "rejected" ? [] : [{ ac: "twin P-1.1", cmd: CHECK, exit: null, reason: row.reason }]);
    assert.equal(rec.lane_status, outcome === "rejected" ? "attesting" : "checking");
  });

test("P-3.6 a missing twin, one that edits a test and one that does not compile each fail the iteration with the row's reason", async () => {
  const edit = (file, before, after) => ({ "P-1.1": { edits: [{ file, before, after }] } });
  const cases = [
    { twins: {}, outcome: "refused", reason: /missing/ },
    { twins: edit("test/value.test.mjs", "four(), 4", "four(), 5"), outcome: "refused", reason: /is a test file/ },
    { twins: edit("src/value.mjs", "=> 4;", "=> ;"), outcome: "unchecked", reason: /wrong answer/ },
  ];
  const run = await startBuild();
  for (const [i, { twins, outcome, reason }] of cases.entries()) {
    const lane = await iterate(run, { files: i === 0 ? GREEN.files : {}, twins });
    const [row] = lane.result.twins;
    assert.equal(row.outcome, outcome, row.reason);
    assert.match(row.reason, reason);
    const rec = await record(run, lane);
    assert.equal(rec.all_passed, false);
    assert.equal(rec.lane_status, "checking");
    assert.deepEqual(rec.failing, [{ ac: "twin P-1.1", cmd: CHECK, exit: null, reason: row.reason }]);
    assert.ok(wrongAnswers(await assign(run)).includes(row.reason));
    await D.call("reset_lane", { run_id: run.run_id, lane_id: lane.lane_id });
  }
});

let cases = 0;
/** Runs `twins` ([{pin, edits, cmd?, ac?}]) on a lane one commit ahead of its base, that commit changing only a file no check reads. */
async function runOnLane(files, twins, { checks, setup = [] } = {}) {
  const root = path.join(T.root, `lane-${++cases}`);
  const { git, dir: repo } = initGitRepo(path.join(root, "repo"), { ".gitignore": "cache/\nvendor/\n", ...files });
  const worktree = path.join(root, "L-1");
  git("worktree", "add", "-q", "-b", "lane", worktree);
  fs.writeFileSync(path.join(worktree, "NOTES.md"), "no check reads this\n");
  const inLane = (...args) => git("-C", worktree, ...args);
  inLane("add", ".");
  inLane("commit", "-qm", "notes");
  const headSha = inLane("rev-parse", "HEAD");
  for (const { pin, edits } of twins) write(path.join(root, "twins", `${pin}.json`), { edits });
  const listed = twins.map(({ pin, ac = "AC-3", cmd = CHECK }) => ({ pin, ac, wrong_answer: "another value", cmd, files: ["src"] }));
  const rows = await runTwins({ repo, worktree, headSha, twins: listed, dir: path.join(root, "twins"), setup,
    checks: checks ?? listed.map(({ ac, cmd }) => ({ ac, cmd, check_kind: "behavioral_test" })),
    pathEnv: [path.join(T.root, "programs"), path.dirname(process.execPath), process.env.PATH].join(path.delimiter),
    outDir: path.join(root, "out"), checkTimeoutSec: 60, setupTimeoutSec: 60 });
  return { headSha, rows: Object.fromEntries(rows.map((row) => [row.pin, row])) };
}
const logText = (file) => fs.readFileSync(file, "utf8");

const PAIR = "export const four = () => 4;\nexport const six = () => 6;\n";
const PAIR_TWINS = [
  { pin: "four", edits: [{ file: "src/pair.mjs", before: "=> 4;", after: "=> 5;" }] },
  { pin: "six", edits: [{ file: "src/pair.mjs", before: "=> 6;", after: "=> 7;" }] },
];

test("P-3.2 each twin runs alone on the lane's head, in a worktree as setup left it", async () => {
  const { headSha, rows } = await runOnLane({
    "src/pair.mjs": PAIR,
    "test/pair.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { four, six } from "../src/pair.mjs";
test("prints what it sees", () => {
  console.log(\`four=\${four()} six=\${six()}\`);
  console.log(\`head=\${execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()}\`);
  console.log(\`marker=\${fs.existsSync("cache/marker")} setup=\${fs.readFileSync("cache/setup", "utf8").trim()}\`);
  fs.writeFileSync("cache/marker", "left by a check");
  fs.writeFileSync("cache/setup", "left by a check");
});
test("gives 4", () => assert.equal(four(), 4));
test("gives 6", () => assert.equal(six(), 6));
`,
  }, PAIR_TWINS.map((twin) => ({ ...twin, cmd: "node --test test/pair.test.mjs" })), { setup: ["mkdir -p cache && echo made > cache/setup"] });
  for (const [pin, patched] of [["four", "four=5 six=6"], ["six", "four=4 six=7"]]) {
    const row = rows[pin];
    assert.equal(row.outcome, "rejected", row.reason);
    assert.equal(row.head_sha, headSha);
    assert.ok(logText(row.log).includes(patched), logText(row.log));
    assert.ok(logText(row.control_log).includes("four=4 six=6"));
    for (const log of [row.control_log, row.log]) {
      assert.ok(logText(log).includes(`head=${headSha}`));
      assert.ok(logText(log).includes("marker=false setup=made"));
    }
  }
});

test("P-3.2 each twin is run by the check of its own criterion", async () => {
  const testOf = (letter, name, value) => `import test from "node:test";
import assert from "node:assert/strict";
import { ${name} } from "../src/pair.mjs";
console.log("check ${letter}");
test("gives ${value}", () => assert.equal(${name}(), ${value}));
test("loads", () => {});
`;
  const { rows } = await runOnLane({ "src/pair.mjs": PAIR, "test/a.test.mjs": testOf("A", "four", 4), "test/b.test.mjs": testOf("B", "six", 6) }, [
    { ...PAIR_TWINS[0], ac: "AC-3", cmd: "node --test test/a.test.mjs" },
    { ...PAIR_TWINS[1], ac: "AC-4", cmd: "node --test test/b.test.mjs" },
  ]);
  for (const [pin, own, other, title] of [["four", "check A", "check B", "gives 4"], ["six", "check B", "check A", "gives 6"]]) {
    const row = rows[pin];
    assert.equal(row.outcome, "rejected", row.reason);
    assert.equal(row.failed_tests.length, 1);
    assert.ok(row.failed_tests[0].endsWith(title), row.failed_tests[0]);
    for (const log of [row.control_log, row.log]) {
      assert.ok(logText(log).includes(own));
      assert.ok(!logText(log).includes(other));
    }
  }
});

test("P-3.8 a check that cannot be repeated proves nothing, and one that can is run a third time without the edits", async () => {
  const outside = path.join(T.root, "outside-lines");
  const twin = [{ pin: "p", edits: FIVE.edits }];
  const once = testFile(`import fs from "node:fs";
test("finds no line of an earlier run", () => {
  const seen = fs.existsSync(${JSON.stringify(outside)}) ? fs.readFileSync(${JSON.stringify(outside)}, "utf8") : "";
  fs.appendFileSync(${JSON.stringify(outside)}, "a line\\n");
  assert.equal(seen, "");
});`);
  const unrepeatable = (await runOnLane({ "src/value.mjs": VALUE(4), "test/value.test.mjs": once }, twin)).rows.p;
  assert.equal(unrepeatable.outcome, "unchecked");
  assert.match(unrepeatable.reason, /does not pass again without the wrong answer/);
  assert.equal(logText(outside), "a line\n".repeat(3), "the control, the patched and the third run each reached the test");

  const printing = testFile('test("gives 4", () => { console.log(`value=${four()}`); assert.equal(four(), 4); });');
  const repeatable = (await runOnLane({ "src/value.mjs": VALUE(4), "test/value.test.mjs": printing }, twin)).rows.p;
  assert.equal(repeatable.outcome, "rejected", repeatable.reason);
  assert.match(logText(repeatable.log), /value=5/);
  assert.match(logText(repeatable.confirm_log), /value=4/);
});

const nodeTwin = (cmd = CHECK) => [{ pin: "p", cmd, edits: FIVE.edits }];

test("P-3.3 a Node test that passed without the edits and fails with them rejects the twin, and is named", async () => {
  const { rows } = await runOnLane({ "src/value.mjs": VALUE(4), "test/value.test.mjs": STRONG }, nodeTwin());
  assert.equal(rows.p.outcome, "rejected", rows.p.reason);
  assert.equal(rows.p.failed_tests.length, 1);
  assert.match(rows.p.failed_tests[0], /gives 4$/);
});

test("P-3.3 a check judged against its baseline accepts the twin when only the old failure is left", async () => {
  const oldFailure = testFile('test("gives 3", () => assert.equal(3, 4));', 'test("is a number", () => assert.equal(typeof four(), "number"));');
  const files = { "src/value.mjs": VALUE(4), "test/value.test.mjs": oldFailure };
  const measured = await runOnLane(files, nodeTwin());
  assert.match(measured.rows.p.reason, /^the check does not pass without the wrong answer/);
  const checks = [{ ac: "AC-3", cmd: CHECK, check_kind: "behavioral_test", delta_of: 0, baseline_sigs: failureSignatures(measured.rows.p.control_log) }];
  const { rows } = await runOnLane(files, nodeTwin(), { checks });
  assert.equal(rows.p.outcome, "accepted", rows.p.reason);
});

test("P-3.3 a Node test that did not pass without the edits proves nothing when it fails with them", async () => {
  const files = {
    "src/value.mjs": VALUE(4),
    "test/suite.test.mjs": testFile(`import { describe } from "node:test";
describe("first", () => { test("gives 4", { skip: four() === 4 }, () => assert.equal(four(), 4)); });
describe("second", () => { test("gives 4", () => {}); });`),
    "test/skips.test.mjs": testFile('test("gives 4", { skip: four() === 4 }, () => assert.equal(four(), 4));'),
    "test/passes.test.mjs": testFile('test("gives 4", () => {});'),
    "test/a.test.mjs": testFile('if (four() === 4) test("gives 4", () => assert.equal(four(), 4));'),
    "test/b.test.mjs": testFile('if (four() !== 4) test("gives 4", () => assert.equal(four(), 4));'),
  };
  const twins = [
    { pin: "other-suite", cmd: "node --test test/suite.test.mjs" },
    { pin: "other-file", cmd: "node --test test/skips.test.mjs test/passes.test.mjs" },
    { pin: "moved", cmd: "node --test test/a.test.mjs test/b.test.mjs" },
  ].map((twin) => ({ ...twin, edits: FIVE.edits }));
  const { rows } = await runOnLane(files, twins);
  for (const row of Object.values(rows)) {
    assert.equal(row.outcome, "unchecked", `${row.pin}: ${row.reason}`);
    assert.match(row.reason, /the failed test is new, skipped or unclear in the control run/, row.pin);
  }
});

const FAILED = '<failure message="expected 5 to be 4">AssertionError</failure>';
const SKIPPED = "<skipped/>";
const OK = ["ok", ""];
// Per test file, the testcases [name, child] a stand-in runner reports for the right answer and for the wrong one.
const REPORTS = {
  "value.test": [[["gives 4", ""], OK], [["gives 4", FAILED], OK]],
  "new.test": [[OK], [["gives 4", FAILED], OK]],
  "skipped.test": [[["gives 4", SKIPPED], OK], [["gives 4", FAILED], OK]],
  "twice.test": [[["gives 4", ""], ["gives 4", SKIPPED]], [["gives 4", FAILED], ["gives 4", SKIPPED]]],
  "more.test": [[["gives 4", ""], OK], [["gives 4", ""], ["gives 4", FAILED], OK]],
};
const SUMMARY = {
  vitest: " Test Files  1 passed (1)\n      Tests  2 passed (2)\n",
  phpunit: "OK (2 tests, 2 assertions)\n",
  php: "  Tests:    2 passed (2 assertions)\n",
  pytest: "===== 2 passed in 0.01s =====\n",
};
const standIn = (summary) => `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const reports = ${JSON.stringify(REPORTS)};
const [right, wrong] = reports[Object.keys(reports).find((name) => args.some((arg) => arg.includes(name))) ?? "value.test"];
const cases = fs.readFileSync("src/answer.txt", "utf8").trim() === "4" ? right : wrong;
const joined = args.map((arg) => /^--(?:outputFile\\.junit|junitxml)=(.+)$/.exec(arg)?.[1]).find(Boolean);
const file = joined ?? args[args.indexOf("--log-junit") + 1];
const xml = cases.map(([name, child]) => \`<testcase classname="suite" name="\${name}">\${child}</testcase>\`).join("");
fs.writeFileSync(file, \`<testsuites><testsuite name="s">\${xml}</testsuite></testsuites>\`);
const failed = xml.includes("<failure");
process.stdout.write(failed ? "1 failed\\n" : ${JSON.stringify(summary)});
process.exitCode = failed ? 1 : 0;
`;
function installRunners() {
  const programs = path.join(T.root, "programs");
  const byProgram = { vitest: SUMMARY.vitest, npx: SUMMARY.vitest, encore: SUMMARY.vitest, phpunit: SUMMARY.phpunit, php: SUMMARY.php, pytest: SUMMARY.pytest };
  for (const [name, summary] of Object.entries(byProgram)) {
    write(path.join(programs, name), standIn(summary));
    fs.chmodSync(path.join(programs, name), 0o755);
  }
  return programs;
}
const ANSWER = [{ file: "src/answer.txt", before: "4", after: "5" }];

test("P-3.3 a test that passed in a runner's JUnit file and fails with the edits rejects the twin, for every runner", async () => {
  const programs = installRunners();
  const cmds = ["vitest run value.test.ts", "npx vitest run value.test.ts", "encore test value.test.ts", "vendor/bin/phpunit", "php artisan test", "pytest"];
  const { rows } = await runOnLane({ "src/answer.txt": "4\n" }, cmds.map((cmd, i) => ({ pin: `r${i}`, cmd, edits: ANSWER })),
    { setup: [`mkdir -p vendor/bin && cp ${programs}/phpunit vendor/bin/phpunit`] });
  for (const [i, cmd] of cmds.entries()) {
    assert.equal(rows[`r${i}`].outcome, "rejected", `${cmd}: ${rows[`r${i}`].reason}`);
    assert.equal(rows[`r${i}`].failed_tests.length, 1, cmd);
    assert.match(rows[`r${i}`].failed_tests[0], /gives 4/, cmd);
  }
});

test("P-3.3 a failed name that is new, skipped or unclear in the control's JUnit file proves nothing", async () => {
  installRunners();
  const pins = ["new", "skipped", "twice", "more"];
  const { rows } = await runOnLane({ "src/answer.txt": "4\n" }, pins.map((pin) => ({ pin, cmd: `vitest run ${pin}.test.ts`, edits: ANSWER })));
  for (const pin of pins) {
    assert.equal(rows[pin].outcome, "unchecked", `${pin}: ${rows[pin].reason}`);
    assert.match(rows[pin].reason, /new, skipped or unclear in the control run: .*gives 4/, pin);
  }
});
