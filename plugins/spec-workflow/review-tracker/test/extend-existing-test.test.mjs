import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { namedTestsAt, newCheckMissingTests } from "../bin/lane-iter.mjs";
import { addsACase, declaresACase, hasNewAssertion, passedIn, ranEveryTest, runsOfTry, testRules } from "../server/test-lifecycle.mjs";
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
const TABLE = TESTS.replace(/test\(.*\n/, 'for (const name of ["four"]) test(`gives ${name}`, () => assert.equal(value[name](), { four: 4, six: 6 }[name]));\nconst left = "out";\ntest(left, () => assert.ok(value.four()));\n');
const LATE_FILE = "test/late.test.mjs";
const FILES = { [TABLE_FILE]: TABLE, [LATE_FILE]: `import "../src/late.mjs";\n${TESTS}`, "src/value.mjs": VALUES(0), [TEST_FILE]: TESTS, [`app/${TEST_FILE}`]: TESTS, "app/test/only.test.mjs": TESTS, "test/unit/note.txt": "none\n", "check.sh": "node --test \"$@\"\n" };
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
  ]) assert.deepEqual(namedTestsAt(repo, cmd, [], base), files, cmd);
  assert.deepEqual(namedTestsAt(repo, "node --test src/value.mjs", ["src/**"], base), ["src/value.mjs"]);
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
  assert.equal(untouched.rows[0].base_run, undefined, "no run on the base when the file is as it was");
  const commented = await tryWith(extending, { [TEST_FILE]: `${TESTS}// gives 6 too\n` }, { leftOver: true });
  assertRefused(commented);
  assert.deepEqual(runsOfTry(commented.result).map(({ stage, cmd }) => [stage, cmd]), [["lane", CHECK], ["base", CHECK]]);

  const weakCase = { [TEST_FILE]: `${TESTS}test("gives 6", () => value.six());\n` };
  const nothingMoreInTheTest = { "src/value.mjs": `${VALUES(6)}\n` };
  for (const files of [weakCase, nothingMoreInTheTest]) {
    const { rows, result, record } = await tryWith(extending, files);
    assert.equal(rows[0].base_run, undefined, "the tests on the base are kept for the later tries");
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

test("an extending check follows the changed assertion, the tests on the base and the declarations", async () => {
  const accepted = ({ rows: [{ exit, acceptance_valid }] }) => [exit, acceptance_valid];
  const changed = { ...SIX, [TEST_FILE]: TESTS.replace("value.four(), 4)", 'value.four(), 4, "four")') };
  const withoutReport = `sh check.sh ${TEST_FILE}`;
  const filtered = 'node --test --test-name-pattern "^gives"';
  const withNewFile = `${filtered} ${TEST_FILE} ${LATE_FILE} test/extra.test.mjs`;
  const [assertion, script, both, table] = await Promise.all([
    startBuild("assertion", "[extends]", false),
    startBuild("script", "[extends]", false, { check: withoutReport }),
    startBuild("both", "[extends]", false, { check: withNewFile }),
    startBuild("table", "[extends]", false, { check: `${filtered} ${TABLE_FILE}` }),
  ]);

  const byAssertion = async () => {
    assert.deepEqual(accepted(await tryWith(assertion, { ...SIX, [TEST_FILE]: `${TESTS}test.skip("gives 6", () => assert.equal(value.six(), 6));\n` })), [0, false]);
    const broken = await tryWith(assertion, { [TEST_FILE]: TESTS.replace("4)", "5)") });
    assert.deepEqual(accepted(broken), [1, true]);
    assert.deepEqual(accepted(await tryWith(assertion, changed)), [0, true]);
    const computed = TESTS.replace('test("gives 4"', 'const name = "gives 4";\ntest(name').replace("value.four(), 4)", 'value.four(), 4, "4")');
    assert.deepEqual(accepted(await tryWith(assertion, { ...SIX, [TEST_FILE]: computed })), [0, true], "every test of the file ran");
  };
  const byDeclaration = async () => {
    assert.deepEqual(accepted(await tryWith(script, { ...SIX, [TEST_FILE]: `${TESTS}// gives 6 too\n` })), [0, false]);
    assert.deepEqual(accepted(await tryWith(script, changed)), [0, true]);
    assert.deepEqual(accepted(await tryWith(script, { [TEST_FILE]: `${TESTS}test("gives 6", () => value.six());\n` })), [0, true]);
  };
  const byDeclarationOnAnUnreadBase = async () => {
    assert.deepEqual(accepted(await tryWith(both, { ...SIX, "src/late.mjs": "", "test/extra.test.mjs": TESTS })), [0, false], "in a new file");
    assert.deepEqual(accepted(await tryWith(both, { [TEST_FILE]: `${TESTS}test("six", () => assert.equal(value.six(), 6));\n` })), [0, false], "left out by the filter");
    assert.deepEqual(accepted(await tryWith(both, { [TEST_FILE]: `${TESTS}test("gives 6", () => value.six());\n` })), [0, true]);
  };
  const byCasesThatRan = async () => {
    assert.deepEqual(accepted(await tryWith(table, { ...SIX, [TABLE_FILE]: `${TABLE}test("six", () => assert.equal(value.six(), 6));\n` })), [0, false], "left out by the filter");
    const leftOut = TABLE.replace("assert.ok(value.four())", "assert.ok(value.six())");
    assert.deepEqual(accepted(await tryWith(table, { ...SIX, [TABLE_FILE]: leftOut })), [0, false], "a computed title, left out by the filter");
    const newRow = await tryWith(table, { [TABLE_FILE]: TABLE.replace('["four"]', '["four", "six"]') });
    assert.deepEqual([...accepted(newRow), newRow.result.twins[0].outcome], [0, true, "rejected"]);
  };
  await Promise.all([byAssertion(), byDeclaration(), byDeclarationOnAnUnreadBase(), byCasesThatRan()]);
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
  assert.equal(addsACase(null, base, file), null);
  assert.equal(addsACase(base, null, file), null);
  assert.equal(addsACase(passed(node(1, "one", "test/b.test.mjs")), base, file), null, "the base names no test of the file");

  const vitest = (title, at = "test/a.test.mjs") => `{"name":"${at}"} > ${at} | ${title}`;
  assert.equal(addsACase(passed(vitest("one")), passed(vitest("one"), vitest("two")), file), true);
  assert.equal(addsACase(passed(vitest("one")), passed(vitest("one"), vitest("test/a.test.mjs", "test/b.test.mjs")), file), false);
  assert.equal(addsACase([{ name: vitest("test/a.test.mjs"), result: "failed", file_failure: true }], passed(vitest("one"), vitest("two")), file), null);
  assert.equal(addsACase(passed("a.test.mjs | one"), passed("a.test.mjs | one", "a.test.mjs | two"), file), true, "a class name alone");
  const inJson = (title) => JSON.stringify({ classname: "test/a.test.mjs", name: title });
  assert.equal(addsACase(passed(inJson("a|b")), passed(inJson("a|b"), inJson("c|d")), file), true, "a name written as JSON");
  const pytest = (title) => `{"name":"pytest"} > tests.test_a.TestA | ${title}`;
  assert.equal(addsACase(passed(pytest("test_1")), passed(pytest("test_1"), pytest("test_2")), "app/tests/test_a.py"), true);

  assert.deepEqual(passedIn([...base, { name: node(5, "three"), result: "skipped" }], file), [node(3, "one"), node(4, "two")]);
  assert.deepEqual(passedIn([...base, { name: node(5, "three"), result: "skipped" }], "test/other.test.mjs"), [node(3, "one"), node(4, "two")], "a report that does not name the file");

  const skipped = { name: node(5, "three"), result: "skipped" };
  const elsewhere = { name: node(5, "three", "test/b.test.mjs"), result: "skipped" };
  for (const [tests, at, expected] of [
    [base, file, true],
    [[...base, elsewhere], file, true],
    [[...base, skipped], file, false],
    [[...base, skipped], "test/other.test.mjs", false],
  ]) assert.equal(ranEveryTest(tests, at, `node --test ${at}`), expected, `${tests.length} tests, ${at}`);
  for (const [cmd, expected] of [
    ["python -m pytest tests/test_a.py", true],
    ["pnpm --filter app exec vitest run --test-timeout 9", true],
    ["node --test --test-name-pattern one", false],
    ["node --test --test-skip-pattern=one", false],
    ["node --test --test-only", false],
    ["npx vitest run --testNamePattern one", false],
    ["npx vitest run -t one", false],
    ["pytest tests/test_a.py::test_one", false],
    ["pytest -k one", false],
    ["pytest -m slow", false],
    ["pytest --deselect one", false],
    ["vendor/bin/phpunit --filter one", false],
    ["vendor/bin/pest --exclude-filter=one", false],
    ["php artisan test --group one", false],
  ]) assert.equal(ranEveryTest(base, file, cmd), expected, cmd);
});

test("without a report of the base a declared test counts when it is on and, with a report of the head, passed", () => {
  const one = 'test("one", () => f());\n';
  const passed = ["a.test.mjs:1:1 one", "a.test.mjs:2:1 two"];
  for (const [added, names, expected] of [
    ['test("two", () => f());', undefined, true],
    ['test("two", () => f());', passed, true],
    ['test("six", () => f());', passed, false],
    ["test(name, () => f());", undefined, true],
    ["test(name, () => f());", passed, false],
    ["test(`${name}`, () => f());", passed, false],
    ['test("two",\n  { skip: true },\n  () => f());', undefined, false],
    ['describe("two", () => {});', undefined, false],
    ['describe.skip("s", () => { test("two", () => f()); });', undefined, false],
    ['if (/two/.test("two")) f();', undefined, false],
  ]) assert.equal(declaresACase(one, one + added, "a.test.mjs", names), expected, `${added} ${names}`);
  assert.equal(declaresACase(one, one.replace("one", "two"), "a.test.mjs", passed), false, "renamed");

  const python = "def test_one():\n    f()\n";
  for (const [added, names, expected] of [
    ["async def test_two():", undefined, true],
    ["def test_two(n):", ["a | test_one", "a | test_two[1]"], true],
    ["def test_two(n):", ["a | test_one", 'a | test_two with data set "x"'], true],
    ["def test_two():", ["a | test_one"], false],
    ["# def test_two():", undefined, false],
    ["def make_test():", undefined, false],
  ]) assert.equal(declaresACase(python, python + added, "test_a.py", names), expected, `${added} ${names}`);
  const unread = "render(<p>it's</p>);\n";
  assert.equal(declaresACase(unread, `${unread}  it.only('two', () => f());`, "a.test.jsx"), true);
  assert.equal(declaresACase(unread, `${unread}  it.skip('two', () => f());`, "a.test.jsx"), false);
});

test("only a new or changed assertion that is live counts, whatever the comments and the layout", () => {
  const block = 'test("a", () => {\n  assert.equal(f(1), 4);\n});\n';
  const isNew = (text, passed, ranAll) => hasNewAssertion(block, text, "a.test.mjs", passed, ranAll);
  const same = {
    "a title and a one-line body": 'test("b", () => assert.equal(f(1), 4));',
    "line breaks and a comma": "test('a', async function () {\n  assert.equal(\n    f(1), // one\n    4,\n  )\n});",
    "a comment": 'test("a", () => {\n  /*\n  assert.equal(f(2), 5);\n  */\n  assert.equal(f(1), 4);\n});',
    "tests that are switched off": `${block}test.skip("b", () => {\n  assert.equal(f(2), 5);\n});\nxit("c", () => assert.ok(f(3)));\ntest("d", { timeout: 9, skip: true }, () => assert.ok(f(4)));\ntest("e", { todo: "later" }, () => assert.ok(f(5)));\ntest.todo();`,
    "a marker": 'test.only("a", () => {\n  assert.equal(f(1), 4);\n});',
    "an import, a string and a helper": `import assert from "node:assert";\n${block}log("assert(1)", \`assert(2)\`, assert);\nfunction assertAll(x) { return x; }`,
    "a removed assertion": 'test("a", () => {});',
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
  assert.equal(hasNewAssertion(`${block}assert.ok(f(2));`, `assert.ok(f(2));\n${block}`, "a.test.mjs"), false, "another order");
  assert.equal(hasNewAssertion('assert.equal(f(), "ab");\n', 'assert.equal(f(), "a b");\n', "a.test.mjs"), true, "a space in a value");
  assert.equal(hasNewAssertion("expect(f()).toBe(4);\n", "const x: Foo<string> = f();\nexpect(f())\n  .toBe(4);\n", "a.test.ts"), false);

  const nested = (title) => `${block}describe("s", () => { test(${title}, () => assert.ok(f(2))); });`;
  for (const [title, name, expected] of [
    ['"b"', "a.test.mjs:4:1 s (a.test.mjs:4:1) > b", true],
    ['"b"', "a.test.mjs:4:1 s (a.test.mjs:4:1) > ab", false],
    ['"b"', "a.test.mjs:4:1 b", true],
    ['"b"', '{"name":"a.test.mjs"} > a.test.mjs | b', true],
    ["`b ${n} (x)`", "a.test.mjs:4:1 b 6 (x)", true],
    ["`b ${n} (x)`", "a.test.mjs:4:1 c 6 (x)", false],
    ['"b %i of $n"', "a.test.mjs:4:1 b 6 of 7", true],
  ]) assert.equal(isNew(nested(title), [name]), expected, `${title} and ${name}`);
  assert.equal(isNew(nested('"b"').replace("describe(", "describe.skip("), ["a.test.mjs:4:1 b"], true), false, "in a suite that is switched off");
  const unplaced = [nested("name"), nested("`${name} ${n}`"), nested('"%s"'), `${block}assert.ok(f(2));`];
  for (const text of unplaced) for (const ranAll of [true, false]) assert.equal(isNew(text, ["a.test.mjs:4:1 c"], ranAll), ranAll, `${text} ${ranAll}`);
  assert.equal(isNew(`${block}test(name, { skip: true }, () => assert.ok(f(2)));`, ["a.test.mjs:4:1 c"], true), false);

  const python = "def test_a():\n    assert f() == 4\n";
  const inPython = (text, passed) => hasNewAssertion(python, text, "test_a.py", passed);
  assert.equal(inPython(`import assertpy\n# assert g()\n@pytest.mark.skip\n${python.replace(" == ", "  ==  ")}    pytest.skip("no")\n`), false);
  assert.equal(inPython(python.replace("4", "5")), true);
  const added = `assert ready\n${python}def test_b():\n    assert g()\n`;
  assert.equal(inPython(added.replace("assert ready\n", ""), ["test_a | test_a", "test_a | test_bc"]), false);
  assert.equal(inPython(added.replace("assert ready\n", ""), ["test_a | test_b"]), true);
  assert.equal(inPython(`assert ready\n${python}`), true, "outside of a test");
  const typed = (title) => `const x: Foo<string> = f();\n${block}it(${title}, () => {\n  assert.ok(f(2));\n});\n`;
  for (const ranAll of [true, false]) {
    assert.equal(hasNewAssertion(python, added, "test_a.py", ["test_a | test_a"], ranAll), ranAll, "outside of a test");
    assert.equal(hasNewAssertion(block, typed("name"), "a.test.ts", ["a.test.ts:2:1 a"], ranAll), ranAll, "a computed title");
  }
  assert.equal(hasNewAssertion(block, typed("name").replace('test("a"', 'test.skip("a"'), "a.test.ts"), true, "after a test that is switched off");
  assert.equal(hasNewAssertion(block, typed("name").replace("it(", "it.skip("), "a.test.ts"), false);
  assert.equal(hasNewAssertion("", "it('b', () => { render(<p>it's</p>);\n  assert.ok(f()); });", "a.test.jsx", ["a.test.jsx | a"]), false);
});
