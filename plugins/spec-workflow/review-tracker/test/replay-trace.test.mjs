import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-replay-trace-");
after(env.cleanup);

const { judge, modelShape, readModel, ruleVariables } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/replay-trace.mjs"));

const guard = createReplayGuard(path.join(env.root, "repo"));
const accepted = { accepted: true };
const rejectedAt = (line) => ({ accepted: false, line });

const line = (action, inputs, state, refused) => ({ action, inputs, state, ...(refused ? { refused } : {}) });
const account = (left, refills) => ({ left, refills, Level: left <= 1 ? "low" : "ok" });
const start = line("Init", {}, account(4, 0));
const spend = (amount, left) => line("Spend", { amount }, account(left, 0));
const refusedSpend = (amount, left) => line("Spend", { amount }, account(left, 0), true);

function changed(run, at, change) {
  const copy = structuredClone(run);
  change(copy[at - 1]);
  return copy;
}

function verdictsOf(dir, runs, view) {
  const result = judge(dir, runs, view);
  assert.equal(result.reason, undefined);
  return result.runs;
}

let models = 0;
function modelWith(files) {
  const dir = path.join(env.root, `model-${++models}`);
  fs.mkdirSync(dir);
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

const rules = (body) => `---- MODULE Rules ----\nEXTENDS Integers, Sequences\n${body}\n====\n`;
const SPEC = "Spec == Init /\\ [][Next]_x\nRule == x >= 0\n";
const CFG = "SPECIFICATION Spec\nINVARIANT Rule\n";
const STEP = "VARIABLES x\nInit == x = 0\nStep(n) == x' = x + n\n";
const problemsOf = (body, cfg = CFG) => {
  const model = readModel(modelWith({ "Rules.tla": rules(body) }));
  return [...model.problems, ...modelShape(model, cfg).problems].join("; ");
};

test("P-14.2 a run of the real code is accepted, and each change of it is rejected at its line", () => {
  const run = guard.drive(7)[6];
  assert.deepEqual(run.map((l) => [l.action, l.inputs.amount, l.state.left, Boolean(l.refused)]), [
    ["Init", undefined, 4, false],
    ["Refill", undefined, 4, true],
    ["Spend", 1, 3, false],
    ["Spend", 2, 1, false],
    ["Spend", 2, 1, true],
    ["Spend", 2, 1, true],
  ]);
  const otherInput = changed(run, 3, (l) => { l.inputs.amount = 2; });
  const otherAction = changed(run, 4, (l) => { l.action = "Refill"; l.inputs = {}; });
  const otherValue = changed(run, 4, (l) => { l.state.refills = 1; });
  const missingLine = run.toSpliced(2, 1);
  const otherStart = changed(run, 1, (l) => { l.state.left = 3; });
  assert.deepEqual(
    verdictsOf(guard.modelDir, [run, otherInput, otherAction, otherValue, missingLine, otherStart], guard.view),
    [accepted, rejectedAt(3), rejectedAt(4), rejectedAt(4), rejectedAt(3), rejectedAt(1)],
  );
});

test("P-14.1 a refused line is accepted only when the model cannot take the action with those inputs", () => {
  const impossible = [start, spend(2, 2), refusedSpend(3, 2), spend(2, 0)];
  const possible = [start, spend(2, 2), refusedSpend(2, 2)];
  const otherValues = [start, spend(2, 2), refusedSpend(3, 1)];
  assert.deepEqual(
    verdictsOf(guard.modelDir, [impossible, possible, otherValues], guard.view),
    [accepted, rejectedAt(3), rejectedAt(3)],
  );
});

test("P-14.3 there is no verdict when a free choice outside the view leaves more than one state", () => {
  const dir = modelWith({
    "Rules.tla": rules(`VARIABLES x, mood
Init == x = 0 /\\ mood = "calm"
Step(n) == x' = x + n /\\ UNCHANGED mood
Turn(n) == x' = x + n /\\ mood' \\in {"calm", "angry"}
Same == \\E twice \\in 1..2 : x' = x + 1 /\\ UNCHANGED mood
Next == (\\E n \\in 1..3 : Step(n) \\/ Turn(n)) \\/ Same
Spec == Init /\\ [][Next]_<<x, mood>>
Rule == x >= 0`),
    "Normal.cfg": CFG,
  });
  const at = (x, mood) => ({ x, mood });
  const settled = [line("Init", {}, at(0, "calm")), line("Step", { n: 2 }, at(2, "calm")), line("Same", {}, at(3, "calm"))];
  const free = [...settled.slice(0, 2), line("Turn", { n: 1 }, at(3, "angry"))];
  assert.deepEqual(verdictsOf(dir, [settled], ["x"]), [accepted]);
  const result = judge(dir, [settled, free], ["x"]);
  assert.equal(result.runs, undefined);
  assert.match(result.reason, /^no verdict: run 2, line 3\b/);
  assert.deepEqual(verdictsOf(dir, [settled, free], ["x", "mood"]), [accepted, accepted]);
});

test("P-14.4 a definition in the view is compared like a variable, and any other name is a problem", () => {
  const run = [start, spend(1, 3), spend(2, 1), spend(1, 0)];
  const wrong = changed(run, 3, (l) => { l.state.Level = "ok"; });
  assert.deepEqual(verdictsOf(guard.modelDir, [run, wrong], guard.view), [accepted, rejectedAt(3)]);
  for (const name of ["Missing", "Spend", "Limit", "Refill", "Done", "Next"]) {
    assert.match(judge(guard.modelDir, [run], ["left", name]).reason, new RegExp(`\\b${name}\\b`));
  }
});

test("every kind of value a line can hold reaches the checker unchanged", () => {
  const dir = modelWith({
    "Rules.tla": rules(`VARIABLES x
Box == [text |-> "a\\"b\\\\c (* d", n |-> -3, list |-> <<1, 2>>, none |-> <<>>, on |-> TRUE, tags |-> {"p", "q"}]
Init == x = Box
Put(v) == x' = [x EXCEPT !.text = v]
Next == \\E v \\in {"\\\\*", "z"} : Put(v)
Spec == Init /\\ [][Next]_x
Rule == x.on`),
    "Normal.cfg": CFG,
  });
  const box = { text: 'a"b\\c (* d', n: -3, list: [1, 2], none: [], on: true, tags: { $set: ["q", "p"] } };
  const run = [line("Init", {}, { x: box }), line("Put", { v: "\\*" }, { x: { ...box, text: "\\*" } })];
  const wrong = changed(run, 2, (l) => { l.state.x.n = 3; });
  assert.deepEqual(verdictsOf(dir, [run, wrong], ["x"]), [accepted, rejectedAt(2)]);
});

test("a line that is not one the model can be asked about cannot be read", () => {
  const good = [start, spend(1, 3)];
  const unreadable = [
    ["a fraction", (l) => { l.state.left = 1.5; }],
    ["a number the checker cannot hold", (l) => { l.state.left = 2 ** 31; }],
    ["null", (l) => { l.state.left = null; }],
    ["a string outside ASCII", (l) => { l.state.Level = "bas\u00e9"; }],
    ["an empty object", (l) => { l.state.left = {}; }],
    ["a name of the view left out", (l) => { delete l.state.Level; }],
    ["an input that is no parameter", (l) => { l.inputs.reason = "x"; }],
    ["an input left out", (l) => { l.inputs = {}; }],
    ["an unknown action", (l) => { l.action = "Steal"; }],
    ["a refused that is no boolean", (l) => { l.refused = "yes"; }],
  ];
  for (const [what, change] of unreadable) {
    assert.match(judge(guard.modelDir, [good, changed(good, 2, change)], guard.view).reason, /^a line cannot be read: run 2, line 2\b/, what);
  }
  assert.match(judge(guard.modelDir, [good.slice(1)], guard.view).reason, /^a line cannot be read: run 1, line 1\b/);
});

test("a model that this reader cannot follow is a problem that names the place", () => {
  assert.equal(problemsOf(`${STEP}Next == \\E n \\in 1..2 : Step(n)\n${SPEC}`), "");
  assert.match(problemsOf(`${STEP}Next == Step(1)\n${SPEC}M == INSTANCE Other\n`), /INSTANCE/);
  assert.match(problemsOf(`${STEP}Next == Step(1)\n${SPEC}Rule == TRUE\n`), /Rule is defined twice/);
  assert.match(problemsOf(`${STEP}a ++ b == a + b\nNext == Step(1)\n${SPEC}`), /Rules\.tla:6 has a definition whose head cannot be read/);
  assert.match(problemsOf(`${STEP}Next == Step(1) \\/ x' = 5\n${SPEC}`), /Next itself changes x/);
  assert.match(problemsOf(`${STEP}Next == Step(1) \\/ UNCHANGED x\n${SPEC}`), /Next itself says UNCHANGED/);
  assert.match(problemsOf(`${STEP}Next == Step(1) \\/ (~ENABLED Step(1) /\\ Step(2))\n${SPEC}`), /Next itself uses ENABLED/);
  assert.match(problemsOf(`${STEP}Tick == x' = x\nNext == Step(1) /\\ Tick\n${SPEC}`), /Next joins Step and Tick/);
  assert.match(problemsOf(`${STEP}Any == Step(1) \\/ Step(2)\nNext == Any\n${SPEC}`), /reaches Step only through Any/);
  assert.match(problemsOf(`${STEP}  Hidden == x' = 7\nNext == Step(1) \\/ Hidden\n${SPEC}`), /Hidden/);
  assert.match(problemsOf(`${STEP}Next == Step(1)\nSpec == Init /\\ [][Next]_x /\\ WF_x(Next)\nRule == x >= 0\n`), /Spec is not Init/);
  assert.match(problemsOf(`${STEP}Next == Step(1)\n${SPEC}`, `${CFG}CONSTANTS\n  Rule <- Init\n`), /Rule <- Init/);
  assert.match(problemsOf(`${STEP}Next == Step(1)\n${SPEC}`, `${CFG}CONSTRAINT Rule\n`), /CONSTRAINT/);
});

const MORE_STEPS = `${STEP}Block == x' = x + 1\nDone == x = 9 /\\ UNCHANGED x\nMost == x' + 1\n`;
const nextProblems = (next) => problemsOf(`${MORE_STEPS}Next == ${next}\n${SPEC}`);

test("a Next that uses a step name for anything but the one whole step of an alternative is a problem", () => {
  const refusedShapes = [
    ["a veto", String.raw`(Step(1) \/ Step(2)) /\ (x = 7 \/ ~Block)`, /Next uses Block inside/],
    ["a veto next to one step", String.raw`Step(1) /\ ~Block`, /Next uses Block inside/],
    ["a requirement", String.raw`Step(1) /\ (x > 0 \/ Block)`, /Next uses Block inside/],
    ["an idle step as a requirement", String.raw`Step(1) /\ (x > 0 \/ Done)`, /Next uses Done inside/],
    ["one under IF", String.raw`IF x = 0 THEN Step(1) ELSE Block`, /Next uses Step inside.*Next uses Block inside/],
    ["one after ELSE", String.raw`x = 0 /\ IF x = 0 THEN TRUE ELSE x = 1 /\ Block`, /Next uses Block inside/],
    ["one under CASE", String.raw`CASE x = 0 -> Step(1) [] OTHER -> Block`, /Next uses Step inside.*Next uses Block inside/],
    ["one under LET", String.raw`LET one == 1 IN Step(one)`, /Next uses Step inside/],
    ["one under \\A", String.raw`\A n \in 1..2 : Step(n)`, /Next uses Step inside/],
    ["one before =>", String.raw`Step(1) /\ x > 0 => x = 2`, /Next uses Step inside/],
    ["one after =>", String.raw`x > 0 => x = 2 /\ Step(1)`, /Next uses Step inside/],
    ["one under <=>", String.raw`Step(1) <=> Block`, /Next uses Step inside.*Next uses Block inside/],
    ["one under =", String.raw`Step(1) = TRUE`, /Next uses Step inside/],
    ["one in an argument", String.raw`Step(IF Block THEN 1 ELSE 2)`, /Next uses Block inside/],
    ["one in what \\E binds", String.raw`\E n \in {k \in 1..2 : Block} : Step(n)`, /Next uses Block inside/],
    ["one at the end of a range", String.raw`\E n \in 1..Most : Step(n)`, /Next uses Most inside/],
    ["two steps in one alternative", String.raw`Step(1) /\ Block`, /Next joins Step and Block/],
    ["an alternative without a step", String.raw`Step(1) \/ x > 0`, /Next has an alternative that is no step: x > 0/],
    ["a primed tuple", String.raw`Step(1) /\ <<x>>' = <<1>>`, /Next itself changes <<x>>/],
    ["a primed expression in parentheses", String.raw`Step(1) /\ (x + 1)' = 2`, /Next itself changes 1\)/],
    ["/\\ and \\/ side by side", String.raw`Step(1) \/ Block /\ x > 0`, /Next cannot be read/],
    ["a list that ends before a condition", "\\/ Step(1)\n        \\/ Block\n     /\\ x > 0", /Next cannot be read/],
    ["a list whose bullets do not line up", "\\/ Step(1)\n       \\/ Block", /Next cannot be read/],
    ["a tab", "\\/ Step(1)\n\t\\/ Block", /Next cannot be read/],
  ];
  for (const [what, next, problem] of refusedShapes) assert.match(nextProblems(next), problem, what);
});

test("a Next whose alternatives each take one whole step is accepted", () => {
  const acceptedShapes = [
    ["a bulleted list", "\\/ Step(1)\n        \\/ Block\n        \\/ Done"],
    ["\\lor", String.raw`Step(1) \lor Block`],
    ["parentheses", String.raw`(Step(1) \/ (Block)) \/ Done`],
    ["\\E with two alternatives in its body", String.raw`\/ \E n, m \in 1..2, k \in {1} : Step(n + m) \/ Step(k)`],
    ["\\E with a list in its body", "\\/ \\E n \\in 1..2 :\n             \\/ Step(n)\n             \\/ Block\n        \\/ Done"],
    ["a condition without a step name", String.raw`(Step(1) /\ x < 3) \/ (x > 1 /\ Block)`],
    ["conditions with operators of their own", "\\/ /\\ x > 0 => x = 2\n           /\\ Step(1)\n           /\\ \\/ x = 1\n              \\/ ~(x = 2)\n        \\/ Block"],
  ];
  for (const [what, next] of acceptedShapes) assert.equal(nextProblems(next), "", what);
});

test("the real models have a Next that can be compared", () => {
  const guards = path.resolve(PLUGIN_ROOT, "../../.claude/specs/monotonic-gate-convergence.guards");
  for (const [id, actions] of [
    ["KI-2", ["NewFinding", "ReReport", "Link", "WaveGate", "NextCycle"]],
    ["KI-14", ["Iterate", "TakeOver", "Record"]],
    ["KI-20", ["Iterate", "AssignAttest", "FirstMiss", "Record"]],
  ]) {
    const model = readModel(path.join(guards, id));
    const shape = modelShape(model, fs.readFileSync(path.join(guards, id, "Normal.cfg"), "utf8"));
    assert.deepEqual([...model.problems, ...shape.problems], [], id);
    assert.deepEqual([shape.actions, shape.idle], [actions, ["Done"]], id);
  }
});

test("a condition beside a step decides whether the model can take it", () => {
  const dir = modelWith({ "Rules.tla": rules(`${STEP}Next == \\E n \\in 1..2 : Step(n) /\\ x + n < 3\n${SPEC}`), "Normal.cfg": CFG });
  const first = [line("Init", {}, { x: 0 }), line("Step", { n: 2 }, { x: 2 })];
  const taken = [...first, line("Step", { n: 1 }, { x: 3 })];
  const refused = [...first, line("Step", { n: 1 }, { x: 2 }, true)];
  assert.deepEqual(verdictsOf(dir, [first, taken, refused], ["x"]), [accepted, rejectedAt(3), accepted]);
});

test("INIT and NEXT are read as SPECIFICATION is, and comments nest in the configuration", () => {
  const dir = modelWith({
    "Rules.tla": rules(`CONSTANTS Most
${STEP}Steps == 1..Most \\* Step(9) == "not read"
Next == \\E n \\in Steps :
          \\/ Step(n)
${SPEC}`),
    "Normal.cfg": "INIT Init\nNEXT Next\n(* outer (* inner *) SPECIFICATION Other\nCONSTANTS Most <- Steps *)\nCONSTANTS\n  Most = 2 \\* Most = 5\nINVARIANT Rule\n",
  });
  const runOf = (n) => [line("Init", {}, { x: 0 }), line("Step", { n }, { x: n })];
  assert.deepEqual(verdictsOf(dir, [runOf(2), runOf(3)], ["x"]), [accepted, rejectedAt(2)]);
});

test("the variables of a rule are found through every definition, also an indented one", () => {
  const model = readModel(modelWith({
    "Rules.tla": rules(`VARIABLES direct, called, \\* unread
          local,
          indented, unread
Total(n) == n + called
Helper == TRUE
  Deep == indented = 0
Rule == LET
sum == Total(1) + local
IN direct = sum /\\ Deep
Other == unread = "direct"`),
  }));
  assert.deepEqual(model.variables, ["direct", "called", "local", "indented", "unread"]);
  assert.deepEqual(ruleVariables(model, CFG), ["direct", "called", "local", "indented"]);
  assert.deepEqual(ruleVariables(model, "SPECIFICATION Spec\nINVARIANTS Other\n"), ["unread"]);
});

test("a check that the pinned checker did not complete gives no verdict", () => {
  const run = [start, spend(1, 3)];
  const otherType = changed(run, 2, (l) => { l.state.left = "three"; });
  assert.match(judge(guard.modelDir, [run, otherType], guard.view).reason, /^no verdict: Error: /);
  assert.equal(judge(guard.modelDir, [run], guard.view, { limitMs: 1 }).reason, "no verdict: the checker did not end within 0.001 s");
});

test("an unpinned jar and a Java before 11 are refused", () => {
  const run = [start, spend(1, 3)];
  const { TLA2TOOLS_JAR: jar, PATH: searchPath } = process.env;
  const otherJar = path.join(env.root, "other.jar");
  const bin = path.join(env.root, "old-java");
  fs.writeFileSync(otherJar, "another jar\n");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "java"), "#!/bin/sh\necho 'java version \"1.8.0_401\"' >&2\n", { mode: 0o755 });
  try {
    process.env.TLA2TOOLS_JAR = otherJar;
    assert.match(judge(guard.modelDir, [run], guard.view).reason, /^no pinned checker: .*other\.jar has sha256/);
    process.env.TLA2TOOLS_JAR = jar;
    process.env.PATH = `${bin}:${searchPath}`;
    assert.match(judge(guard.modelDir, [run], guard.view).reason, /^no pinned checker: java is older than 11/);
  } finally {
    Object.assign(process.env, { TLA2TOOLS_JAR: jar, PATH: searchPath });
  }
});

const CONFIGURED = `CONSTANTS Most, Kinds
${STEP}Next == \\E n \\in 1..Most : Step(n)
Twice(n) == n = n
Table[n \\in 1..2] == n
${SPEC}Small == x < 9`;
const toOne = [line("Init", {}, { x: 0 }), line("Step", { n: 1 }, { x: 1 })];

test("a configuration that is not read to its last character gives no verdict and names the place", () => {
  const dir = modelWith({ "Rules.tla": rules(CONFIGURED) });
  const bound = "CONSTANTS\n  Most = 2\n  Kinds = {\"a\", \"b\"}\n";
  const good = `SPECIFICATION Spec\n${bound}INVARIANT Rule\n`;
  const refused = [
    ["a second operand", good.replace("Spec\n", "Spec Spec\n"), /Spec/],
    ["a second name for INIT", `INIT Init Init\nNEXT Next\n${bound}`, /Init/],
    ["a comma after a name", good.replace("Spec\n", "Spec,\n"), /Spec,/],
    ["a comma between rules", good.replace("Rule\n", "Rule, Small\n"), /Rule, Small/],
    ["a comma on its own", good.replace("Rule\n", "Rule , Small\n"), /, Small/],
    ["a rule named twice", good.replace("Rule\n", "Rule Rule\n"), /Rule twice/],
    ["a rule named twice in two directives", `${good}INVARIANTS Small Rule\n`, /Rule twice/],
    ["SPECIFICATION twice", `${good}SPECIFICATION Spec\n`, /SPECIFICATION stands twice/],
    ["NEXT twice", `INIT Init\nNEXT Next\nNEXT Next\n${bound}`, /NEXT stands twice/],
    ["CHECK_DEADLOCK twice", `${good}CHECK_DEADLOCK TRUE\nCHECK_DEADLOCK FALSE\n`, /CHECK_DEADLOCK stands twice/],
    ["SPECIFICATION beside INIT and NEXT", `${good}INIT Init\nNEXT Next\n`, /neither one SPECIFICATION nor/],
    ["INIT without NEXT", `INIT Init\n${bound}INVARIANT Rule\n`, /neither one SPECIFICATION nor/],
    ["SPECIFICATION without a name", `SPECIFICATION\n${bound}INVARIANT Rule\n`, /SPECIFICATION has no name/],
    ["INVARIANT without a name", good.replace("INVARIANT Rule", "INVARIANT"), /INVARIANT has no name/],
    ["CHECK_DEADLOCK with another word", `${good}CHECK_DEADLOCK maybe\n`, /CHECK_DEADLOCK.*maybe/],
    ["CHECK_DEADLOCK without a word", `${good}CHECK_DEADLOCK\n`, /CHECK_DEADLOCK/],
    ["CHECK_DEADLOCK with a longer word", `${good}CHECK_DEADLOCK TRUEST\n`, /TRUEST/],
    ["a directive that changes the check", `${good}CONSTRAINT Small\n`, /CONSTRAINT Small/],
    ["a directive of a later TLC", `${good}POSTCONDITION Small\n`, /POSTCONDITION Small/],
    ["a word that is no directive", `Oops\n${good}`, /Oops/],
    ["a directive in small letters", good.replace("INVARIANT", "invariant"), /invariant/],
    ["a rule that is defined nowhere", good.replace("Rule\n", "Rule Missing\n"), /Missing/],
    ["a specification that is defined nowhere", good.replace("Spec\n", "Missing\n"), /Missing/],
    ["a rule with parameters", good.replace("Rule\n", "Twice\n"), /Twice/],
    ["a rule that is a function", good.replace("Rule\n", "Table\n"), /Table/],
    ["a constant defined nowhere", good.replace("  Most", "  Missing = 1\n  Most"), /Missing/],
    ["a constant that is a definition", good.replace("  Most", "  Next = TRUE\n  Most"), /sets Next/],
    ["a constant bound twice", good.replace("  Kinds", "  Most = 1\n  Kinds"), /Most gets a value twice/],
    ["a constant without a value", good.replace("Most = 2", "Most ="), /Most =/],
    ["a constant that takes the next directive as its value", good.replace("Most = 2", "Most = INVARIANT Rule"), /Most = INVARIANT/],
    ["a comma between constants", good.replace("Most = 2", "Most = 2,"), /Most = 2,/],
    ["a set inside a set", good.replace("{\"a\", \"b\"}", "{{1}}"), /Kinds = \{\{1\}\}/],
    ["a replaced definition", good.replace("Most = 2", "Most <- Small"), /Most <- Small/],
    ["a comment without an end", `${good}(* (* CONSTRAINT Small *)\n`, /comment has no end/],
    ["the end of no comment", `${good}*)\n`, /\*\)/],
    ["a character that TLC does not skip", good.replace("SPECIFICATION Spec", "SPECIFICATION\u00a0Spec"), /SPECIFICATION\u00a0Spec/],
  ];
  const verdictWith = (cfg) => {
    fs.writeFileSync(path.join(dir, "Normal.cfg"), cfg);
    return judge(dir, [toOne], ["x"]);
  };
  assert.deepEqual(verdictWith(good).runs, [accepted]);
  for (const [what, cfg, place] of refused) {
    const result = verdictWith(cfg);
    assert.equal(result.runs, undefined, what);
    assert.match(result.reason, /^the model cannot be compared: /, what);
    assert.match(result.reason, place, what);
  }
});

test("a configuration with every allowed directive and nested comments is read", () => {
  const dir = modelWith({
    "Rules.tla": rules(CONFIGURED),
    "Normal.cfg": `(* one (* two *) CONSTRAINT Small *)
SPECIFICATION (* between *) Spec \\* Other (* not open
CONSTANT Most = 2 (* (**) Most = 9 *)
INVARIANT Rule
CHECK_DEADLOCK FALSE\r
CONSTANTS
  Kinds = {"(* a", b}
INVARIANTS
  Small`,
  });
  const toThree = [line("Init", {}, { x: 0 }), line("Step", { n: 3 }, { x: 3 })];
  assert.deepEqual(verdictsOf(dir, [toOne, toThree], ["x"]), [accepted, rejectedAt(2)]);
});

test("what a model prints does not count as a state that was reached or as a completed check", () => {
  const printing = (step) => modelWith({
    "Rules.tla": `---- MODULE Rules ----\nEXTENDS Integers, TLC\nVARIABLE x\nInit == x = 0\nStep(n) == ${step} /\\ x' = x + n\nNext == Step(1)\n${SPEC}====\n`,
    "Normal.cfg": CFG,
  });
  const marker = printing("PrintT(<<\"GR\", 1, 1>>) /\\ PrintT(<<\"GR\", 1, 2>>)");
  assert.deepEqual(verdictsOf(marker, [[line("Init", {}, { x: 0 }), line("Step", { n: 1 }, { x: 2 })]], ["x"]), [rejectedAt(2)]);
  assert.deepEqual(verdictsOf(marker, [toOne], ["x"]), [accepted]);
  const stopped = printing("PrintT(\"1, 0 states left on queue.\") /\\ TLCSet(\"exit\", TRUE)");
  const result = judge(stopped, [[...toOne, line("Step", { n: 1 }, { x: 2 })], toOne], ["x"]);
  assert.equal(result.runs, undefined);
  assert.match(result.reason, /^no verdict: /);
});

test("the names in the configuration must mean something to the checker too", () => {
  const body = (rest) => rules(`${STEP}Next == Step(1)\n${rest}`);
  const apart = modelWith({
    "Rules.tla": rules(STEP),
    "Other.tla": "---- MODULE Other ----\nEXTENDS Rules\nNext == Step(1)\nSpec == Init /\\ [][Next]_x\nRule == x >= 0\n====\n",
    "Normal.cfg": CFG,
  });
  const primed = modelWith({ "Rules.tla": body("Spec == Init /\\ [][Next]_x\nRule == x' >= 0\n"), "Normal.cfg": CFG });
  for (const dir of [apart, primed]) assert.match(judge(dir, [toOne], ["x"]).reason ?? "a verdict", /^no verdict: /);
});

test("what the copy of Next or of a line would leave out is a problem", () => {
  assert.match(problemsOf(`${STEP}LOCAL Assert(a, b) == TRUE\nNext == Step(1) /\\ Assert(x < 3, "")\n${SPEC}`), /uses LOCAL/);
  assert.match(nextProblems("Step(1) /\\ \"\u00e9\" # \"e\""), /Next cannot be read/);
  const misspelt = [toOne[0], { ...toOne[1], refsued: true }];
  const dir = modelWith({ "Rules.tla": rules(`${STEP}Next == Step(1)\n${SPEC}`), "Normal.cfg": CFG });
  assert.match(judge(dir, [misspelt], ["x"]).reason, /^a line cannot be read: run 1, line 2: "refsued"/);
});

test("no variable counts as unread by the rules when the configuration cannot be read", () => {
  const model = readModel(modelWith({ "Rules.tla": rules("VARIABLES x, y\nRule == x = 0") }));
  assert.deepEqual(ruleVariables(model, CFG), ["x"]);
  assert.deepEqual(ruleVariables(model, "SPECIFICATION Spec\nINVARIANT Rule,\n"), ["x", "y"]);
});

test("a logged string that the configuration reads as a model value cannot be read", () => {
  const dir = modelWith({
    "Rules.tla": rules("CONSTANTS Users, Guest\nVARIABLE x\nInit == x = 0\nStep(u) == x' = x + 1\nNext == \\E u \\in Users : Step(u)\n" + SPEC),
    "Normal.cfg": `${CFG}CONSTANTS\n  Users = {"root", u1, u2}\n  Guest = guest\n`,
  });
  const step = (u, x, refused) => [line("Init", {}, { x: 0 }), line("Step", { u }, { x }, refused)];
  assert.deepEqual(verdictsOf(dir, [step("root", 1), step("root", 0, true)], ["x"]), [accepted, rejectedAt(2)]);
  for (const u of ["u1", "guest", ["u2"]]) {
    assert.match(judge(dir, [step(u, 0, true)], ["x"]).reason ?? "a verdict", /^a line cannot be read: run 1, line 2: .*model value/);
  }
});
