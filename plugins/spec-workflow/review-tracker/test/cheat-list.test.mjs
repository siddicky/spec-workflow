import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, makeWorkspace, read, refused, runtimeFor, write } from "./helpers/realign.mjs";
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
