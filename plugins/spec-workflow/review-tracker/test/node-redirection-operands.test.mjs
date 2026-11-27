// Only a word the shell passes to node as an operand is a file name of a `node --test` command (PD-6). No redirection, in
// any spelling, and no redirection target is a file name, so a real test whose title equals the target keeps its count.
// The log of every case is what the installed node prints for one real test, under the spec reporter and the TAP reporter.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";
import { REPORTERS, esmTest, nodeReportLog } from "./helpers/node-report.mjs";

// titles without a test-file extension: a bare `node --test` already treats a title that ends in one as a file entry
const TARGETS = ["result", "err.log", "out.txt"];

// every redirection operator of the shell, with the descriptors that may precede it: [operator, descriptors]
const INPUT = [["<", ["", "0", "3"]], ["<>", ["", "0", "3"]], ["<&", ["", "0", "3"]], ["<<<", ["", "0", "3"]]];
const OUTPUT = [[">", ["", "1", "2"]], [">>", ["", "1", "2"]], [">|", ["", "1", "2"]], [">&", ["", "1", "2"]], ["&>", [""]], ["&>>", [""]]];

// the spellings of one redirection to `target`: the target attached to the operator, as the next word, and quoted
function spellings(table, target) {
  return table.flatMap(([op, fds]) => fds.flatMap((fd) => [
    { text: `${fd}${op}${target}`, attached: true, fd },
    { text: `${fd}${op} ${target}`, attached: false, fd },
    { text: `${fd}${op}'${target}'`, attached: true, fd },
    { text: `${fd}${op} "${target}"`, attached: false, fd },
  ]));
}

// where the redirection stands in the command: alone after `node --test`, after a file operand, before the program, and
// glued to the word before it (only without a descriptor: `a.test.mjs2>x` would make the digit part of the file name)
function commands(spelled) {
  return [
    `node --test ${spelled.text}`,
    `node --test a.test.mjs ${spelled.text}`,
    `node --test --test-name-pattern=real a.test.mjs ${spelled.text}`,
    `${spelled.text} node --test a.test.mjs`,
    ...(spelled.fd === "" && spelled.attached ? [`node --test a.test.mjs${spelled.text}`, `node --test${spelled.text}`] : []),
  ];
}

function realTestLogs(t, title) {
  return REPORTERS.map((reporter) => ({ reporter, ...nodeReportLog(t, { fixtures: { "a.test.mjs": esmTest(title) }, args: [], reporter }) }));
}

function assertCounted(cmd, { reporter, log, exit }, title) {
  const result = checkResult({ cmd, check_kind: "behavioral_test" }, { exit, log });
  const at = `${reporter} ${JSON.stringify(cmd)} (test "${title}")`;
  assert.equal(result.executed_count, 1, at);
  assert.equal(result.execution_status, "ran", at);
  assert.equal(result.acceptance_valid, true, at);
}

for (const [name, table] of [["input", INPUT], ["output", OUTPUT]]) {
  test(`a real test titled like the target of an ${name} redirection keeps its count, in every spelling`, (t) => {
    let cases = 0;
    for (const title of TARGETS) {
      for (const logged of realTestLogs(t, title)) {
        for (const spelled of spellings(table, title)) {
          for (const cmd of commands(spelled)) { assertCounted(cmd, logged, title); cases++; }
        }
      }
    }
    assert.ok(cases > 100, `${cases} cases`);
  });
}

test("words that are no operand at all (a comment, a background `&`, the commands after it) are no file name either", (t) => {
  for (const title of TARGETS) {
    for (const logged of realTestLogs(t, title)) {
      for (const cmd of [
        `node --test a.test.mjs # ${title}`,
        `node --test a.test.mjs & echo ${title}`,
        `node --test a.test.mjs 2>&1 | cat > ${title}`,
        `node --test a.test.mjs 2>&1 >${title}`,
        `node --test {fd}>${title} a.test.mjs`,
      ]) assertCounted(cmd, logged, title);
    }
  }
});

test("a redirection hides no file entry: a name pattern that matches no test still leaves the file as one entry", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nodeReportLog(t, { fixtures: { "a.test.mjs": esmTest("real") }, args: ["--test-name-pattern=nomatch", "a.test.mjs"], reporter });
    for (const cmd of [
      "node --test --test-name-pattern=nomatch a.test.mjs > result",
      "node --test --test-name-pattern=nomatch a.test.mjs 2> err.log",
      "node --test --test-name-pattern=nomatch a.test.mjs 0< result",
      "node --test --test-name-pattern=nomatch a.test.mjs</dev/null",
      "node --test --test-name-pattern=nomatch a.test.mjs>out.txt",
      "node --test --test-name-pattern=nomatch a.test.mjs 2>&1",
      "node --test --test-name-pattern=nomatch a.test.mjs &> out.txt",
      "node --test --test-name-pattern=nomatch a.test.mjs >| out.txt",
      "node --test --test-name-pattern=nomatch a.test.mjs <<< result",
      "2>err.log node --test --test-name-pattern=nomatch a.test.mjs",
    ]) {
      const result = checkResult({ cmd, check_kind: "behavioral_test" }, { exit, log });
      const at = `${reporter} ${JSON.stringify(cmd)}`;
      assert.equal(result.executed_count, 0, at);
      assert.equal(result.execution_status, "did_not_run", at);
      assert.equal(result.acceptance_valid, false, at);
    }
  }
});
