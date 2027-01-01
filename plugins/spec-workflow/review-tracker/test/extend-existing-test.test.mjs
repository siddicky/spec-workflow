import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { namedTestsAt, newCheckMissingTests } from "../bin/lane-iter.mjs";
import { addsACase, changesCode, declaresACase, hasNewAssertion, runsOfTry, testRules } from "../server/test-lifecycle.mjs";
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
const TABLE_FILE = "test/table.test.mjs";
const TABLE = TESTS.replace(/test\(.*\n/, 'for (const name of value.names ?? ["four"]) test(`gives ${name}`, () => assert.equal(value[name](), { four: 4, six: 6 }[name]));\n');
const FILES = { [TABLE_FILE]: TABLE, "src/value.mjs": VALUES(0), [TEST_FILE]: TESTS, [`app/${TEST_FILE}`]: TESTS, "app/test/only.test.mjs": TESTS, "test/unit/note.txt": "none\n", "check.sh": "node --test \"$@\"\n" };
const TWIN = { edits: [{ file: "src/value.mjs", before: "six = () => 6;", after: "six = () => 7;" }] };
const planOf = (tags, { check = CHECK } = {}) => `# Return two values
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
| AC-1 | 1 | [behavioral_test] ${tags} \`${check}\` |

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

async function startBuild(name, tags, test_lifecycle, options) {
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: FILES });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, planOf(tags, options));
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(CLAIMS), params: { test_lifecycle } });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1", "T-2", "T-3"] });
  editState(run, ({ tasks }) => { tasks.find(({ id }) => id === "T-3").source = "gate-finding"; });
  return run;
}

/** One recorded try of T-1 that leaves these files. With `rerun`, its checks run once more before the record. */
async function tryWith(run, files, { rerun = false, leftOver = false } = {}) {
  const lane = await assign(run, "T-1");
  write(path.join(path.dirname(lane.qa_dir), "twins", "P-1.1.json"), TWIN);
  if (leftOver) for (const left of ["check-1-node-report/tests.jsonl", "check-1.xml"]) write(path.join(lane.out_dir, left), "of a try that was cut off");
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

/** The values of the branches, once every one has ended: none still writes when a failure starts the cleanup. */
async function allEnded(branches) {
  const ends = await Promise.allSettled(branches);
  const failed = ends.find(({ status }) => status === "rejected");
  if (failed) throw failed.reason;
  return ends.map(({ value }) => value);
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
const [untouched, freshTry, offTry] = await allEnded([tryWith(extending, SIX, { rerun: true }), tryWith(fresh, SIX), tryWith(off, SIX)]);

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
    const prompt = promptOf(lane).replaceAll(path.join(import.meta.dirname, ".."), "<plugin>").replaceAll(lane.start_from, "<start>").replaceAll(T.root, "<root>").replace(/\.spec-ralph\/[0-9a-f]{8}\//g, ".spec-ralph/<run>/").replace(/port \d+/, "port <n>");
    digests.push(createHash("sha256").update(prompt).digest("hex"));
  }
  assert.deepEqual(digests, [
    "54937f3b37f11ac3f10b8856520227202b11e4430146de7290a4be3db3f9ff88",
    "16df428072336fe4322415648a9f330e799dcc4fcf19eab9a1d4857c64605c35",
    "5bc4b0b993f89008085899e3b41bdb4ac6ecb6e6a8d0328a280f9cb38f174651",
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

  const inRepos = planOf("[extends]").replaceAll("Depends on: none", "Depends on: none\n   Repo: a").replace("## Steps", "## Repos\n\n- `a`: the only one\n\n## Steps");
  const inWorkspace = parsePlan(inRepos, process.env.PATH, null, { repos: { a: repo } }, { a: base });
  assert.deepEqual([inWorkspace.acs[0].check.behavior, inWorkspace.problems], ["extends", []]);

  const inApp = `app/${TEST_FILE}`;
  for (const [cmd, files] of [
    [`cd app && ${CHECK} ${TEST_FILE}`, [inApp]],
    [CHECK, [TEST_FILE]],
    ["node --test only.test.mjs", []],
    ["cd test && node --test only.test.mjs", []],
    ["node --test value.test.mjs", []],
    ["node --test test/unit", []],
    ["node --test src/value.mjs", []],
    [`node --test --test-reporter-destination ${TEST_FILE}`, []],
    [`node --test "--test-reporter" spec '--test-reporter-destination' ${TEST_FILE} ${TABLE_FILE}`, [TABLE_FILE]],
    [`node --test --test-only --no-warnings "${TEST_FILE}"`, [TEST_FILE]],
    [`npm test -- ${TEST_FILE}`, [TEST_FILE]],
    [`python3 -m pytest -q ${TEST_FILE}`, [TEST_FILE]],
    [`echo é ${TEST_FILE} && node --test ${TABLE_FILE}`, [TABLE_FILE]],
    [`echo ${TEST_FILE} && sh check.sh`, []],
    [`env echo ${TEST_FILE}`, []],
    [`npx prettier --check ${TEST_FILE}; sh check.sh ${TABLE_FILE}`, [TABLE_FILE]],
    [`node build.mjs ${TEST_FILE} && node --test`, []],
    [`[[ -f ${TEST_FILE} ]] && node --test`, []],
    [`F=${TEST_FILE}; cd . && node --test`, []],
    [`env F=${TEST_FILE} node --test`, []],
    [`node --test > ${TEST_FILE}`, []],
    [`bash -euo pipefail -c 'echo "${TEST_FILE}" && node --test ${TABLE_FILE}'`, [TABLE_FILE]],
    [`node --test ${TEST_FILE} '`, []],
  ]) assert.deepEqual(namedTestsAt(repo, cmd, [], base), files, cmd);
  assert.deepEqual(namedTestsAt(repo, "node --test src/value.mjs", ["src/**"], base), ["src/value.mjs"]);
  for (const filter of [
    `--test-name-pattern ${TEST_FILE}`, `--test-name-pattern=${TEST_FILE}`, `--test-skip-pattern "${TEST_FILE}"`, `--test-name-pattern='${TEST_FILE}'`,
    `"--test-name-pattern=${TEST_FILE}"`, `--testNamePattern ${TEST_FILE}`, `-t ${TEST_FILE}`, `-k ${TEST_FILE}`,
    `"--test-name-pattern" ${TEST_FILE}`,
  ]) {
    assert.deepEqual(namedTestsAt(repo, `node --test ${filter}`, [], base), [], filter);
    assert.deepEqual(namedTestsAt(repo, `node --test ${filter} ${TABLE_FILE}`, [], base), [TABLE_FILE], filter);
  }
  const row = { behavior: "extends", check_kind: "behavioral_test", exit: 0 };
  const missingWith = (change, cmd = `${CHECK} ./test/none.test.mjs`) => newCheckMissingTests(repo, { cmd }, { ...row, ...change });
  assert.deepEqual(missingWith({}), ["test/none.test.mjs"]);
  const filtered = `node --test --test-name-pattern test/none.test.mjs ${TEST_FILE}`;
  assert.deepEqual(missingWith({}, filtered), []);
  assert.deepEqual(missingWith({ behavior: "new" }, filtered), ["test/none.test.mjs"]);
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
  assert.equal(untouched.rows[0].base_run, undefined, "no run on the base when the file is as it was");
  const commented = await tryWith(extending, { [TEST_FILE]: `${TESTS}// gives 6 too\n` });
  assertRefused(commented);
  assert.deepEqual(runsOfTry(commented.result).map(({ stage, cmd }) => [stage, cmd]), [["lane", CHECK]]);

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
  assert.ok(!fs.existsSync(path.join(freshTry.lane.out_dir, "check-1-node-report")), "only an extending check is asked for a report");
  assert.deepEqual(defectsOf(fresh), [["AC-1", "passed_on_base"]]);
  const baseline = baselineOf(freshTry);
  assert.ok(baseline.includes(`${PASSES}, so they cannot prove your change. When your change alters what the product does for a user or a caller, add a case`), baseline);
  assert.ok(!baseline.includes("(extend: "), baseline);
});

test("an extending check follows the text of its file, and the reports only for a new row in a table", async () => {
  const accepted = ({ rows: [{ exit, acceptance_valid }] }) => [exit, acceptance_valid];
  const changed = { ...SIX, [TEST_FILE]: TESTS.replace("value.four(), 4)", 'value.four(), 4, "four")') };
  const [script, table] = await allEnded([
    startBuild("script", "[extends]", false, { check: `sh check.sh ${TEST_FILE}` }),
    startBuild("table", "[extends]", false, { check: `node --test ${TABLE_FILE} ${TEST_FILE}` }),
  ]);
  const checkTries = async (run, changes) => {
    for (const [what, files, expected] of changes) {
      const done = await tryWith(run, files, { leftOver: true });
      assert.deepEqual([...accepted(done), done.rows[0].base_run?.cmd, done.result.twins?.[0].outcome], expected, what);
    }
  };
  await allEnded([
    checkTries(script, [
      ["another file", { ...SIX, "test/extra.test.mjs": TESTS }, [0, false, undefined, undefined]],
      ["a skipped case", { ...SIX, [TEST_FILE]: `${TESTS}test.skip("gives 6", () => assert.equal(value.six(), 6));\n` }, [0, false, undefined, undefined]],
      ["a check that fails", { [TEST_FILE]: TESTS.replace("4)", "5)") }, [1, true, undefined, undefined]],
      ["a changed assertion", changed, [0, true, undefined, "unchecked"]],
    ]),
    checkTries(table, [
      ["a new row from the product", { "src/value.mjs": `${VALUES(6)}export const names = ["four", "six"];\n`, [TABLE_FILE]: `${TABLE}// six too\n` }, [0, false, undefined, undefined]],
      ["a renamed row", { ...SIX, [TABLE_FILE]: TABLE.replace("gives", "returns") }, [0, false, `node --test ${TABLE_FILE} ${TEST_FILE}`, undefined]],
      ["a new row, with the tests on the base kept", { [TABLE_FILE]: TABLE.replace('["four"]', '["four", "six"]') }, [0, true, undefined, "rejected"]],
    ]),
  ]);
});

test("a case is added when more tests of the file passed than the base knows", () => {
  const file = "app/test/a.test.mjs";
  const passed = (...names) => names.map((name) => ({ name, result: "passed" }));
  const node = (line, title, at = file) => `${at}:${line}:1 ${title}`;
  const base = passed(node(3, "one"), node(4, "two"));
  for (const [after, expected, what] of [
    [passed(node(5, "one"), node(6, "two")), false, "moved"],
    [passed(node(3, "one"), node(4, "2")), false, "renamed"],
    [passed(node(3, "one"), node(4, "two"), node(4, "two")), true, "the same title twice"],
    [passed(node(3, "one"), node(4, "2"), node(5, "three")), true, "renamed and added"],
    [[...base, { name: node(5, "three"), result: "skipped" }], false, "skipped"],
    [[...base, ...passed(node(1, "three", "test/a.test.mjs"))], false, "in a file of the same name"],
    [[...base, ...passed(node(5, `${file} | three`, "test/b.test.mjs"))], false, "in another file, with the path in its title"],
    [[...base, ...passed(node(1, `${file} > three`, "test/shared.mjs"))], true, "registered by a helper"],
  ]) assert.equal(addsACase(base, after, file), expected, what);
  assert.equal(addsACase([{ name: node(3, "one"), result: "skipped" }], passed(node(3, "one")), file), false, "switched on");
  assert.equal(addsACase(null, base, file), false);
  assert.equal(addsACase(base, null, file), false);
  assert.equal(addsACase(passed(node(1, "one", "test/b.test.mjs")), base, file), false, "the base names no test of the file");

  const vitest = (title, at = "test/a.test.mjs") => `{"name":"${at}"} > ${at} | ${title}`;
  assert.equal(addsACase(passed(vitest("one")), passed(vitest("one"), vitest("two")), file), true);
  assert.equal(addsACase(passed(vitest("one")), passed(vitest("one"), vitest("test/a.test.mjs", "test/b.test.mjs")), file), false);
  assert.equal(addsACase([{ name: vitest("test/a.test.mjs"), result: "failed", file_failure: true }], passed(vitest("one"), vitest("two")), file), false, "the file did not load on the base");
  assert.equal(addsACase(passed("a.test.mjs | one"), passed("a.test.mjs | one", "a.test.mjs | two"), file), true, "a class name alone");
  const inJson = (title) => JSON.stringify({ classname: "test/a.test.mjs", name: title });
  assert.equal(addsACase(passed(inJson("a|b")), passed(inJson("a|b"), inJson("c|d")), file), true, "a name written as JSON");
  for (const other of [
    `test/b.test.mjs | loads ${file} | three`, `test/b.test.mjs | loads ${file}:1:2 three`, `loads ${file}`,
    JSON.stringify({ classname: "test/b.test.mjs", name: `a|${file}` }), `{"name":"b \\"{} > | c"} > test/b.test.mjs | loads ${file} | three`,
  ]) assert.equal(addsACase(passed(`${file} | one`), passed(`${file} | one`, other), file), false, other);
  const inJsonFile = (title) => JSON.stringify({ file, name: title });
  assert.equal(addsACase(passed(inJsonFile("a|b")), passed(inJsonFile("a|b"), inJsonFile("c|d")), file), true, "a file in a name written as JSON");
  const pytest = (title) => `{"name":"pytest"} > tests.test_a.TestA | ${title}`;
  assert.equal(addsACase(passed(pytest("test_1")), passed(pytest("test_1"), pytest("test_2")), "app/tests/test_a.py"), true);
});

test("a declared test counts when it is new and not marked as skipped", () => {
  const one = 'test("one", () => f());\n';
  for (const [added, expected] of [
    ['test("two", () => f());', true],
    ["test(name, () => f());", true],
    ['test("one", () => f());', true],
    ['test("two",\n  { skip: true },\n  () => f());', false],
    ['test("two", { "skip": true }, () => f());', false],
    ['test("two", { only: 1, "todo": "later" }, () => f());', false],
    ['test["skip"]("two", () => f());', false],
    ['test["only"]("two", () => f());', true],
    ['test("two", { "skip": false }, () => f());', true],
    ['test("two", { only: x ? "skip" : 1 }, () => f());', true],
    ['describe("two", () => {});', false],
    ['describe.skip("s", () => { test("two", () => f()); });', false],
    ['if (/two/.test("two")) f();', false],
  ]) assert.equal(declaresACase(one, one + added, "a.test.mjs"), expected, added);
  assert.equal(declaresACase(one, one.replace("one", "two"), "a.test.mjs"), false, "renamed");

  const python = "def test_one():\n    f()\n";
  for (const [added, expected] of [
    ["async def test_two():", true],
    ["@pytest.mark.skip\ndef test_two():", false],
    ["@pytest.mark.skip\ndef test_two():\n    f()\ndef test_three():", true],
    ['@pytest.mark.skipif(\n    True,\n    reason="no",\n)\ndef test_two():', false],
    ["@unittest.skipUnless(ready, 1)\ndef test_two():", false],
    ["@skipped\ndef test_two():", true],
    ["# def test_two():", false],
    ["def make_test():", false],
  ]) assert.equal(declaresACase(python, python + added, "test_a.py"), expected, added);
  const unread = "render(<p>it's</p>);\n";
  assert.equal(declaresACase(unread, `${unread}  it.only('two', () => f());`, "a.test.jsx"), true);
  for (const [added, expected] of [
    ["it.skip('two', () => f());", false],
    ["it['skip']('two', () => f());", false],
    ["it('two', {\n  'skip': true,\n}, () => f());", false],
    ["it('two', { skip: false }, () => f());", true],
    ["describe('s', () => { it('two', () => f()); });", true],
    ["it(two, () => f());", false],
  ]) assert.equal(declaresACase(unread, unread + added, "a.test.jsx"), expected, added);
  assert.equal(declaresACase(`${unread}it(\n  'two',\n  () => f(),\n);`, `${unread}it('two', () => f());`, "a.test.jsx"), false, "on one line");
});

test("only a new or changed assertion outside of a skipped test counts, whatever the comments and the layout", () => {
  const block = 'test("a", () => {\n  assert.equal(f(1), 4);\n});\n';
  const isNew = (text, before = block) => hasNewAssertion(before, text, "a.test.mjs");
  const same = {
    "a title and a one-line body": 'test("b", () => assert.equal(f(1), 4));',
    "line breaks and a comma": "test('a', async function () {\n  assert.equal(\n    f(1), // one\n    4,\n  )\n});",
    "a comment": 'test("a", () => {\n  /*\n  assert.equal(f(2), 5);\n  */\n  assert.equal(f(1), 4);\n});',
    "tests that are switched off": `${block}test.skip("b", () => {\n  assert.equal(f(2), 5);\n});\nxit("c", () => assert.ok(f(3)));\ntest("d", { timeout: 9, skip: true }, () => assert.ok(f(4)));\ntest("e", { todo: "later" }, () => assert.ok(f(5)));\ntest.todo();`,
    "a suite that is switched off": `${block}describe.skip("s", () => { test("b", () => assert.ok(f(2))); });`,
    "a marker": 'test.only("a", () => {\n  assert.equal(f(1), 4);\n});',
    "an import, a string and a helper": `import assert from "node:assert";\n${block}log("assert(1)", \`assert(2)\`, assert);\nfunction assertAll(x) { return x; }`,
    "a removed assertion": 'test("a", () => {});',
    "a case with a quoted skip key": `${block}test("b", { "skip": true }, () => assert.ok(f(2)));`,
    "a case skipped in brackets": `${block}test["skip"]("b", () => assert.ok(f(2)));`,
  };
  for (const [name, text] of Object.entries(same)) assert.equal(isNew(text), false, name);
  const other = {
    "another value on a line of its own": 'test("a", () => {\n  assert.equal(\n    f(1),\n    5,\n  );\n});',
    "the same assertion twice": block + block,
    "one without semicolons": 'test("a", () => {\n  assert.equal(f(1), 4)\n  assert.ok(f(2))\n})',
    "one behind a URL and a pattern": `${block}const x = [f("http://a"), /["/]b/, f("/*")]; assert.ok(x);`,
    "one with the skip option off": `${block}test("b", { skip: false }, () => assert.ok(f(2)));`,
    "one with an option that only looks like skip": `${block}test("b", { name: skip, x: 1 }, () => assert.ok(f(2)));`,
    "one on a list": `${block}t[0].assert?.ok(f(2));`,
  };
  for (const [name, text] of Object.entries(other)) assert.equal(isNew(text), true, name);
  assert.equal(isNew("assert.throws(() => { f() });", "assert.throws(() => { f(); });"), false, "a semicolon inside of an assertion");
  assert.equal(isNew(`assert.ok(f(2));\n${block}`, `${block}assert.ok(f(2));`), false, "another order");
  assert.equal(isNew('assert.equal(f(), "a b");\n', 'assert.equal(f(), "ab");\n'), true, "a space in a value");
  const skipped = `${block}test.skip("b", () => assert.ok(f(2)));\n`;
  assert.equal(isNew(skipped.replace(".skip", ""), skipped), false, "switched on");
  assert.equal(isNew(`${skipped}assert.ok(f(2));`, skipped), true, "one that a skipped test holds too");
  assert.equal(hasNewAssertion("expect(f()).toBe(4);\n", "const x: Foo<string> = f();\nexpect(f())\n  .toBe(4);\n", "a.test.ts"), false);

  const python = 'def test_a():\n    assert f() == "ab"\n';
  for (const [name, text, expected] of [
    ["an import, a comment, a layout and a skip", `import assertpy\n# assert g()\n${python.replace(" == ", "  ==  ")}    pytest.skip("no")\n`, false],
    ["a comment behind it and other quotes", python.replace('"ab"', "'ab'  # it's assert g()"), false],
    ["text in strings", `${python}    log("assert g()", 'it\\'s assert g()')\n    x = """\n    assert g()\n    """\n`, false],
    ["a skipped test", `${python}@pytest.mark.skip\ndef test_b():\n    assert g()\n`, false],
    ["a space in a value", python.replace("ab", "a b"), true],
    ["a value behind //", python.replace('"ab"', "9 // 2"), true],
    ["outside of a test", `assert ready\n${python}`, true],
  ]) assert.equal(hasNewAssertion(python, text, "test_a.py"), expected, name);

  const wrapped = "def test_a():\n    assert (\n        f() == 4\n    )\n";
  const flat = "def test_a():\n    assert f() == 4\n";
  assert.equal(hasNewAssertion(wrapped, wrapped.replace("== 4", "== 6"), "test_a.py"), true, "another value on a line of its own");
  for (const [was, is, expected] of [
    ["f() == 4", "(\n        f() == 4\n    )", false],
    ["f() == 4", "f() \\\n        == 4", false],
    ["f() == 4", "f() == (\n        4\n    )", false],
    ["f() == a + b", "f() == (\n        a\n        + b\n    )", false],
    ["f(1, 2) == 4", "f(\n        1,\n        2,\n    ) == 4", false],
    ["f() == [1, 2]", "f() == [\n        1,\n        2,\n    ]", false],
    ['f() == 4, "four"', '(\n        f() == 4\n    ), "four"', false],
    ["a and b == 4", "a and (b == 4)", false],
    ["f() == (1, 2)", "f() == (\n        1,\n        2,\n    )", false],
    ["f() == [\n        1,\n        2,\n    ]", "f() == [\n        1,\n        3,\n    ]", true],
    ["(a + b) * 2 == 4", "a + b * 2 == 4", true],
    ["not (a and b)", "not a and b", true],
    ["f() == (4)", "f() == (4,)", true],
    ["f() == ()", "f()", true],
    ["f == 4", "f() == 4", true],
    ['f() == "and"', 'f() == ("and")', false],
  ]) assert.equal(hasNewAssertion(flat.replace("f() == 4", () => was), flat.replace("f() == 4", () => is), "test_a.py"), expected, `${was} -> ${is}`);
  assert.equal(hasNewAssertion("def test_a(): assert f()\n", "def test_a():\n    assert f()\n", "test_a.py"), false, "a body on its own line");
  assert.equal(hasNewAssertion(python, `from x import (\n    assert_a,\n)\ndef assert_b(x):\n    return x\n${python}`, "test_a.py"), false, "an import and a helper");
  assert.equal(hasNewAssertion("assert_equal 4, f(1)\n", "assert_equal 4,\n  f(1)\n", "a_test.rb"), false, "a line that ends with a comma");
  assert.equal(hasNewAssertion("assert_equal 4,\n  f(1)\n", "assert_equal 4,\n  f(2)\n", "a_test.rb"), true, "a change behind that comma");

  const jsx = "render(<p>it's</p>);\nit('a', () => {\n  assert.ok(f());\n});\n";
  for (const [name, text, expected] of [
    ["comments", jsx.replace("f());", "f()); // one").replace("it(", "/*\nassert.ok(g());\n*/\nit("), false],
    ["text in a template", `${jsx}const x = \`\nassert.ok(g());\n\`;\n`, false],
    ["a skipped test", `${jsx}it.skip(name, () => {\n  assert.ok(g());\n});\n`, false],
    ["a test after a skipped one", `${jsx}it.skip("b", () => {});\nit(name, () => {\n  assert.ok(g());\n});\n`, true],
    ["one line", jsx.replace("{\n  assert.ok(f());\n}", "assert.ok(f())"), false],
    ["a chain on more lines", `${jsx}`.replace("assert.ok(f());", "assert\n    .ok(\n      f(),\n    )"), false],
    ["a quoted skip key", `${jsx}it('b', { 'skip': true }, () => assert.ok(g()));\n`, false],
    ["a suite and a marker", jsx.replace("it('a'", "it.only('a'").replace(/$/, "describe.only('s', () => {});\n"), false],
    ["one in a suite, after an open bracket in a text", `${jsx}describe.only('s', () => {\n  render(<p>:(</p>);\n  assert.ok(g());\n});\n`, true],
    ["one more on the line", jsx.replace("f());", "f()); assert.ok(g());"), true],
    ["one behind a URL", `${jsx}<a>http://a</a>; assert.ok(g());\n`, true],
  ]) assert.equal(hasNewAssertion(jsx, text, "a.test.jsx"), expected, name);

  for (const [before, file, comment] of [[block, "a.test.mjs", "//"], [python, "test_a.py", "#"], [jsx, "a.test.jsx", "//"]]) {
    assert.equal(changesCode(before, `\n${before.replace("f(", "f(\n")}${comment} more\n`, file), false, file);
    assert.equal(changesCode(before, `${before}g()\n`, file), true, file);
  }
  for (const [before, file] of [[block, "a.test.mjs"], [jsx, "a.test.jsx"]]) assert.equal(changesCode(before, before.replaceAll(";", ""), file), false, `semicolons in ${file}`);
  assert.equal(changesCode("for (;a;) f();", "for (a;;) f();", "a.test.mjs"), true, "semicolons that end no statement");
});
