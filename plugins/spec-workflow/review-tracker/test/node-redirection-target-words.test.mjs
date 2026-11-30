// Only a word the shell passes to `node` as an operand can name a file of a `node --test` command (PD-6). A redirection and its
// whole target word are no operand, however the target is spelled: a command substitution, backticks, `${..}`, `$((..))`, a
// process substitution, a quoted string, an escaped space, any of them nested, or one with a `|`, `;`, `&&`, a comment, a
// here-document or a `case` inside. The words that the target holds are not operands either, so a real test titled like one of
// them keeps its count. The same words-first reading applies to the operands themselves and to the values of the flags that
// take one: a quoted or substituted value is one word.
//
// The log of every case is what the installed node prints for one real test (spec and TAP reporters); the cases are a table.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkResult } from "../bin/check-delta.mjs";
import { REPORTERS, childEnv, esmTest, nodeReportLog } from "./helpers/node-report.mjs";

// two words a target holds; a real test is titled like each of them in turn (neither ends in a test-file extension)
const A = "tail", B = "result";

// KI-38 (.claude/specs/s01-property-reliability.known-issues.md): sh-syntax parses synchronously in WASM and that parse can livelock under
// heavy load on a pathologically deep command (2 of 40 stressed processes hung on the 2000-deep case; a depth of 400 or less never did).
// A livelock in the test process cannot be interrupted, so the pathologically deep cases run in a child `node` process (this file, started
// with RT_KI38_JOB) under a spawnSync timeout. The child makes the very assertions below; a timed-out child is reported as a TAP
// diagnostic naming KI-38 and retried once in a fresh process, and two consecutive hangs fail the test. A retry is never silent: the
// ordinary-suite driver counts the `KI-38 hang` diagnostics of its run logs.
const KI38_TIMEOUT_MS = 90_000;
const DEEP_CASES = {
  "open-40000": () => `node --test a.test.mjs 0<${"$(".repeat(40000)}`,
  "nested-40000": () => `node --test a.test.mjs 0<${"$(printf ".repeat(40000)}x${")".repeat(40000)}`,
  "rejected-2000": () => `node --test a.test.mjs 0<${'"$(echo '.repeat(2000)}${A}${')"'.repeat(2000)}`,
};

// a command nested too deeply to read is classified without throwing
function assertNestedDeepClassified(cmd, { log, exit }) {
  const result = checkResult({ cmd, check_kind: "behavioral_test" }, { exit, log });
  assert.equal(typeof result.executed_count, "number");
}

// a command line the shell parser rejects is refused, not credited
function assertRefused(cmd, { title, reporter, log, exit }) {
  const result = checkResult({ cmd, check_kind: "behavioral_test" }, { exit, log });
  const at = `${reporter}, test "${title}", ${JSON.stringify(cmd.slice(0, 80))}`;
  assert.equal(result.executed_count, 0, at);
  assert.equal(result.execution_status, "did_not_run", at);
  assert.equal(result.acceptance_valid, false, at);
  assert.equal(result.acceptance_reason, cmd.length > 16_384 ? "command exceeds the shell parser input limit" : "exits without running a test: zero executed tests", at);
}

// the child: run one deep case against the logs the parent made, exit 0 when every assertion held
if (process.env.RT_KI38_JOB) {
  const job = JSON.parse(process.env.RT_KI38_JOB);
  const cmd = DEEP_CASES[job.name]();
  try {
    for (const logged of job.logs) (job.name === "rejected-2000" ? assertRefused : assertNestedDeepClassified)(cmd, logged);
  } catch (e) {
    process.stderr.write(`KI-38 job ${job.name} failed: ${e?.stack ?? e}\n`);
    process.exit(1);
  }
  process.exit(0);
}

// run a deep case in a fresh process; a timeout is a KI-38 diagnostic and one retry, a second timeout fails the test
function inFreshProcess(t, name, logs, { script = fileURLToPath(import.meta.url), timeoutMs = KI38_TIMEOUT_MS } = {}) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const t0 = Date.now();
    const child = spawnSync(process.execPath, [script], {
      env: childEnv({ RT_KI38_JOB: JSON.stringify({ name, logs }) }), encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024,
    });
    const ms = Date.now() - t0;
    if (child.error?.code === "ETIMEDOUT") {
      if (attempt === 1) { t.diagnostic(`KI-38 hang: ${name} after ${ms} ms; retrying in a fresh process`); continue; }
      t.diagnostic(`KI-38 hang: ${name} after ${ms} ms; a second consecutive hang, failing`);
      assert.fail(`KI-38 hang: ${name} hung in two consecutive fresh processes (${ms} ms on the retry); sh-syntax's synchronous parse livelocked`);
    }
    assert.equal(child.error, undefined, `${name}: the child could not run: ${child.error}`);
    assert.equal(child.status, 0, `${name}: the deep case failed in its child process:\n${child.stderr}`);
    return;
  }
}

// the forms of one target word, each holding the words A and B as separate words (or, for the quoted forms, one string with a
// space): [name, target text]
const TARGETS = [
  ["command substitution", `$(printf ${A} ${B} )`],
  ["command substitution with a pipe", `$(printf ${A} | cat ${B})`],
  ["command substitution with a semicolon", `$(printf ${A}; printf ${B})`],
  ["command substitution with &&", `$(true && printf ${A} ${B})`],
  ["command substitution with a background &", `$(printf ${A} & printf ${B})`],
  ["backticks", `\`printf ${A} ${B}\``],
  ["nested backticks", `\`printf \\\`printf ${A}\\\` ${B}\``],
  ["double-quoted with a space", `"${A} ${B}"`],
  ["double-quoted substitution", `"$(printf '${A} ${B}')"`],
  ["single-quoted with a space", `'${A} ${B}'`],
  ["ANSI-C quoted with a space", `$'${A} ${B}'`],
  ["escaped space", `${A}\\ ${B}`],
  ["nested substitution", `$(printf $(printf ${A} ${B}) ${B})`],
  ["substitution holding a quoted substitution", `$(printf "$(printf ${A}) ${B}")`],
  ["substitution with a quoted close paren", `$(printf "%s" ")" ${A} ${B})`],
  ["substitution with a single-quoted close paren", `$(printf '%s' ')' ${A} ${B})`],
  ["substitution with an escaped close paren", `$(printf %s \\) ${A} ${B})`],
  ["substitution with a subshell", `$( (printf ${A} ${B}) )`],
  ["parameter expansion", `\${X:-${A} ${B}}`],
  ["parameter expansion with a quoted brace", `\${X:-"} ${A} ${B}"}`],
  ["arithmetic expansion", `$((${A} + ${B}))`],
  ["process substitution", `<(printf ${A} ${B})`],
  ["output process substitution", `>(cat ${A} ${B})`],
  ["substitution with a comment holding a close paren", `$(printf ${A} # ) ${B}\n)`],
  ["substitution with a comment holding a quote", `$(printf ${A} # it's\nprintf ${B})`],
  ["substitution with a here-document", `$(cat <<EOT\nit's (${A} ${B}\nEOT\n)`],
  ["substitution with a case pattern", `$(case x in x) printf ${A} ${B};; esac)`],
  ["substitution with a parenthesised case pattern", `$(case x in (x) printf ${A};; (y) printf ${B};; esac)`],
  ["substitution with a nested case", `$(case x in x) case y in y) printf ${A} ${B};; esac;; esac)`],
  ["substitution with a multi-line case", `$(case x in\n  x)\n    printf ${A}\n    ;;\n  *) printf ${B} ;;\nesac)`],
];

// every redirection operator of the shell with the descriptors that may precede it: [operator, descriptors]
const OPERATORS = [
  ["<", ["", "0", "3"]], ["<>", [""]], ["<&", [""]], ["<<<", [""]],
  [">", ["", "2"]], [">>", [""]], [">|", [""]], [">&", [""]], ["&>", [""]], ["&>>", [""]],
];

// a redirection in every place the shell accepts one: after the file, between the flag and the file, before the program
const around = (redirection) => [
  `node --test a.test.mjs ${redirection}`,
  `node --test ${redirection} a.test.mjs`,
  `${redirection} node --test a.test.mjs`,
  `node --test a.test.mjs ${redirection} && echo done`,
  `node --test a.test.mjs ${redirection} | cat`,
];

function realTestLogs(t) {
  return [A, B].flatMap((title) => REPORTERS.map((reporter) => ({ title, reporter, ...nodeReportLog(t, { fixtures: { "a.test.mjs": esmTest(title) }, args: [], reporter }) })));
}

function assertCounted(cmd, { title, reporter, log, exit }) {
  const result = checkResult({ cmd, check_kind: "behavioral_test" }, { exit, log });
  const at = `${reporter}, test "${title}", ${JSON.stringify(cmd)}`;
  assert.equal(result.executed_count, 1, at);
  assert.equal(result.execution_status, "ran", at);
  assert.equal(result.acceptance_valid, true, at);
}

for (const [name, operators] of [["input", OPERATORS.filter(([op]) => op.startsWith("<"))], ["output", OPERATORS.filter(([op]) => !op.startsWith("<"))]]) {
  test(`a real test titled like a word inside the target of an ${name} redirection keeps its count, for every form of the target`, (t) => {
    const logs = realTestLogs(t);
    let cases = 0;
    for (const [form, target] of TARGETS) {
      for (const [op, descriptors] of operators) {
        for (const fd of descriptors) {
          // a process substitution joined to the operator spells another operator (`<` + `<(..)` is the here-document `<<`), which
          // sh and bash reject: the shell only reads it as a target with a space between
          for (const redirection of [...(/^[<>]\(/.test(target) ? [] : [`${fd}${op}${target}`]), `${fd}${op} ${target}`]) {
            for (const cmd of around(redirection)) {
              for (const logged of logs) {
                try { assertCounted(cmd, logged); } catch (e) { e.message = `[${form}] ${e.message}`; throw e; }
                cases++;
              }
            }
          }
        }
      }
    }
    assert.ok(cases > 1000, `${cases} cases`);
  });
}

test("a real test titled like a word inside a here-document or here-string target keeps its count", (t) => {
  const logs = realTestLogs(t);
  for (const cmd of [
    `node --test a.test.mjs <<EOF\n${A} ${B}\nEOF`,
    `node --test a.test.mjs <<EOF\nnode --test ${A} ${B}\nEOF`,
    `node --test a.test.mjs <<-EOF\n\tnode --test ${A} ${B}\n\tEOF`,
    `node --test a.test.mjs <<'EOF'\n$(printf ${A} ${B})\nEOF`,
    `node --test a.test.mjs <<"EOF"\n${A} ${B}\nEOF`,
    `node --test a.test.mjs <<\\EOF\n${A} ${B}\nEOF`,
    `node --test a.test.mjs <<EOF >out\n${A} ${B}\nEOF`,
    `node --test a.test.mjs <<EOF; echo done\n${A} ${B}\nEOF`,
    `node --test a.test.mjs <<EOF\n${A} ${B}\nEOF\necho ${A} ${B}`,
    `node --test a.test.mjs <<< "${A} ${B}"`,
    `node --test a.test.mjs <<< $(printf ${A} ${B})`,
    `node --test a.test.mjs <<<'${A} ${B}'`,
    `node --test a.test.mjs 0<<<"${A} ${B}"`,
    `node --test a.test.mjs # ${A} ${B}`,
    `node --test a.test.mjs # it's ${A} (\necho done`,
    `node --test a.test.mjs 0< \\\n${A}`,
    `node --test a.test.mjs 0<"" `,
  ]) for (const logged of logs) assertCounted(cmd, logged);
});

// a redirection hides nothing: the file named in the command is still a file entry when the run reports it as one
test("a redirection with a substituted or quoted target does not hide the file entry of the file the command names", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nodeReportLog(t, { fixtures: { "a.test.mjs": esmTest("real") }, args: ["--test-name-pattern=nomatch", "a.test.mjs"], reporter });
    for (const [form, target] of TARGETS) {
      for (const cmd of [`node --test --test-name-pattern=nomatch a.test.mjs 0<${target}`, `node --test --test-name-pattern=nomatch a.test.mjs > ${target}`, `2>${target} node --test --test-name-pattern=nomatch a.test.mjs`]) {
        const result = checkResult({ cmd, check_kind: "behavioral_test" }, { exit, log });
        const at = `${reporter}, [${form}] ${JSON.stringify(cmd)}`;
        assert.equal(result.executed_count, 0, at);
        assert.equal(result.acceptance_valid, false, at);
      }
    }
  }
});

// the operands themselves: a quoted, escaped or substituted operand is one word, so the file name keeps its space
test("an operand with a space in its name is one name: a real test titled like a part of it keeps its count", (t) => {
  const FILE = "a b.test.mjs";
  for (const reporter of REPORTERS) {
    for (const title of ["b.test.mjs", "a"]) {
      const { log, exit } = nodeReportLog(t, { fixtures: { "other.test.mjs": esmTest(title) }, args: [], reporter });
      for (const cmd of [`node --test "${FILE}"`, `node --test '${FILE}'`, `node --test a\\ b.test.mjs`, `node --test "dir/${FILE}"`, `node --test $'${FILE}'`, `node --test "$(pwd)/${FILE}"`, `node --test --test-name-pattern=real "${FILE}"`]) {
        assertCounted(cmd, { title, reporter, log, exit });
      }
    }
  }
});

test("an operand with a space in its name is still a file entry when the run reports the file as one", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nodeReportLog(t, { fixtures: { "a b.test.mjs": esmTest("real") }, args: ["--test-name-pattern=nomatch", "a b.test.mjs"], reporter });
    for (const operand of [`"a b.test.mjs"`, `'a b.test.mjs'`, `a\\ b.test.mjs`, `"dir/a b.test.mjs"`, `$'a b.test.mjs'`, `"$(pwd)/a b.test.mjs"`]) {
      for (const cmd of [`node --test --test-name-pattern=nomatch ${operand}`, `node --test --test-name-pattern=nomatch ${operand} 0<$(printf x y)`, `node --test --test-name-pattern=nomatch ${operand} > "out file"`]) {
        const result = checkResult({ cmd, check_kind: "behavioral_test" }, { exit, log });
        const at = `${reporter}, ${JSON.stringify(cmd)}`;
        assert.equal(result.executed_count, 0, at);
        assert.equal(result.acceptance_valid, false, at);
      }
    }
  }
});

// the value of a flag that takes one is one word, however it is spelled: nothing of it is left behind as an operand
const VALUE_FLAGS = ["--test-name-pattern", "--test-skip-pattern", "--test-reporter", "--test-reporter-destination", "--test-concurrency", "--test-timeout", "--test-shard", "--test-isolation", "--import", "--require", "-r", "--env-file", "--experimental-test-coverage-include", "--test-coverage-include", "--test-coverage-exclude"];
const VALUES = [`"${A} ${B}"`, `'${A} ${B}'`, `${A}\\ ${B}`, `"$(printf '${A} ${B}')"`, `$'${A} ${B}'`, `"\${X:-${A} ${B}}"`, `$(printf ${A} ${B})`, `\`printf ${A} ${B}\``, `$(printf ${A} | cat ${B})`, `"$(printf "%s" ")" ${A} ${B})"`];

test("a real test titled like a word inside the value of a flag keeps its count, for every flag that takes a value and every spelling of the value", (t) => {
  const logs = realTestLogs(t);
  let cases = 0;
  for (const flag of VALUE_FLAGS) {
    for (const value of VALUES) {
      for (const cmd of [`node --test ${flag} ${value} a.test.mjs`, `node --test a.test.mjs ${flag} ${value}`, `node ${flag} ${value} --test a.test.mjs`]) {
        for (const logged of logs) { assertCounted(cmd, logged); cases++; }
      }
    }
  }
  // attached with `=`: the whole word, quotes included, is one flag
  for (const flag of VALUE_FLAGS.filter((f) => f.startsWith("--"))) {
    for (const value of [`"${A} ${B}"`, `'${A} ${B}'`, `"$(printf '${A} ${B}')"`, `$'${A} ${B}'`, `${A}\\ ${B}`]) {
      for (const logged of logs) { assertCounted(`node --test ${flag}=${value} a.test.mjs`, logged); cases++; }
    }
  }
  assert.ok(cases > 1000, `${cases} cases`);
});

// The program of a simple command is its first word that is no assignment and no redirection. It decides whether an untagged row
// is a test run or an inspection (`grep -q pytest file` runs no test), so an assignment with a space or a substitution in its
// value, or a redirection in front of the program, must not hide it.
test("an untagged command is judged by its program when an assignment or a redirection stands in front of it", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "program-word-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const judged = (cmd, output) => {
    const log = path.join(dir, "check.log");
    fs.writeFileSync(log, output);
    return checkResult({ cmd }, { exit: 0, log });
  };
  for (const cmd of [`grep -q pytest setup.cfg`, `FOO="a b" grep -q pytest setup.cfg`, `FOO='a b' BAR=1 grep -q pytest setup.cfg`, `FOO=$(printf 'a b') grep -q pytest setup.cfg`, `FOO=a\\ b grep -q pytest setup.cfg`, `2>/dev/null grep -q pytest setup.cfg`, `>out grep -q pytest setup.cfg`, `2>"err file" FOO=1 grep -q pytest setup.cfg`, `FOO=1 2>err grep -q pytest setup.cfg`]) {
    const result = judged(cmd, "");
    assert.equal(result.check_kind, "static_assertion", cmd);
    assert.equal(result.acceptance_valid, true, cmd);
  }
  for (const cmd of [`pytest -q`, `FOO="a b" pytest -q`, `FOO=$(printf 'a b') pytest -q`, `2>/dev/null pytest -q`, `>"out file" pytest -q`]) {
    const result = judged(cmd, "1 passed in 0.01s\n");
    assert.equal(result.check_kind, "behavioral_test", cmd);
    assert.equal(result.executed_count, 1, cmd);
    assert.equal(result.acceptance_valid, true, cmd);
  }
});

// the lexer reads a command line that is not a well-formed one without throwing
test("a command with an unterminated quote, substitution or here-document is classified without throwing", (t) => {
  const { log, exit } = nodeReportLog(t, { fixtures: { "a.test.mjs": esmTest("real") }, args: ["a.test.mjs"], reporter: "spec" });
  for (const cmd of [`node --test a.test.mjs 0<"${A} ${B}`, `node --test a.test.mjs 0<'${A} ${B}`, `node --test a.test.mjs 0<$(printf ${A} ${B}`, `node --test a.test.mjs 0<\`printf ${A}`, `node --test a.test.mjs 0<\${X:-${A}`, `node --test a.test.mjs 0<<(printf ${A}`, `node --test a.test.mjs <<EOF\n${A}`, `node --test a.test.mjs 0<$'${A}`, `node --test a.test.mjs 0<\\`, `node --test a.test.mjs 0<$(case x in x) printf ${A}`, `node --test a.test.mjs >`, `node --test a.test.mjs 0<&`, `)`, `(`, ``]) {
    const result = checkResult({ cmd, check_kind: "behavioral_test" }, { exit, log });
    assert.equal(typeof result.executed_count, "number", cmd);
  }
});

test("a command nested too deeply to read is classified without throwing", (t) => {
  const { log, exit } = nodeReportLog(t, { fixtures: { "a.test.mjs": esmTest("real") }, args: ["a.test.mjs"], reporter: "spec" });
  for (const name of ["open-40000", "nested-40000"]) inFreshProcess(t, name, [{ log, exit }]); // KI-38: in a child process, same assertion
});

// The command is read by a real shell parser. A command line it rejects (a syntax error in sh and bash, a construct only another
// shell accepts, a nesting too deep to read) has unknown operands, so no entry can be told from a file entry: the run is refused.
// It is never credited, and classifying it never throws.
test("a command line the shell parser rejects is refused, not credited", (t) => {
  const logs = realTestLogs(t);
  for (const cmd of [
    `node --test a.test.mjs <$( (printf ${A}) ${B} )`, // a word after a subshell: no shell runs this
    `node --test a.test.mjs 0<<(printf ${A} ${B})`, // zsh reads a process substitution here; sh and bash reject it
    `node --test a.test.mjs 'unterminated`,
  ]) for (const logged of logs) assertRefused(cmd, logged);
  // the 2000-deep nesting is the KI-38 case: in a child process, same assertions
  inFreshProcess(t, "rejected-2000", logs.map(({ title, reporter, log, exit }) => ({ title, reporter, log, exit })));
});

// A wrapper the classifier does not know must not hide a `node --test` run: a file that registered no test would be credited.
test("a node --test run behind any wrapper is still a run: a file that registered no test is refused", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nodeReportLog(t, { fixtures: { unit: "// registers no test\n" }, args: ["unit"], reporter });
    for (const cmd of ["node --test unit", "c8 node --test unit", "env A=1 node --test unit", "some-wrapper --flag node --test unit", "npx c8 /usr/bin/node --test unit"]) {
      const result = checkResult({ cmd, check_kind: "behavioral_test" }, { exit, log });
      assert.equal(result.executed_count, 0, `${reporter}, ${cmd}`);
      assert.equal(result.acceptance_valid, false, `${reporter}, ${cmd}`);
    }
  }
});

test("a real test behind an unknown wrapper keeps its count", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nodeReportLog(t, { fixtures: { "a.test.mjs": esmTest("x.js") }, args: ["a.test.mjs"], reporter });
    for (const cmd of ["cross-env A=1 node --test a.test.mjs", "c8 node --test a.test.mjs"]) {
      const result = checkResult({ cmd, check_kind: "behavioral_test" }, { exit, log });
      assert.equal(result.executed_count, 1, `${reporter}, ${cmd}`);
      assert.equal(result.acceptance_valid, true, `${reporter}, ${cmd}`);
    }
  }
});

// An operand that is an expansion names something only the running shell knows: the row is refused, never credited. A quoted
// operand whose expansion ends before its last "/" spells its basename, which is all a name is, and is read as usual.
test("an operand that is an expansion is refused; a quoted one that spells its basename is a name", (t) => {
  for (const reporter of REPORTERS) {
    const empty = nodeReportLog(t, { fixtures: { unit: "// registers no test\n" }, args: ["unit"], reporter });
    for (const cmd of ["node --test $F", 'node --test "$F"', "node --test $(ls)", 'node --test "$DIR"/$NAME', "node --test ${F:-unit}", 'node --test "$ROOT/unit"', "node --test $ROOT/unit"]) {
      const result = checkResult({ cmd, check_kind: "behavioral_test" }, empty);
      assert.equal(result.executed_count, 0, `${reporter}, ${cmd}`);
      assert.equal(result.acceptance_valid, false, `${reporter}, ${cmd}`);
    }
    const real = nodeReportLog(t, { fixtures: { "a.test.mjs": esmTest("adds") }, args: ["a.test.mjs"], reporter });
    for (const cmd of ['node --test "$ROOT/test/a.test.mjs"', 'node --test "$(pwd)/a.test.mjs"', 'node --test "${ROOT}"/a.test.mjs']) {
      const result = checkResult({ cmd, check_kind: "behavioral_test" }, real);
      assert.equal(result.executed_count, 1, `${reporter}, ${cmd}`);
      assert.equal(result.acceptance_valid, true, `${reporter}, ${cmd}`);
    }
  }
});

// KI-38: a child that hangs is retried once in a fresh process with a diagnostic naming KI-38, and two hangs in a row fail the test
test("a deep case that hangs in its child process is reported as KI-38 and retried once; two consecutive hangs fail", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ki38-retry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, "first-run");
  const hangsOnce = path.join(dir, "hangs-once.mjs");
  fs.writeFileSync(hangsOnce, `import fs from "node:fs"; if (!fs.existsSync(${JSON.stringify(marker)})) { fs.writeFileSync(${JSON.stringify(marker)}, "x"); setInterval(() => {}, 1000); } else process.exit(0);\n`);
  const alwaysHangs = path.join(dir, "always-hangs.mjs");
  fs.writeFileSync(alwaysHangs, "setInterval(() => {}, 1000);\n");
  const failing = path.join(dir, "fails.mjs");
  fs.writeFileSync(failing, "process.stderr.write('assertion failed'); process.exit(1);\n");
  const diagnostics = [];
  const fake = { diagnostic: (line) => diagnostics.push(line) };
  inFreshProcess(fake, "hangs-once", [], { script: hangsOnce, timeoutMs: 700 });
  assert.equal(diagnostics.length, 1, "the retried hang is not silent");
  assert.match(diagnostics[0], /^KI-38 hang: hangs-once after \d+ ms; retrying in a fresh process$/);
  diagnostics.length = 0;
  assert.throws(() => inFreshProcess(fake, "always-hangs", [], { script: alwaysHangs, timeoutMs: 400 }), /KI-38 hang: always-hangs hung in two consecutive fresh processes/);
  assert.equal(diagnostics.length, 2);
  assert.ok(diagnostics.every((d) => d.startsWith("KI-38 hang: always-hangs after ")));
  diagnostics.length = 0;
  assert.throws(() => inFreshProcess(fake, "fails", [], { script: failing, timeoutMs: 5000 }), /the deep case failed in its child process[\s\S]*assertion failed/);
  assert.deepEqual(diagnostics, [], "a failing assertion is not a hang and is not retried");
});
