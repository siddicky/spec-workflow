import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createMutationGuard } from "./helpers/mutation-guard.mjs";
import { setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";
import { mutationsOf } from "../server/mutation-rules.mjs";

const env = setupTestEnv("rt-mutation-judge-");
after(env.cleanup);

const { endingOf, judgeChange, judgeOriginal } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/mutation-judge.mjs"));
const { judge, signOfFailure } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/replay-trace.mjs"));

const guard = createMutationGuard(path.join(env.root, "repo"));
const { modelDir, view } = guard;
const realJava = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, "java")).find((file) => fs.existsSync(file));

const account = (left, refills) => ({ left, refills, Level: left <= 1 ? "low" : "ok" });
const start = { action: "Init", inputs: {}, state: account(4, 0) };
const spend = (amount, left, refills = 0) => ({ action: "Spend", inputs: { amount }, state: account(left, refills) });
const refill = (refills) => ({ action: "Refill", inputs: {}, state: account(4, refills) });
const spentRuns = [[start], [start, spend(3, 1)]];
const refilledRuns = [[start], [start, spend(2, 2), refill(1)]];

/** The change of the rules that turns the line `before` into `after`. */
function ruleChange(file, before, after, dir = modelDir) {
  const changes = mutationsOf(fs.readFileSync(path.join(dir, file), "utf8"), "tla");
  const change = changes.find((one) => one.before.trim() === before && one.after.trim() === after);
  assert.ok(change, `the rules make "${after}" of "${before}"`);
  return { file, ...change };
}

function ownChange(file, original, replacement) {
  const from = fs.readFileSync(path.join(modelDir, file), "utf8").indexOf(original);
  assert.ok(from >= 0, `${file} has "${original}"`);
  return { file, id: "own", start: from, end: from + original.length, original, replacement };
}

const judged = (change, runs, options) => judgeChange({ modelDir, change, runs, view, ...options });

const LEVEL = ruleChange("Budget.tla", 'Level == IF left <= 1 THEN "low" ELSE "ok"', 'Level == IF left < 1 THEN "low" ELSE "ok"');
const NO_CHECK = ruleChange("Budget.tla", "/\\ CheckFunds => amount <= left", "");
const NO_COUNT = ruleChange("Budget.tla", "/\\ refills' = refills + 1", "/\\ refills' = refills + 0");
const ALWAYS_CHECKS = ruleChange("Budget.tla", "/\\ CheckFunds => amount <= left", "\\/ CheckFunds => amount <= left");
const ENDLESS = ruleChange("Budget.tla", "/\\ refills < MaxRefills", "");

let copies = 0;
function modelWith(files) {
  const dir = path.join(env.root, `model-${++copies}`);
  fs.cpSync(modelDir, dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

/** A copy of the model with `change` made in it. */
function changedModel({ file, start: from, end, replacement }) {
  const text = fs.readFileSync(path.join(modelDir, file), "utf8");
  return modelWith({ [file]: text.slice(0, from) + replacement + text.slice(end) });
}

/** Runs `use` with a `java` that does `lines` for each start of the checker whose arguments fit `pattern`, and is the real one else. */
function withChecker(pattern, lines, use) {
  const bin = fs.mkdtempSync(path.join(env.root, "bin-"));
  fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh
case "$*" in
  -version) ;;
  ${pattern})
${lines}
    ;;
esac
exec '${realJava}' "$@"
`, { mode: 0o755 });
  const searchPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${searchPath}`;
  try {
    return use();
  } finally {
    process.env.PATH = searchPath;
  }
}

test("P-8.1 a change is caught by the logs, the rule, the witness or the broken configuration, and says by which", () => {
  assert.deepEqual(judged(LEVEL, spentRuns), { outcome: "caught", by: "logs", detail: "run 2, line 2" });
  assert.deepEqual(judged(NO_CHECK, spentRuns), { outcome: "caught", by: "rule", detail: "NeverOverdrawn is violated" });
  const unreached = judged(NO_COUNT, spentRuns);
  assert.deepEqual([unreached.outcome, unreached.by], ["caught", "witness"]);
  const unbroken = judged(ALWAYS_CHECKS, spentRuns);
  assert.deepEqual([unbroken.outcome, unbroken.by], ["caught", "Broken.cfg"]);
});

test("P-8.1 the change that only the logs notice is undecided without logs", () => {
  const { outcome, by } = judged(LEVEL, []);
  assert.deepEqual([outcome, by], ["undecided", null]);
});

const RULES = fs.readFileSync(path.join(modelDir, "Rules.tla"), "utf8");
const configured = (checkFunds, maxRefills) => `(* INVARIANT Gone (* nested *) Gone *)
SPECIFICATION Spec \\* INVARIANT Gone
CONSTANTS
  Limit = 4
  MaxRefills = ${maxRefills}
  CheckFunds = ${checkFunds}
INVARIANTS
  NeverOverdrawn
  FewRefills
`;
const TWO_RULES = {
  "Rules.tla": RULES.replace("Witness ==", "FewRefills == refills <= 3\n\nWitness =="),
  "Normal.cfg": configured("TRUE", 3),
  "Broken.cfg": configured("FALSE", 3),
  "Broken.NeverOverdrawn.cfg": configured("FALSE", 3),
  "Broken.FewRefills.cfg": configured("TRUE", 4),
};

test("P-8.1 a change after which only the second rule's configuration no longer breaks is caught by its name", () => {
  const dir = modelWith(TWO_RULES);
  assert.equal(judgeOriginal({ modelDir: dir, runs: spentRuns, view }), true);
  const change = ruleChange("Rules.tla", "FewRefills == refills <= 3", "FewRefills == refills <= 4", dir);
  const { outcome, by } = judgeChange({ modelDir: dir, change, runs: spentRuns, view });
  assert.deepEqual([outcome, by], ["caught", "Broken.FewRefills.cfg"]);
});

test("a broken configuration that violates another rule than its own leaves the change open", () => {
  const dir = modelWith({ ...TWO_RULES, "Broken.FewRefills.cfg": configured("FALSE", 3) });
  const answer = judgeChange({ modelDir: dir, change: LEVEL, runs: [], view });
  assert.deepEqual([answer.outcome, answer.by], ["open", "Broken.FewRefills.cfg"]);
  assert.match(answer.detail, /NeverOverdrawn is violated, not FewRefills/);
  assert.equal(judgeOriginal({ modelDir: dir, runs: spentRuns, view }), false);
});

const REPLAY = '*"-config GR_Trace.cfg"*';
/** A replay in which the first run fits the model up to its first line and no further. */
const REJECTS_LINE_2 = String.raw`marker=$(sed -n 's/^GR_Seen == PrintT(<<"\([^"]*\)".*/\1/p' GR_Trace.tla)
printf '<<"%s", 1, 0>>\n<<"%s", 1, 1>>\n' "$marker" "$marker"
echo 'Model checking completed. No error has been found.'
echo '3 states generated, 2 distinct states found, 0 states left on queue.'
exit 0`;

test("P-8.2 a change that the checker cannot read or evaluate is not judged, also when the logs would reject it", () => {
  const rejected = [[start, spend(1, 1)]];
  assert.equal(judged(LEVEL, rejected).by, "logs");
  const notJudged = (change, line) => {
    const answer = judged(change, rejected);
    assert.deepEqual([answer.outcome, answer.by], ["not judged", "rule"], `${change.replacement}: ${answer.detail}`);
    assert.match(answer.detail, line);
  };
  const rejectedByLogs = [
    [ownChange("Budget.tla", "refills = 0", "refills = = 0"), /^Encountered .* at line 13\b/],
    [ownChange("Rules.tla", "~Overdrawn", "~Overspent"), /^line 4, col 20 .*: Unknown operator: `Overspent'/],
    [ownChange("Rules.tla", "~Overdrawn", "~left"), /~/],
    [ruleChange("Budget.tla", "/\\ UNCHANGED refills", ""), /^Successor state is not completely specified by action Spend\b/],
    [ownChange("Budget.tla", "left' = left - amount", 'left\' = left - "a"'), /^Attempted to apply the operator/],
    [ownChange("Budget.tla", "left' = left - amount", "left' = left \\div 0"), /\\div is 0/],
  ];
  withChecker(REPLAY, REJECTS_LINE_2, () => {
    for (const [change, line] of rejectedByLogs) {
      assert.deepEqual(judge(changedModel(change), rejected, view).runs, [{ accepted: false, line: 2 }], change.replacement);
      notJudged(change, line);
    }
  });
  notJudged(ruleChange("Budget.tla", "\\/ Refill", "/\\ Refill"), /^Precedence conflict .* line 28\b/);
  notJudged(ruleChange("Budget.tla", "Spec == Init /\\ [][Next]_vars", "Spec == Init \\/ [][Next]_vars"), /did not specify the initial state predicate/);
});

test("P-8.2 a change that makes the model endless is timed out, unless the logs reject it", () => {
  const limitSec = { rule: 3 };
  assert.deepEqual(judged(ENDLESS, refilledRuns, { limitSec }), { outcome: "timed out", by: "rule", detail: "the checker did not end within 3 s" });
  const threeRefills = [1, 2, 3].flatMap((n) => [spend(1, 3, n - 1), refill(n)]);
  const refusedRefill = { action: "Refill", inputs: {}, state: account(3, 3), refused: true };
  const runs = [...refilledRuns, [start, ...threeRefills, spend(1, 3, 3), refusedRefill]];
  assert.deepEqual(judged(ENDLESS, runs, { limitSec }), { outcome: "caught", by: "logs", detail: "run 3, line 9" });
});

test("a log check that failed is told before the time limit of the rules, unless another check catches the change", () => {
  const lines = `case "$*" in
  *"-config Normal.cfg"*) exec sleep 5 ;;
  ${REPLAY}) echo 'Java ran out of memory.'; exit 1 ;;
esac`;
  withChecker("*tlc2.TLC*", lines, () => {
    const limitSec = { rule: 1 };
    assert.deepEqual(judged(LEVEL, spentRuns, { limitSec }), { outcome: "open", by: "checker", detail: "logs: no verdict: Java ran out of memory." });
    assert.equal(judged(NO_COUNT, spentRuns, { limitSec }).by, "witness");
  });
});

const FAILURES = [
  ["exits 1 with no error of the model", "echo 'Error: Could not create the Java Virtual Machine.'; exit 1", /exit 1\b/],
  ["exits 12 without a rule", "echo 'Finished in 00s at (2026-12-26 10:00:00)'; exit 12", /exit 12\b/],
  ["is killed", "kill -9 $$", /killed \(SIGKILL\)/],
  ["runs out of memory", `echo 'Error: TLC threw an unexpected exception.'
echo 'The exception was a java.lang.OutOfMemoryError'
echo ': Java heap space'
echo '0. Line 17, column 18 to line 17, column 39 in Budget'
echo 'Finished in 00s at (2026-12-26 10:00:00)'
exit 75`, /exit 75\b/],
];

test("P-8.2 a checker that fails leaves the change open, whichever way it fails", () => {
  for (const [what, lines, reason] of FAILURES) {
    const answer = withChecker("*tlc2.TLC*", lines, () => judged(NO_CHECK, spentRuns));
    assert.deepEqual([answer.outcome, answer.by], ["open", "checker"], what);
    assert.match(answer.detail, reason, what);
  }
});

test("a checker that fails only at the witness or at a broken configuration is no catch there", () => {
  for (const config of ["Witness.cfg", "Broken.cfg"]) {
    const answer = withChecker(`*"-config ${config}"*`, FAILURES[1][1], () => judged(LEVEL, []));
    assert.deepEqual([answer.outcome, answer.by], ["open", "checker"], config);
  }
});

test("a rejected log still catches a change whose rules the checker failed to check", () => {
  const answer = withChecker('*"-config Normal.cfg"*', FAILURES[2][1], () => judged(LEVEL, spentRuns));
  assert.deepEqual(answer, { outcome: "caught", by: "logs", detail: "run 2, line 2" });
});

const replayThenSays = (line) => `'${realJava}' "$@"
code=$?
printf '%s\\n' '${line}' >&2
exit $code`;
/** A checker that does `lines` for the replay and gives the other checks what the unchanged model gives. */
const onlyReplay = (lines) => `case "$*" in
  *"-config GR_Trace.cfg"*)
${lines} ;;
  *"-config Normal.cfg"*)
    echo 'Model checking completed. No error has been found.'
    echo '9 states generated, 4 distinct states found, 0 states left on queue.'
    status=0 ;;
  *"-config Witness.cfg"*) echo 'Error: Invariant NotWitness is violated.'; status=12 ;;
  *) echo 'Error: Invariant NeverOverdrawn is violated.'; status=12 ;;
esac
echo 'Finished in 00s at (2026-12-26 10:00:00)'
exit $status`;

test("a replay whose checker reports a failure beside its ending gives no verdict, whatever its lines say", () => {
  const signs = [
    "Error: Disk I/O error accessing the file for states.",
    "Error: TLC threw an unexpected exception.",
    'Exception in thread "TLCWorker" java.lang.OutOfMemoryError: Java heap space',
    "Java ran out of memory.",
  ];
  for (const sign of signs) {
    withChecker("*tlc2.TLC*", onlyReplay(replayThenSays(sign)), () => {
      assert.equal(judge(modelDir, spentRuns, view).reason, `no verdict: ${sign}`);
      assert.deepEqual(judged(LEVEL, spentRuns), { outcome: "open", by: "checker", detail: `logs: no verdict: ${sign}` });
      assert.equal(judgeOriginal({ modelDir, runs: spentRuns, view }), false);
    });
  }
  withChecker(REPLAY, replayThenSays('"Error: java.lang.OutOfMemoryError"'), () => {
    assert.deepEqual(judged(LEVEL, spentRuns), { outcome: "caught", by: "logs", detail: "run 2, line 2" });
    assert.equal(judgeOriginal({ modelDir, runs: spentRuns, view }), true);
  });
});

test("a replay whose checker fails leaves the change open, unless another check catches it", () => {
  const silent = `echo 'Model checking completed. No error has been found.'
echo '9 states generated, 4 distinct states found, 0 states left on queue.'
exit 0`;
  for (const [what, lines] of [...FAILURES, ["prints none of the lines it was asked for", silent]]) {
    const answer = withChecker("*tlc2.TLC*", onlyReplay(lines), () => judged(LEVEL, spentRuns));
    assert.deepEqual([answer.outcome, answer.by], ["open", "checker"], what);
    assert.match(answer.detail, /^logs: no verdict: /, what);
  }
  withChecker(REPLAY, FAILURES[0][1], () => {
    assert.equal(judged(NO_COUNT, spentRuns).by, "witness");
    assert.equal(judged(ALWAYS_CHECKS, spentRuns).by, "Broken.cfg");
  });
});

test("a replay that ends without a verdict and without a failure of the checker decides nothing", () => {
  const slow = judged(LEVEL, spentRuns, { limitSec: { logs: 0.001 } });
  assert.deepEqual([slow.outcome, slow.by], ["undecided", null]);
  assert.match(slow.detail, /^logs: no verdict: the checker did not end within 0\.001 s$/);
  const unreadable = judged(LEVEL, [[spend(3, 1)]]);
  assert.deepEqual([unreadable.outcome, unreadable.by], ["undecided", null]);
  assert.match(unreadable.detail, /^logs: a line cannot be read: /);
});

test("a checker that cannot start leaves the change open and the original without its known results", () => {
  const jar = process.env.TLA2TOOLS_JAR;
  process.env.TLA2TOOLS_JAR = path.join(env.root, "missing.jar");
  try {
    const answer = judged(NO_CHECK, spentRuns);
    assert.deepEqual([answer.outcome, answer.by], ["open", "checker"]);
    assert.match(answer.detail, /could not start: no jar at /);
    assert.equal(judgeOriginal({ modelDir, runs: spentRuns, view }), false);
  } finally {
    process.env.TLA2TOOLS_JAR = jar;
  }
});

test("P-8.2 a deadlock under the normal configuration alone is no catch", () => {
  const stuck = ownChange("Budget.tla", "Done == left = 0 /\\ refills = MaxRefills", "Done == left = 0 /\\ refills = MaxRefills + 1");
  const answer = judged(stuck, refilledRuns);
  assert.deepEqual([answer.outcome, answer.by], ["undecided", null]);
  assert.match(answer.detail, /^rule: a deadlock was reached/);
});

test("a change after which the model stops before the witness can be reached is caught by the witness", () => {
  const stuck = ruleChange("Budget.tla", "\\/ Done", "/\\ Done");
  const answer = judged(stuck, []);
  assert.deepEqual([answer.outcome, answer.by], ["caught", "witness"]);
  assert.match(answer.detail, /^the witness is not reached in \d+ distinct states$/);
});

test("a deadlock that comes before a witness that is reached is no catch by the witness, whatever CHECK_DEADLOCK says", () => {
  const change = ruleChange("Budget.tla", "Refill == /\\ left # Limit", "Refill == /\\ left = Limit");
  const normal = fs.readFileSync(path.join(modelDir, "Normal.cfg"), "utf8");
  for (const dir of [modelDir, modelWith({ "Normal.cfg": `${normal}CHECK_DEADLOCK TRUE\n` })]) {
    const checks = new Map();
    const answer = judgeChange({ modelDir: dir, change, runs: [], view, onRun: ({ run, ending, detail }) => checks.set(run, [ending, detail]) });
    assert.deepEqual(checks.get("rule"), ["deadlock", "a deadlock was reached"]);
    assert.deepEqual(checks.get("witness"), ["expected", "the witness is reached"]);
    assert.deepEqual([answer.outcome, answer.by], ["undecided", null]);
  }
});

test("the original gives its known results, and not when one of them is another", () => {
  const checks = [];
  assert.equal(judgeOriginal({ modelDir, runs: guard.drive(20), view, onRun: ({ run, seconds }) => checks.push([run, seconds > 0]) }), true);
  assert.deepEqual(checks, [["rule", true], ["logs", true], ["witness", true], ["Broken.cfg", true]]);

  const lastCheck = (dir, runs) => {
    let last;
    assert.equal(judgeOriginal({ modelDir: dir, runs, view, onRun: ({ run }) => { last = run; } }), false);
    return last;
  };
  assert.equal(lastCheck(changedModel(NO_CHECK), spentRuns), "rule");
  assert.equal(lastCheck(modelDir, [[start, spend(1, 1)]]), "logs");
  assert.equal(lastCheck(changedModel(NO_COUNT), spentRuns), "witness");
  assert.equal(lastCheck(changedModel(ALWAYS_CHECKS), spentRuns), "Broken.cfg");
});

test("each start of the checker has its own folders, and the guard's folder stays as it is", () => {
  const starts = path.join(env.root, "starts");
  const temporary = path.join(env.root, "temporary");
  fs.mkdirSync(temporary);
  const contents = () => Object.fromEntries(fs.readdirSync(modelDir).map((name) => [name, fs.readFileSync(path.join(modelDir, name), "utf8")]));
  const before = contents();
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = temporary;
  try {
    withChecker("*tlc2.TLC*", `echo "$(pwd -P) $*" >> '${starts}'`, () => judged(LEVEL, [[start]]));
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
  const lines = fs.readFileSync(starts, "utf8").trim().split("\n");
  assert.equal(lines.length, 4);
  for (const folder of [/^(\S+)/, /-Djava\.io\.tmpdir=(\S+)/, /-metadir (\S+)/]) {
    const used = lines.map((line) => folder.exec(line)[1]);
    assert.equal(new Set(used).size, 4, String(folder));
    for (const place of used) assert.ok(place.startsWith(fs.realpathSync(temporary)), place);
  }
  assert.deepEqual(contents(), before);
  assert.deepEqual(fs.readdirSync(temporary), []);
});

test("a change that does not fit the model is not judged as another one", () => {
  assert.throws(() => judged({ ...LEVEL, original: "=" }, []), /does not fit Budget\.tla/);
});

test("what the checker printed and its exit code have to agree", () => {
  const end = "Finished in 00s at (2026-12-26 10:00:00)\n";
  const stats = (distinct, left) => `9 states generated, ${distinct} distinct states found, ${left} states left on queue.\n`;
  const clean = "Model checking completed. No error has been found.\n";
  const violated = "Error: Invariant Rule is violated.\nError: The behavior up to this point is:\n";
  const deadlock = "Error: Deadlock reached.\nError: The behavior up to this point is:\n";
  const kinds = [
    [violated + stats(4, 2) + end, 12, "violated"],
    [`Error: Invariant Rule is violated by the initial state:\n${end}`, 12, "violated"],
    [violated + end, 0, "failed"],
    [violated + end, 1, "failed"],
    [violated, 12, "failed"],
    [deadlock + end, 11, "deadlock"],
    [deadlock + end, 12, "failed"],
    [clean + stats("1,204", 0) + end, 0, "clean"],
    [clean + stats(4, 0) + end, 12, "failed"],
    [clean + stats(4, 3) + end, 0, "failed"],
    [clean + stats(0, 0) + end, 0, "failed"],
    [clean + end, 0, "failed"],
    [clean + stats(4, 0), 0, "failed"],
    [violated + clean + stats(4, 0) + end, 0, "failed"],
    [`Error: Java ran out of memory.\n${end}`, 255, "failed"],
    [`Error: Disk I/O error accessing the file for states.\nState 2: <Step line 5, col 9 to line 5, col 30 of module Rules>\n${end}`, 255, "failed"],
    [`java.io.FileNotFoundException: /gone/Integers.tla\nError: Parsing or semantic analysis failed.\n${end}`, 150, "failed"],
    [`Error: Evaluating invariant Rule failed.\n${end}`, 76, "model error"],
    [`Error: Evaluating invariant Rule failed.\n${end}`, 1, "failed"],
    ["", 0, "failed"],
  ];
  for (const [output, status, kind] of kinds) assert.equal(endingOf(output, status).kind, kind, `exit ${status}: ${output}`);
  assert.equal(endingOf(violated + end, 12).rule, "Rule");
});

const ENDS = "Finished in 00s at (2026-12-26 10:00:00)\n";
const PATH_TO_IT = "Error: The behavior up to this point is:\nState 1: <Initial predicate>\n/\\ left = 4\n\n";
const TOLD_ENDINGS = [
  ["violated", 12, `Error: Invariant Rule is violated.\n${PATH_TO_IT}`],
  ["violated", 12, "Error: Invariant Rule is violated by the initial state:\n/\\ left = 4\n\n"],
  ["deadlock", 11, `Error: Deadlock reached.\n${PATH_TO_IT}`],
  ["clean", 0, "Model checking completed. No error has been found.\n9 states generated, 4 distinct states found, 0 states left on queue.\n"],
  ["model error", 76, `Error: Evaluating invariant Rule failed.\n${PATH_TO_IT}Error: The error occurred when TLC was evaluating the nested\nexpressions at the following positions:\n`],
  ["model error", 150, "***Parse Error***\nEncountered \"0\" at line 13, column 37\n\ntla2sany.semantic.AbortException\n\nError: Parsing or semantic analysis failed.\n"],
];

test("a sign that the checker failed outweighs every ending, wherever it stands", () => {
  const signs = [
    "Error: Disk I/O error accessing the file for states.",
    "Error:Disk I/O error accessing the file for states.",
    "  Error: Failed to recover the next state from its fingerprint.",
    "Progress(3) Error: TLC threw an unexpected exception.",
    'Exception in thread "TLCWorker" java.lang.OutOfMemoryError: Java heap space',
    "Exception in thread main",
    "java.io.IOException: No space left on device",
    "The exception was a java.lang.NullPointerException",
    "java.lang.RuntimeException",
    "java.lang.RuntimeException: java.io.EOFException",
    "util.Assert$TLCRuntimeException",
    "OutOfMemoryError: Metaspace",
    "Caused by: a full disk",
    "\tat java.base/java.lang.Thread.run(Thread.java:1583)",
    "Java ran out of memory.",
  ];
  for (const [kind, status, told] of TOLD_ENDINGS) {
    assert.equal(endingOf(told + ENDS, status).kind, kind, told);
    for (const sign of signs) {
      for (const output of [`${sign}\n${told}${ENDS}`, `${told}${sign}\n${ENDS}`, `${told}${ENDS}\n${sign}\n`]) {
        assert.equal(endingOf(output, status).kind, "failed", output);
      }
    }
  }
});

const FAILED_TOOL = [
  "TLC Bug: Progress report thread died.",
  "This is a TLC bug: TLC could not find its built-in String module.",
  "This is probably a TLC bug(7).",
  "Java ran out of memory during liveness checking.  Running Java with a larger memory",
  "Out Of Memory. There are probably too many initial states.",
  "This was a Java StackOverflowError. It was probably the result",
  "when reading the disk (StatePoolReader.run):",
  "when writing the disk (StatePoolWriter.run):",
  "TLC encountered the following error while restarting from a checkpoint;",
  "TLC encountered the following error reading the queue of unexplored states:",
  "TLC encountered the following error writing the queue of unexplored states:",
  "TLC encountered the following error when trying to read the configuration file Normal.cfg:",
  "TLC writes its files to a directory whose name is generated from the current time.",
  "TLC could not make a directory for the disk files it needs to write.",
  "TLC could not make a directory /full/states for the disk files it needs to write.",
  "TLC could not read in the trace. gone",
  "TLC failed in checking traces.",
  "Wrong invocation of TLC error printer. Error code not found.",
  "error while parsing ?",
  "error while formating ?",
  "TLA+ Parser check: Assertion error in epa().",
  "TLA+ Registry initialization error. The name Budget is already in use.",
  "Found a Java class for module Budget, but unable to read",
  "Failed to recover the initial state from its fingerprint.",
  "Failed to recover the next state from its fingerprint.",
  "The fingerprint is not in set.",
  "Warning: DiskFPSet.mergeNewEntries: 12 is already on disk.",
  "BEGraph.GetPath: Failed to construct a path.",
  "Exception cleaning up an obsolete disk file.",
  "Warning: Failed to clean up an obsolete disk file. Please manually delete 3.fp if free disk space is low.",
  "Unable not rename file during the clean-up.",
  "Unable to open states/3.fp.",
  "The provided input stream was null, empty or could not be accessed.",
  "File must be not null",
  "Index error.",
  "Progress report thread died.",
  "Thread has been interrupted.",
  "Disk I/O error accessing the file for states.",
];
const ABOUT_THE_MODEL = [
  "but it produced the following error:",
  "Evaluating invariant Rule failed.",
  "Note that a bug can cause TLC to incorrectly report this error.",
  "The second argument of \\div is 0.",
  "Successor state is not completely specified by the next-state action.",
  "TLC expected a boolean value, but did not find one. 3",
  "Attempted to compare 3 with the value",
  "Parsing or semantic analysis failed.",
  "This was probably caused by an error in the spec or model.",
  "Warning: The variable left was changed while it is specified as UNCHANGED at",
];

test("what the pinned checker says of its own failure is a sign in any case of its letters, what it says of a model is none", () => {
  for (const line of FAILED_TOOL) {
    for (const written of [line, line.toUpperCase(), line.toLowerCase()]) assert.equal(signOfFailure(`before\n${written}\nafter`), written);
  }
  for (const line of ABOUT_THE_MODEL) assert.equal(signOfFailure(line), undefined);
});

test("a run that was stopped is read all the same, and only a sign of a failure outweighs its limit", () => {
  const stopped = { kind: "time limit", reason: "the checker did not end within 3 s" };
  for (const output of ["", "Progress(3): 9 states generated", TOLD_ENDINGS[0][2]]) assert.equal(endingOf(output, null, stopped), stopped);
  for (const line of FAILED_TOOL) {
    const { kind, reason } = endingOf(`${line}\nProgress(3)`, null, stopped);
    assert.equal(kind, "failed");
    assert.ok(reason.includes(line), reason);
  }
});

test("two endings in one output are none, and a path without its violation is an error", () => {
  const [violated, , deadlock, clean] = TOLD_ENDINGS.map(([, , told]) => told);
  const outputs = [
    [violated + clean, 12],
    [clean + violated, 12],
    [deadlock + clean, 11],
    [violated + deadlock, 12],
    [deadlock + violated, 11],
    [clean + PATH_TO_IT, 0],
  ];
  for (const [output, status] of outputs) assert.equal(endingOf(output + ENDS, status).kind, "failed", output);
});

test("what the model prints is no sign that the checker failed, and no ending", () => {
  const failure = '"Error: java.lang.OutOfMemoryError: \\"heap\\" \\n Error: Disk I/O error"';
  const edits = [
    ["EXTENDS Integers", "EXTENDS Integers, TLC"],
    ["VARIABLES left, refills", "VARIABLES left, refills, note"],
    ["vars == <<left, refills>>", "vars == <<left, refills, note>>"],
    ["refills = 0\n", `refills = 0 /\\ note = ${failure} /\\ PrintT(note)\n`],
    ["/\\ UNCHANGED refills", "/\\ UNCHANGED <<refills, note>>"],
    ["/\\ refills' = refills + 1", "/\\ refills' = refills + 1 /\\ UNCHANGED note"],
  ];
  const model = edits.reduce((text, [before, after]) => {
    assert.ok(text.includes(before), before);
    return text.replace(before, () => after);
  }, fs.readFileSync(path.join(modelDir, "Budget.tla"), "utf8"));
  const dir = modelWith({ "Budget.tla": model });
  assert.equal(judgeOriginal({ modelDir: dir, runs: spentRuns, view }), true);
  const change = ruleChange("Budget.tla", "/\\ CheckFunds => amount <= left", "", dir);
  assert.deepEqual(judgeChange({ modelDir: dir, change, runs: [], view }), { outcome: "caught", by: "rule", detail: "NeverOverdrawn is violated" });

  const quoted = '"Model checking completed. No error has been found."\n"9 states generated, 4 distinct states found, 0 states left on queue."\n';
  assert.equal(endingOf(quoted + ENDS, 0).kind, "failed");
});

/** Runs `use` with `java` and the temporary folder replaced by ones that stay empty when nothing is run or written. */
function withNothingToRun(use) {
  const place = fs.mkdtempSync(path.join(env.root, "untouched-"));
  const [bin, temporary, starts] = ["bin", "temporary", "starts"].map((name) => path.join(place, name));
  for (const dir of [bin, temporary]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh\necho "$*" >> '${starts}'\nexit 1\n`, { mode: 0o755 });
  const { PATH: searchPath, TMPDIR: previous } = process.env;
  process.env.PATH = `${bin}${path.delimiter}${searchPath}`;
  process.env.TMPDIR = temporary;
  try {
    use();
  } finally {
    process.env.PATH = searchPath;
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
  assert.deepEqual(fs.readdirSync(temporary), []);
  assert.equal(fs.existsSync(starts), false);
}

test("a model's folder with anything but files and folders is refused before anything is run or written", () => {
  const outside = path.join(env.root, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "Other.tla"), "");
  const entries = [
    ["Witness.cfg", (place) => fs.symlinkSync("Budget.tla", place)],
    ["TlcWitnessCheck.tla", (place) => fs.symlinkSync("Budget.tla", place)],
    ["Gone.tla", (place) => fs.symlinkSync("missing.tla", place)],
    ["more", (place) => fs.symlinkSync(outside, place)],
    [path.join("deep", "er", "Linked.tla"), (place) => fs.symlinkSync(path.join(outside, "Other.tla"), place)],
    ["pipe", (place) => execFileSync("mkfifo", [place])],
  ];
  for (const [name, make] of entries) {
    const dir = modelWith({});
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    make(path.join(dir, name));
    const contents = () => [fs.readFileSync(path.join(dir, "Budget.tla"), "utf8"), fs.readdirSync(dir, { recursive: true })];
    const before = contents();
    const refused = ({ message }) => message.startsWith(`${name} in `) && /symbolic link|not a regular file/.test(message);
    withNothingToRun(() => {
      assert.throws(() => judgeChange({ modelDir: dir, change: LEVEL, runs: spentRuns, view }), refused, name);
      assert.throws(() => judgeOriginal({ modelDir: dir, runs: spentRuns, view }), refused, name);
    });
    assert.deepEqual(contents(), before);
  }
});

test("a guard's folder that is reached through a link, or holds the names of the witness's files, is only read", () => {
  const dir = modelWith({ "Witness.cfg": "mine", "TlcWitnessCheck.tla": "mine" });
  const link = path.join(env.root, "linked-model");
  fs.symlinkSync(dir, link);
  const contents = () => fs.readdirSync(dir).map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")]);
  const before = contents();
  const { outcome, by } = judgeChange({ modelDir: link, change: LEVEL, runs: [], view });
  assert.deepEqual([outcome, by], ["undecided", null]);
  assert.deepEqual(contents(), before);
});

test("a change whose file does not lie in the model's folder is refused before anything is run or written", () => {
  const source = path.join(modelDir, "Budget.tla");
  const before = fs.readFileSync(source, "utf8");
  for (const file of [path.join("..", "Budget.tla"), path.join(env.root, "Budget.tla"), "..", ""]) {
    withNothingToRun(() => assert.throws(() => judged({ ...LEVEL, file }, spentRuns), /does not lie in /, file));
  }
  withNothingToRun(() => {
    const file = path.relative(path.join(process.env.TMPDIR, "guard-mutate-000000", "model"), source);
    assert.throws(() => judged({ ...LEVEL, file }, spentRuns), /does not lie in /);
  });
  assert.equal(fs.readFileSync(source, "utf8"), before);
});
