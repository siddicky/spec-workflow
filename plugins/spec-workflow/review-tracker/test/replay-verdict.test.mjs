import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-replay-verdict-");
after(env.cleanup);

const { changedLogs, countDifferentRuns, decide, driverFilesOf } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/replay-verdict.mjs"));

const guard = createReplayGuard(path.join(env.root, "repo"));
const { repo } = guard;
fs.writeFileSync(path.join(repo.dir, "src/other.mjs"), "export const other = 1;\n");
fs.mkdirSync(path.join(repo.dir, "test"));
fs.writeFileSync(path.join(repo.dir, "test/spend.test.mjs"), "const amount = 1;\n");
repo.git("add", ".");
repo.git("commit", "-qm", "Add a file no item covers and a test");

const DRIVER = fs.readFileSync(path.join(guard.conformanceDir, "driver.mjs"), "utf8");
const EDIT = fs.readFileSync(path.join(guard.conformanceDir, "edit.json"), "utf8");
const CONFIG = JSON.parse(fs.readFileSync(path.join(guard.conformanceDir, "replay.json"), "utf8"));
const NOT_RUN = { changed_logs: "not run", guard_removed: "not run" };
const ALL_REJECTED = { left: "rejected", refills: "rejected", Level: "rejected" };

function replaced(text, ...pairs) {
  return pairs.reduce((current, [before, after]) => {
    assert.equal(current.split(before).length, 2, `${before} is there once`);
    return current.replace(before, () => after);
  }, text);
}

let folders = 0;
function folderWith(files) {
  const folder = path.join(env.root, `folder-${++folders}`);
  fs.mkdirSync(folder);
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), content);
  return folder;
}

const decideWith = ({ driver = DRIVER, edit = EDIT, modelDir = guard.modelDir, ...config } = {}) => decide({
  modelDir, folder: folderWith({ "driver.mjs": driver, "edit.json": edit }), config: { ...CONFIG, ...config }, repo: repo.dir, commit: repo.head(),
});

const SCENARIO = "Math.floor(run / STEPS.length ** n)";
const repeating = (different) => replaced(DRIVER, [SCENARIO, `Math.floor(((run - 1) % ${different}) / STEPS.length ** n)`]);
const REFILL_STEP = '  { action: "Refill", inputs: {}, take: (account) => refill(account) },\n';
const FIRST_LINE = '  print({ run, action: "Init", inputs: {}, state: state() });\n';
const REFUSED_REFILL = '  print({ run, action: "Refill", inputs: {}, state: state(), refused: !refill(account) });\n';

function assertNotEstablished({ verdict, reason }, pattern) {
  assert.equal(verdict, "not established", String(reason));
  assert.match(reason, pattern);
}

test("P-2.1 fewer than 100 different runs are too few, however many were made", async () => {
  const few = await decideWith({ driver: repeating(99), runs: 150 });
  assertNotEstablished(few, /\b99\b/);
  assert.equal(few.facts.runs, 150);
  assert.equal(few.facts.different_runs, 99);
  assert.deepEqual(few.facts.controls, NOT_RUN);

  const enough = await decideWith({ driver: repeating(100), runs: 150 });
  assert.equal(enough.verdict, "agrees", enough.reason);
  assert.equal(enough.facts.different_runs, 100);

  const runs = guard.drive(99);
  const copyWith = (change) => [...runs, change(structuredClone(runs[50]))];
  const otherValue = copyWith((run) => { run[2].state.left += 1; return run; });
  const otherRefusal = copyWith((run) => { run[2].refused = !run[2].refused; return run; });
  const otherInput = copyWith((run) => { run[2].inputs = { amount: 9 }; return run; });
  assert.deepEqual([runs, otherValue, otherRefusal, otherInput].map(countDifferentRuns), [99, 99, 99, 100]);
});

test("runs with the same inputs are the same, whatever the order of their keys and of the members of their sets", () => {
  const run = (inputs) => [{ action: "Init", inputs: {}, state: {} }, { action: "Put", inputs, state: {} }];
  const inputs = { a: 1, b: { p: { $set: [1, 2] }, q: [1, 2] } };
  const same = { b: { q: [1, 2], p: { $set: [2, 1, 2] } }, a: 1 };
  const other = { a: 1, b: { p: { $set: [1, 2] }, q: [2, 1] } };
  assert.equal(countDifferentRuns([run(inputs), run(same)]), 1);
  assert.equal(countDifferentRuns([run(inputs), run(other)]), 2);
});

test("P-2.2 an action that no taken line shows is named, also when refused lines show it", async () => {
  const never = await decideWith({ driver: replaced(DRIVER, [REFILL_STEP, ""]) });
  const refusedOnly = await decideWith({ driver: replaced(DRIVER, [REFILL_STEP, ""], [FIRST_LINE, FIRST_LINE + REFUSED_REFILL]) });
  for (const result of [never, refusedOnly]) {
    assertNotEstablished(result, /\bRefill\b/);
    assert.doesNotMatch(result.reason, /\b(?:Spend|Done)\b/);
    assert.deepEqual(result.facts.controls, NOT_RUN);
  }
  assert.deepEqual(never.facts.actions.Refill, { taken: 0, refused: 0 });
  assert.deepEqual(refusedOnly.facts.actions.Refill, { taken: 0, refused: 120 });
});

test("P-2.3 a view without a variable that a rule reads is refused before the driver starts", async () => {
  const mark = path.join(env.root, "driver-started");
  const driver = `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(mark)}, "");\nprocess.exit(3);\n`;
  const missing = await decideWith({ driver, view: ["refills", "Level"] });
  assertNotEstablished(missing, /\bleft\b/);
  assert.equal(fs.existsSync(mark), false);
  assertNotEstablished(await decideWith({ driver }), /exit 3/);
  assert.equal(fs.existsSync(mark), true);
});

test("P-2.4 a run without a verdict is never a disagreement, and each cause has its own reason", async () => {
  const lastLine = "  print({ run, end: true });\n";
  const causes = [
    [{ driver: `${DRIVER}process.exitCode = 1;\n` }, /exit 1\b/],
    [{ driver: `${DRIVER}setInterval(() => {}, 1000);\n`, timeout_sec: 1 }, /did not end within 1 s/],
    [{ driver: `${DRIVER}console.log("done");\n` }, /line \d+ of the driver's output cannot be read/],
    [{ driver: replaced(DRIVER, [lastLine, "  if (run < runs) print({ run, end: true });\n"]) }, /run 2 of the driver has no end/],
    [{ driver: replaced(DRIVER, ["run <= runs", "run < runs"]) }, /made 1 runs and not the 2 asked for/],
    [{ driver: replaced(DRIVER, ["left: account.left, refills", "left: String(account.left), refills"]) }, /^no verdict: Error: /],
  ];
  for (const [change, pattern] of causes) {
    const result = await decideWith({ runs: 2, ...change });
    assertNotEstablished(result, pattern);
    assert.equal(result.facts.first_rejected, null);
    assert.deepEqual(result.facts.controls, NOT_RUN);
  }
});

test("P-2.5 a refused step that the model can take is a disagreement that names it", async () => {
  const driver = replaced(DRIVER, ["const taken = take(account);", "const taken = !(run === 5 && n === 0) && take(account);"]);
  const { verdict, reason, facts } = await decideWith({ driver, runs: 100 });
  assert.equal(verdict, "disagrees", reason);
  assert.equal(reason, 'run 5, line 2: the model can take Spend with {"amount":1}, which the code refused');
  assert.equal(facts.runs, 100);
  assert.equal(facts.different_runs, 100);
  for (const { taken } of Object.values(facts.actions)) assert.ok(taken > 0);
  assert.deepEqual(facts.first_rejected, { run: 5, line: 2 });
  assert.deepEqual(facts.controls, NOT_RUN);
});

test("a rejected run comes before too few runs, an action not shown and an edit that is not there", async () => {
  const driver = replaced(DRIVER, [REFILL_STEP, ""], ["print({ run, action, inputs,", "print({ run, action, inputs: run === 2 && n === 0 ? { amount: 2 } : inputs,"]);
  const folder = folderWith({ "driver.mjs": driver });
  const { verdict, reason, facts } = await decide({ modelDir: guard.modelDir, folder, config: { ...CONFIG, runs: 3 }, repo: repo.dir, commit: repo.head() });
  assert.equal(verdict, "disagrees", reason);
  assert.equal(reason, 'run 2, line 2: the model cannot take Spend with {"amount":2}');
  assert.equal(facts.different_runs, 3);
  assert.deepEqual(facts.first_rejected, { run: 2, line: 2 });
});

test("P-3.1 every name of the view needs a changed log that is rejected", async () => {
  const agreeing = await decide({ modelDir: guard.modelDir, folder: guard.conformanceDir, config: CONFIG, repo: repo.dir, commit: repo.head() });
  assert.equal(agreeing.verdict, "agrees", agreeing.reason);
  assert.equal(agreeing.reason, null);
  assert.equal(agreeing.facts.runs, 120);
  assert.equal(agreeing.facts.different_runs, 120);
  assert.deepEqual(Object.keys(agreeing.facts.actions).sort(), ["Refill", "Spend"]);
  const { changed_logs, guard_removed } = agreeing.facts.controls;
  assert.deepEqual(changed_logs, ALL_REJECTED);
  assert.equal(guard_removed.outcome, "rejected");
  assert.equal(guard_removed.runs, 20);
  assert.ok(guard_removed.rejected > 0);
  assert.equal(agreeing.facts.checker.jar, process.env.TLA2TOOLS_JAR);
  assert.match(agreeing.facts.checker.java, /version/);

  const files = Object.fromEntries(fs.readdirSync(guard.modelDir).map((name) => [name, fs.readFileSync(path.join(guard.modelDir, name), "utf8")]));
  const anyMood = ` /\\ mood' \\in {"calm", "angry"}`;
  const modelDir = folderWith({
    ...files,
    "Budget.tla": replaced(files["Budget.tla"],
      ["VARIABLES left, refills", "VARIABLES left, refills, mood"],
      ["vars == <<left, refills>>", "vars == <<left, refills, mood>>"],
      ["Init == left = Limit /\\ refills = 0", 'Init == left = Limit /\\ refills = 0 /\\ mood = "calm"'],
      ["/\\ UNCHANGED refills", `/\\ UNCHANGED refills${anyMood}`],
      ["/\\ refills' = refills + 1", `/\\ refills' = refills + 1${anyMood}`]),
  });
  const driver = replaced(DRIVER,
    ["  const account = open();\n", "  const account = open();\n  let steps = 0;\n"],
    ["Level: level(account) });", 'Level: level(account), mood: steps < 3 ? "calm" : "angry" });'],
    ["const taken = take(account);", "const taken = take(account);\n    if (taken) steps += 1;"],
    [FIRST_LINE, FIRST_LINE + REFUSED_REFILL]);
  const free = await decideWith({ modelDir, driver, view: [...CONFIG.view, "mood"] });
  assertNotEstablished(free, /\bmood\b/);
  assert.doesNotMatch(free.reason, /\b(?:left|refills|Level)\b/);
  assert.deepEqual(free.facts.controls, { changed_logs: { ...ALL_REJECTED, mood: "accepted" }, guard_removed: "not run" });
});

test("the changed value stands on the first line between two equal ones, else on the first line of all", () => {
  const runOf = (...values) => values.map((x) => ({ action: "Step", inputs: {}, state: { x, y: 0 } }));
  const changedIn = (runs) => changedLogs(runs, "x").map((run) => run.map((line) => line.state.x));
  assert.deepEqual(changedIn([runOf(1, 2, 2), runOf(5, 6, 6, 6, 6)]), [[5, 6, 1, 6, 6]]);
  assert.deepEqual(changedIn([runOf(1, 2, 3), runOf(4, 5)]), [[2, 2, 3]]);
  assert.deepEqual(changedIn([runOf("none", 3, 3, 3)]), [["none", 3, 4, 3]]);
  const only = (value) => changedIn([runOf(value, value, value)])[0][1];
  assert.equal(only(false), true);
  assert.equal(only(true), false);
  assert.equal(only(7), 8);
  assert.match(only("ok"), /^ok[a-z]$/i);
  assert.deepEqual(only([[], 1, 2]), [[], 2, 2]);
  assert.deepEqual(only({ a: { $set: [] }, b: { $set: [1, 5] } }), { a: { $set: [] }, b: { $set: [2, 5] } });
  assert.throws(() => only([]), /\bx\b/);

  const refusedFirst = runOf(1, 1, 1, 1, 1);
  refusedFirst[1].refused = true;
  assert.deepEqual(changedIn([refusedFirst]), [[1, 2, 1, 1, 1], [1, 1, 2, 1, 1]]);
});

test("P-3.2 an edit that changes no behaviour does not show that the replay can fail", async () => {
  const edit = JSON.stringify({ edits: [{ file: "src/spend.mjs", before: "account.left -= amount;", after: "account.left = account.left - amount;" }] });
  const result = await decideWith({ edit });
  assertNotEstablished(result, /no run without the guard was rejected/);
  assert.deepEqual(result.facts.controls, { changed_logs: ALL_REJECTED, guard_removed: { outcome: "accepted", runs: 20, rejected: 0 } });
});

test("P-3.3 an edit that is refused, or after which the driver crashes, is no control that passed", async () => {
  const guardLine = "if (amount > account.left) return false;";
  const edits = [
    [{ file: "src/refill.mjs", before: "account.left", after: "account.rest" }, /found more than once/],
    [{ file: "src/spend.mjs", before: "no such text", after: "" }, /not found/],
    [{ file: "src/other.mjs", before: "other = 1", after: "other = 2" }, /src\/other\.mjs.*Coverage\.json/],
    [{ file: "test/spend.test.mjs", before: "amount = 1", after: "amount = 2" }, /test file/],
    [{ file: "src/spend.mjs", before: guardLine, after: 'throw new Error("no guard");' }, /exit 1\b.*no guard/],
  ];
  for (const [edit, pattern] of edits) {
    const result = await decideWith({ edit: JSON.stringify({ edits: [edit] }) });
    assertNotEstablished(result, pattern);
    assert.match(result.reason, /\bedit\b/);
    assert.deepEqual(result.facts.controls, { changed_logs: ALL_REJECTED, guard_removed: { outcome: "no verdict", runs: 0, rejected: 0 } });
  }
});

test("what is missing or has another shape is not established, with a reason that names it", async () => {
  const request = { modelDir: guard.modelDir, folder: guard.conformanceDir, config: CONFIG, repo: repo.dir, commit: repo.head() };
  assertNotEstablished(await decide({ ...request, modelDir: folderWith({}) }), /Normal\.cfg/);
  assertNotEstablished(await decide({ ...request, folder: path.join(env.root, "nowhere") }), /nowhere/);
  assertNotEstablished(await decide({ ...request, config: { ...CONFIG, view: "left refills Level" } }), /view/);
  assertNotEstablished(await decide({ ...request, config: undefined }), /view/);
  assertNotEstablished(await decide(), /modelDir/);
  assertNotEstablished(await decide({ ...request, folder: folderWith({ "driver.mjs": DRIVER }) }), /edit\.json/);
});

test("the driver's files are all but the view, the edit and the results", () => {
  const folder = folderWith({ "driver.mjs": "", "replay.json": "", "edit.json": "", "results.mjs": "" });
  for (const name of ["results/1.json", "lib/edit.json"]) {
    fs.mkdirSync(path.dirname(path.join(folder, name)));
    fs.writeFileSync(path.join(folder, name), "");
  }
  assert.deepEqual(driverFilesOf(folder), { folder, names: ["driver.mjs", "lib/edit.json", "results.mjs"] });
});
