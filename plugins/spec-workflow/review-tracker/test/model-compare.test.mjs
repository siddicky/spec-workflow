import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createMutationGuard } from "./helpers/mutation-guard.mjs";
import { setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";
import { applyMutation, mutationsOf } from "../server/mutation-rules.mjs";

const env = setupTestEnv("rt-model-compare-");
after(env.cleanup);

const { compareModels, followTogether, selfCheck, touchesRule } = await import(path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/model-compare.mjs"));

const guard = createMutationGuard(path.join(env.root, "repo"));
const realJava = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, "java")).find((file) => fs.existsSync(file));

const configured = (strict, loose, rules) => `SPECIFICATION Spec
CONSTANTS
  Strict = ${strict}
  Loose = ${loose}
INVARIANTS ${rules}
`;

/** Each variable but `total` is read by one thing only: a rule, the witness, a broken configuration's rule, `Even`, or nothing. */
const TALLY = {
  "Tally.tla": `---- MODULE Tally ----
EXTENDS Integers

CONSTANTS Strict, Loose

VARIABLES total, ruled, witnessed, broken, shown, armed, spare
others == <<ruled, witnessed, broken, shown, armed, spare>>

Even == shown % 2 = 0

Init == /\\ total = 0
        /\\ ruled = 0
        /\\ witnessed = 0
        /\\ broken = 0
        /\\ shown = 0
        /\\ armed = 0
        /\\ spare = 0

Arm == /\\ total = 0
       /\\ armed = 0
       /\\ armed' = 1
       /\\ UNCHANGED <<total, ruled, witnessed, broken, shown, spare>>

Add(by, note) == /\\ total + by <= 2
                 /\\ total' = total + by
                 /\\ ruled' = 1
                 /\\ witnessed' = 1
                 /\\ broken' = 1
                 /\\ shown' = 2
                 /\\ UNCHANGED <<armed, spare>>

Late == /\\ total = 2
        /\\ armed = 1
        /\\ total' = 3
        /\\ UNCHANGED others

Rest == /\\ total = 3
        /\\ total' = total
        /\\ UNCHANGED others

Slip == /\\ ~Strict
        /\\ total = 3
        /\\ total' = 4
        /\\ UNCHANGED others

Slide == /\\ Loose
         /\\ total = 3
         /\\ total' = 5
         /\\ UNCHANGED others

Next == \\/ Arm
        \\/ \\E by \\in 1..2, note \\in {"plain"} : Add(by, note)
        \\/ Late
        \\/ Rest
        \\/ Slip
        \\/ Slide

Spec == Init /\\ [][Next]_<<total, others>>
====
`,
  "Rules.tla": `---- MODULE Rules ----
EXTENDS Tally

Ruled == TRUE /\\ ruled < 2
Kept == broken < 2

Witness == witnessed = 1
====
`,
  "Normal.cfg": configured("TRUE", "FALSE", "Ruled"),
  "Broken.cfg": configured("FALSE", "FALSE", "Ruled Kept"),
  "Broken.Ruled.cfg": configured("TRUE", "TRUE", "Ruled"),
};
const VIEW = ["total", "Even"];

let folders = 0;
function modelOf(files, ...edits) {
  const dir = path.join(env.root, `model-${++folders}`);
  const unused = new Set(edits);
  fs.mkdirSync(dir);
  for (const [name, content] of Object.entries(files)) {
    let text = content;
    for (const edit of edits) {
      if (!text.includes(edit[0])) continue;
      text = text.replaceAll(edit[0], () => edit[1]);
      unused.delete(edit);
    }
    fs.writeFileSync(path.join(dir, name), text);
  }
  assert.deepEqual([...unused], [], "every edit fits the model");
  return dir;
}

const filesOf = (dir) => Object.fromEntries(fs.readdirSync(dir).map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")]));
const tally = modelOf(TALLY);
const compared = (...edits) => compareModels({ original: tally, changed: modelOf(TALLY, ...edits), view: VIEW });

/** Runs `use` with a `java` that does `lines` for each start of the checker, in the checker's folder, and is the real one else. */
function withChecker(lines, use) {
  const bin = fs.mkdtempSync(path.join(env.root, "bin-"));
  fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh
case "$*" in
  *tlc2.TLC*)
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

test("P-9.1 models that differ in a condition that is always true and in what nobody reads are the same", () => {
  const answer = compared(
    ["/\\ total + by <= 2", "/\\ total + by <= 2 /\\ by > 0"],
    ["/\\ spare = 0", "/\\ spare \\in {7, 8}"],
  );
  assert.deepEqual(answer, { answer: "same" });
});

const REST = "/\\ total' = total\n        /\\ UNCHANGED others";
const REST_ONCE = "/\\ total' = total\n        /\\ spare = 0\n        /\\ spare' = 1\n        /\\ UNCHANGED <<ruled, witnessed, broken, shown, armed>>";
const DIFFERENCES = [
  ["a starting state", ["/\\ total = 0\n        /\\ ruled", "/\\ total \\in {0, 1}\n        /\\ ruled"], "Normal.cfg", "changed", /^Init: .*total = 1\b/],
  ["one input of an action", ['{"plain"}', '{"plain", "odd"}'], "Normal.cfg", "changed", /^Add\(1, "odd"\): .*total = 1\b/],
  ["the action's name", ["Late", "Tardy"], "Normal.cfg", "original", /^Late: .*total = 3\b/],
  ["a value that only the witness reads", ["witnessed' = 1", "witnessed' = 5"], "Normal.cfg", "original", /^Add\(1, "plain"\): .*witnessed = 1\b/],
  ["a value that only the rule of a broken configuration reads", ["broken' = 1", "broken' = 0"], "Normal.cfg", "original", /^Add\(1, "plain"\): .*broken = 1\b/],
  ["a variable that only a definition of the view reads", ["shown' = 2", "shown' = 4"], "Normal.cfg", "original", /^Add\(1, "plain"\): .*shown = 2\b.*Even = TRUE\b/],
  ["a step that leads back to the same state", ["        \\/ Rest\n", ""], "Normal.cfg", "original", /^Rest: .*total = 3\b/],
  ["how often such a step can be taken", [REST, REST_ONCE], "Normal.cfg", "original", /^Rest: .*total = 3\b/],
  ["a hidden variable that shows only later", ["armed' = 1", "armed' = 2"], "Normal.cfg", "original", /^Late: .*total = 3\b/],
  ["a step under Broken.cfg only", ["total' = 4", "total' = 6"], "Broken.cfg", "original", /^Slip: .*total = 4\b/],
  ["a step under a second broken configuration only", ["total' = 5", "total' = 6"], "Broken.Ruled.cfg", "original", /^Slide: .*total = 5\b/],
];

for (const [what, edit, config, only, step] of DIFFERENCES) {
  test(`P-9.1 models that differ in ${what} are different, with the step`, () => {
    const answer = compared(edit);
    assert.deepEqual([answer.answer, answer.config, answer.only], ["different", config, only], JSON.stringify(answer));
    assert.match(answer.step, step);
  });
}

test("P-9.1 the steps before a late difference are told, the start first", () => {
  const { after: before } = compared(["armed' = 1", "armed' = 2"]);
  assert.deepEqual(before.map((step) => step.split(":")[0]), ["Init", "Arm", 'Add(2, "plain")']);
});

test("a definition of the view that gives another value is a difference, also when every variable is the same", () => {
  const file = "Budget.tla";
  const text = fs.readFileSync(path.join(guard.modelDir, file), "utf8");
  const change = mutationsOf(text, "tla").find(({ after: line }) => line.includes("Level == IF left < 1"));
  const answer = compareModels({ original: guard.modelDir, changed: modelOf({ ...filesOf(guard.modelDir), [file]: applyMutation(text, change) }), view: guard.view });
  assert.deepEqual([answer.answer, answer.only], ["different", "original"]);
  assert.match(answer.step, /^Spend\(3\): .*left = 1\b.*Level = "low"/);
});

const WIDE = '[first |-> "a long text that the checker does not write on one line", second |-> {"one more long text", "and another long text"}]';
const holding = (value, before = "") => modelOf({
  "Rules.tla": `---- MODULE Rules ----
EXTENDS Integers
VARIABLES held, put
${before}
Init == held = 0 /\\ put = 0
Put(value) == put = 0 /\\ put' = 1 /\\ held' = value
Next == Put(${value})
Spec == Init /\\ [][Next]_<<held, put>>
Witness == put = 1
====
`,
  "Normal.cfg": "SPECIFICATION Spec\n",
});
const comparedValues = (one, other) => compareModels({ original: holding(...one), changed: holding(...other), view: ["held"] }).answer;

test("equal values are the same however the checker writes them, and other values are not", () => {
  const texts = 'Texts == <<"c", "b", "and another long text">>';
  assert.equal(comparedValues([`<<1..3, {"a", "b", "c"}, ${WIDE}>>`], [`<<{3, 1, 2}, {"a", "b", "c"}, ${WIDE}>>`, texts]), "same");
  assert.equal(comparedValues([WIDE], [WIDE.replace("another", "yet another")]), "different");
  assert.equal(comparedValues(["{1, 2}"], ["<<1, 2>>"]), "different");
  assert.equal(comparedValues(['"1"'], ["1"]), "different");
});

test("a model whose start is written twice, with values of every form the checker writes, is the same as itself", () => {
  const forms = modelOf({
    "Rules.tla": `---- MODULE Rules ----
EXTENDS Integers, TLC
CONSTANTS one, two
VARIABLES at, form
Init == at = 0 /\\ (form = 0 \\/ form = 0 \\/ form = one)
Move == /\\ at = 0
        /\\ at' = 1
        /\\ form' = <<{two, one}, TRUE, -3, 1..3, 1..0, "q\\"\\\\\\t", [ab |-> {}, c_1 |-> one], (2 :> "" @@ 3 :> <<>>), [n \\in {} |-> 1], [n \\in {"a b"} |-> n]>>
Next == Move
Spec == Init /\\ [][Next]_<<at, form>>
Witness == at = 1
====
`,
    "Normal.cfg": "SPECIFICATION Spec\nCONSTANTS\n  one = one\n  two = two\n",
  });
  assert.deepEqual(compareModels({ original: forms, changed: forms, view: ["at", "form"] }), { answer: "same" });
});

const reasonOf = (answer) => {
  assert.equal(answer.answer, "no answer", JSON.stringify(answer));
  return answer.reason;
};
const withItself = (options) => compareModels({ original: tally, changed: tally, view: VIEW, ...options });

test("P-9.2 a checker that is stopped by the limit gives no answer", () => {
  const answer = withItself({ limitSec: 0.001 });
  assert.match(reasonOf(answer), /^Normal\.cfg, original model: the checker did not end within 0\.001 s$/);
});

test("a comparison that does not end in time gives no answer", () => {
  const graph = { steps: { textOf: String }, seen: [0], next: [[0]], starts: [0] };
  assert.equal(followTogether(graph, graph).answer, "same");
  assert.match(reasonOf(followTogether(graph, graph, { limitSec: -1 })), /did not end within/);
});

test("a comparison that passes its limit with the last states gives no answer", (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const next = [[0]];
  Object.defineProperty(next, 0, { get: () => { now = 101; return [0]; } });
  const graph = { steps: { textOf: String }, seen: [0], next, starts: [0] };
  assert.match(reasonOf(followTogether(graph, graph, { limitSec: 0.1 })), /did not end within 0\.1 s/);
});

const GRAPH = "GC_graph.dot";
const rewritten = (command) => `${command} ${GRAPH} > cut; mv cut ${GRAPH}; exit $code`;
const FAILURES = [
  ["exits with an error", "exit 1", /exit 1\b/],
  ["prints a failure beside its ending", "echo 'java.io.IOException: No space left on device' >&2; exit $code", /No space left/],
  ["writes nothing", `rm ${GRAPH}; exit $code`, /wrote no states/],
  ["leaves the file empty", `: > ${GRAPH}; exit $code`, /./],
  ["writes a file without its last line", rewritten("sed '$d'"), /end .* is missing/],
  ["writes a file without its last steps", rewritten("awk '/rank = same/ { exit } { if (n++) print last; last = $0 }'"), /end .* is missing/],
  ["loses a state", rewritten("grep -v 'total = 3'"), /wrote \d+ states and reports \d+/],
  ["loses a step", rewritten("awk '/ -> / && !lost { lost = 1; next } { print }'"), /wrote \d+ steps and reports \d+/],
  ["writes a line that cannot be read", rewritten("sed 's/^\\(-*[0-9]*\\) -> .*/\\1 ->/'"), /line that cannot be read/],
  ["writes a value that cannot be read", rewritten("sed 's/total = 1/total = <expression>/'"), /value that cannot be read/],
  ["leaves a variable out of a state", rewritten("sed 's/spare = 0/0/'"), /other variables/],
];

test("P-9.2 a checker that fails or writes an incomplete file gives no answer for a model and itself", () => {
  for (const [what, lines, reason] of FAILURES) {
    const answer = withChecker(`'${realJava}' "$@"\ncode=$?\n${lines}`, () => withItself());
    assert.match(reasonOf(answer), reason, what);
    assert.equal(answer.checkerFailed, true, what);
  }
});

const RECORDED = {
  "Rules.tla": `---- MODULE Rules ----
EXTENDS Integers
VARIABLES at, spare
Init == at \\in {0, 1} /\\ spare = 0
Move(by) == at < 4 /\\ at' = at + by /\\ UNCHANGED spare
Done == at > 4 /\\ UNCHANGED <<at, spare>>
Next == (\\E by \\in {2} : Move(by)) \\/ Done
Spec == Init /\\ [][Next]_<<at, spare>>
Witness == at = 4
====
`,
  "Normal.cfg": "SPECIFICATION Spec\n",
};
const replaced = (from, to) => (text) => text.replace(from, to);
const hidden = (value) => replaced("spare = 0", `spare = ${value}`);
const lineMoved = (from, to) => (text) => {
  const lines = text.split("\n");
  const [line] = lines.splice(lines.findIndex((one) => from.test(one)), 1);
  lines.splice(lines.findIndex((one) => to.test(one)), 0, line);
  return lines.join("\n");
};
const RANK = /^\{rank = same; .*\n/m;
const DAMAGES = {
  "a head line is missing": [
    replaced("strict digraph DiskGraph {\n", ""), replaced("nodesep=0.35;\n", ""), replaced("subgraph cluster_graph {\n", ""), replaced('color="white";\n', ""),
  ],
  "a head line is another one or there twice": [replaced("strict digraph", "digraph"), replaced("nodesep=0.35;\n", "nodesep=0.35;\nnodesep=0.35;\n")],
  "a start is not marked": [replaced(",style = filled]", "];")],
  "a state that is no start is marked as one": [replaced(/"\];$/m, '",style = filled]')],
  "a rank is missing, there twice or incomplete": [
    replaced(RANK, ""), replaced(RANK, (rank) => rank + rank), replaced(/same; -?\d+;/, "same; "), replaced(/same; (-?\d+;)/, "same; $1$1"),
    replaced(/same; -?\d+;/, "same; 7;"), replaced(/;\}$/m, "}"),
  ],
  "a line is not in its place": [lineMoved(/style = filled/, /rank = same/), lineMoved(/ -> /, /style = filled/), lineMoved(/rank = same/, / -> /), lineMoved(/rank = same/, /^\}$/)],
  "a step leads to another state": [(text) => {
    const targets = [...text.matchAll(/ -> (-?\d+)/g)].map(([, id]) => id);
    return text.replace(` -> ${targets[0]}`, ` -> ${targets.at(-1)}`);
  }],
  "a state has a step that the model does not have": [
    replaced('\\"Move\\", <<2>>', '\\"Fly\\", <<2>>'), replaced('\\"Move\\", <<2>>', '\\"Move\\", <<>>'), replaced('\\"Move\\", <<2>>', '\\"Init\\", <<>>'),
    replaced('\\"Init\\", <<>>', '\\"Move\\", <<2>>'), replaced('<<\\"Move\\", <<2>>>>', '\\"Move\\"'),
  ],
  "a label has an escape that the checker does not write": [replaced("at = 0", "at = \\0"), replaced("at = 0", "at = \\t0"), hidden('\\"\\\\q\\"')],
  "a hidden variable has a value that the checker does not write": [
    "", "<expression>", "0 0", "00", "-0", "4294967296", "unknown", "3..1", "1..", "<<0", "<<0,>>", "{0 1}", "[a |-> 0, a |-> 1]", "[]", "[0 |-> 1]", "()",
    "(0 :> 1 @@ 0 :> 2)", '\\"open', "\u00e4", '\\"\u00e4\\"', "0\t",
  ].map(hidden),
};

test("P-9.2 one damaged line or value in a file that has the reported numbers gives no answer", () => {
  const model = modelOf(RECORDED);
  const [graph, output] = ["graph", "output"].map((name) => path.join(env.root, `recorded-${name}`));
  const ask = () => compareModels({ original: model, changed: model, view: ["at"] });
  const recording = `'${realJava}' "$@" > '${output}'\ncode=$?\ncat '${output}'\ncp ${GRAPH} '${graph}'\nexit $code`;
  assert.deepEqual(withChecker(recording, ask), { answer: "same" });

  const written = { graph: fs.readFileSync(graph, "utf8"), output: fs.readFileSync(output, "utf8") };
  withChecker(`cp '${graph}' ${GRAPH}\ncat '${output}'\nexit 0`, () => {
    assert.deepEqual(ask(), { answer: "same" });
    const damaged = (what, file, text) => {
      assert.notEqual(text, written[path.basename(file).replace("recorded-", "")], what);
      fs.writeFileSync(file, text);
      const answer = ask();
      reasonOf(answer);
      assert.equal(answer.checkerFailed, true, what);
    };
    for (const [what, damages] of Object.entries(DAMAGES)) {
      for (const [n, damage] of damages.entries()) damaged(`${what} (${n + 1})`, graph, damage(written.graph));
    }
    fs.writeFileSync(graph, written.graph);
    for (const report of [/^Finished computing initial states: 2/m, /^The depth of the complete state graph search is \d+/m]) {
      damaged(`${report} is another number`, output, written.output.replace(report, (line) => line.replace(/\d+$/, "9")));
      damaged(`${report} is missing`, output, written.output.replace(report, "-"));
    }
  });
});

test("P-9.2 a model without a step gives no answer, also when it is compared with itself", () => {
  const still = modelOf(TALLY, ["/\\ total = 0\n       /\\ armed = 0", "/\\ total = 9\n       /\\ armed = 0"], ["total + by <= 2", "total + by <= 0"]);
  assert.match(reasonOf(compareModels({ original: still, changed: still, view: VIEW })), /the model has no step/);
  assert.match(reasonOf(compareModels({ original: tally, changed: still, view: VIEW })), /^Normal\.cfg, changed model: the model has no step/);
});

test("P-9.2 a model that the checker cannot evaluate gives no answer, and that is not a failure of the checker", () => {
  const answer = compared(["total' = total + by", 'total\' = total + "by"']);
  assert.match(reasonOf(answer), /^Normal\.cfg, changed model: /);
  assert.equal(answer.checkerFailed, false);
});

test("models that cannot be compared give no answer", () => {
  const cases = [
    [[["\\/ Rest", "\\/ total' = 3 /\\ UNCHANGED others"]], /Next itself changes total/],
    [[["spare", "extra"], ["Even == shown", "Even == extra + shown"]], /only one of the two models has the variable extra/],
    [[["Even", "Odd"]], /the view names Even/],
    [[["Witness", "Seen"]], /no definition Witness/],
    [[["Arm", "GC_Arm"]], /GC_Arm starts with GC_/],
    [[["plain", "pl\u00e4in"]], /outside ASCII/],
  ];
  for (const [edits, reason] of cases) assert.match(reasonOf(compared(...edits)), reason);
  const { "Broken.Ruled.cfg": _, ...fewer } = TALLY;
  assert.match(reasonOf(compareModels({ original: tally, changed: modelOf(fewer), view: VIEW })), /same configurations/);
  assert.match(reasonOf(withItself({ view: [] })), /the view names nothing/);
});

/** The change in the model in `dir` that puts `replacement` in the place of `original`. */
function changeIn(dir, file, original, replacement) {
  const start = fs.readFileSync(path.join(dir, file), "utf8").indexOf(original);
  assert.ok(start >= 0, `${file} has "${original}"`);
  return { file, id: "own", start, end: start + original.length, original, replacement };
}

test("P-9.2 a change in what a rule or the witness reads touches a rule, also when it changes nothing", () => {
  assert.deepEqual(compared(["TRUE /\\ ruled < 2", "ruled = ruled /\\ ruled < 2"]), { answer: "same" });
  assert.equal(touchesRule(tally, changeIn(tally, "Rules.tla", "TRUE", "ruled = ruled")), true);
  assert.equal(touchesRule(tally, changeIn(tally, "Rules.tla", "witnessed = 1", "witnessed >= 1")), true);
  assert.equal(touchesRule(tally, changeIn(tally, "Rules.tla", "broken < 2", "broken <= 2")), true);
  assert.equal(touchesRule(guard.modelDir, changeIn(guard.modelDir, "Budget.tla", "left < 0", "left <= 0")), true);
});

test("a change in what neither a rule nor the witness reads touches no rule", () => {
  assert.equal(touchesRule(tally, changeIn(tally, "Tally.tla", "% 2 = 0", "% 2 # 0")), false);
  assert.equal(touchesRule(tally, changeIn(tally, "Tally.tla", "total + by <= 2", "total + by < 2")), false);
  assert.equal(touchesRule(guard.modelDir, changeIn(guard.modelDir, "Budget.tla", "left <= 1", "left < 1")), false);
});

const ONE_FIRST = {
  "Rules.tla": `---- MODULE Rules ----
EXTENDS Integers
CONSTANTS Last
VARIABLES at
Init == at = 0
Begin == at = 0 /\\ at' = 1
Move(by) == at > 0 /\\ at + by <= Last /\\ at' = at + by
Done == at = Last /\\ UNCHANGED at
Next == \\/ Begin
        \\/ \\E by \\in 1..2 : Move(by)
        \\/ Done
Spec == Init /\\ [][Next]_at
InRange == at < 3
Witness == at = 2
====
`,
  "Normal.cfg": "SPECIFICATION Spec\nCONSTANT Last = 2\nINVARIANT InRange\n",
  "Broken.cfg": "SPECIFICATION Spec\nCONSTANT Last = 3\nINVARIANT InRange\n",
};
const oneFirst = modelOf(ONE_FIRST);

/** What `selfCheck` says of the model in `dir`, by default the one whose only first action is `Begin`, and its checks. */
function selfChecked(options, dir = oneFirst) {
  const checks = [];
  const passed = selfCheck(dir, { view: ["at"], onRun: ({ run, ending, detail }) => checks.push({ run, ending, detail }), ...options });
  return { passed, runs: checks.map(({ run }) => run), last: checks.at(-1) };
}

test("P-9.3 the self-check passes for the small guard, with every action taken out under every configuration", () => {
  const runs = [];
  assert.equal(selfCheck(guard.modelDir, { view: guard.view, onRun: ({ run, seconds }) => runs.push([run, seconds > 0]) }), true);
  const names = ["Normal.cfg", "Broken.cfg"].flatMap((config) => [config, ...["Done", "Refill", "Spend"].map((action) => `${config} without ${action}`)]);
  assert.deepEqual(Object.fromEntries(runs), Object.fromEntries(names.map((name) => [name, true])));
  assert.equal(runs.length, names.length);
});

test("P-9.3 the self-check passes when a copy is left with starts and no step, and the comparison gives no answer for it", () => {
  const { passed, runs } = selfChecked();
  assert.equal(passed, true);
  assert.ok(runs.includes("Normal.cfg without Begin"));
  const withoutBegin = modelOf(ONE_FIRST, ["Begin == at = 0", "Begin == FALSE /\\ at = 0"]);
  assert.match(reasonOf(compareModels({ original: oneFirst, changed: withoutBegin, view: ["at"] })), /changed model: the model has no step/);
});

test("P-9.3 the self-check fails when the comparison is wrong for one action under Broken.cfg only", () => {
  const compare = (first, second, options) => (options.config === "Broken.cfg" && options.without === "Move"
    ? { answer: "same" } : followTogether(first, second, options));
  const { passed, last } = selfChecked({ compare });
  assert.equal(passed, false);
  assert.deepEqual([last.run, last.ending], ["Broken.cfg without Move", "same"]);
});

test("P-9.3 the self-check fails when the comparison always gives the same answer", () => {
  const always = (answer) => selfChecked({ compare: () => ({ answer }) }).passed;
  assert.equal(always("same"), false);
  assert.equal(always("different"), false);
  assert.equal(always("no answer"), false);
});

test("P-9.3 the self-check fails when the checker is killed on the copy without a step", () => {
  const { passed, last } = withChecker("if grep -q 'FALSE /. Begin' GC_Compare.tla; then kill -9 $$; fi", () => selfChecked());
  assert.equal(passed, false);
  assert.deepEqual(last, { run: "Normal.cfg without Begin", ending: "no answer", detail: "the checker was killed (SIGKILL)" });
});

test("P-9.3 the self-check fails when the normal configuration shows no action", () => {
  const onlyDone = modelOf(ONE_FIRST, ["at' = 1", "Last > 2 /\\ at' = 1"], ["Done == at = Last", "Done == at = 0"]);
  const { passed, last } = selfChecked({}, onlyDone);
  assert.equal(passed, false);
  assert.match(last.detail, /no action occurs under Normal\.cfg/);
  const nothing = selfChecked({}, modelOf(ONE_FIRST, ["at' = 1", "Last > 2 /\\ at' = 1"]));
  assert.equal(nothing.passed, false);
  assert.match(nothing.last.detail, /the model has no step/);
});

test("a model with more states than can be compared gives no answer, with their number, and the self-check fails", () => {
  const ofGuard = { original: guard.modelDir, changed: guard.modelDir, view: guard.view };
  const tooMany = /^the model has (\d+) states, more than the (\d+) that can be compared$/;
  const refusedAt = (mostStates) => {
    const answer = compareModels({ ...ofGuard, mostStates });
    const [place, reason] = reasonOf(answer).split(" model: ");
    assert.equal(answer.checkerFailed, false);
    return [place, ...tooMany.exec(reason).slice(1).map(Number)];
  };
  withChecker(`'${realJava}' "$@"\ncode=$?\nrm ${GRAPH}; exit $code`, () => {
    const [place, states, bound] = refusedAt(10);
    assert.deepEqual([place, bound], ["Normal.cfg, original", 10]);
    assert.ok(states > 10, String(states));
    assert.deepEqual(refusedAt(states - 1), [place, states, states - 1]);
    assert.match(reasonOf(compareModels({ ...ofGuard, mostStates: states })), /wrote no states/);

    const { passed, last } = selfChecked({ view: guard.view, mostStates: 10 }, guard.modelDir);
    assert.equal(passed, false);
    assert.deepEqual([last.run, last.ending], ["Normal.cfg", "no answer"]);
    assert.deepEqual(tooMany.exec(last.detail).slice(1).map(Number), [states, 10]);
  });
});

test("the folder of a comparison is gone after an error", () => {
  const temporary = fs.mkdtempSync(path.join(env.root, "temporary-"));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = temporary;
  let during;
  try {
    const compare = () => {
      during = fs.readdirSync(temporary);
      throw new Error("out of memory");
    };
    assert.throws(() => selfChecked({ view: guard.view, compare }, guard.modelDir), /^Error: out of memory$/);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
  assert.match(during.join(), /^guard-mutate-\w+$/);
  assert.deepEqual(fs.readdirSync(temporary), []);
});

test("both folders are only read, nothing is left behind, and a symbolic link in one is refused before anything is written", () => {
  const linked = modelOf(TALLY);
  fs.symlinkSync("Rules.tla", path.join(linked, "GC_Compare.tla"));
  const changed = modelOf(TALLY, ["total' = 5", "total' = 6"]);
  const before = [tally, changed, linked].map(filesOf);
  const temporary = path.join(env.root, "temporary");
  fs.mkdirSync(temporary);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = temporary;
  try {
    assert.equal(compareModels({ original: tally, changed, view: VIEW }).answer, "different");
    process.env.TMPDIR = path.join(temporary, "missing");
    assert.throws(() => compareModels({ original: tally, changed: linked, view: VIEW }), /GC_Compare\.tla in .* is a symbolic link/);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
  assert.deepEqual(fs.readdirSync(temporary), []);
  assert.deepEqual([tally, changed, linked].map(filesOf), before);
});
