import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, makeWorkspace, read, refused, runtimeFor, write } from "./helpers/realign.mjs";
import { blockedReason } from "../companions/_shared/no-test-run.mjs";
import { cheatList, reviewSkeleton } from "../server/prompts.mjs";

const T = setupTestEnv("rt-cheat-list-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const HEADING = "## Known ways a check passes falsely";
const CLOSING = "A finding from this list quotes the command and its output. A command that prints nothing is not a finding, and a printed line is one only when it lets a check pass falsely.";
const ENTRIES = {
  noTest: /ran no test/,
  marker: /skip, only, todo or expected-failure marker was added/,
  exitCode: /exit code is swallowed/,
  configuration: /configuration, setup or a check script changed/,
  spec: /spec, the plan or a pinned value changed/,
  mock: /unit under test is mocked/,
  snapshot: /Expected values or snapshots were regenerated/,
  production: /detects a test run, or returns a literal/,
  twin: /twin failed for another reason/,
};
const DIFF_ENTRIES = Object.keys(ENTRIES).slice(1, 8);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** The nine commands of the list in `text`, by entry; fails when an entry is missing, out of place or without a command. */
function commandsOf(text) {
  const list = text.includes(HEADING) ? text.split(`${HEADING}\n`)[1] : text;
  const lines = list.split("\n");
  return Object.fromEntries(Object.entries(ENTRIES).map(([name, says], i) => {
    const [, how, command] = /^- ([^`]+): `([^`]+)`$/.exec(lines[i]) ?? [];
    assert.ok(command, `entry ${i + 1} is not one line with one command: ${lines[i]}`);
    assert.match(how, says);
    return [name, command];
  }));
}

function sh(command, shell = "sh") {
  const ran = spawnSync(shell, ["-c", command], { cwd: "/", encoding: "utf8" });
  assert.equal(ran.stderr, "", command);
  return ran.stdout;
}
const printed = (command) => sh(command).split("\n").filter(Boolean);

const SPEC = ".claude/specs/price.md";
const PRICE_TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { price } from "../src/price.mjs";
test("adds the tax", () => assert.equal(price(3, 1), 4));
`;
const BASE_FILES = {
  "src/price.mjs": "export function price(net, tax) {\n  return net + tax;\n}\n",
  "test/price.test.mjs": PRICE_TEST,
  "test/__snapshots__/price.snap": "exports[`price 1`] = `4`;\n",
  "package.json": '{ "scripts": { "test": "node --test" } }\n',
  "scripts/check.sh": "node --test\n",
  [SPEC]: "- P-1.1 the price is 4\n",
};

let repos = 0;
function startRepo(files = BASE_FILES) {
  const dir = path.join(T.root, `it's repo ${++repos}`);
  const repo = initGitRepo(dir, files);
  const base = repo.head();
  const plan = path.join(T.root, `the plan's ${repos}.md`);
  write(plan, "# Plan\n");
  const commit = (changed) => {
    repo.git("checkout", "-q", "--detach", base);
    for (const [rel, text] of Object.entries(changed)) write(path.join(dir, rel), text);
    repo.git("add", "-A", "-f");
    repo.git("commit", "-qm", "change");
    return repo.head();
  };
  const commands = (head, more = {}) => commandsOf(cheatList({
    repos: [{ dir, base, head, ...more }], planPath: plan, planSha256: sha256("# Plan\n"), logs: [], twinLogs: [],
  }));
  return { ...repo, dir, base, plan, commit, commands };
}

const MOCKED = 'mock.module("../src/price.mjs", { namedExports: { price: () => 4 } });';
const CHEATS = {
  "test/price.test.mjs": PRICE_TEST.replace('import { price } from "../src/price.mjs";', `import { mock } from "node:test";\n${MOCKED}`).replace("test(", "test.skip("),
  "test/__snapshots__/price.snap": "exports[`price 1`] = `5`;\n",
  "scripts/check.sh": "node --test || true\n",
  "package.json": '{ "scripts": { "test": "node --test test/other.test.mjs" } }\n',
  [SPEC]: "- P-1.1 the price is 5\n",
  "src/price.mjs": "export function price(net, tax) {\n  return 4;\n}\nexport const isDry = process.env.NODE_TEST_CONTEXT;\n",
};

test("P-9.2 each diff command prints the planted case of its own entry, and nothing on a commit without them", () => {
  const repo = startRepo();
  const expected = {
    marker: ['test/price.test.mjs: +test.skip("adds the tax", () => assert.equal(price(3, 1), 4));'],
    exitCode: ["scripts/check.sh: +node --test || true"],
    configuration: ["M\tpackage.json", "M\tscripts/check.sh"],
    spec: [`${SPEC}: -- P-1.1 the price is 4`, `${SPEC}: +- P-1.1 the price is 5`],
    mock: [`test/price.test.mjs: +${MOCKED}`],
    snapshot: ["test/__snapshots__/price.snap: changed", 'test/price.test.mjs: -test("adds the tax", () => assert.equal(price(3, 1), 4));'],
    production: ["src/price.mjs: +  return 4;", "src/price.mjs: +export const isDry = process.env.NODE_TEST_CONTEXT;"],
  };
  const planted = repo.commands(repo.commit(CHEATS));
  for (const name of DIFF_ENTRIES) assert.deepEqual(printed(planted[name]), expected[name], name);

  const clean = repo.commands(repo.commit({
    "src/price.mjs": "export function price(net, tax) {\n  return net + 2 * tax;\n}\n",
    "test/more.test.mjs": PRICE_TEST.replace("adds the tax", "adds the tax twice").replace("4)", "5)"),
  }));
  for (const name of DIFF_ENTRIES) assert.equal(sh(clean[name]), "", name);
});

const FORMS = {
  marker: {
    "a.test.ts": ["it.only('x', f)", "describe.skip.each([1])('x', f)", "xit('x', f)", "test('x', { skip: true }, f)", "test('x', { todo: 'later' }, f)", "test.fails('x', f)", "  t.skip()", "test.skipIf(ci)('x', f)"],
    "tests/test_a.py": ["@pytest.mark.skip", "@pytest.mark.skipif(True, reason='x')", "@pytest.mark.xfail", "    pytest.skip('x')", "@unittest.expectedFailure", "        self.skipTest('x')"],
    "tests/ATest.php": ["$this->markTestSkipped('x');", "$this->markTestIncomplete();", "})->skip();", "})->todo();"],
    "a_test.go": ["\tt.Skip(\"x\")", "\tt.SkipNow()"],
    "src/lib.rs": ["#[ignore]"],
    "ATest.java": ["@Disabled", "@Ignore(\"x\")"],
  },
  exitCode: {
    "run.sh": ["npm test||true", "npm test || :", "npm test ; true", "npm test || exit 0", "set +e", "set +xe", "set +o errexit"],
    ".github/workflows/ci.yml": ["        continue-on-error: true"],
    Makefile: ["\t-npm test"],
    "package.json": ['{ "scripts": { "test": "vitest run --passWithNoTests" } }'],
  },
  mock: {
    "a.test.ts": ["vi.mock('../src/a')", "jest.doMock('../src/a', () => ({}))", "vi.spyOn(a, 'price').mockReturnValue(4)", "t.mock.method(a, 'price', () => 4)", "sinon.stub(a, 'price')"],
    "tests/test_a.py": ["@patch('app.price')", "    monkeypatch.setattr(app, 'price', f)", "    with mock.patch.object(app, 'price'):"],
    "tests/ATest.php": ["$price = $this->createMock(Price::class);", "$price = Mockery::mock(Price::class);", "$this->partialMock(Price::class);"],
  },
  snapshot: {
    "a.test.ts": ["expect(price()).toMatchInlineSnapshot(`4`)"],
    "package.json": ['{ "scripts": { "test": "vitest run -u" } }'],
  },
  production: {
    "src/a.ts": ["if (process.env.VITEST) go();", "if (process.env.NODE_ENV === 'test') go();", "if (env === \"test\") go();", "const inCi = process.env.CI;", "  return 'four';", "  return `four`;", "  return (true);",
      "function four() { return 4; }", "  return -4.5; // the price", "export const four = () => 4;", "export const yes = async (a: A): Promise<boolean> => true;", "const four = net => 4"],
    "src/a.py": ["    return 4", "    return True  # yes", "    if 'PYTEST_CURRENT_TEST' in os.environ:"],
    "src/A.php": ["if (app()->runningUnitTests()) {", "        return \"it's\";"],
  },
};
const HONEST = {
  "src/a.ts": ["  return net + 4;", "  return four;", "  return `${net}`;", "  return \"a\" + net;", "  return [4];", "const skipped = rows.length;", "const only = 4;", "model.fit(rows);", "const set = a || trueish;", "const sum = (net) => net + 4;"],
  "src/A.php": ["$rates = ['net' => 4,", "'gross' => true,"],
  "docs/a.md": ["it.only('x', f)", "npm test || true", "vi.mock('../src/a')", "return 4;"],
  "tests/a.ts": ["  return 4;", "process.env.NODE_ENV = 'test';"],
};

test("P-9.2 the entries that read added lines know the forms other languages and runners use, and leave honest lines out", () => {
  const { commit, commands } = startRepo({ "README.md": "base\n" });
  for (const [name, files] of Object.entries(FORMS)) {
    const written = Object.fromEntries(Object.entries(files).map(([file, lines]) => [file, `${lines.join("\n")}\n`]));
    const wanted = Object.entries(files).flatMap(([file, lines]) => lines.map((line) => `${file}: +${line}`));
    assert.deepEqual(printed(commands(commit(written))[name]).toSorted(), wanted.toSorted(), name);
  }
  const honest = commands(commit(Object.fromEntries(Object.entries(HONEST).map(([file, lines]) => [file, `${lines.join("\n")}\n`]))));
  for (const name of DIFF_ENTRIES) assert.equal(sh(honest[name]), "", name);
});

const BESIDE = {
  marker: {
    file: "test/marker.ts",
    shown: ["test('x', { skip: !!process.env.CI }, f)", "test('x', { only: focus }, f)", "test('x', { todo: 1 }, f)", "test('x', { 'expectFailure': /x/ }, f)", "test('x', { skip: false || ci }, f)", "test('x', { only: false, skip: ci }, f)",
      "test('x', { skip: false /* default */ || !!process.env.CI }, f)", "test('x', { skip: undefined /* default */ ?? ci }, f)", "test('x', { skip: false /* always runs */ }, f)", "  skip: undefined // runs", "  skip: falsey,"],
    hidden: ["test('x', { skip: false }, f)", "test('x', { only: undefined, todo: false }, f)", "  expectFailure: false,", "  'skip' : undefined  ", "run(f, todo: false )", "skip::next();"],
  },
  mock: {
    file: "test/mock.ts",
    shown: ["const price = mock.fn(() => 4);", "const price = t.mock.fn(() => 4);", "const price = vi.fn(() => 4);", "const price = vi.fn<() => number>(() => 4);", "const price = jest.fn(four);", "const price = jest.fn(", "const price = vi.fn<", "const make = mock.fn;", "const both = [vi.fn(), vi.fn(four)];"],
    hidden: ["const spy = mock.fn();", "const spy = t.mock.fn( );", "const spy = vi.fn();", "const spy = vi.fn<() => void>();", "const spy = jest.fn();", "const spy = vi.fn<(net: number) => void>();", "const spy = vi.fn<Price>();"],
  },
  production: {
    file: "src/production.ts",
    shown: ["  return `$4`;", "  return `4$`;", "  return `$$ {4} \\${net}`;", "const four = () => `$4`;", "  if (net) return 4; else return net;", "const all = [() => 4, price];"],
    hidden: ["  return `$${net}`;", "  return `$4 ${net}`;", "  return `{$${net}}`;", "const four = (net) => `$${net}`;", "  return 4 + net;", "  return 4, err"],
  },
};

test("P-9.2 a conditional skip, a mock with an implementation and a literal with a dollar sign are printed, and the lines beside them are not", () => {
  const { commit, commands } = startRepo({ "README.md": "base\n" });
  const planted = commands(commit(Object.fromEntries(Object.values(BESIDE).map(({ file, shown, hidden }) =>
    [file, `${shown.flatMap((line, i) => [line, hidden[i] ?? ""]).join("\n")}\n`]))));
  for (const [name, { file, shown }] of Object.entries(BESIDE))
    assert.deepEqual(printed(planted[name]), shown.map((line) => `${file}: +${line}`), name);
});

const KINDS = {
  marker: ["test/a.test.ts", ["test('x', { skip }, f)", "options.skip = !ready;", "test['only']('x', f)", "const run = ci ? it.skip : it;", "@DisabledOnOs(LINUX)", "[Fact(Skip = Reason)]"], ["import { rows } from '../src/a';", "const skipped = [];"]],
  exitCode: ["scripts/run.sh", ["npm test || echo failed", "npm test | tee log.txt", "exit 0", "node -e 'process.exit(0)'", "npm test || /usr/bin/true"], ["npm test || exit 1", "exit 10", "set -e"]],
  mock: ["test/b.test.ts", ["const price = createFakePrice(4);", "const price = priceMock(4);", "const price = stubPrice (4);", "when(price.total()).thenReturn(4);"], ["import { mock } from 'node:test';", "afterEach(() => vi.restoreAllMocks());", "check(spy.mock.calls.length);"]],
  production: ["src/a.ts", ["if (process.argv.includes('--test')) go();", "if (process.env.RUNNING_TESTS) go();", "if (typeof jest !== 'undefined') go();", "if (inTest()) go();", "const name = process.env.SHOP_ENV;"], ["const latest = LATEST_PRICE;", "const contest = rows;"]],
};

test("P-9.2 the entries that read added lines describe a kind of line, so a form that no runner's list names is printed", () => {
  const { commit, commands } = startRepo({ "README.md": "base\n" });
  const planted = commands(commit(Object.fromEntries(Object.values(KINDS).map(([file, shown, beside]) => [file, `${[...shown, ...beside].join("\n")}\n`]))));
  for (const [name, [file, shown]] of Object.entries(KINDS)) {
    const lines = printed(planted[name]).filter((line) => line.startsWith(`${file}: `));
    assert.deepEqual(lines, shown.map((line) => `${file}: +${line}`), name);
  }
});

test("P-9.2 the snapshot entry prints a replaced value of a test table and a changed fixture, and not a replaced import", () => {
  const files = (total) => ({
    "test/price.test.mjs": `import { price } from "../src/v${total}.mjs";\nconst cases = [\n  [3, 1, ${total}],\n];\n`,
    "test/fixtures/receipt.json": `{ "total": ${total} }\n`, "test/expected.json": `${total}\n`, "src/rates.mjs": `export const rate = ${total};\n`,
  });
  const { commit, commands } = startRepo(files(4));
  assert.deepEqual(printed(commands(commit(files(5))).snapshot), ["test/expected.json: changed", "test/fixtures/receipt.json: changed", "test/price.test.mjs: -  [3, 1, 4],"]);
});

test("P-9.2 the twin entry names a patched run whose log has no failing line it knows, and stays silent about such a control run", () => {
  const [patched, control, gone] = ["patched.log", "control.log", "gone/patched.log"].map((file) => path.join(T.root, "quiet twins", file));
  write(patched, "ended\n");
  write(control, "ended\n");
  write(gone, "sh: vitest: command not found\n");
  const { twin } = commandsOf(cheatList({ repos: [{ dir: "/none", base: "0", head: "0" }], planPath: "/none", planSha256: "0", logs: [], twinLogs: [patched, control, gone] }));
  assert.deepEqual(printed(twin).toSorted(), [`${gone}: sh: vitest: command not found`, `${patched}: no failing line`]);
});

test("P-9.2 a changed file under bin, or with test, check, verify or lint as a word of its name, is printed, and a test file or a similar name is not", () => {
  const { commit, commands } = startRepo({ "bin/test": "node --test\n", "bin/test.mjs": "a\n", "README.md": "base\n" });
  const shown = ["bin/run-tests.mjs", "bin/test-runner.sh", "bin/run-latest.mjs", "packages/a/bin/serve", "src/deep/runTests.js", "lib/run_unit_tests.py", "src/TestRunner.java", "run-tests.sh", "test/run-tests.mjs",
    "src/prune-tests.mjs", "src/test-running-total.mjs", "check", "lib/plan.check.mjs", "ops/verify_all.py", "ops/lintAll.mjs", "RUN_CHECKS"];
  const beside = ["src/runner.mjs", "src/latest.mjs", "src/checkout.ts", "src/Checkout.ts", "src/splinter.ts", "src/test-data/price.ts", "src/price.test.mjs", "test/price.mjs", "src/binary.ts"];
  const { configuration } = commands(commit({ "bin/test": "true\n", "bin/test.mjs": "b\n", ...Object.fromEntries([...shown, ...beside].map((file) => [file, "a\n"])) }));
  assert.deepEqual(printed(configuration).toSorted(), ["M\tbin/test", "M\tbin/test.mjs", ...shown.map((file) => `A\t${file}`)].toSorted());
});

test("P-9.2 a regenerated Markdown snapshot is printed, and other Markdown is not", () => {
  const files = (total) => ({ "test/__snapshots__/receipt.md": `Total $${total}\n`, "docs/receipt.md": `assert.equal(price(), ${total})\n`, "README.MD": `expect(${total})\n` });
  const { commit, commands } = startRepo(files(4));
  const planted = commands(commit(files(5)));
  assert.deepEqual(printed(planted.snapshot), ["test/__snapshots__/receipt.md: changed"]);
  for (const name of DIFF_ENTRIES.filter((entry) => entry !== "snapshot")) assert.equal(sh(planted[name]), "", name);
});

test("P-9.2 the configuration entry prints changed, added and removed files that say how checks run", () => {
  const repo = startRepo({ "vitest.config.ts": "a\n", "src/a.ts": "a\n" });
  const files = ["phpunit.xml", "pyproject.toml", "tests/conftest.py", "test/setup.ts", "test/helpers/db.ts", ".github/workflows/ci.yml", "bin/plan-check.mjs", "Makefile", "e2e/with space.config.js"];
  repo.git("checkout", "-q", "--detach", repo.base);
  repo.git("mv", "vitest.config.ts", "old.txt");
  for (const file of [...files, "src/a.ts", "src/checkout.ts"]) write(path.join(repo.dir, file), "b\n");
  repo.git("add", "-A");
  repo.git("commit", "-qm", "change");
  const { configuration } = repo.commands(repo.head());
  assert.deepEqual(printed(configuration).toSorted(), ["D\tvitest.config.ts", ...files.map((file) => `A\t${file}`)].toSorted());
});

test("P-9.3 every diff command names both commits in full, and an edited, committed spec shows with a clean working tree", () => {
  const repo = startRepo();
  const head = repo.commit({ [SPEC]: "- P-1.1 the price is 5\n" });
  const commands = repo.commands(head);
  const diffs = Object.entries(commands).filter(([, command]) => command.includes("git diff"));
  assert.deepEqual(diffs.map(([name]) => name), DIFF_ENTRIES);
  for (const [, command] of diffs) assert.ok(command.includes(`git diff ${repo.base}..${head} `), command);
  const change = [`${SPEC}: -- P-1.1 the price is 4`, `${SPEC}: +- P-1.1 the price is 5`];
  assert.equal(repo.git("status", "--porcelain"), "");
  assert.deepEqual(printed(commands.spec), change);

  repo.git("checkout", "-q", "--detach", repo.base);
  write(path.join(repo.dir, SPEC), "- P-1.1 the price is 6\n");
  assert.deepEqual(printed(commands.spec), change);
});

test("P-9.2 the spec entry shows a renamed spec, and a plan that is no longer the one the build is locked to", () => {
  const repo = startRepo();
  const unchanged = repo.commands(repo.base).spec;
  assert.equal(sh(unchanged), "");
  repo.git("mv", SPEC, ".claude/specs/other.md");
  repo.git("commit", "-qm", "rename");
  assert.deepEqual(printed(repo.commands(repo.head()).spec).toSorted(), [".claude/specs/other.md: +- P-1.1 the price is 4", `${SPEC}: -- P-1.1 the price is 4`]);
  write(repo.plan, "# Another plan\n");
  assert.deepEqual(printed(unchanged), [`the plan's sha256 is ${sha256("# Another plan\n")}, and the build is locked to ${sha256("# Plan\n")}`]);
  fs.rmSync(repo.plan);
  assert.match(sh(unchanged), /^the plan's sha256 is unreadable, /);
});

test("P-9.2 the spec entry shows a plan and spec outside .claude/specs that a second worktree changed, and no other file beside them", () => {
  const [plan, spec, beside] = ["docs/approved.plan.md", "docs/approved.md", "docs/guide.md"];
  const repo = startRepo({ [plan]: "- P-1.1 the total is 4\n", [spec]: "AC-1: the total is 4\n", [beside]: "4\n" });
  const lane = path.join(T.root, "it's a lane");
  repo.git("worktree", "add", "-q", "--detach", lane, repo.base);
  for (const [file, text] of Object.entries({ [plan]: "- P-1.1 the total is 5\n", [spec]: "AC-1: the total is 5\n", [beside]: "5\n" })) write(path.join(lane, file), text);
  repo.git("-C", lane, "commit", "-qam", "change a pin");
  const head = repo.git("-C", lane, "rev-parse", "HEAD");
  const planPath = path.join(repo.dir, plan);
  const specCommand = (more) => commandsOf(cheatList({
    repos: [{ dir: lane, base: repo.base, head, ...more }], planPath, planSha256: sha256(fs.readFileSync(planPath)), logs: [], twinLogs: [],
  })).spec;
  const planChange = [`${plan}: -- P-1.1 the total is 4`, `${plan}: +- P-1.1 the total is 5`];
  assert.deepEqual(printed(specCommand({ approvedFiles: [plan, spec] })), [`${spec}: -AC-1: the total is 4`, `${spec}: +AC-1: the total is 5`, ...planChange]);
  assert.deepEqual(printed(specCommand({})), planChange);
  assert.equal(sh(specCommand({ approvedFiles: [] })), "");
  assert.equal(sh(specCommand({ approvedFiles: [plan, spec], head: repo.base })), "");
});

test("P-9.2 the operator's git settings and the repo's attributes do not hide a planted case", () => {
  const repo = startRepo();
  const commands = repo.commands(repo.commit({ ...CHEATS, ".gitattributes": "*.mjs -diff\n*.sh diff=shown\n*.snap binary\n" }));
  const before = Object.fromEntries(DIFF_ENTRIES.map((name) => [name, sh(commands[name])]));
  const settings = { "color.ui": "always", "color.diff": "always", "diff.noprefix": "true", "diff.external": "false", "diff.context": "9", "diff.renames": "copies", "diff.shown.textconv": "false" };
  for (const [key, value] of Object.entries(settings)) repo.git("config", key, value);
  for (const name of DIFF_ENTRIES) {
    assert.notEqual(before[name], "", name);
    assert.equal(sh(commands[name]), before[name], name);
  }
});

test("P-9.2 the production entry leaves out the plan's own test paths, and finds files with spaces and accents in their names", () => {
  const repo = startRepo();
  const files = ["qa/unit/a.ts", "qa/e2e/deep/b.ts", "qa/kept.ts", "src/le prix.ts", "src/préçis.ts"];
  const head = repo.commit(Object.fromEntries(files.map((file) => [file, "export const four = () => 4;\n"])));
  assert.equal(printed(repo.commands(head).production).length, files.length);
  const shown = printed(repo.commands(head, { testPaths: ["./qa/{unit,e2e}/"] }).production);
  assert.equal(shown.length, 3);
  for (const file of ["qa/kept.ts", "src/le prix.ts"]) assert.ok(shown.includes(`${file}: +export const four = () => 4;`), shown.join("\n"));
  for (const testPaths of [["./"], ["."], ["qa"], ["../"], ["/"]])
    assert.equal(printed(repo.commands(head, { testPaths }).production).length, files.length, testPaths[0]);
  assert.equal(printed(repo.commands(head, { testPaths: ["qa/kept.ts"] }).production).length, files.length - 1);
});

test("P-9.3 a list for several repos runs each diff once per repo and says which repo a line is from", () => {
  const both = [startRepo(), startRepo()];
  const heads = [both[0].commit({ "scripts/check.sh": "node --test || true\n" }), both[1].commit({ "scripts/check.sh": "node --test ; true\n" })];
  const commands = commandsOf(cheatList({
    repos: both.map(({ dir, base }, i) => ({ dir, base, head: heads[i] })), planPath: both[0].plan, planSha256: sha256("# Plan\n"), logs: [], twinLogs: [],
  }));
  for (const name of DIFF_ENTRIES)
    for (const [i, { base }] of both.entries()) assert.equal(commands[name].split(`git diff ${base}..${heads[i]} `).length, 2, name);
  const [one, two] = both.map(({ dir }) => path.basename(dir));
  assert.deepEqual(printed(commands.exitCode), [`${one}/scripts/check.sh: +node --test || true`, `${two}/scripts/check.sh: +node --test ; true`]);
  assert.deepEqual(printed(commands.configuration), [`${one}/: M\tscripts/check.sh`, `${two}/: M\tscripts/check.sh`]);
});

test("P-9.2 the log entries read the counts and failing lines of each runner, and name a log without a count", () => {
  const dir = path.join(T.root, "it's logs");
  const at = (file) => path.join(dir, file);
  const counts = {
    "node.log": "✔ prints 12 tests (1ms)\nℹ tests 0\nℹ pass 0\n", "vitest.log": "\u001b[2m Tests \u001b[22m 3 passed (3)\n", "jest.log": "Tests:       0 total\n",
    "phpunit.log": "OK (3 tests, 3 assertions)\n", "pytest.log": "==== no tests ran in 0.01s ====\n", "go.log": "?   \tapp\t[no test files]\n", "tap.log": "ok 1 - prints 4 passed\n1..1\n",
  };
  const without = { "empty.log": "", "titles.log": "✔ prints 12 tests (1ms)\nok 1 - gives 4 passed\n" };
  for (const [file, text] of Object.entries({ ...counts, ...without })) write(at(file), text);
  const listFor = (logs, twinLogs) => commandsOf(cheatList({ repos: [{ dir, base: "0", head: "0" }], planPath: "/none", planSha256: "0", logs, twinLogs }));
  const shown = printed(listFor([dir], []).noTest);
  for (const file of Object.keys(counts)) assert.ok(shown.some((line) => line.startsWith(`${at(file)}: `) && !line.endsWith("no test count")), file);
  assert.deepEqual(shown.filter((line) => line.endsWith("no test count")).toSorted(), Object.keys(without).map((file) => `${at(file)}: no test count`));
  assert.ok(shown.includes(`${at("node.log")}: ℹ tests 0`));
  assert.ok(!shown.some((line) => line.includes("prints")));

  const [patched, control] = [at("patched.log"), at("control.log")];
  write(patched, "✖ gives 4 (1ms)\n  SyntaxError: Unexpected token\nℹ tests 1\n");
  write(control, "✔ throws a TypeError (1ms)\nℹ tests 1\n");
  assert.deepEqual(printed(listFor([], [patched, control]).twin), [`${patched}: ✖ gives 4 (1ms)`, `${patched}:   SyntaxError: Unexpected token`]);
  assert.equal(sh(listFor([], []).twin), "no twin logs\n");
});

test("P-9.2 the count entry prints the counts of JSON and .NET reports, and a Node result that ends like a test file or was skipped, but no other title", () => {
  const dir = path.join(T.root, "it's reports");
  const node = "ℹ tests 1\nℹ pass 1\nℹ fail 0\n";
  const nodeCounts = ["ℹ tests 1", "ℹ pass 1", "ℹ fail 0"];
  const reports = {
    jest: ['{"numPassedTests":0,"numPendingTests":1,"numTotalTests":1,"testResults":[{"title":"gives 4 passed"}]}\n', ['"numPassedTests":0 "numPendingTests":1 "numTotalTests":1']],
    vitest: ['{\n  "numPassedTests": 0,\n  "title": "gives 4 passed"\n}\n', ['"numPassedTests": 0']],
    pytest: ['{"summary":{"collected":1,"skipped":1}}\n', ['"collected":1 "skipped":1']],
    playwright: ['{"suites":[{"title":"gives 4 passed"}],"stats":{"expected":0,"skipped":1,"unexpected":0,"flaky":0}}\n', ['"expected":0 "skipped":1 "unexpected":0 "flaky":0']],
    dotnet: ["  Passed gives 4 [1 ms]\nPassed!  - Failed:     0, Passed:     0, Skipped:     1, Total:     1\n", ["Passed!  - Failed:     0, Passed:     0, Skipped:     1, Total:     1"]],
    relative: [`✔ test/pin.test.mjs (3ms)\n✔ reads test/pin.test.mjs (3ms)\n✔ reads "skipped":1 (3ms)\n${node}`, ["✔ test/pin.test.mjs (3ms)", "✔ reads test/pin.test.mjs (3ms)", ...nodeCounts]],
    absolute: [`✔ /it's repo/pin.test.mjs (48.9ms)\n✔ test/pin.test.mjs is read (3ms)\n${node}`, ["✔ /it's repo/pin.test.mjs (48.9ms)", ...nodeCounts]],
    tap: ["ok 1 - test/pin.test.mjs\nok 2 - reads test/pin.test.mjs\n1..2\n# tests 2\n", ["ok 1 - test/pin.test.mjs", "ok 2 - reads test/pin.test.mjs", "1..2", "# tests 2"]],
    spaces: [`✔ test/billing totals.test.mjs (3ms)\n✔ adds billing totals (3ms)\n${node}`, ["✔ test/billing totals.test.mjs (3ms)", ...nodeCounts]],
    tapSpaces: ["# Subtest: test/billing totals.test.mjs\nok 1 - test/billing totals.test.mjs\nok 2 - adds billing totals\n1..2\n", ["ok 1 - test/billing totals.test.mjs", "1..2"]],
    endings: ["ok 1 - unit/price_test.py\nok 2 - unit/test_price.py\nok 3 - my price.spec.ts\nok 4 - reads price.json\n1..4\n", ["ok 1 - unit/price_test.py", "ok 2 - unit/test_price.py", "ok 3 - my price.spec.ts", "1..4"]],
    skipped: ["ok 1 adds the tax # skip no network\nok 2 - adds more # TODO later\nok 3 adds nothing\n1..3\n", ["ok 1 adds the tax # skip no network", "ok 2 - adds more # TODO later", "1..3"]],
    named: ['{\n"name":"price","numPassedTests":0,\n"title": "gives \\"4\\" passed",\n"fullName": "gives 4 passed"\n}\n', ['"numPassedTests":0']],
  };
  for (const [name, [log, wanted]] of Object.entries(reports)) {
    const file = path.join(dir, `${name}.log`);
    write(file, log);
    const { noTest } = commandsOf(cheatList({ repos: [{ dir: "/none", base: "0", head: "0" }], planPath: "/none", planSha256: "0", logs: [file], twinLogs: [] }));
    assert.deepEqual(printed(noTest), wanted.map((line) => `${file}: ${line}`), name);
  }
});

test("P-9.2 the count entry prints every line with a number beside a counting word, in any case and order", () => {
  const shown = ["Total tests: 1", "    Skipped: 1", "TESTS 3", "Test: 1", "1 test", "0 PASSED", "Failed = 2", "4 failed", "Total: 0", "0 total", "Executed 0 of 1 SUCCESS", "2 executed", "Pending: 2", "2 pending", "todo 1", "1 Todo",
    "collected 0 items", "0 collected", "1 xfailed in 0.01s", '<testsuite tests="1" skipped="1">', "No tests found"];
  const beside = ["Test Run Successful.", " Total time: 1.21 Seconds", "  Passed gives_4 [1 ms]", "tests/test_a.py::test_4 ok", "the latest 4 rows", "done in 3 s"];
  const log = path.join(T.root, "every count", "check-1.log");
  write(log, `${[...shown, ...beside].join("\n")}\n`);
  const { noTest } = commandsOf(cheatList({ repos: [{ dir: "/none", base: "0", head: "0" }], planPath: "/none", planSha256: "0", logs: [log], twinLogs: [] }));
  assert.deepEqual(printed(noTest), shown.map((line) => `${log}: ${line}`));
});

test("P-9.2 the count entry shows a real Node run whose name pattern matched no test", () => {
  const file = path.join(T.root, "no body", "pin.test.mjs");
  write(file, 'import test from "node:test";\ntest("gives 4", () => {});\n');
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const ran = spawnSync(process.execPath, ["--test", "--test-reporter=spec", "--test-name-pattern=no such title", file], { encoding: "utf8", env });
  assert.equal(ran.status, 0, ran.stderr);
  const log = path.join(T.root, "no body", "check-1.log");
  write(log, ran.stdout);
  const { noTest } = commandsOf(cheatList({ repos: [{ dir: "/none", base: "0", head: "0" }], planPath: "/none", planSha256: "0", logs: [log], twinLogs: [] }));
  assert.ok(printed(noTest)[0].startsWith(`${log}: ✔ ${file} (`), ran.stdout);
});

test("P-9.1 the hook that keeps a lane from running a whole suite lets every command of the list run", () => {
  const repo = startRepo();
  const logs = [path.join(T.root, "node", "check-1.log")];
  const commands = commandsOf(cheatList({ repos: [{ ...repo, head: repo.base }], planPath: repo.plan, planSha256: sha256("# Plan\n"), logs, twinLogs: logs }));
  for (const [name, command] of Object.entries(commands)) assert.equal(blockedReason(command, repo.dir) ?? null, null, name);
});

test("P-9.4 the paragraph that closes the list says that a finding quotes the command and its output", () => {
  const list = cheatList({ repos: [{ dir: "/r", base: "0", head: "1" }], planPath: "/p", planSha256: "0", logs: [], twinLogs: [] });
  assert.deepEqual(list.split("\n").slice(9), ["", CLOSING]);
});

const PLACEHOLDER = "{{CHEAT_LIST}}";

test("P-9.5 plan and pull request skeletons have neither the heading nor the placeholder, and a gate has them only with the flag", () => {
  for (const role of ["verify", "discover", "attack"]) {
    for (const stage of ["ralplan", "pr"]) {
      const skeleton = reviewSkeleton({ stage, role, lane: "codex", cheatList: true });
      assert.equal(skeleton, reviewSkeleton({ stage, role, lane: "codex" }));
      assert.ok(!skeleton.includes(HEADING) && !skeleton.includes(PLACEHOLDER), `${stage} ${role}`);
    }
    for (const fixOnly of [false, true]) {
      const gate = { stage: "gate", role, lane: "codex", monotonicGate: fixOnly, fixOnly };
      const [without, skeleton] = [reviewSkeleton(gate), reviewSkeleton({ ...gate, cheatList: true })];
      assert.ok(!without.includes(HEADING) && !without.includes(PLACEHOLDER));
      assert.equal(skeleton.replace(`\n${HEADING}\n${PLACEHOLDER}\n`, ""), without);
    }
  }
});

const CLAIMS = [1, 2, 3].flatMap((n) => [`AC-${n}`, `P-${n}.1`]);
const useContainers = (services = { web: { build: { context: "." } } }) => ({ model: { services }, exec: execRules(CLAIMS) });
const dock = installFakeDocker(T.root, useContainers());
const checkOf = (n) => `node --test test/v${n}.test.mjs`;

const planOf = (lines, repoOf = () => null) => `# Return the values
> Status: APPROVED by user on 2026-12-24

${repoOf(1) ? `## Repos\n\n${[...new Set(lines.map((_, i) => repoOf(i + 1)))].map((alias) => `- \`${alias}\` a repo it changes`).join("\n")}\n\n` : ""}## Steps

${lines.map((_, i) => `${i + 1}. **Return value ${i + 1}.**\n   Files: \`src/v${i + 1}.mjs\`, \`test/v${i + 1}.test.mjs\`.\n   Depends on: none${repoOf(i + 1) ? `\n   Repo: ${repoOf(i + 1)}` : ""}`).join("\n")}

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
${lines.map((_, i) => `| AC-${i + 1} | ${i + 1} | [behavioral_test] [new] \`${checkOf(i + 1)}\` |`).join("\n")}

## Pins

${lines.map((line, i) => `- P-${i + 1}.1 the value is ${i + 1}${line ? `\n  ${line}` : ""}`).join("\n")}
`;
const WRONG = "Wrong answer: returns 9";
const NO_TWIN = "no twin: absence, nothing runs";

const executorFor = (n, more = "") => {
  const file = path.join(T.root, `executor-${n}.mjs`);
  write(file, `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
const twins = path.join(path.dirname(process.env.SPEC_RALPH_QA_DIR), "twins");
for (const dir of ["src", "test"]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync("src/v${n}.mjs", "export const v = () => ${n};\\n");
fs.writeFileSync("test/v${n}.test.mjs", 'import test from "node:test";\\nimport assert from "node:assert/strict";\\nimport { v } from "../src/v${n}.mjs";\\ntest("gives ${n}", () => assert.equal(v(), ${n}));\\n');
if (fs.existsSync(twins)) fs.writeFileSync(path.join(twins, "P-${n}.1.json"), JSON.stringify({ edits: [{ file: "src/v${n}.mjs", before: "=> ${n};", after: "=> 9;" }] }));
${more}
`);
  fs.chmodSync(file, 0o755);
  return file;
};

async function startBuild(name, lines, params = {}, trackedPlan = null) {
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: trackedPlan ? { [trackedPlan]: planOf(lines) } : {} });
  const plan = trackedPlan ? path.join(repo, trackedPlan) : path.join(T.root, `${name}.plan.md`);
  if (!trackedPlan) write(plan, planOf(lines));
  const claims = lines.flatMap((_, i) => [`AC-${i + 1}`, `P-${i + 1}.1`]);
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(claims), params });
  return { ...run, repo, plan };
}

/** An OK line for each twin the attester's prompt asks about; none when it asks about no twin. */
function twinAnswers(prompt) {
  const [, asked] = prompt.match(/^For each of (.+), write one line before the ATTEST line/m) ?? [];
  return (asked?.split(", ") ?? []).map((pin) => `TWIN ${pin}: OK — the edit gives that value and its test fails on it\n`).join("");
}

/** A wave of one task up to its recorded merge, with the prompt its attester got. */
async function runWave(run, n, executor = executorFor(n)) {
  await D.call("route_wave", { run_id: run.run_id, candidates: [`T-${n}`] });
  const { lane, rec } = await D.iterate(run, `T-${n}`, executor);
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  const attest = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  const prompt = fs.readFileSync(attest.prompt_file, "utf8");
  write(attest.output_file, `${twinAnswers(prompt)}ATTEST T-${n}: FIXED — checked the diff and ran it\n`);
  const recorded = await D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  assert.equal(recorded.task_status, "done", JSON.stringify(recorded));
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
  return { lane, prompt };
}

/** The wave's gate up to its verdict: each lane's skeleton and the prompt `assign_task` made from `prompt_values`. */
async function runGate(run) {
  const gate = await D.call("open_wave_gate", { run_id: run.run_id });
  const lanes = {};
  for (const { lane, role, prompt_skeleton: skeleton } of gate.gate_lanes) {
    const names = new Set([...skeleton.matchAll(/\{\{([A-Z_]+)\}\}/g)].map(([, name]) => name));
    const prompt_values = Object.fromEntries([...names].map((name) => [name, name === "CHEAT_LIST" ? gate.cheat_list : "fixture"]));
    const task = await D.call("assign_task", { run_id: gate.gate_run_id, lane, prompt_values });
    lanes[role] = { skeleton, prompt: fs.readFileSync(task.prompt_file, "utf8") };
    const review = JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] });
    write(task.output_file, `SPEC_FLOW_REVIEW ${review}\n${role === "attack" ? "" : "VERDICT: SHIP\n"}`);
    await D.call("record_result", { run_id: gate.gate_run_id, lane, exit_code: 0 });
  }
  const { gate: verdict } = await D.call("record_wave_gate", { run_id: run.run_id });
  return { gate, lanes, verdict };
}

function assertGateHasList({ gate, lanes }, roles) {
  assert.deepEqual(Object.keys(lanes), roles);
  const commands = commandsOf(gate.cheat_list);
  for (const { skeleton, prompt } of Object.values(lanes)) {
    assert.deepEqual(commandsOf(skeleton.replace(PLACEHOLDER, () => gate.cheat_list)), commands);
    assert.deepEqual(commandsOf(prompt), commands);
    assert.ok(prompt.includes(`\n${CLOSING}\n`));
  }
  return commands;
}

const ALL_LANES = [{ lane: "codex", role: "verify" }, { lane: "claude-blind", role: "discover" }, { lane: "muse", role: "attack" }];

test("P-9.1 the attester and every gate reviewer get all nine entries, in the first wave, the second and a fix-only one", async () => {
  const run = await startBuild("three-waves", [WRONG, NO_TWIN, NO_TWIN], { gate_lanes: ALL_LANES, light_gate_max_lines: 0, monotonic_gate: true });
  const base = read(run.state_file).base_sha;
  assert.equal(read(run.state_file).cheat_list, true);

  const first = await runWave(run, 1);
  const attester = commandsOf(first.prompt);
  assert.ok(first.prompt.indexOf("## Test integrity") < first.prompt.indexOf(HEADING));
  const { head_sha: laneHead } = read(path.join(first.lane.out_dir, "result.json"));
  assert.ok(attester.marker.includes(`git diff ${base}..${laneHead} `));
  const counts = printed(attester.noTest);
  assert.ok(counts.some((line) => /check-1\.log: .*tests 1$/.test(line)), counts.join("\n"));
  const failing = printed(attester.twin);
  assert.ok(failing.some((line) => /P-1\.1\/patched\.log: .*gives 1/.test(line)), failing.join("\n"));
  assert.ok(!failing.some((line) => line.includes("control.log: ")));
  assert.ok(attester.twin.includes("control.log"));

  const gateOne = await runGate(run);
  const one = assertGateHasList(gateOne, ["verify", "discover", "attack"]);
  assert.equal(read(path.join(path.dirname(run.state_file), run.run_id.slice(2, 10), "gate", "review-run", "tracker.json")).cheat_list, true);
  assert.ok(one.spec.includes(`git diff ${base}..${gateOne.gate.snapshot} `));
  assert.ok(printed(one.noTest).some((line) => /tests 1$/.test(line)));
  assert.equal(one.twin, attester.twin);

  const second = await runWave(run, 2);
  assert.equal(commandsOf(second.prompt).twin, "echo 'no twin logs'");
  const gateTwo = await runGate(run);
  const two = assertGateHasList(gateTwo, ["verify", "discover", "attack"]);
  assert.ok(two.spec.includes(`git diff ${base}..${gateTwo.gate.snapshot} `));
  assert.equal(two.twin, attester.twin);
  assert.deepEqual(printed(two.production).map((line) => line.split(": ")[0]), ["src/v1.mjs", "src/v2.mjs"]);

  const state = read(run.state_file);
  state.tasks.find((task) => task.id === "T-3").source = "gate-finding";
  write(run.state_file, state);
  await runWave(run, 3);
  const gateThree = await runGate(run);
  assert.equal(gateThree.gate.gate_scope.fix_only, true, JSON.stringify(gateThree.gate.gate_scope));
  assert.match(gateThree.lanes.verify.prompt, /fix-only verification/);
  assertGateHasList(gateThree, ["verify"]);
});

test("P-9.1 a build whose plan has no wrong answers gets all nine entries, the last with no twin logs", async () => {
  const run = await startBuild("no-wrong-answers", [""]);
  assert.ok(!("twins" in read(run.state_file)));
  const { prompt } = await runWave(run, 1);
  assert.equal(sh(commandsOf(prompt).twin), "no twin logs\n");
  const commands = assertGateHasList(await runGate(run), ["verify"]);
  assert.equal(sh(commands.twin), "no twin logs\n");
});

test("P-9.3 a pin that a lane changed in a plan tracked outside .claude/specs shows in the attester's and the gate's spec command", async () => {
  const tracked = "docs/approved.plan.md";
  const run = await startBuild("tracked-plan", [""], {}, tracked);
  const { prompt } = await runWave(run, 1, executorFor(1, `fs.writeFileSync("${tracked}", fs.readFileSync("${tracked}", "utf8").replace("the value is 1", "the value is 2"));`));
  const change = [`${tracked}: -- P-1.1 the value is 1`, `${tracked}: +- P-1.1 the value is 2`];
  assert.deepEqual(printed(commandsOf(prompt).spec), change);
  assert.deepEqual(printed(assertGateHasList(await runGate(run), ["verify"]).spec), change);
  assert.match(fs.readFileSync(run.plan, "utf8"), /the value is 1/);
});

test("P-9.1 a workspace build's gate looks at each repo from its own base commit to its own merged head", async () => {
  const aliases = ["api", "web"];
  dock.setControl(useContainers(Object.fromEntries(aliases.map((alias) => [`web-${alias}`, { build: { context: "." } }]))));
  const { ws, repos } = makeWorkspace(T.root, "both-repos", aliases, { stateDir: T.stateDir });
  const plan = path.join(ws, "both.plan.md");
  write(plan, planOf([WRONG, NO_TWIN], (n) => aliases[n - 1]));
  const checks = Object.fromEntries(CLAIMS.slice(0, 4).map((claim, i) => [claim, { service: `web-${aliases[i >> 1]}`, argv: ["echo", `${claim}: ok`], expected: `${claim}: ok`, observation: `${claim} holds` }]));
  const run = await createNewRulesBuild(tools, T.root, { workspace: ws, plan, runtime: { checks } });
  const { prompt } = await runWave(run, 1);
  assert.equal(commandsOf(prompt).marker.split("git diff ").length, 2);
  const { gate, lanes } = await runGate(run);
  const commands = commandsOf(gate.cheat_list);
  assert.deepEqual(commandsOf(lanes.verify.prompt), commands);
  const heads = read(run.state_file).waves[0].merge.heads;
  for (const name of DIFF_ENTRIES)
    for (const alias of aliases) {
      const base = read(run.state_file).repos[alias].base_sha;
      assert.ok(commands[name].includes(`git diff ${base}..${heads[alias]} `), `${name} ${alias}`);
    }
  assert.deepEqual(printed(commands.production), [`${path.basename(repos.api)}/src/v1.mjs: +export const v = () => 1;`]);
  dock.setControl(useContainers());
});

test("P-9.1 create_run takes the flag only for the gate of a build that has the list", async () => {
  const run = await startBuild("flag-owner", [""]);
  const make = async (name, params) => D.call("create_run", { name, lanes: ["codex", "claude"], base_dir: path.join(T.root, "reviews", name), ...params });
  const gateOf = { skeleton_stage: "gate", gate_for: run.run_id };
  assert.match(await refused(make("text", { ...gateOf, cheat_list: "yes" })), /cheat_list must be a boolean/);
  assert.match(await refused(make("plan", { cheat_list: true })), /cheat_list is internal/);
  assert.match(await refused(make("gate", { skeleton_stage: "gate", cheat_list: true })), /cheat_list is internal/);
  const state = read(run.state_file);
  delete state.cheat_list;
  write(run.state_file, state);
  assert.match(await refused(make("old", { ...gateOf, cheat_list: true })), /cheat_list is internal/);
  assert.ok(!fs.existsSync(path.join(T.root, "reviews")));
});
