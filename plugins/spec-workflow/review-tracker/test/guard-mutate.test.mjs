import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createMutationGuard } from "./helpers/mutation-guard.mjs";
import { cleanChildEnv, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";
import { mutationsOf } from "../server/mutation-rules.mjs";

const env = setupTestEnv("rt-guard-mutate-");
after(env.cleanup);

const SCRIPTS = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
const { limitsOf } = await import(path.join(SCRIPTS, "guard-mutate.mjs"));
const { addMutation, changesOf, decideMutation, lineOfDecision } = await import(path.join(SCRIPTS, "mutation-results.mjs"));

const realJava = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, "java")).find((file) => fs.existsSync(file));
/** The checker's runs are short here, so most of their time would go into compiling it well. */
const quickJava = `'${realJava}' -XX:TieredStopAtLevel=1`;
const read = (file) => fs.readFileSync(file, "utf8");
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const lastOf = (text) => text.trimEnd().split("\n").at(-1);

function replaceIn(file, before, after) {
  const text = read(file);
  assert.equal(text.split(before).length, 2, `${before} is there once`);
  fs.writeFileSync(file, text.replace(before, () => after));
}

function snapshot(dir) {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory())
    .map((entry) => path.join(entry.parentPath, entry.name)).sort();
  return new Map(files.map((file) => [path.relative(dir, file), sha256(fs.readFileSync(file))]));
}

function run(script, args, extraEnv = {}, onStart = () => {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd: env.root, env: cleanChildEnv(extraEnv), stdio: ["ignore", "pipe", "pipe"] });
    const printed = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", (text) => { printed[name] += text; });
    child.once("close", (exit) => resolve({ exit, ...printed }));
    onStart(child);
  });
}

/**
 * The small guard with bounds on `left` and `refills`, so that no change makes its model endless, a rule with a second, idle
 * part, and a driver that also tries `Done`, which changes nothing, where it is refused.
 */
function createGuard() {
  const small = createMutationGuard(path.join(env.root, "repo"));
  const budget = path.join(small.modelDir, "Budget.tla");
  replaceIn(budget, "Spend(amount) == /\\ left >= 0", "Balances == 0..Limit\n\nSpend(amount) == /\\ left \\in Balances");
  replaceIn(budget, "Refill == /\\ left # Limit", "Counts == 0..5\n\nRefill == /\\ refills \\in Counts\n          /\\ left # Limit");
  replaceIn(path.join(small.modelDir, "Rules.tla"), "NeverOverdrawn == ~Overdrawn", "NeverOverdrawn == /\\ ~Overdrawn\n                  /\\ refills # 9");
  const init = '  print({ run, action: "Init", inputs: {}, state: state() });';
  replaceIn(path.join(small.conformanceDir, "driver.mjs"), init, `${init}\n${init.replace("Init", "Done").replace("state()", "state(), refused: true")}`);
  small.repo.git("commit", "-qam", "Bound the model");
  return { ...small, commit: small.repo.head() };
}

const guard = createGuard();
const { commit, slug, id, modelDir } = guard;
const guardArguments = (specsDir) => [specsDir, slug, id, path.join(specsDir, "demo.guards", id), "--commit", commit];

let copies = 0;
/** A copy of the whole repo, so that the runs of this file can stand beside each other. */
function copyGuard() {
  const root = path.join(env.root, `copy-${++copies}`);
  const [repo, temporary, state, bin] = ["repo", "temporary", "state", "bin"].map((name) => path.join(root, name));
  fs.cpSync(guard.repo.dir, repo, { recursive: true });
  for (const dir of [temporary, state, bin]) fs.mkdirSync(dir);
  const specsDir = path.join(repo, ".claude", "specs");
  return { repo, temporary, state, bin, specsDir, conformanceDir: path.join(specsDir, "demo.conformance", id), modelDir: path.join(specsDir, "demo.guards", id) };
}

const neverReplayed = copyGuard();
const replayed = await run("guard-replay.mjs", guardArguments(guard.specsDir));
assert.equal(replayed.exit, 0, replayed.stdout + replayed.stderr);

/**
 * Puts a `java` in front of the real one that does `lines` for every start of the checker. There `$changed` is "yes" for a
 * changed model, `once <name>` succeeds the first time only, and `$state` is a folder of this copy.
 */
function standIn({ bin, state }, lines) {
  fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh
case "$*" in *tlc2.TLC*) ;; *) exec '${realJava}' "$@" ;; esac
original='${modelDir}'
state='${state}'
once() { mkdir "$state/$1" 2>/dev/null; }
changed=no
cmp -s Budget.tla "$original/Budget.tla" && cmp -s Rules.tla "$original/Rules.tla" || changed=yes
${lines}
exec ${quickJava} "$@"
`, { mode: 0o755 });
}

function mutate(copy, { lines = "", options = [], onStart } = {}) {
  standIn(copy, lines);
  const extraEnv = { PATH: `${copy.bin}${path.delimiter}${process.env.PATH}`, TMPDIR: copy.temporary };
  return run("guard-mutate.mjs", [...guardArguments(copy.specsDir), ...options], extraEnv, onStart);
}

const mutationDir = (copy) => path.join(copy.specsDir, "demo.mutation", id);
const FINISHED = "echo 'Finished in 00s at (2026-12-26 10:00:00)'";
const NOT_EVALUATED = `echo 'Error: Evaluating invariant NeverOverdrawn failed.'; ${FINISHED}; exit 76`;
const VIOLATED = `echo 'Error: Invariant NeverOverdrawn is violated.'; ${FINISHED}; exit 12`;
const FAILS = "exit 1";
const everyChange = (lines) => `if [ $changed = yes ]; then ${lines}; fi`;
const atTheRules = (lines) => `case "$*" in *"-config Normal.cfg"*) ${lines} ;; esac`;

/** Four changes, each as `[file, before, after]`, and the failure of the tool that each one meets the first time. */
const DISTURBED = {
  unloaded: ["Budget.tla", 'Level == IF left <= 1 THEN "low" ELSE "ok"', 'Level == IF left < 1 THEN "low" ELSE "ok"'],
  killed: ["Budget.tla", "Overdrawn == left < 0", "Overdrawn == left <= 0"],
  uncompared: ["Budget.tla", "Counts == 0..5", "Counts == 0..4"],
  unanswered: ["Budget.tla", "Amounts == 1..3", "Amounts == 1..4"],
};
const FAILURE_OF = {
  unloaded: atTheRules(`once unloaded && { printf '*** Errors: 1\\n\\nline 4, col 23 to line 4, col 31 of module Rules\\n\\nUnknown operator.\\n\\nError: Parsing or semantic analysis failed.\\n'; ${FINISHED}; note end; exit 150; }`),
  killed: atTheRules("once killed && { note end; kill -9 $$; }"),
  uncompared: 'case "$*" in *GC_Compare*) once uncompared && { note end; kill -9 $$; } ;; esac',
  unanswered: atTheRules("once unanswered && { note end; kill -9 $PPID; exit 1; }"),
};

const isChange = ([file, before, after]) => (one) => one.file === file && one.before.trim() === before && one.after.trim() === after;

/** The run that several tests look at. The real checker answers, but for the four failures, and every start and end is noted. */
async function runWhole() {
  const copy = copyGuard();
  const changes = changesOf(modelDir, guard.view);
  const failures = Object.entries(DISTURBED).map(([name, wanted]) => {
    const { file, start, end, replacement } = changes.find(isChange(wanted));
    const text = read(path.join(modelDir, file));
    fs.writeFileSync(path.join(copy.state, `${name}.tla`), text.slice(0, start) + replacement + text.slice(end));
    return `if cmp -s ${file} "$state/${name}.tla"; then ${FAILURE_OF[name]}; fi`;
  });
  const lines = `note() { echo "$1 $$ $2" >> "$state/starts"; }
note start "$(pwd -P) $*"
${failures.join("\n")}
${quickJava} "$@"
code=$?
note end
exit $code`;
  const before = snapshot(copy.repo);
  const ended = await mutate(copy, { lines, options: ["--jobs", "4"] });
  const names = fs.existsSync(mutationDir(copy)) ? fs.readdirSync(mutationDir(copy)).sort() : [];
  return { ...ended, copy, before, now: snapshot(copy.repo), names, notes: read(path.join(copy.state, "starts")).trimEnd().split("\n") };
}

const wholeRun = runWhole();
const uncaughtRun = mutate(copyGuard(), { lines: everyChange(NOT_EVALUATED) });

async function wholeResult() {
  const { names, copy, ...ended } = await wholeRun;
  assert.equal(names.length, 2, ended.stdout + ended.stderr);
  const [result, logs] = names.map((name) => read(path.join(mutationDir(copy), name)));
  return { ...ended, copy, names, result: JSON.parse(result), logs };
}

function assertNothingLeft(copy, before) {
  assert.deepEqual(snapshot(copy.repo), before);
  assert.deepEqual(fs.readdirSync(copy.temporary), []);
}

async function assertNoResult({ lines, reason, reached }) {
  const copy = copyGuard();
  const before = snapshot(copy.repo);
  const { exit, stdout, stderr } = await mutate(copy, { lines, options: ["--jobs", "8"] });
  assert.equal(exit, 2, stdout + stderr);
  assert.match(lastOf(stdout), reason);
  if (reached) assert.ok(fs.existsSync(path.join(copy.state, reached)), `${reached} was reached`);
  assertNothingLeft(copy, before);
}

test("P-8.3 there is no result when the checker fails at the first or at the last run on the unchanged model", async () => {
  await Promise.all([
    assertNoResult({ lines: FAILS, reason: /^no result: the unchanged model does not give its known results: rule: .*exit 1\b/ }),
    assertNoResult({
      lines: `${everyChange(`once judged; ${VIOLATED}`)}\n${atTheRules(`once first || ${FAILS}`)}`,
      reason: /^no result: the unchanged model does not give its known results at the end: rule: .*exit 1\b/,
      reached: "judged",
    }),
  ]);
});

test("P-8.3 there is no result when the checker works until the second pass and fails from then on", () => assertNoResult({
  lines: `[ -d "$state/broken" ] && ${FAILS}
if [ $changed = yes ]; then
  cmp -s Rules.tla "$original/Rules.tla" && { ${VIOLATED}; }
  once "seen-$(cksum < Rules.tla | tr ' ' -)" || { once broken; ${FAILS}; }
  ${NOT_EVALUATED}
fi`,
  reason: /^no result: the unchanged model does not give its known results at the end: rule: /,
  reached: "broken",
}));

test("P-8.3 there is no result when the comparison does not tell a model without an action from the whole one", () => assertNoResult({
  lines: `if grep -q '== FALSE ' GC_Compare.tla 2>/dev/null; then
  once compared
  sed 's|== FALSE |== TRUE |' GC_Compare.tla > "$state/module" && cat "$state/module" > GC_Compare.tla
fi`,
  reason: /^no result: the comparison does not tell a changed model from the unchanged one: Normal\.cfg without Spend: the checker wrote a step that the model does not have: /,
  reached: "compared",
}));

test("there is no result when the driver changes while the changes are judged", async () => {
  const copy = copyGuard();
  const driver = path.join(copy.conformanceDir, "driver.mjs");
  const lines = everyChange(`once edited && echo '// later' >> '${driver}'; ${VIOLATED}`);
  const { exit, stdout } = await mutate(copy, { lines, options: ["--jobs", "8"] });
  assert.deepEqual([exit, lastOf(stdout)], [2, "no result: the driver changed during the run"]);
  assert.equal(fs.existsSync(mutationDir(copy)), false);
});

/** In a container nobody may wait for a process that has lost its parent, so it can stay there as a zombie after its end. */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return process.platform !== "linux" || !/^State:\s+Z/m.test(read(`/proc/${pid}/status`));
  } catch {
    return false;
  }
}

test("a command that is stopped ends the checker, removes its temporary folders and writes nothing", async () => {
  const copy = copyGuard();
  const before = snapshot(copy.repo);
  const sleeping = path.join(copy.state, "sleeping");
  const onStart = (child) => {
    const look = setInterval(() => {
      if (!fs.existsSync(sleeping)) return;
      clearInterval(look);
      child.kill("SIGTERM");
    }, 50);
    child.once("close", () => clearInterval(look));
  };
  const { exit, stdout } = await mutate(copy, { lines: everyChange(`echo $$ >> '${sleeping}'; exec sleep 100`), onStart });
  assert.deepEqual([exit, lastOf(stdout)], [2, "no result: the command was stopped by SIGTERM"]);
  assertNothingLeft(copy, before);
  const pids = read(sleeping).trim().split("\n").map(Number);
  for (let tries = 0; tries < 40 && pids.some(isAlive); tries++) await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.deepEqual(pids.filter(isAlive), []);
});

test("a command that fails while changes are judged ends the others at once and removes its temporary folder", async () => {
  const copy = copyGuard();
  const before = snapshot(copy.repo);
  const lines = everyChange(`if once asleep; then sleep 30; touch "$state/woken"; exit 1; fi
until [ -d "$state/asleep" ]; do sleep 0.1; done
place=$(dirname "$TMPDIR")
once taken && { rm -rf "$place"; : > "$place"; }`);
  const { exit, stdout } = await mutate(copy, { lines, options: ["--jobs", "2"] });
  assert.equal(exit, 2, stdout);
  assert.match(lastOf(stdout), /^no result: the run failed: /);
  assert.equal(fs.existsSync(path.join(copy.state, "taken")), true);
  assert.equal(fs.existsSync(path.join(copy.state, "woken")), false);
  assertNothingLeft(copy, before);
});

test("P-8.5 a run in which nothing was caught ends with open and exit 1, and one in which all is caught with complete and exit 0", async () => {
  const caught = await mutate(copyGuard(), { lines: everyChange(VIOLATED), options: ["--jobs", "8"] });
  const uncaught = await uncaughtRun;
  const count = changesOf(modelDir, guard.view).length;
  assert.deepEqual([uncaught.exit, lastOf(uncaught.stdout)],
    [1, `open: nothing was caught; 0 caught, 0 equivalent, 0 harmless by review, ${count} not judged, 0 timed out, 0 open`], uncaught.stderr);
  assert.deepEqual([caught.exit, lastOf(caught.stdout)],
    [0, `complete: ${count} caught, 0 equivalent, 0 harmless by review, 0 not judged, 0 timed out, 0 open`], caught.stderr);
});

async function assertRefused(copy, reason, { options = [], args = [...guardArguments(copy.specsDir), ...options] } = {}) {
  const before = snapshot(copy.repo);
  const { exit, stdout, stderr } = await run("guard-mutate.mjs", args, { TMPDIR: copy.temporary });
  assert.deepEqual([exit, stdout], [3, ""], stderr);
  assert.match(lastOf(stderr), reason);
  assertNothingLeft(copy, before);
}

test("P-8.5 a guard whose replay does not agree, or whose driver changed since, is refused and nothing is written", async () => {
  await assertRefused(neverReplayed, /^refused: .*model not compared with the code$/);

  const edited = copyGuard();
  fs.appendFileSync(path.join(edited.conformanceDir, "driver.mjs"), "// later\n");
  await assertRefused(edited, /^refused: .*no longer current: the driver changed since replay /);

  const disagreeing = copyGuard();
  const results = path.join(disagreeing.conformanceDir, "results");
  const [name] = fs.readdirSync(results);
  const result = JSON.parse(read(path.join(results, name)));
  fs.writeFileSync(path.join(results, "20990101T000000Z-001.json"), JSON.stringify({ ...result, verdict: "disagrees", reason: "run 1, line 2" }));
  await assertRefused(disagreeing, /^refused: .*disagrees with the code /);
});

test("what guard-replay refuses, a wrong --jobs, the recorder's own guard and a link in the model folder are refused", async () => {
  const copy = copyGuard();
  const args = guardArguments(copy.specsDir);
  await assertRefused(copy, /^refused: usage: guard-mutate\.mjs .*--jobs/, { args: args.slice(0, 3) });
  await assertRefused(copy, /^refused: the commit is not 40 hex digits: /, { args: args.slice(0, 4) });
  await assertRefused(copy, /^refused: KI-69 of guard-integrity /, { args: args.with(1, "guard-integrity").with(2, "KI-69") });
  for (const jobs of ["0", "9", "2.5"]) await assertRefused(copy, /^refused: --jobs is not a number from 1 to 8: /, { options: ["--jobs", jobs] });
  await assertRefused(copy, /^refused: usage: /, { options: ["--jobs", "2", "--jobs", "3"] });
  fs.symlinkSync("Property.md", path.join(copy.modelDir, "Notes.md"));
  await assertRefused(copy, /^refused: Notes\.md in .* is a symbolic link$/);
});

test("a run is complete only with a caught change and with none that is open or timed out", () => {
  const changes = (...outcomes) => outcomes.map((outcome, n) => ({ file: "Budget.tla", id: `number@${n}:1`, outcome }));
  const lineOf = (...outcomes) => lineOfDecision(decideMutation(changes(...outcomes)));
  assert.equal(lineOf("caught", "caught", "equivalent", "harmless, reviewed", "not judged"),
    "complete: 2 caught, 1 equivalent, 1 harmless by review, 1 not judged, 0 timed out, 0 open");
  assert.equal(lineOf("caught", "timed out"), "open: 1 caught, 0 equivalent, 0 harmless by review, 0 not judged, 1 timed out, 0 open");
  assert.equal(lineOf("caught", "open"), "open: 1 caught, 0 equivalent, 0 harmless by review, 0 not judged, 0 timed out, 1 open");
  assert.equal(lineOf("equivalent"), "open: nothing was caught; 0 caught, 1 equivalent, 0 harmless by review, 0 not judged, 0 timed out, 0 open");
  assert.equal(lineOf("timed out"), "open: nothing was caught; 0 caught, 0 equivalent, 0 harmless by review, 0 not judged, 1 timed out, 0 open");
  assert.equal(decideMutation([]).isComplete, false);
  assert.throws(() => decideMutation(changes("caught", undefined)), /number@1:1 of Budget\.tla has no outcome/);
});

test("a run of the checker may take five times as long as on the unchanged model, and at least 60 s", () => {
  assert.deepEqual(limitsOf([{ run: "rule", seconds: 2 }, { run: "Broken.cfg", seconds: 20 }]), { rule: 60, "Broken.cfg": 100 });
  assert.deepEqual(limitsOf([{ run: "rule", seconds: 12.3456 }]), { rule: 62 });
});

test("the witness and what only it reads are not changed, and what something else reads too is", () => {
  const dir = path.join(env.root, "witness");
  fs.cpSync(modelDir, dir, { recursive: true });
  const rules = path.join(dir, "Rules.tla");
  replaceIn(rules, "Witness == left = 0 /\\ refills > 0", `Few == refills < 3
Empty == left = 0
Often == refills > 0
Both == Empty /\\ Often

Witness == /\\ Both
           /\\ Few
           /\\ Level = "low"`);
  const linesOf = (file, view = guard.view) => new Set(changesOf(dir, view).filter((change) => change.file === file).map(({ before }) => before.trim()));
  const [first, second] = ["NeverOverdrawn == /\\ ~Overdrawn", "/\\ refills # 9"];
  assert.deepEqual([...linesOf("Rules.tla")], [first, second]);
  assert.ok(linesOf("Budget.tla").has('Level == IF left <= 1 THEN "low" ELSE "ok"'));
  assert.deepEqual([...linesOf("Rules.tla", [...guard.view, "Often"])], [first, second, "Often == refills > 0"]);
  replaceIn(rules, second, "/\\ (refills # 9 \\/ Few)");
  assert.deepEqual([...linesOf("Rules.tla")], [first, "/\\ (refills # 9 \\/ Few)", "Few == refills < 3"]);
});

test("which changes are those of the witness follows from who reads whom, however the definitions are written down", () => {
  const dir = path.join(env.root, "layouts");
  fs.cpSync(modelDir, dir, { recursive: true });
  const rules = path.join(dir, "Rules.tla");
  const given = read(rules);
  const changesWith = (lines) => {
    fs.writeFileSync(rules, given.replace("Witness == left = 0 /\\ refills > 0", () => lines));
    return changesOf(dir, guard.view).filter(({ file }) => file === "Rules.tla").map(({ line, column, original, replacement }) => `${line}:${column} ${original} ${replacement}`);
  };
  const ofTheRule = changesWith("Witness == TRUE");
  assert.ok(ofTheRule.length > 0);
  for (const [what, lines] of [
    ["indented", "  Few == refills < 3\n  Witness == Few"],
    ["after a comment of two lines", "(* what is\n   left *) Few == refills < 3\nWitness == Few"],
    ["on one line with the witness", "Witness == Few  Few == refills < 3"],
    ["through an indented one", "Few == refills < 3\n  Often == Few\nWitness == Often"],
    ["with a LET", "  Few == LET most == 3\n         IN refills < most\nWitness == Few"],
    ["with lines that end in CR LF", "  Few == refills < 3\r\n(* read *) Often == left < 3\r\nWitness == Few /\\ Often"],
    ["recursive", "RECURSIVE Sum(_)\n  Sum(n) == IF n = 0 THEN 0 ELSE 1 + Sum(n - 1)\nWitness == Sum(left) = 2"],
    ["as the name of a field after a gap", "Few == refills < 3\nFlag == Level . Few\nWitness == Few"],
  ]) assert.deepEqual(changesWith(lines), ofTheRule, what);

  for (const [what, lines, place] of [
    ["read by an indented definition", "  Few == refills < 3\n  Rarely == ~Few\nWitness == Few", "7:18 < <="],
    ["read by an assumption", "Few == MaxRefills < 9\nASSUME Few\nWitness == Few", "7:19 < <="],
    ["read by a LET of another definition", "Few == refills < 3\nRarely == LET no == ~Few IN no\nWitness == Few", "7:16 < <="],
    ["a statement behind the witness on its line", "Witness == left = 0  ASSUME MaxRefills < 9", "7:40 < <="],
    ["a definition behind the witness on its line", "Witness == left = 0  Rarely == refills < 3", "7:40 < <="],
  ]) assert.ok(changesWith(lines).includes(place), what);
});

test("a comment, a string, the name of a field and a model value are no use of a definition that only the witness reads", () => {
  const dir = path.join(env.root, "mentions");
  fs.cpSync(modelDir, dir, { recursive: true });
  replaceIn(path.join(dir, "Rules.tla"), "/\\ refills # 9", `/\\ refills # 9 \\* not Few
                  /\\ [Few |-> "Few"].Few # "Often" (* Often *)
                  /\\ [Few |-> 1, Often |-> 2] \\in [Few : {1}, Often : {2}]`);
  replaceIn(path.join(dir, "Rules.tla"), "Witness == left = 0 /\\ refills > 0", "Few == refills < 3\nOften == refills > 0\nWitness == left = 0 /\\ Few /\\ Often");
  const helpers = () => [...new Set(changesOf(dir, guard.view).map(({ before }) => before.trim()))].filter((line) => /^(?:Few|Often) ==/.test(line));
  assert.deepEqual(helpers(), []);

  const normal = path.join(dir, "Normal.cfg");
  const given = read(normal);
  const [few, often] = ["Few == refills < 3", "Often == refills > 0"];
  for (const [added, expected] of [
    ["CONSTANTS Few = Few Often = {Few, Often}", []],
    ["CHECK_DEADLOCK FALSE \\* Few", []],
    ["INVARIANT Few", [few]],
    ["INVARIANTS NeverOverdrawn\n  Few\n  Often", [few, often]],
    ["CONSTRAINT Few", [few]],
    ["PROPERTY Often", [often]],
    ["CONSTANT Limit <- Often", [often]],
    ["CONSTANTS Limit <- [Budget] Few MaxRefills = Often", [few]],
    ["CONSTANT Limit = Often INVARIANT Few", [few]],
  ]) {
    fs.writeFileSync(normal, `${given}${added}\n`);
    assert.deepEqual(helpers(), expected, added);
  }
  fs.writeFileSync(normal, given);
  fs.writeFileSync(path.join(dir, "Broken.Few.cfg"), "SPECIFICATION Often\n");
  assert.deepEqual(helpers(), [often]);
});

test("a stored result never touches a file that is there and comes after every other one", () => {
  const folder = path.join(env.root, "stored", id);
  const runs = [[{ run: 1, action: "Init", inputs: {}, state: { left: 4 } }]];
  addMutation(folder, { changes: [] }, runs);
  fs.writeFileSync(path.join(folder, "20990101T000000Z-007.runs.jsonl"), "kept\n");
  const before = snapshot(folder);
  assert.equal(addMutation(folder, { changes: [] }, runs), "20990101T000000Z-008");
  assert.equal(addMutation(folder, { changes: [] }, runs), "20990101T000000Z-009");
  const now = snapshot(folder);
  for (const [name, digest] of before) assert.equal(now.get(name), digest, name);
  assert.deepEqual([...now.keys()].filter((name) => !before.has(name)),
    ["008", "009"].flatMap((count) => [`20990101T000000Z-${count}.json`, `20990101T000000Z-${count}.runs.jsonl`]));
});

test("P-8.5 every change of the small guard but those of the witness has exactly one outcome, and the last line counts them all", async () => {
  const { exit, stdout, result, names } = await wholeResult();
  const expected = ["Budget.tla", "Rules.tla"].flatMap((file) => mutationsOf(read(path.join(modelDir, file)), "tla").map((change) => ({ file, ...change })))
    .filter(({ before }) => !before.startsWith("Witness =="));
  const placeOf = ({ file, id: change, line, before, after }) => ({ file, id: change, line, before, after });
  assert.deepEqual(result.changes.map(placeOf), expected.map(placeOf));
  assert.equal(result.number_of_changes, expected.length);

  const numbers = Object.fromEntries([...lastOf(stdout).matchAll(/(\d+) ([a-z ]+)/g)].map(([, count, name]) => [name, Number(count)]));
  assert.equal(Object.values(numbers).reduce((sum, count) => sum + count, 0), expected.length);
  for (const outcome of ["caught", "equivalent", "not judged", "timed out", "open"]) {
    assert.equal(numbers[outcome], result.changes.filter((change) => change.outcome === outcome).length, outcome);
  }
  for (const outcome of ["caught", "equivalent", "not judged", "open"]) assert.ok(numbers[outcome] > 0, outcome);

  assert.equal(exit, 1);
  const lines = stdout.trimEnd().split("\n");
  assert.match(lines.at(-1), /^open: \d/);
  assert.ok(lines.some((line) => line.endsWith(path.join("demo.mutation", id, names[0]))));
  const open = result.changes.filter(({ outcome }) => outcome === "open");
  assert.deepEqual(lines.slice(-1 - open.length, -1).map((line) => line.split(":").slice(0, 3).join(":")), open.map(({ file, line }) => `open: ${file}:${line}`));
  const spendsNothing = 'open: Budget.tla:9: "Amounts == 1..3" changed to "Amounts == 0..3": Normal.cfg: only the changed model can take Spend(0): left = 4,';
  assert.ok(lines.some((line) => line.startsWith(spendsNothing)), stdout);
  assert.ok(lines.some((line) => line.startsWith('open: Rules.tla:5: "                  /\\ refills # 9" changed to "                  /\\ refills # 8": ')), stdout);
});

test("a change that nothing notices is equivalent only when no rule reads it", async () => {
  const { result } = await wholeResult();
  const unread = result.changes.find(isChange(["Budget.tla", "Counts == 0..5", "Counts == 0..6"]));
  assert.deepEqual([unread.outcome, unread.by], ["equivalent", "comparison"]);
  const ofRule = result.changes.find(isChange(["Rules.tla", "/\\ refills # 9", "/\\ refills # 8"]));
  assert.deepEqual([ofRule.outcome, ofRule.by], ["open", "comparison"]);
  assert.match(ofRule.detail, /a rule or the witness reads/);
});

test("the result says what was judged and holds the logs of the code", async () => {
  const { result, logs } = await wholeResult();
  const results = path.join(guard.conformanceDir, "results");
  assert.deepEqual(result.digests, JSON.parse(read(path.join(results, fs.readdirSync(results)[0]))).digests);
  assert.equal(result.commit, commit);
  assert.deepEqual(result.logs, { sha256: sha256(logs), runs: 120 });
  const lines = logs.trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(lines, guard.drive(120).flat());
  const refused = (action) => lines.filter((line) => line.action === action && line.refused).length;
  assert.deepEqual(result.refused, { Spend: refused("Spend"), Refill: refused("Refill"), Done: 120 });
  assert.ok(result.refused.Spend > 0);
});

test("P-8.4 a run with four jobs leaves the guard and the repo as they are, but for the two new files", async () => {
  const { copy, before, now, names } = await wholeResult();
  assert.match(names.join(" "), /^(\d{8}T\d{6}Z-001)\.json \1\.runs\.jsonl$/);
  assert.deepEqual([...now.keys()].filter((file) => !before.has(file)), names.map((name) => path.join(".claude", "specs", "demo.mutation", id, name)));
  for (const [file, digest] of before) assert.equal(now.get(file), digest, file);
  assert.deepEqual(fs.readdirSync(copy.temporary), []);
});

test("P-8.4 each start of the checker has its own working folder and its own java.io.tmpdir", async () => {
  const { notes } = await wholeResult();
  const starts = notes.filter((line) => line.startsWith("start "));
  assert.ok(starts.length > 100, String(starts.length));
  for (const folder of [/^start \d+ (\S+)/, /-Djava\.io\.tmpdir=(\S+)/]) {
    assert.equal(new Set(starts.map((line) => folder.exec(line)[1])).size, starts.length, String(folder));
  }
});

test("P-8.4 a change that met a failure of the tool beside others is judged again alone, and that answer counts", async () => {
  const { result, notes, copy } = await wholeResult();
  for (const name of Object.keys(DISTURBED)) assert.ok(fs.existsSync(path.join(copy.state, name)), `${name} failed once`);
  const { unloaded, killed, uncompared, unanswered } = Object.fromEntries(Object.entries(DISTURBED).map(([name, wanted]) => [name, result.changes.find(isChange(wanted))]));
  assert.deepEqual([unloaded.outcome, unloaded.by], ["caught", "logs"]);
  assert.match(unloaded.detail, /^run \d+, line \d+$/);
  assert.deepEqual([killed.outcome, killed.by, killed.detail], ["caught", "rule", "NeverOverdrawn is violated"]);
  assert.deepEqual([uncompared.outcome, uncompared.by], ["equivalent", "comparison"]);
  assert.equal(unanswered.outcome, "open");
  assert.match(unanswered.detail, /only the changed model can take Spend\(4\)/);

  const beside = [];
  const running = new Map();
  for (const note of notes) {
    const [word, pid] = note.split(" ");
    if (word === "end") running.delete(pid);
    else {
      beside.push(running.size);
      running.set(pid, note);
    }
  }
  assert.equal(Math.max(...beside), 3);
  const alone = beside.length - 1 - beside.findLastIndex((count) => count > 0);
  const notJudged = result.changes.filter(({ outcome }) => outcome === "not judged").length;
  assert.ok(alone >= notJudged + 2 * Object.keys(DISTURBED).length, `${alone} starts stand alone at the end, and these have no end: ${[...running.values()].join("\n")}`);
});
