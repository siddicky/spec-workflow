import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { namedTestsAt, newCheckMissingTests } from "../bin/lane-iter.mjs";
import { hasNewAssertion, liveTestCode, testRules } from "../server/test-lifecycle.mjs";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeRepo, read, runtimeFor, write } from "./helpers/realign.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-extend-test-");
putRealGitFirstOnPath();

const { tools } = await import("../server/review-tracker.mjs");
const { parsePlan } = await import("../server/impl.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1", "P-1.1", "T-2", "T-3"];
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });

const TEST_FILE = "test/value.test.mjs";
const CHECK = `node --test ${TEST_FILE}`;
const VALUES = (six) => `export const four = () => 4;\nexport const six = () => ${six};\n`;
const TESTS = `import test from "node:test";
import assert from "node:assert/strict";
import * as value from "../src/value.mjs";
test("gives 4", () => assert.equal(value.four(), 4));
`;
const FILES = { "src/value.mjs": VALUES(0), [TEST_FILE]: TESTS, [`app/${TEST_FILE}`]: TESTS, "app/test/only.test.mjs": TESTS, "test/unit/note.txt": "none\n" };
const TWIN = { edits: [{ file: "src/value.mjs", before: "six = () => 6;", after: "six = () => 7;" }] };
const planOf = (tags, { check = CHECK, steps = "1" } = {}) => `# Return two values
> Status: APPROVED by user on 2026-12-29

## Steps

1. **Return 6 too.**
   Files: \`src/value.mjs\`, \`${TEST_FILE}\`.
   Depends on: none
2. **Rename a helper.**
   Files: \`src/helper.mjs\`.
   Depends on: none
3. **Repair the note.**
   Files: \`src/note.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | ${steps} | [behavioral_test] ${tags} \`${check}\` |

## Pins

- P-1.1 the second value is 6
  Wrong answer: returns 7 for the second value

## Protected paths

- \`golden/**\`
`;

const editState = (run, change) => {
  const state = read(run.state_file);
  change(state);
  write(run.state_file, state);
};
const promptOf = ({ prompt_file }) => fs.readFileSync(prompt_file, "utf8");
const assign = (run, task_id) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id });

async function startBuild(name, tags, test_lifecycle) {
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: FILES });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, planOf(tags));
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(CLAIMS), params: { test_lifecycle } });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1", "T-2", "T-3"] });
  editState(run, ({ tasks }) => { tasks.find(({ id }) => id === "T-3").source = "gate-finding"; });
  return run;
}

/** One recorded try of T-1 that leaves these files. With `rerun`, its checks run once more before the record. */
async function tryWith(run, files, { rerun = false } = {}) {
  const lane = await assign(run, "T-1");
  write(path.join(path.dirname(lane.qa_dir), "twins", "P-1.1.json"), TWIN);
  const executor = path.join(T.root, `executor-${lane.attempt_id}.mjs`);
  write(executor, `#!${process.execPath}
import fs from "node:fs";
for (const [file, text] of ${JSON.stringify(Object.entries(files))}) fs.writeFileSync(file, text);
`);
  fs.chmodSync(executor, 0o755);
  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  const result = read(path.join(lane.out_dir, "result.json"));
  const rows = [result.checks[0]];
  if (rerun) {
    const again = await D.call("rerun_lane_checks", { run_id: run.run_id, lane_id: lane.lane_id, reason: "once more", accept_unclassified: true });
    await D.runShellAsync(again.command);
    rows.push(read(path.join(lane.out_dir, "rerun-1", "result.json")).checks[0]);
  }
  const record = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  return { lane, result, rows, record };
}

const baselineOf = ({ lane }) => fs.readFileSync(path.join(lane.out_dir, "prompt.effective.md"), "utf8").split("## Baseline")[1];
const defectsOf = (run) => read(run.state_file).plan_defects.map(({ ac, kind }) => [ac, kind]);
const PASSES = "ALREADY PASS on the starting code";

const extending = await startBuild("extending", "[new] [extends]", true);
const uncheckedPrompt = promptOf(await assign(extending, "T-2"));
const findingPrompt = promptOf(await assign(extending, "T-3"));
const fresh = await startBuild("fresh", "[new]", true);
const off = await startBuild("off", "[new]", false);
const SIX = { "src/value.mjs": VALUES(6) };
const [untouched, freshTry, offTry] = await Promise.all([tryWith(extending, SIX, { rerun: true }), tryWith(fresh, SIX), tryWith(off, SIX)]);

test("P-2.1 the switch gives the executor one rule for existing tests, and no switch the prompt of 0.51.0", async () => {
  for (const prompt of [promptOf(untouched.lane), uncheckedPrompt, findingPrompt]) {
    const rules = prompt.split("\n").filter((line) => /existing test/i.test(line));
    assert.equal(rules.length, 2, "the instruction to read them, and the one rule");
    assert.match(rules[1], /add your cases there\..*Never remove, loosen or skip what an existing test asserts, unless this step says that what this test expects changes\. That a check or a pin names the file is no such permission\./);
    assert.doesNotMatch(prompt, /Never edit, weaken, skip, or delete|New behaviour gets a test that fails|A bug fix starts with a test|extend or replace one/);
    assert.match(prompt, /only a change that alters what the product does for a user or a caller needs one\./);
    assert.match(prompt, /Protected paths .*: `golden\/\*\*`\n/);
    assert.equal(prompt.split("## Comments and suppressions").length, 2);
    assert.ok(!prompt.includes("## Test discipline"));
  }
  assert.match(uncheckedPrompt, /If your change alters what the product does for a user or a caller, add a test .* Otherwise add none and write `No test: <reason>`/);
  assert.match(findingPrompt, /If the fix alters what the product does for a user or a caller, start with a test that reproduces the finding .* Otherwise add none and write `No test: <reason>`/);

  assert.ok(!testRules([]).join("\n").includes("Protected paths"));

  const digests = [];
  for (const lane of [offTry.lane, await assign(off, "T-2"), await assign(off, "T-3")]) {
    const prompt = promptOf(lane).replaceAll(T.root, "<root>").replace(/\.spec-ralph\/[0-9a-f]{8}\//g, ".spec-ralph/<run>/").replace(/port \d+/, "port <n>");
    digests.push(createHash("sha256").update(prompt).digest("hex"));
  }
  assert.deepEqual(digests, [
    "92296a88b2152ac2c9f6e14845f5244a3f656bb1e1706d0e69e524fe1ffd94b3",
    "cdbc8b63f1c04795be01f2bf0e1fc660381c146b5a31e6e248b04738d70ac49e",
    "2d7480bd5bc621a7d40a0ea0d3607f8e1fbd63b2dc1170e1c43b7aa7d21cbffb",
  ], "what 0.51.0 writes for the same run state");
  assert.ok(baselineOf(offTry).includes(`${PASSES}, so they cannot prove your change. Add or extend a test that fails without your change and passes with it:\n- AC-1: `));
});

test("P-2.2 a plan can extend a test file of the base, and only such a file", async (t) => {
  assert.deepEqual(defectsOf(extending), []);
  const baseline = baselineOf(untouched);
  assert.ok(baseline.includes(`- AC-1: \`${CHECK}\` (extend: ${TEST_FILE})`), baseline);
  assert.ok(!baseline.includes(PASSES), baseline);

  const repo = path.join(T.root, "extending");
  const base = git(repo, "rev-parse", "HEAD");
  write(path.join(repo, "test/untracked.test.mjs"), TESTS);
  t.after(() => fs.rmSync(path.join(repo, "test/untracked.test.mjs")));
  const parsed = (tags, options) => {
    const { acs, problems } = parsePlan(planOf(tags, options), process.env.PATH, repo, null, base);
    return [acs[0].check.behavior, problems.filter((problem) => problem.includes("[extends]"))];
  };
  assert.deepEqual(parsed("[extends]"), ["extends", []]);
  assert.deepEqual(parsed("[existing]", { check: `${CHECK} --test-name-pattern "[extends]"` }), ["existing", []]);
  for (const file of ["test/none.test.mjs", "test/untracked.test.mjs"]) {
    const check = `node --test ${file}`;
    assert.deepEqual(parsed("[extends]", { check }), ["extends", [`AC-1: its [extends] check \`${check}\` names no test file that exists on the base`]]);
  }
  assert.deepEqual(parsed("[extends]", { steps: "1, 2" })[1], ["AC-1: an [extends] check has to run in the lane of its one delivering step: only there the harness can see that a test was added or changed"]);

  const inRepos = planOf("[extends]").replaceAll("Depends on: none", "Depends on: none\n   Repo: a").replace("## Steps", "## Repos\n\n- `a`: the only one\n\n## Steps");
  const inWorkspace = parsePlan(inRepos, process.env.PATH, null, { repos: { a: repo } }, { a: base });
  assert.deepEqual([inWorkspace.acs[0].check.behavior, inWorkspace.problems], ["extends", []]);

  const inApp = `app/${TEST_FILE}`;
  for (const [cmd, files] of [
    [`cd app && ${CHECK} ${TEST_FILE}`, [inApp]],
    [`pnpm --filter app exec ${CHECK}`, [inApp]],
    [`pnpm --filter other exec ${CHECK}`, [inApp, TEST_FILE]],
    ["pnpm --filter other exec node --test none/only.test.mjs", []],
    ["node --test only.test.mjs", ["app/test/only.test.mjs"]],
    ["cd test && node --test only.test.mjs", []],
    ["node --test value.test.mjs", []],
    ["node --test test/unit", []],
  ]) assert.deepEqual(namedTestsAt(repo, cmd, [], base), files, cmd);
  const row = { behavior: "extends", check_kind: "behavioral_test", exit: 0 };
  const missingWith = (change) => newCheckMissingTests(repo, { cmd: `${CHECK} test/none.test.mjs` }, { ...row, ...change });
  assert.deepEqual(missingWith({}), ["test/none.test.mjs"]);
  for (const change of [{ behavior: "existing" }, { check_kind: "static_assertion" }, { exit: 1 }, { timed_out: true }]) assert.deepEqual(missingWith(change), [], JSON.stringify(change));
});

test("P-2.3 an extending check counts only with a new or changed test in its file, and its wrong answer runs", async () => {
  const reason = `the check extends ${TEST_FILE}, and this step added or changed no test in it`;
  const assertRefused = ({ rows, record, result }) => {
    for (const { exit, acceptance_valid, acceptance_reason } of rows) assert.deepEqual([exit, acceptance_valid, acceptance_reason], [0, false, reason]);
    assert.deepEqual([result.all_passed, result.twins, record.lane_status], [false, undefined, "checking"]);
  };
  assert.equal(untouched.rows.length, 2);
  assertRefused(untouched);
  assertRefused(await tryWith(extending, { [TEST_FILE]: `${TESTS}// gives 6 too\n` }));

  const weakCase = { [TEST_FILE]: `${TESTS}test("gives 6", () => value.six());\n` };
  const nothingMoreInTheTest = { "src/value.mjs": `${VALUES(6)}\n` };
  for (const files of [weakCase, nothingMoreInTheTest]) {
    const { rows, result, record } = await tryWith(extending, files);
    assert.deepEqual([rows[0].acceptance_valid, result.twins[0].outcome, record.lane_status], [true, "accepted", "checking"]);
  }
  const strict = await tryWith(extending, { [TEST_FILE]: `${TESTS}test("gives 6", () => assert.equal(value.six(), 6));\n` });
  assert.deepEqual([strict.rows[0].acceptance_valid, strict.result.twins[0].outcome, strict.record.lane_status], [true, "rejected", "attesting"]);
  assert.deepEqual(defectsOf(extending), []);
  editState(extending, ({ lanes }) => { lanes.find(({ id }) => id === strict.lane.lane_id).base_checks.push({ cmd: "exit 1", exit: 1 }); });
  const attest = await D.call("assign_lane_attest", { run_id: extending.run_id, lane_id: strict.lane.lane_id });
  assert.match(promptOf(attest), /ALREADY PASSED before the change, as the plan expects: it extends a test file that was there/);
  assert.match(promptOf(attest), /`exit 1` failed before the change \(exit 1\)/);
});

test("P-2.4 a check for new behaviour that passes on the base is still a plan defect", () => {
  assert.equal(freshTry.rows[0].acceptance_valid, true);
  assert.deepEqual(defectsOf(fresh), [["AC-1", "passed_on_base"]]);
  const baseline = baselineOf(freshTry);
  assert.ok(baseline.includes(`${PASSES}, so they cannot prove your change. When your change alters what the product does for a user or a caller, add a case`), baseline);
  assert.ok(!baseline.includes("(extend: "), baseline);
});

test("only a new or changed assertion counts, whatever the comments, the layout and the title", () => {
  const block = 'test("a", () => {\n  assert.equal(f(1), 4);\n});\n';
  const isNew = (text) => hasNewAssertion(block, text, "a.test.mjs");
  const same = {
    "a title and a one-line body": 'test("b", () => assert.equal(f(1), 4));',
    "line breaks and a comma": "test('a', async function () {\n  assert.equal(\n    f(1), // one\n    4,\n  )\n});",
    "comments": 'test("a", () => {\n  assert.equal(f(1), 4); // it\'s "4"\n  /*\n  assert.equal(f(2), 5);\n  */\n});',
    "tests that are switched off": `${block}test.skip("b", () => {\n  assert.equal(f(2), 5);\n});\nxit("c", () => assert.ok(f(3)));\ntest("d", { skip: true }, () => {\n  assert.ok(f(4));\n});\ntest.todo("e");`,
    "an import and a skip call": `import assert from "node:assert";\n${block}t.skip("no");`,
    "a removed assertion": 'test("a", () => {});',
  };
  for (const [name, text] of Object.entries(same)) assert.equal(isNew(text), false, name);
  const other = {
    "another value on a line of its own": 'test("a", () => {\n  assert.equal(\n    f(1),\n    5,\n  );\n});',
    "the same assertion twice": block + block,
    "one behind a semicolon": 'test("a", () => { assert.equal(f(1), 4); assert.ok(f(2)); });',
    "one behind a URL and a pattern": `${block}const x = [f("http://a"), /["/]b/, f("/*")]; assert.ok(x);`,
    "one with the skip option off": `${block}test("b", { skip: false }, () => assert.ok(f(2)));`,
  };
  for (const [name, text] of Object.entries(other)) assert.equal(isNew(text), true, name);
  assert.equal(hasNewAssertion("", block, "a.test.mjs"), true, "a file that was not there");
  assert.equal(hasNewAssertion(block + block, `${block}\n${block}`, "a.test.mjs"), false, "a blank line between two equal ones");
  assert.equal(hasNewAssertion('assert.equal(f(), "ab");\n', 'assert.equal(f(), "a b");\n', "a.test.mjs"), true, "a space in a value");
  assert.equal(hasNewAssertion("expect(f()).toBe(4);\n", "expect(f())\n  .toBe(4);\n", "a.test.ts"), false);
  assert.equal(hasNewAssertion("assert f() == 4\n", '"""\nassert f() == 5\n"""\nassert f() == 4  # assert g()\n', "test_a.py"), false);
  for (const text of ["assert f() == 5\n", "assert f() == 4\nassert g()\n"]) assert.equal(hasNewAssertion("assert f() == 4\n", text, "test_a.py"), true, text);
  assert.equal(liveTestCode('test("a", go);\ntest.skip("b", () => {\n  go();\n});\ntest("c", go); // d\n', "a.test.mjs"), 'test("a", go);\n\ntest("c", go); \n');
});
