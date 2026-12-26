import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-replay-verdict-");
after(env.cleanup);

const { changedLogs, countDifferentRuns, countRejectedByEdit, decide, driverFilesOf } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/replay-verdict.mjs"));
const { countStates } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/replay-trace.mjs"));

const guard = createReplayGuard(path.join(env.root, "repo"));
const { repo } = guard;
fs.writeFileSync(path.join(repo.dir, "src/other.mjs"), "export const other = 1;\n");
fs.mkdirSync(path.join(repo.dir, "test"));
fs.writeFileSync(path.join(repo.dir, "test/spend.test.mjs"), "const amount = 1;\n");
repo.git("add", ".");
repo.git("commit", "-qm", "Add a file no item covers and a test");

const DRIVER = fs.readFileSync(path.join(guard.conformanceDir, "driver.mjs"), "utf8");
const EDIT = fs.readFileSync(path.join(guard.conformanceDir, "edit.json"), "utf8");
const NEUTRAL_EDIT = JSON.stringify({ edits: [{ file: "src/spend.mjs", before: "account.left -= amount;", after: "account.left = account.left - amount;" }] });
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

const MODEL_FILES = Object.fromEntries(fs.readdirSync(guard.modelDir).map((name) => [name, fs.readFileSync(path.join(guard.modelDir, name), "utf8")]));

const modelWithMood = ({ first, spend, refill = spend }) => folderWith({
  ...MODEL_FILES,
  "Budget.tla": replaced(MODEL_FILES["Budget.tla"],
    ["VARIABLES left, refills", "VARIABLES left, refills, mood"],
    ["vars == <<left, refills>>", "vars == <<left, refills, mood>>"],
    ["Overdrawn == left < 0", "Overdrawn == left < 0\nAngry == mood\nCalm == ~mood"],
    ["Init == left = Limit /\\ refills = 0", `Init == left = Limit /\\ refills = 0 /\\ mood = ${first}`],
    ["/\\ UNCHANGED refills", `/\\ UNCHANGED refills /\\ ${spend}`],
    ["/\\ refills' = refills + 1", `/\\ refills' = refills + 1 /\\ ${refill}`]),
});

const driverWithMood = ({ refusals = 0, afterRefill = "!mood" } = {}) => `${DRIVER.slice(0, DRIVER.indexOf("const STEPS ="))}
const runs = Number(process.argv[process.argv.indexOf("--runs") + 1]);
for (let run = 1; run <= runs; run++) {
  const account = open();
  let mood = false;
  const print = (line) => console.log(JSON.stringify({ run, ...line }));
  const log = (action, inputs, taken) => print({ action, inputs, state: { ...account, Level: level(account), mood, Angry: mood, Calm: !mood }, refused: !taken });
  const spendAmount = (amount) => {
    const taken = spend(account, amount);
    if (taken) mood = !mood;
    log("Spend", { amount }, taken);
  };
  const refillAccount = () => {
    const taken = refill(account);
    if (taken) mood = ${afterRefill};
    log("Refill", {}, taken);
  };
  log("Init", {}, true);
  for (let n = 0; n < ${refusals}; n++) refillAccount();
  spendAmount(3);
  spendAmount(2);
  for (const group of [2, 1, 0]) {
    refillAccount();
    for (const n of [0, 1]) spendAmount(1 + Math.floor((run - 1) / 3 ** (2 * group + n)) % 3);
  }
  if (account.left === 0) log("Done", {}, true);
  print({ end: true });
}
`;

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

  const modelDir = modelWithMood({ first: '"calm"', spend: `mood' \\in {"calm", "angry"}` });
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

test("P-3.1 a boolean that every action leaves free is named, though the first line, refused steps and an idle step fix it", async () => {
  const modelDir = modelWithMood({ first: "FALSE", spend: "mood' \\in BOOLEAN" });
  for (const refusals of [0, 2]) {
    const result = await decideWith({ modelDir, driver: driverWithMood({ refusals }), view: [...CONFIG.view, "mood"] });
    assertNotEstablished(result, /\bmood\b/);
    assert.doesNotMatch(result.reason, /\b(?:left|refills|Level)\b/);
    assert.deepEqual(result.facts.controls, { changed_logs: { ...ALL_REJECTED, mood: "accepted" }, guard_removed: "not run" });
  }
});

test("P-3.1 a free variable is named also when the view has definitions that read it", async () => {
  const modelDir = modelWithMood({ first: "FALSE", spend: "mood' \\in BOOLEAN" });
  const beside = await decideWith({ modelDir, driver: driverWithMood(), view: [...CONFIG.view, "mood", "Angry"] });
  assertNotEstablished(beside, /\bmood\b/);
  assert.equal(beside.facts.controls.changed_logs.mood, "accepted");

  const instead = await decideWith({ modelDir, driver: driverWithMood(), view: [...CONFIG.view, "Angry", "Calm"] });
  assertNotEstablished(instead, /\bAngry, Calm\b/);
  assert.deepEqual(instead.facts.controls.changed_logs, { ...ALL_REJECTED, Angry: "accepted", Calm: "accepted" });
});

test("a name that one action fixes and another leaves free is rejected", async () => {
  const modelDir = modelWithMood({ first: "FALSE", spend: "mood' \\in BOOLEAN", refill: "mood' = FALSE" });
  const { verdict, reason, facts } = await decideWith({ modelDir, driver: driverWithMood({ afterRefill: "false" }), view: [...CONFIG.view, "mood"] });
  assert.equal(verdict, "agrees", reason);
  assert.deepEqual(facts.controls.changed_logs, { ...ALL_REJECTED, mood: "rejected" });
});

test("P-3.1 a name that one action chooses freely and the others keep does not stand in the way of an agreement", async () => {
  const modelDir = modelWithMood({ first: "FALSE", spend: "mood' \\in BOOLEAN", refill: "UNCHANGED mood" });
  const { verdict, reason, facts } = await decideWith({ modelDir, driver: driverWithMood({ afterRefill: "mood" }), view: [...CONFIG.view, "mood"] });
  assert.equal(verdict, "agrees", reason);
  assert.deepEqual(facts.controls.changed_logs, { ...ALL_REJECTED, mood: "rejected" });
});

test("P-3.1 a free record that has other fields at first, and a free text that the code never changes, are named", async () => {
  const free = `wide' \\in [ready: BOOLEAN] /\\ narrow' \\in [ready: BOOLEAN, healthy: BOOLEAN] /\\ tone' \\in {"calm", "angry"}`;
  const modelDir = folderWith({
    ...MODEL_FILES,
    "Budget.tla": replaced(MODEL_FILES["Budget.tla"],
      ["VARIABLES left, refills", "VARIABLES left, refills, wide, narrow, tone"],
      ["vars == <<left, refills>>", "vars == <<left, refills, wide, narrow, tone>>"],
      ["Init == left = Limit /\\ refills = 0", `Init == left = Limit /\\ refills = 0 /\\ wide = [ready |-> FALSE, tag |-> "init"] /\\ narrow = [ready |-> FALSE] /\\ tone = "calm"`],
      ["/\\ UNCHANGED refills", `/\\ UNCHANGED refills /\\ ${free}`],
      ["/\\ refills' = refills + 1", `/\\ refills' = refills + 1 /\\ ${free}`]),
  });
  const driver = replaced(DRIVER,
    ["  const account = open();\n", '  const account = open();\n  let wide = { ready: false, tag: "init" };\n  let narrow = { ready: false };\n'],
    ["Level: level(account) });", 'Level: level(account), wide, narrow, tone: "calm" });'],
    ["const taken = take(account);", "const taken = take(account);\n    if (taken) [wide, narrow] = [{ ready: !wide.ready }, { ready: !narrow.ready, healthy: true }];"]);
  const result = await decideWith({ modelDir, driver, view: [...CONFIG.view, "wide", "narrow", "tone"] });
  assertNotEstablished(result, /\bwide, narrow, tone\b/);
  assert.doesNotMatch(result.reason, /\b(?:left|refills|Level)\b/);
  assert.deepEqual(result.facts.controls, {
    changed_logs: { ...ALL_REJECTED, wide: "accepted", narrow: "accepted", tone: "accepted" }, guard_removed: "not run",
  });
});

test("the states that fit a run are counted per line, and only its last line is compared without the names left out", () => {
  const modelDir = modelWithMood({ first: "FALSE", spend: "mood' \\in BOOLEAN", refill: "UNCHANGED mood" });
  const line = (action, inputs, left, refills, mood) => ({ action, inputs, state: { left, refills, mood, Angry: mood } });
  const spent = [line("Init", {}, 4, 0, false), line("Spend", { amount: 1 }, 3, 0, true)];
  const wrongMood = [...spent, line("Refill", {}, 4, 1, false)];
  const wrongEarlier = [spent[0], line("Spend", { amount: 1 }, 2, 0, true), line("Refill", {}, 4, 1, true)];
  const view = ["left", "refills", "mood", "Angry"];
  const cases = [
    [spent, [], [1, 1]],
    [spent, ["mood"], [1, 1]],
    [spent, ["mood", "Angry"], [1, 2]],
    [spent, view, [1, 2]],
    [wrongMood, [], [1, 1, 0]],
    [wrongMood, ["Angry"], [1, 1, 0]],
    [wrongMood, ["mood", "Angry"], [1, 1, 1]],
    [wrongEarlier, view, [1, 0, 0]],
  ];
  const counted = countStates(modelDir, cases.map(([run]) => run), view, cases.map(([, leftOut]) => leftOut));
  assert.equal(counted.reason, undefined);
  assert.deepEqual(counted.runs, cases.map(([, , states]) => states));
  assert.match(countStates(modelDir, [spent], view, [["Calm"]]).reason, /\bCalm\b/);
  assert.match(countStates(modelDir, [spent], view, []).reason, /every run/);
});

test("a changed log ends with a taken line of its action, the first that kept the value, else the first of all", () => {
  const line = (action, x, more) => ({ action, inputs: {}, state: { x, y: 0 }, ...more });
  const refused = { refused: true };
  const runOf = (...values) => values.map((x, n) => line(n === 0 ? "Init" : "Step", x));
  const changedIn = (runs, actions = ["Step"]) => changedLogs(runs, "x", actions).map((run) => run.map(({ state }) => state.x));
  assert.deepEqual(changedIn([runOf(1, 2, 3), runOf(5, 6, 6, 6, 6)]), [[5, 6, 1]]);
  assert.deepEqual(changedIn([runOf(1, 2, 3), runOf(4, 5)]), [[1, 1]]);
  assert.deepEqual(changedIn([runOf("none", 3, 3, 3)]), [["none", 3, 4]]);

  const twoActions = [
    [line("Init", 1), line("Put", 1, refused), line("Put", 2), line("Take", 3), line("Put", 3, refused), line("Take", 3), line("Take", 4)],
    [line("Init", 1), line("Drop", 1, refused)],
  ];
  assert.deepEqual(changedIn(twoActions, ["Put", "Take", "Drop"]), [[1, 1, 1], [1, 1, 2, 3, 3, 1]]);
  assert.deepEqual(changedLogs(twoActions, "x", ["Put"]), [[...twoActions[0].slice(0, 2), line("Put", 1)]]);

  const only = (value) => changedIn([runOf(value, value, value)])[0][1];
  assert.equal(only(false), true);
  assert.equal(only(true), false);
  assert.equal(only(7), 8);
  assert.match(only("ok"), /^ok[a-z]$/i);
  assert.deepEqual(only([[], 1, 2]), [[], 2, 2]);
  assert.deepEqual(only({ a: { $set: [] }, b: { $set: [1, 5] } }), { a: { $set: [] }, b: { $set: [2, 5] } });
  assert.throws(() => only([]), /\bx\b/);
});

test("P-3.2 an edit that changes no behaviour does not show that the replay can fail", async () => {
  const result = await decideWith({ edit: NEUTRAL_EDIT });
  assertNotEstablished(result, /no run without the guard was rejected/);
  assert.deepEqual(result.facts.controls, { changed_logs: ALL_REJECTED, guard_removed: { outcome: "accepted", runs: 20, rejected: 0 } });
});

const strict = createReplayGuard(path.join(env.root, "strict-repo"));
const strictCode = path.join(strict.repo.dir, "src/spend.mjs");
const FUNDS_CHECK = "  if (amount > account.left)";
fs.writeFileSync(strictCode, replaced(fs.readFileSync(strictCode, "utf8"), [FUNDS_CHECK, `  if (account.refills >= 3) return false;\n${FUNDS_CHECK}`]));
strict.repo.git("commit", "-qam", "Refuse spending after the third refill");

const decideStrict = ({ choosesWhen, edit }) => decide({
  modelDir: strict.modelDir,
  folder: folderWith({
    "driver.mjs": replaced(DRIVER,
      ["  for (let n = 0; n < STEPS_PER_RUN; n++) {", `  const chosen = ${choosesWhen} ? [1, 3, 1, 3, 1, 3, 1] : null;\n  for (let n = 0; n < (chosen?.length ?? STEPS_PER_RUN); n++) {`],
      [`STEPS[${SCENARIO} % STEPS.length]`, `STEPS[chosen?.[n] ?? ${SCENARIO} % STEPS.length]`]),
    "edit.json": edit,
  }),
  config: CONFIG, repo: strict.repo.dir, commit: strict.repo.head(),
});

test("P-3.2 a run that is rejected without the guard and was not made with it does not count", async () => {
  const edit = JSON.stringify({ edits: [{ file: "src/spend.mjs", before: "spend(account, amount) {", after: "spend(account, amount, options) {" }] });
  const result = await decideStrict({ choosesWhen: "runs === 20 && run === 1 && spend.length === 3", edit });
  assertNotEstablished(result, /rejected without the guard asked for other steps than the runs with it/);
  assert.equal(result.facts.first_rejected, null);
  assert.deepEqual(result.facts.controls, { changed_logs: ALL_REJECTED, guard_removed: { outcome: "no verdict", runs: 20, rejected: 0 } });
});

test("P-3.2 a rejected run counts when the run of its number with the guard asked for the same steps up to that line", () => {
  const line = (action, inputs = {}, more = {}) => ({ action, inputs, state: { x: 0 }, ...more });
  const put = (a) => line("Put", { a, b: 1 });
  const run = [line("Init"), put(1), put(2), put(3)];
  const count = (withGuard, rejectedAt = 3) => countRejectedByEdit([run], [rejectedAt], [withGuard]);
  assert.equal(count(run), 1);
  assert.equal(count([line("Init"), put(1), line("Put", { b: 1, a: 2 }, { refused: true, state: { x: 9 } }), put(7)]), 1);
  assert.equal(count(run.slice(0, 3)), 1);
  assert.equal(count(run.slice(0, 2)), 0);
  assert.equal(count([line("Init"), put(1), put(9), put(3)]), 0);
  assert.equal(count([line("Init"), put(9), put(2), put(3)]), 0);
  assert.equal(count([line("Init"), put(1), line("Take", { a: 2, b: 1 }), put(3)]), 0);
  assert.equal(count(run, null), 0);
  const other = [line("Init"), put(9)];
  assert.equal(countRejectedByEdit([run, other], [3, null], [other, run]), 0);
  assert.equal(countRejectedByEdit([run, other, run], [3, 2, 3], [run, other, other]), 2);
});

test("P-3.2 a rejected run that the control also makes on the unedited code is a disagreement, whatever the edit does", async () => {
  const { verdict, reason, facts } = await decideStrict({ choosesWhen: "runs === 20 && run === 1", edit: NEUTRAL_EDIT });
  assert.equal(verdict, "disagrees", String(reason));
  assert.match(reason, /^run 1, line 8: the model can take Spend with \{"amount":1\}, which the code refused\b.*\bone of the 20 runs made on the unedited code for the control$/);
  assert.deepEqual(facts.first_rejected, { run: 1, line: 8 });
  assert.equal(facts.runs, 120);
  assert.deepEqual(facts.controls, { changed_logs: ALL_REJECTED, guard_removed: "not run" });
});

test("a driver that does not complete the control's runs on the unedited code is no control that passed", async () => {
  const loop = "for (let run = 1; run <= runs; run++) {\n";
  const result = await decideWith({ driver: replaced(DRIVER, [loop, `if (runs === 20) process.exit(3);\n${loop}`]) });
  assertNotEstablished(result, /unedited code.*exit 3\b/);
  assert.deepEqual(result.facts.controls, { changed_logs: ALL_REJECTED, guard_removed: "not run" });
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
