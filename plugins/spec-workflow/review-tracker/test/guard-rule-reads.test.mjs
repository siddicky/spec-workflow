import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { cleanChildEnv, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

let env;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => env.cleanup());
env = setupTestEnv("rt-guard-reads-");

const SCRIPTS = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
const { ruleReads, changedDefinitions, changedModules, switchUses } = await import(pathToFileURL(path.join(SCRIPTS, "rule-reads.mjs")));
const { readModel } = await import(pathToFileURL(path.join(SCRIPTS, "replay-trace.mjs")));

const PINNED_JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const OVERDRAWN = "Overdrawn == left < 0";
const SWITCHED = "Overdrawn == ~CheckFunds /\\ left < 0";
const WARNING = "Overdrawn in Budget.tla uses CheckFunds, which switches the guard off; the rule may hold for that reason alone";

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

const stubBin = path.join(env.root, "stub-bin");
fs.mkdirSync(stubBin);
const stub = (name, body) => fs.writeFileSync(path.join(stubBin, name), `#!/bin/sh\n${body}`, { mode: 0o755 });
stub("sha256sum", `echo "${PINNED_JAR_SHA256}  $1"\n`);
stub("java", `if [ "$1" = "-version" ]; then echo 'openjdk version "21.0.1" 2023-10-17' >&2; exit 0; fi
echo started >> "$CHECKER_LOG"
violated() {
  printf '%s\\n' "Error: Invariant $1 is violated." "Error: The behavior up to this point is:" \\
    "State 1: <Initial predicate>" '/\\ left = 4' "" \\
    "3 states generated, 2 distinct states found, 1 states left on queue." "Finished in 00s"
  exit 12
}
case " $* " in
  *" Witness.cfg "*) violated NotWitness ;;
  *" Broken.cfg "*) violated NeverOverdrawn ;;
esac
[ "$NORMAL" = violation ] && violated NeverOverdrawn
printf '%s\\n' "Model checking completed. No error has been found." \\
  "3 states generated, 2 distinct states found, 0 states left on queue." "Finished in 00s"
`);
const stubJar = path.join(env.root, "tla2tools.jar");
fs.writeFileSync(stubJar, "not a real jar\n");

function editFile(file, from, to) {
  const text = fs.readFileSync(file, "utf8");
  assert.equal(text.split(from).length, 2, `${file} does not hold once: ${from}`);
  fs.writeFileSync(file, text.replace(from, () => to));
}

let guards = 0;
function makeGuard() {
  const root = path.join(env.root, `guard-${++guards}`);
  const guard = createReplayGuard(path.join(root, "repo"));
  const { repo, specsDir, modelDir } = guard;
  const entryDir = path.join(specsDir, "demo.guards.evidence", "KI-1");
  const checkerLog = path.join(root, "checker.log");
  const fastImport = (contents, { onto = "", after }) => {
    const file = path.relative(repo.dir, path.join(modelDir, "Budget.tla"));
    const stream = contents.map((content, n) => `commit refs/heads/older
committer t <t@example.invalid> ${after + n} +0000
data 0
${n === 0 ? onto : ""}M 100644 inline ${file}
data ${Buffer.byteLength(content)}
${content}
`).join("");
    const imported = spawnSync("git", ["fast-import", "--quiet"], { cwd: repo.dir, input: stream, env: cleanChildEnv() });
    assert.equal(imported.status, 0, String(imported.stderr));
  };
  const attempts = () => (fs.existsSync(entryDir) ? fs.readdirSync(entryDir).sort() : []);
  const resultFile = (attempt) => path.join(entryDir, attempt, "result.json");
  return {
    modelDir,
    fastImport,
    budget: () => fs.readFileSync(path.join(modelDir, "Budget.tla"), "utf8"),
    commit() {
      repo.git("add", "-f", ".claude");
      repo.git("commit", "-qm", "Change the model");
    },
    edit: (file, from, to) => editFile(path.join(modelDir, file), from, to),
    dropCoverage: () => fs.rmSync(path.join(modelDir, "Coverage.json")),
    section: () => fs.readFileSync(path.join(specsDir, "demo.guards.md"), "utf8"),
    forgetReads({ files = false, bounds = false, rules = false } = {}) {
      const file = resultFile(attempts().at(-1));
      const result = JSON.parse(fs.readFileSync(file, "utf8"));
      delete result.rule_reads;
      if (files) delete result.model;
      if (bounds) delete result.bounds_without_comments;
      if (rules) result.property.rules = [];
      fs.writeFileSync(file, JSON.stringify(result));
      return attempts().at(-1);
    },
    async record({ token, violation = false, preload, extraEnv = {} } = {}) {
      fs.rmSync(checkerLog, { force: true });
      const before = attempts();
      const childEnv = cleanChildEnv({
        PATH: `${stubBin}${path.delimiter}${process.env.PATH}`,
        TLA2TOOLS_JAR: stubJar,
        CHECKER_LOG: checkerLog,
        NORMAL: violation ? "violation" : "",
        ...extraEnv,
      });
      for (const name of ["TLC_CMD", "TLC_FORCE_CONTAINER", "GUARD_RECORD_NOW"]) delete childEnv[name];
      const args = [...(preload ? ["--import", pathToFileURL(preload).href] : []), path.join(SCRIPTS, "guard-record.mjs"), specsDir, "demo", "KI-1", modelDir, "--commit", repo.head()];
      if (token) args.push("--approve-property", token, "--go", "Approved");
      const { exit, output, errors } = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, { env: childEnv });
        let text = "";
        let errorText = "";
        child.stdout.on("data", (chunk) => { text += chunk; });
        child.stderr.on("data", (chunk) => { text += chunk; errorText += chunk; });
        child.on("error", reject);
        child.on("close", (code) => resolve({ exit: code, output: text, errors: errorText }));
      });
      const added = attempts().filter((name) => !before.includes(name));
      const result = added.length ? JSON.parse(fs.readFileSync(resultFile(added[0]), "utf8")) : null;
      return { exit, output, errors, result, started: fs.existsSync(checkerLog) };
    },
  };
}

function assertPassed(recorded) {
  assert.equal(recorded.result?.outcome, "pass", recorded.output);
  assert.equal(recorded.started, true);
}

function assertBlocked(recorded, what, bounds = "") {
  assert.equal(recorded.exit, 2, recorded.output);
  assert.equal(recorded.started, false, "the checker must not be started");
  assert.equal(recorded.result.reads_approval, undefined, recorded.output);
  const [, reason, token] = /^(.*) \(approve with --approve-property ([0-9a-f]{64}) --go "<the operator's words>"\)$/.exec(recorded.result.reason) ?? [];
  assert.equal(reason, `property changed; not approved: ${what}${bounds}`, recorded.output);
  return token;
}

const assertWarned = (recorded, guard) => {
  assert.ok(recorded.errors.includes(`guard-record: KI-1 warning: ${WARNING}\n`), recorded.output);
  assert.ok(guard.section().includes(`\n- Warning: ${WARNING}\n`), guard.section());
};

let models = 0;
/** The model folder of a Budget guard of its own, with `Overdrawn` and what stands before it replaced. */
function budgetFolder(overdrawn, edits = []) {
  const source = createReplayGuard(path.join(env.root, `source-${++models}`)).modelDir;
  editFile(path.join(source, "Budget.tla"), OVERDRAWN, overdrawn);
  for (const [from, to] of edits) editFile(path.join(source, "Budget.tla"), from, to);
  return source;
}

const budgetModel = (overdrawn, edits) => ruleReads(budgetFolder(overdrawn, edits), ["NeverOverdrawn"]);

const failingFs = path.join(env.root, "failing-fs.mjs");
fs.writeFileSync(failingFs, `import fs from "node:fs";
import path from "node:path";
const name = process.env.FAIL_FS;
const real = fs[name];
fs[name] = (target, ...rest) => {
  const result = real(target, ...rest);
  const folder = name === "writeFileSync" ? path.dirname(String(target)) : String(target);
  if (path.basename(folder).startsWith("guard-reads-")) throw new Error("injected " + name);
  return result;
};
`);

function changedNames(was, now) {
  const [before, after] = [was, now].map((text) => budgetModel(text));
  assert.deepEqual([before.problem, after.problem], [null, null]);
  return changedDefinitions(before.definitions, after.definitions).map((d) => d.name);
}

const lines = (...text) => text.join("\n");
const ON_NAME_LINE = lines("Overdrawn == /\\ left < 0", "             /\\ refills >= 0");
const AFTER_ALWAYS = lines("Overdrawn == []", "    /\\ left < 0", "    /\\ refills >= 0");
const SAME = {
  "a line moved across an infix junction after a postfix operator": [
    lines("Overdrawn == left^+ /\\ refills", "    >= 0"), lines("Overdrawn == left^+", "                    /\\ refills >= 0"),
  ],
  "a definition that only a field read from a record is named after": [
    lines("Bad == 1", "Overdrawn == left.Bad < 0"), lines("Bad == 2", "Overdrawn == left.Bad < 0"),
  ],
  "a definition that only a later key of a record is named after": [
    lines("Bad == 1", "Overdrawn == [a |-> left, Bad |-> 0]"), lines("Bad == 2", "Overdrawn == [a |-> left, Bad |-> 0]"),
  ],
  "a definition that only a key of a set of records is named after": [
    lines("Bad == 1", "Overdrawn == left \\in [Bad : {0}]"), lines("Bad == 2", "Overdrawn == left \\in [Bad : {0}]"),
  ],
  "an item indented by a tab and the same column written with spaces": [
    "Overdrawn ==\t/\\ left < 0\n\t\t/\\ refills >= 0", "Overdrawn ==    /\\ left < 0\n                /\\ refills >= 0",
  ],
  "a tab before the name, measured on the line of the first bullet": [
    `\t${ON_NAME_LINE.replace("\n", "\n        ")}`, `        ${ON_NAME_LINE.replace("\n", "\n        ")}`,
  ],
};
const DIFFERENT = {
  "an item one column right of a first bullet on the name's line": [ON_NAME_LINE, ON_NAME_LINE.replace("\n", "\n ")],
  "an item one column left of a first bullet on the name's line": [ON_NAME_LINE, ON_NAME_LINE.replace("\n ", "\n")],
  "an item moved in a list that follows []": [AFTER_ALWAYS, AFTER_ALWAYS.replace("\n    /\\ refills", "\n     /\\ refills")],
  "a moved \\lor item": [ON_NAME_LINE, ON_NAME_LINE.replace("\n             ", "\n              ")]
    .map((text) => text.replaceAll("/\\", "\\lor")),
  "a changed string": ['Overdrawn == Level = "low"', 'Overdrawn == Level = "ok "'],
  "a definition read through a name glued to \\intersect": [
    lines("Bad == {-1}", "Overdrawn == {left} \\intersectBad"), lines("Bad == {-2}", "Overdrawn == {left} \\intersectBad"),
  ],
  "a definition read after a set difference written without a space": [
    lines("Bad == {-1}", "Overdrawn == {left} \\Bad"), lines("Bad == {-2}", "Overdrawn == {left} \\Bad"),
  ],
  "a definition read as the subscript of a step": [
    lines("Bad == left", "Overdrawn == [left < 0]_Bad"), lines("Bad == -left", "Overdrawn == [left < 0]_Bad"),
  ],
  "a definition read after ..": [
    lines("Bad == 1", "Overdrawn == left \\in 0..Bad"), lines("Bad == 2", "Overdrawn == left \\in 0..Bad"),
  ],
  "a definition read through a fairness condition glued to \\land": [
    lines("Bad == left", "Overdrawn == TRUE \\landWF_Bad(left < 0)"), lines("Bad == -left", "Overdrawn == TRUE \\landWF_Bad(left < 0)"),
  ],
  "an item moved in a list right after IF": [
    lines("Overdrawn == IF /\\ left < 0", "                /\\ refills >= 0 THEN TRUE ELSE FALSE"),
    lines("Overdrawn == IF /\\ left < 0", "                 /\\ refills >= 0 THEN TRUE ELSE FALSE"),
  ],
};

const LISTS = [
  "Floor == 0",
  "Overdrawn == \\/ /\\ left < Floor \\* mirrors: src/spend.mjs:3",
  "                /\\ refills >= 0",
  "             \\/ left > Limit",
].join("\n");
const indented = (text) => text.replace(/^/gm, "  ");
const HARMLESS = {
  "a changed mirrors: line": [LISTS.replace("spend.mjs:3", "spend.mjs:1207")],
  "a block comment and a blank line": [LISTS.replace("refills >= 0", "refills >= 0 (* a\n note *)\n")],
  "the definition moved two columns to the right": [`Floor == 0\n${indented(LISTS.slice("Floor == 0\n".length))}`],
  "a changed guard of the step Spend": [LISTS, [["amount <= left", "amount < left"]]],
};

const writeModules = (dir, modules) => {
  for (const [name, body] of Object.entries(modules)) {
    fs.writeFileSync(path.join(dir, `${name}.tla`), lines(`---- MODULE ${name} ----`, body, "====", ""));
  }
};
const READS_FLOOR = "Overdrawn == left < Floor";
const TWO_MEANINGS = {
  "Floor is defined in PolicyA.tla and PolicyB.tla": [READS_FLOOR, { PolicyA: "  Floor == 0", PolicyB: "  Floor == 1" }],
  "Floor is defined in Extra.tla and Rules.tla": [READS_FLOOR, { Extra: "  Floor == 1" }, "Floor == 0\n"],
  "Floor is defined in Policy.tla and declared as a variable": [READS_FLOOR, { Policy: "  Floor == 0", Extra: "VARIABLE Floor" }],
  "Floor is defined in Policy.tla and declared as a constant": [READS_FLOOR, { Policy: "  Floor == 0", Extra: "CONSTANT Floor" }],
  "CheckFunds is declared as a constant and declared as a variable": [SWITCHED, { Extra: "VARIABLE CheckFunds" }],
  "Len is defined in Policy.tla and in a standard module": ["Overdrawn == left < Len(<<left>>)", { Policy: "  Len(s) == 0" }],
  "Floor is defined in Budget.tla and set by Normal.cfg": [`Floor == 0\n${READS_FLOOR}`, {}, "", ["Floor"]],
  "NeverOverdrawn is defined in Extra.tla and Rules.tla": [OVERDRAWN, { Extra: "  NeverOverdrawn == TRUE" }],
};

const LIB_POLICY = "lib/Policy.tla";
const writeLibPolicy = (modelDir, body = "Spare == 0") => {
  fs.mkdirSync(path.join(modelDir, "lib"), { recursive: true });
  fs.writeFileSync(path.join(modelDir, LIB_POLICY), lines("---- MODULE Policy ----", body, "====", ""));
};
const STANDARD_MODULES = "Bags, FiniteSets, Integers, Naturals, Randomization, RealTime, Reals, Sequences, TLC, Toolbox";

describe("what a rule reads", { concurrency: 4 }, () => {
  test("P-1.1 a changed definition that the rule reads is named and needs approval", async () => {
    const guard = makeGuard();
    assertPassed(await guard.record());
    guard.edit("Budget.tla", OVERDRAWN, SWITCHED);
    const blocked = await guard.record();
    assertBlocked(blocked, "Overdrawn in Budget.tla");
    assertWarned(blocked, guard);
  });

  for (const first of ["pass", "failed"]) {
    test(`P-1.1 so are one read through another definition and one that only Witness reads, after a ${first}`, async () => {
      const guard = makeGuard();
      guard.edit("Budget.tla", OVERDRAWN, "Floor == 0\nSpent == left = 0\nOverdrawn == left < Floor");
      guard.edit("Rules.tla", "Witness == left = 0", "Witness == Spent");
      assert.equal((await guard.record({ violation: first === "failed" })).result.outcome, first);
      guard.edit("Budget.tla", "Floor == 0", "Floor == -1");
      assertBlocked(await guard.record(), "Floor in Budget.tla");
      guard.edit("Budget.tla", "Floor == -1", "Floor == 0");
      guard.edit("Budget.tla", "Spent == left = 0", "Spent == left <= 1");
      assertBlocked(await guard.record(), "Spent in Budget.tla");
    });
  }

  test("P-1.1 so is one changed after a first decided attempt that failed", async () => {
    const guard = makeGuard();
    assert.equal((await guard.record({ violation: true })).result.outcome, "failed");
    guard.edit("Budget.tla", OVERDRAWN, SWITCHED);
    assertBlocked(await guard.record(), "Overdrawn in Budget.tla");
  });

  test("P-1.2 only the token of the refusal approves the change, and no further one", async () => {
    const guard = makeGuard();
    guard.dropCoverage();
    const first = await guard.record();
    assertPassed(first);
    guard.edit("Budget.tla", OVERDRAWN, SWITCHED);
    const token = assertBlocked(await guard.record(), "Overdrawn in Budget.tla");
    const propertyToken = sha256(JSON.stringify({
      property: first.result.property.sha256,
      rules: first.result.property.rules.map((r) => [r.name, r.full_definition_sha256]),
    }));
    assertBlocked(await guard.record({ token: propertyToken }), "Overdrawn in Budget.tla");

    const approved = await guard.record({ token });
    assertPassed(approved);
    assert.equal(approved.result.reads_approval.token, token);
    const { sha256: hash } = approved.result.reads_approval.definitions.Overdrawn;
    assert.equal(hash, approved.result.rule_reads.definitions.Overdrawn.sha256);
    assert.notEqual(hash, first.result.rule_reads.definitions.Overdrawn.sha256);

    guard.edit("Budget.tla", SWITCHED, "Overdrawn == FALSE");
    const further = assertBlocked(await guard.record({ token }), "Overdrawn in Budget.tla");
    assert.notEqual(further, token);

    for (const config of ["Normal.cfg", "Broken.cfg"]) guard.edit(config, "MaxRefills = 3", "MaxRefills = 2");
    const onTop = assertBlocked(await guard.record({ token: further }), "Overdrawn in Budget.tla",
      "; bounds changed; not approved: MaxRefills 3 -> 2");
    const constants = [["CheckFunds", "TRUE"], ["Limit", "4"], ["MaxRefills", "2"]];
    assert.equal(onTop, sha256(JSON.stringify({ property: further, rules: constants })));
  });

  for (const [edit, [overdrawn, edits]] of Object.entries(HARMLESS)) {
    test(`P-1.3 ${edit} changes no definition`, () => {
      const before = budgetModel(LISTS);
      assert.equal(before.problem, null);
      assert.deepEqual(changedDefinitions(before.definitions, budgetModel(overdrawn, edits).definitions), []);
    });
  }

  test("P-1.3 moving only the second of two neighbouring definitions changes neither", () => {
    const apart = (text) => text.replace("Floor == 0\n", "Floor == 0\n\n");
    const before = budgetModel(LISTS);
    const moved = budgetModel(apart(LISTS).replace(/\nOverdrawn[^]*$/, indented));
    assert.deepEqual(Object.keys(before.definitions), ["Floor", "Overdrawn"]);
    assert.deepEqual(changedDefinitions(before.definitions, moved.definitions), []);
  });

  test("P-1.3 a list item moved to another list is a change", () => {
    const regrouped = LISTS.replace("                /\\ refills", "             /\\ refills");
    const changed = changedDefinitions(budgetModel(LISTS).definitions, budgetModel(regrouped).definitions);
    assert.deepEqual(changed.map((d) => d.name), ["Overdrawn"]);
  });

  for (const [what, [was, now]] of Object.entries(SAME)) {
    test(`P-1.3 ${what} is no change`, () => assert.deepEqual(changedNames(was, now), []));
  }

  for (const [what, [was, now]] of Object.entries(DIFFERENT)) {
    test(`P-1.3 ${what} is a change`, () => assert.equal(changedNames(was, now).length, 1));
  }

  test("P-1.3 a definition that is gone is listed with its file", () => {
    const [before, after] = [budgetModel("Floor == 0\nOverdrawn == left < Floor"), budgetModel(OVERDRAWN)];
    const [floor] = changedDefinitions(before.definitions, after.definitions);
    assert.deepEqual(floor, { name: "Floor", file: "Budget.tla", sha256: null });
  });

  test("P-1.3 a one-letter name at the end of its line has the column where it stands", () => {
    for (const [indent, column] of [["", 1], ["   ", 4]]) {
      const folder = budgetFolder(lines(`${indent}F`, "  == left < 0", OVERDRAWN));
      const line = fs.readFileSync(path.join(folder, "Budget.tla"), "utf8").split("\n").indexOf(`${indent}F`) + 1;
      const part = readModel(folder).parts.find((p) => p.name === "F");
      assert.deepEqual({ line: part.line, column: part.column }, { line, column });
    }
  });

  test("P-1.3 a definition that moved to another module is listed with its new file", () => {
    const was = { Floor: { file: "Budget.tla", sha256: sha256("floor") } };
    const now = { Floor: { file: "Extra.tla", sha256: sha256("floor") } };
    assert.deepEqual(changedDefinitions(was, now), [{ name: "Floor", file: "Extra.tla", sha256: sha256("floor") }]);
  });

  test("P-1.2 the token of an approved text does not approve moving it to another module", async () => {
    const guard = makeGuard();
    guard.dropCoverage();
    assertPassed(await guard.record());
    guard.edit("Budget.tla", OVERDRAWN, SWITCHED);
    const token = assertBlocked(await guard.record(), "Overdrawn in Budget.tla");
    assertPassed(await guard.record({ token }));
    guard.edit("Budget.tla", SWITCHED, "");
    fs.writeFileSync(path.join(guard.modelDir, "Extra.tla"), lines("---- MODULE Extra ----", SWITCHED, "====", ""));
    const moved = assertBlocked(await guard.record(), "Overdrawn in Extra.tla");
    assert.notEqual(moved, token);
    assertBlocked(await guard.record({ token }), "Overdrawn in Extra.tla");
    assertPassed(await guard.record({ token: moved }));
  });

  test("P-1.3 a recording after a changed comment asks for nothing", async () => {
    const guard = makeGuard();
    guard.edit("Budget.tla", OVERDRAWN, `${OVERDRAWN} \\* mirrors: src/spend.mjs:3`);
    assertPassed(await guard.record());
    guard.edit("Budget.tla", "spend.mjs:3", "spend.mjs:1207");
    assertPassed(await guard.record());
  });

  test("P-1.4 a model that cannot be read counts every edit of a file", async () => {
    const guard = makeGuard();
    const twice = `${OVERDRAWN}\nOverdrawn == FALSE`;
    guard.edit("Budget.tla", OVERDRAWN, twice);
    const first = await guard.record();
    assertPassed(first);
    assert.match(first.result.rule_reads.problem, /Overdrawn is defined twice/);
    assertPassed(await guard.record());
    const commented = "\\* the amounts\nAmounts == 1..3";
    guard.edit("Budget.tla", "Amounts == 1..3", commented);
    assertBlocked(await guard.record(), "the model file Budget.tla");
    guard.edit("Budget.tla", commented, "Amounts == 1..3");
    guard.edit("Budget.tla", twice, OVERDRAWN);
    assertBlocked(await guard.record(), "the model file Budget.tla");
  });

  for (const [problem, [overdrawn, modules, rules = "", configured]] of Object.entries(TWO_MEANINGS)) {
    test(`P-1.4 ${problem} is a problem`, () => {
      const folder = budgetFolder(overdrawn);
      writeModules(folder, modules);
      editFile(path.join(folder, "Rules.tla"), "NeverOverdrawn ==", `${rules}NeverOverdrawn ==`);
      assert.deepEqual(ruleReads(folder, ["NeverOverdrawn"], configured), { definitions: null, problem });
    });
  }

  test("P-1.4 a name that no rule reads may have two meanings", () => {
    const folder = budgetFolder(OVERDRAWN);
    writeModules(folder, { PolicyA: "  Spare == 0", PolicyB: "  Spare == 1", Extra: "VARIABLE Spare" });
    assert.equal(ruleReads(folder, ["NeverOverdrawn"]).problem, null);
  });

  test("P-1.4 a variable named like a standard definition is no problem", () => {
    const folder = budgetFolder("Overdrawn == now < 0");
    writeModules(folder, { Extra: "VARIABLE now" });
    assert.equal(ruleReads(folder, ["NeverOverdrawn"]).problem, null);
  });

  test("P-1.4 a switched import of a name that two modules define needs approval", async () => {
    const guard = makeGuard();
    writeModules(guard.modelDir, { PolicyA: "  Floor == 0", PolicyB: "  Floor == -1" });
    guard.edit("Budget.tla", "EXTENDS Integers", "EXTENDS Integers, PolicyA");
    guard.edit("Budget.tla", OVERDRAWN, READS_FLOOR);
    assertPassed(await guard.record());
    guard.edit("Budget.tla", "PolicyA", "PolicyB");
    assertBlocked(await guard.record(), "the model file Budget.tla");
  });

  test("P-1.4 a constant that Normal.cfg still sets and that became a variable needs approval", async () => {
    const guard = makeGuard();
    guard.edit("Budget.tla", OVERDRAWN, "Overdrawn == left < 0 /\\ Limit > 0");
    assertPassed(await guard.record());
    guard.edit("Budget.tla", "CONSTANTS Limit, MaxRefills", "CONSTANTS MaxRefills");
    guard.edit("Budget.tla", "VARIABLES left, refills", "VARIABLES left, refills, Limit");
    assertBlocked(await guard.record(), "the model file Budget.tla");
  });

  test("P-1.4 a missing rule and an operator without a readable name are problems", () => {
    const missing = ruleReads(budgetFolder(OVERDRAWN), ["NeverOverdrawn", "Absent"]);
    assert.deepEqual(missing, { definitions: null, problem: "rule Absent was not found" });
    const operator = budgetModel(`a (+) b == a\n${OVERDRAWN}`);
    assert.deepEqual(operator, { definitions: null, problem: "Budget.tla defines an operator whose name cannot be read" });
  });

  test("P-1.4 so does a model that stops being readable", async () => {
    const guard = makeGuard();
    assertPassed(await guard.record());
    guard.edit("Budget.tla", OVERDRAWN, `${OVERDRAWN}\nOverdrawn == FALSE`);
    assertBlocked(await guard.record(), "the model file Budget.tla");
  });

  test("P-1.4 a module with another spelling of the extension is a problem and its file is compared", () => {
    const folder = budgetFolder(OVERDRAWN);
    fs.writeFileSync(path.join(folder, "Extra.TLA"), lines("---- MODULE Extra ----", "====", ""));
    assert.deepEqual(ruleReads(folder, ["NeverOverdrawn"]),
      { definitions: null, problem: "the extension of Extra.TLA is not written .tla" });
    const files = (text) => [{ path: "Extra.TLA", sha256: sha256(text) }];
    assert.deepEqual(changedModules(files("was"), files("now")), ["Extra.TLA"]);
  });

  test("P-1.4 an edit of a module with another spelling of the extension needs approval", async () => {
    const guard = makeGuard();
    const extra = path.join(guard.modelDir, "Extra.TLA");
    fs.writeFileSync(extra, lines("---- MODULE Extra ----", "====", ""));
    assertPassed(await guard.record());
    fs.appendFileSync(extra, "\\* changed\n");
    assertBlocked(await guard.record(), "the model file Extra.TLA");
  });

  test("P-1.4 an edit of a module in a subfolder needs approval, alone and beside a changed definition", async () => {
    const guard = makeGuard();
    guard.dropCoverage();
    writeLibPolicy(guard.modelDir);
    assertPassed(await guard.record());
    guard.edit(LIB_POLICY, "Spare == 0", "Spare == 1");
    const token = assertBlocked(await guard.record(), "the model file lib/Policy.tla");
    assertPassed(await guard.record({ token }));
    guard.edit("Budget.tla", OVERDRAWN, SWITCHED);
    guard.edit(LIB_POLICY, "Spare == 1", "Spare == 2");
    const both = assertBlocked(await guard.record(), "Overdrawn in Budget.tla, the model file lib/Policy.tla");
    guard.edit(LIB_POLICY, "Spare == 2", "Spare == 3");
    const further = assertBlocked(await guard.record({ token: both }), "Overdrawn in Budget.tla, the model file lib/Policy.tla");
    assertPassed(await guard.record({ token: further }));
  });

  test("P-1.3 an unchanged subfolder asks for nothing", async () => {
    const guard = makeGuard();
    writeLibPolicy(guard.modelDir);
    assertPassed(await guard.record());
    assertPassed(await guard.record());
  });

  test("P-1.4 an added or removed module below the top counts, and only the Rules.tla at the top does not", () => {
    const files = (...paths) => paths.map((name) => ({ path: name, sha256: sha256(name) }));
    assert.deepEqual(changedModules(files("lib/Gone.tla"), files("lib/deep/New.TLA", "lib/Rules.tla", "Rules.tla", "lib/notes.md")),
      ["lib/Gone.tla", "lib/Rules.tla", "lib/deep/New.TLA"]);
  });

  test("P-1.4 a switch to the Toolbox import of a name that a module of the folder defines needs approval", async () => {
    const guard = makeGuard();
    writeModules(guard.modelDir, { Policy: "  _TETrace == 0" });
    guard.edit("Budget.tla", "EXTENDS Integers", "EXTENDS Integers, Policy");
    guard.edit("Budget.tla", OVERDRAWN, "Overdrawn == left < _TETrace");
    assertPassed(await guard.record());
    guard.edit("Budget.tla", "Integers, Policy", "Integers, Toolbox");
    assertBlocked(await guard.record(), "the model file Budget.tla");
  });

  for (const [what, module] of [["an unknown module", "Unknown"], ["a module that stands only in a subfolder", "Policy"]]) {
    test(`P-1.4 an import of ${what} is a problem`, () => {
      const folder = budgetFolder(OVERDRAWN, [["EXTENDS Integers", `EXTENDS Integers,\n  ${module}`]]);
      writeLibPolicy(folder);
      assert.deepEqual(ruleReads(folder, ["NeverOverdrawn"]),
        { definitions: null, problem: `Budget.tla extends ${module}, which cannot be read` });
    });
  }

  test("P-1.4 an import of the standard modules of the checker is no problem", () => {
    assert.equal(budgetModel(OVERDRAWN, [["EXTENDS Integers", `EXTENDS ${STANDARD_MODULES}`]]).problem, null);
  });

  test("P-1.5 an older attempt's module in a subfolder is found in git and its change is named", async () => {
    const guard = makeGuard();
    writeLibPolicy(guard.modelDir);
    guard.commit();
    assertPassed(await guard.record());
    guard.forgetReads();
    guard.edit(LIB_POLICY, "Spare == 0", "Spare == 1");
    assertBlocked(await guard.record(), "the model file lib/Policy.tla");
    guard.edit("Budget.tla", OVERDRAWN, SWITCHED);
    assertBlocked(await guard.record(), "Overdrawn in Budget.tla, the model file lib/Policy.tla");
  });

  test("P-1.5 an error while an old model is written out or removed ends the attempt as blocked", async () => {
    const guard = makeGuard();
    const first = await guard.record();
    assertPassed(first);
    const attempt = guard.forgetReads();
    guard.edit("Budget.tla", OVERDRAWN, SWITCHED);
    const propertyToken = sha256(JSON.stringify({
      property: first.result.property.sha256,
      rules: first.result.property.rules.map((r) => [r.name, r.full_definition_sha256]),
    }));
    for (const [name, token] of [["writeFileSync", undefined], ["rmSync", propertyToken]]) {
      const blocked = await guard.record({ token, preload: failingFs, extraEnv: { FAIL_FS: name } });
      assert.equal(blocked.exit, 2, blocked.output);
      assert.equal(blocked.started, false, "the checker must not be started");
      assert.equal(blocked.result?.outcome, "blocked", blocked.output);
      assert.equal(blocked.result.reason, `the model files of attempt ${attempt} cannot be read: injected ${name}`);
    }
  });

  test("P-1.5 an old model folder that something else removed does not hide that its files were not found", async () => {
    const guard = makeGuard();
    guard.edit("Budget.tla", OVERDRAWN, "Overdrawn == left < (0)");
    assertPassed(await guard.record());
    const attempt = guard.forgetReads();
    guard.edit("Budget.tla", "left < (0)", "left < 0 /\\ FALSE");
    const gitBin = path.join(env.root, "removing-git");
    const tmp = path.join(env.root, "removing-git-tmp");
    const removals = path.join(env.root, "removals.log");
    fs.mkdirSync(gitBin);
    fs.mkdirSync(tmp);
    const git = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, "git")).find((file) => fs.existsSync(file));
    fs.writeFileSync(path.join(gitBin, "git"), `#!/bin/sh
for dir in "$TMPDIR"/guard-reads-*; do
  if [ "$1" = rev-list ] && [ -d "$dir" ]; then rm -rf "$dir"; echo removed >> "$REMOVALS"; exit 0; fi
done
exec "${git}" "$@"
`, { mode: 0o755 });
    const PATH = [gitBin, stubBin, process.env.PATH].join(path.delimiter);
    const blocked = await guard.record({ extraEnv: { PATH, TMPDIR: tmp, REMOVALS: removals } });
    assertBlocked(blocked, `the model files of attempt ${attempt} were not found; changed since: Budget.tla`);
    assert.equal(fs.readFileSync(removals, "utf8"), "removed\n");
  });

  test("P-1.5 an attempt that lists no model files counts every file", async () => {
    const guard = makeGuard();
    assertPassed(await guard.record());
    guard.forgetReads({ files: true });
    assertBlocked(await guard.record(), "the text of Rules.tla, the model file Budget.tla");
  });

  test("P-1.5 an old text from git that cannot be read counts every edit of its file", async () => {
    const guard = makeGuard();
    guard.edit("Budget.tla", OVERDRAWN, `${OVERDRAWN}\nOverdrawn == FALSE`);
    guard.commit();
    assertPassed(await guard.record());
    guard.forgetReads();
    guard.edit("Budget.tla", "\nOverdrawn == FALSE", "");
    assertBlocked(await guard.record(), "the model file Budget.tla");
  });

  test("P-1.5 an old text is looked for in the 500 newest commits that touch its file", async () => {
    const guard = makeGuard();
    guard.edit("Budget.tla", OVERDRAWN, "Overdrawn == left < (0)");
    assertPassed(await guard.record());
    const attempt = guard.forgetReads();
    const old = guard.budget();
    const after = Math.floor(Date.now() / 1000) + 1000;
    guard.fastImport([old, ...Array.from({ length: 499 }, (_, n) => `${old}\\* ${n}\n`)], { after });
    guard.edit("Budget.tla", "left < (0)", "left < 0 /\\ FALSE");
    assertBlocked(await guard.record(), "Overdrawn in Budget.tla");
    guard.fastImport([`${old}\\* newest\n`], { onto: "from refs/heads/older^0\n", after: after + 500 });
    assertBlocked(await guard.record(), `the model files of attempt ${attempt} were not found; changed since: Budget.tla`);
  });

  test("P-1.5 an attempt without rule_reads is compared with its model files from git", async () => {
    const guard = makeGuard();
    guard.dropCoverage();
    assertPassed(await guard.record());
    guard.forgetReads();
    assertPassed(await guard.record());
    guard.forgetReads({ bounds: true });
    guard.edit("Budget.tla", OVERDRAWN, SWITCHED);
    assertBlocked(await guard.record(), "Overdrawn in Budget.tla");
    for (const config of ["Normal.cfg", "Broken.cfg"]) guard.edit(config, "MaxRefills = 3", "MaxRefills = 2");
    assertBlocked(await guard.record(), "Overdrawn in Budget.tla", "; bounds changed; not approved: MaxRefills 3 -> 2");
  });

  test("P-1.5 an attempt that recorded no rules is passed over for the one before it", async () => {
    const guard = makeGuard();
    assertPassed(await guard.record());
    guard.edit("Budget.tla", OVERDRAWN, SWITCHED);
    const token = assertBlocked(await guard.record(), "Overdrawn in Budget.tla");
    assertPassed(await guard.record({ token }));
    guard.forgetReads({ rules: true });
    assertBlocked(await guard.record(), "Overdrawn in Budget.tla");
  });

  test("P-1.5 an old model text that no commit has is said not to be found", async () => {
    const guard = makeGuard();
    guard.edit("Budget.tla", OVERDRAWN, "Overdrawn == left < (0)");
    assertPassed(await guard.record());
    const attempt = guard.forgetReads();
    guard.edit("Budget.tla", "left < (0)", "left < 0 /\\ FALSE");
    assertBlocked(await guard.record(), `the model files of attempt ${attempt} were not found; changed since: Budget.tla`);
  });

  test("P-1.6 a first recording warns about a read definition that names the switch", async () => {
    const guard = makeGuard();
    guard.edit("Budget.tla", OVERDRAWN, SWITCHED);
    const recorded = await guard.record();
    assertPassed(recorded);
    assert.equal(recorded.exit, 0, recorded.output);
    assertWarned(recorded, guard);
  });

  test("P-1.6 a rule that does not read the switch has no warning", async () => {
    const guard = makeGuard();
    guard.edit("Budget.tla", OVERDRAWN, "Overdrawn == left < 0 /\\ Limit > 0");
    fs.writeFileSync(path.join(guard.modelDir, "Small.cfg"), "CONSTANT Limit = 2\n");
    const recorded = await guard.record();
    assertPassed(recorded);
    assert.doesNotMatch(recorded.output, /warning:/);
    assert.doesNotMatch(guard.section(), /Warning:/);
  });

  test("P-1.6 a rule in any file is warned about, a definition that only Witness reads is not", () => {
    const folder = budgetFolder(`${OVERDRAWN}\nWitnessed == CheckFunds`);
    editFile(path.join(folder, "Rules.tla"), "~Overdrawn", "~Overdrawn /\\ CheckFunds");
    editFile(path.join(folder, "Rules.tla"), "Witness == left = 0", "Witness == Witnessed");
    assert.deepEqual(switchUses(folder, ["NeverOverdrawn"], ["CheckFunds"]),
      [{ definition: "NeverOverdrawn", file: "Rules.tla", constant: "CheckFunds" }]);
    assert.deepEqual(switchUses(path.join(folder, "absent"), ["NeverOverdrawn"], ["CheckFunds"]), []);
  });

  test("P-1.6 each rule that reads the definition is warned about", () => {
    const folder = budgetFolder(SWITCHED);
    editFile(path.join(folder, "Rules.tla"), "Witness == left = 0", "AlsoNever == ~Overdrawn\nWitness == left = 0");
    const use = { definition: "Overdrawn", file: "Budget.tla", constant: "CheckFunds" };
    assert.deepEqual(switchUses(folder, ["NeverOverdrawn", "AlsoNever"], ["CheckFunds"]), [use, use]);
  });

  test("P-1.6 a plain identifier that ends in the switch's name and a label with its name have no warning", () => {
    for (const overdrawn of ["Overdrawn == LET inCheckFunds == left IN inCheckFunds < 0", "Overdrawn == (CheckFunds:: left < 0)"]) {
      assert.deepEqual(switchUses(budgetFolder(overdrawn), ["NeverOverdrawn"], ["CheckFunds"]), []);
    }
  });

  test("P-1.6 the warning names the file whose definition names the switch, once", () => {
    const folder = budgetFolder(OVERDRAWN);
    fs.writeFileSync(path.join(folder, "Extra.tla"), lines("---- MODULE Extra ----", SWITCHED, SWITCHED, "====", ""));
    assert.deepEqual(switchUses(folder, ["NeverOverdrawn"], ["CheckFunds"]),
      [{ definition: "Overdrawn", file: "Extra.tla", constant: "CheckFunds" }]);
  });

  test("P-1.7 guard-changes lists an unapproved change of a recorded definition", () => {
    const specsDir = path.join(env.root, "changes");
    const definitions = (text) => ({ Overdrawn: { file: "Budget.tla", sha256: sha256(text) } });
    const attempt = ({ budget = "body", lib, ...extra }) => ({
      outcome: "pass",
      checker: { pinned: true, mode: "local" },
      model: [{ path: "Budget.tla", sha256: sha256(budget) }, { path: "Rules.tla", sha256: sha256("rules") },
        ...(lib ? [{ path: LIB_POLICY, sha256: sha256(lib) }] : [])],
      property: {
        sha256: sha256("description"),
        rules: [{ name: "NeverOverdrawn", definition_sha256: sha256("rule"), full_definition_sha256: sha256("rules"), full_definition_covers: "file" }],
      },
      ...extra,
    });
    const reads = (text) => ({ budget: text, rule_reads: { definitions: definitions(text), problem: null } });
    const approval = (text) => ({ reads_approval: { token: sha256("token"), definitions: definitions(text), approved_at: "2026-12-01" } });
    const below = (lib, extra = reads("was")) => ({ ...extra, lib });
    const unreadReads = { rule_reads: { definitions: null, problem: "Budget.tla extends Policy, which cannot be read" } };
    const pairs = {
      "KI-1": [reads("was"), reads("now")],
      "KI-2": [reads("was"), { ...reads("now"), ...approval("now") }],
      "KI-3": [{}, reads("now")],
      "KI-4": [reads("was"), { ...reads("now"), ...approval("was") }],
      "KI-5": [{ ...reads("was"), budget: "body" }, { ...reads("now"), budget: "body" }],
      "KI-6": [reads("was"), { ...reads("was"), rule_reads: { definitions: { Overdrawn: { file: "Extra.tla", sha256: sha256("was") } } } }],
      "KI-7": [below("was"), below("now")],
      "KI-8": [below("was"), below("now", { ...reads("was"), ...approval("was") })],
      "KI-9": [below("was", unreadReads), below("now", unreadReads)],
      "KI-10": [below("was", {}), below("now")],
    };
    for (const [id, records] of Object.entries(pairs)) {
      for (const [n, extra] of records.entries()) {
        const dir = path.join(specsDir, "demo.guards.evidence", id, `2026120${n + 1}T000000Z-001`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(attempt(extra)));
      }
    }
    const listed = spawnSync(process.execPath, [path.join(SCRIPTS, "guard-changes.mjs"), specsDir], { encoding: "utf8", env: cleanChildEnv() });
    const line = (id) => `demo ${id}: 20261201T000000Z-001 -> 20261202T000000Z-001: changed Overdrawn in Budget.tla\n`;
    assert.equal(listed.stdout, line("KI-1") + line("KI-4") + line("KI-5") + line("KI-6").replace("Budget", "Extra")
      + ["KI-7", "KI-9"].map((id) => line(id).replace("Overdrawn in Budget.tla", "the model file lib/Policy.tla")).join(""), listed.stderr);
  });
});
