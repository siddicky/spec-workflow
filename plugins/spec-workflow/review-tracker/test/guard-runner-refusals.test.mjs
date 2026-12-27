import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, PLUGIN_ROOT, TRACKER_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-refusals-");
after(env.cleanup);

const GUARD_SKILL = path.join(PLUGIN_ROOT, "skills", "spec-guard");
const TLC_CHECK = path.join(GUARD_SKILL, "scripts", "tlc-check.sh");
const RECORDED = path.join(TRACKER_ROOT, "test", "fixtures", "tlc", "recorded");
const COMMITTED_SPECS = path.resolve(PLUGIN_ROOT, "..", "..", ".claude", "specs");
const EXIT_CLEAN = 0;
const EXIT_INVARIANT_VIOLATED = 12;

const recorded = (name) => fs.readFileSync(path.join(RECORDED, `${name}.txt`), "utf8");

function documentedModel() {
  const doc = fs.readFileSync(path.join(GUARD_SKILL, "property-checks.md"), "utf8");
  const example = doc.slice(doc.indexOf("## Example: a retry must not charge twice"));
  const block = (label) => {
    const at = example.indexOf(`\n\`${label}\``);
    assert.notEqual(at, -1, `property-checks.md shows ${label}`);
    const [, body] = example.slice(at).match(/\n```[a-z]*\n([\s\S]*?)\n```/);
    return `${body}\n`;
  };
  const normal = block("Normal.cfg");
  const broken = normal.replace("SameKey = TRUE", "SameKey = FALSE");
  assert.notEqual(broken, normal);
  return {
    "Checkout.tla": block("Checkout.tla"),
    "Rules.tla": block("Rules.tla"),
    "Normal.cfg": normal,
    "Broken.cfg": broken,
    "Property.md": block("Property.md"),
  };
}

const MODEL = documentedModel();
const EXAMPLE_RUNS = {
  Normal: { output: recorded("example-normal"), exit: EXIT_CLEAN },
  Witness: { output: recorded("example-witness"), exit: EXIT_INVARIANT_VIOLATED },
  Broken: { output: recorded("example-broken"), exit: EXIT_INVARIANT_VIOLATED },
};

let runs = 0;
function runGuard({ model = {}, checker = {}, base = MODEL } = {}) {
  const root = path.join(env.root, `run-${++runs}`);
  const modelDir = path.join(root, "model");
  const checkerDir = path.join(root, "checker");
  const started = path.join(checkerDir, "started.log");
  fs.mkdirSync(checkerDir, { recursive: true });
  for (const [name, text] of Object.entries({ ...base, ...model })) {
    fs.mkdirSync(path.dirname(path.join(modelDir, name)), { recursive: true });
    fs.writeFileSync(path.join(modelDir, name), text);
  }
  for (const [name, { output, exit }] of Object.entries({ ...EXAMPLE_RUNS, ...checker })) {
    fs.writeFileSync(path.join(checkerDir, `${name}.cfg.out`), output);
    fs.writeFileSync(path.join(checkerDir, `${name}.cfg.exit`), String(exit));
  }
  const fakeTlc = path.join(checkerDir, "fake-tlc.sh");
  fs.writeFileSync(
    fakeTlc,
    `while [ "$1" != -config ]; do shift; done
echo "$2" >> "${started}"
cp "$2" "${checkerDir}/$2.seen"
cat "${checkerDir}/$2.out"
exit "$(cat "${checkerDir}/$2.exit")"
`,
  );
  const r = spawnSync("sh", [TLC_CHECK, "P-1.1", modelDir], {
    encoding: "utf8",
    env: cleanChildEnv({ TLC_CMD: `sh ${fakeTlc}`, TLC_EVIDENCE_DIR: "" }),
  });
  return {
    status: r.status,
    stdout: r.stdout,
    configSeenByChecker: (name) => fs.readFileSync(path.join(checkerDir, `${name}.seen`), "utf8"),
    outcome: r.stdout.trimEnd().split("\n").at(-1),
    checkerRuns: fs.existsSync(started) ? fs.readFileSync(started, "utf8").trim().split("\n") : [],
  };
}

function assertRefusedBeforeChecker(result, construct) {
  assert.match(result.outcome, /^P-1\.1: NOT CHECKED \(.+\)$/, result.stdout);
  assert.ok(result.outcome.includes(construct), `${result.outcome} names ${construct}`);
  assert.equal(result.status, 2);
  assert.deepEqual(result.checkerRuns, []);
}

function assertHolds(result) {
  assert.equal(result.outcome, "P-1.1: holds", result.stdout);
  assert.equal(result.status, 0);
  assert.deepEqual(result.checkerRuns, ["Normal.cfg", "Witness.cfg", "Broken.cfg"]);
}

const inBothConfigs = (edit) => ({
  "Normal.cfg": edit(MODEL["Normal.cfg"]),
  "Broken.cfg": edit(MODEL["Broken.cfg"]),
});
const appended = (text) => inBothConfigs((cfg) => `${cfg}${text}\n`);

describe("directives that narrow the search", () => {
  const REFUSED = [
    ["CONSTRAINT", "CONSTRAINT Small"],
    ["CONSTRAINTS", "CONSTRAINTS Small"],
    ["ACTION_CONSTRAINT", "ACTION_CONSTRAINT Small"],
    ["VIEW", "VIEW Small"],
    ["SYMMETRY", "SYMMETRY Small"],
    ["ALIAS", "ALIAS Small"],
    ["TYPE", "TYPE Small"],
    ["TYPE_CONSTRAINT", "TYPE_CONSTRAINT Small"],
    ["CHECK_DEADLOCK FALSE", "CHECK_DEADLOCK FALSE"],
  ];
  const PLACES = [
    ["on its own line", (d) => appended(d)],
    ["behind a block comment", (d) => appended(`(* bounds *) ${d}`)],
    ["after a block comment that ends on its line", (d) => appended(`(* bounds\n   more *) ${d}`)],
    ["on the line of another directive", (d) => inBothConfigs((cfg) => cfg.replace("SPECIFICATION Spec", `SPECIFICATION Spec ${d}`))],
    ["with its value on the next line", (d) => appended(d.replace(" ", "\n  "))],
    ["glued to the closing brace of a set", (d) => appended(`CONSTANT Allowed = {TRUE, FALSE}${d}`)],
    ["glued to the closing quote of a string", (d) => appended(`CONSTANT Label = "a b"${d}`)],
  ];
  for (const [name, directive] of REFUSED) {
    for (const [place, model] of PLACES) {
      test(`P-10.1 ${name} ${place} is refused by name before the checker starts`, () => {
        assertRefusedBeforeChecker(runGuard({ model: model(directive) }), `uses ${name}:`);
      });
    }
  }

  test("P-10.1 a CONSTRAINT after a comment that a carriage return ends is refused", () => {
    assertRefusedBeforeChecker(runGuard({ model: appended("\\* bounds\rCONSTRAINT Small") }), "uses CONSTRAINT:");
  });

  const LIVE_AFTER_COMMENT = [
    ["a nested comment", "(* outer (* inner *) *)CONSTRAINT Small"],
    ["a nested comment that holds a line-comment mark", "(* outer (* inner *) \\* notes *) CONSTRAINT Small"],
    ["a nested comment that holds a quote", '(* outer (* inner *) note "bounds *) CONSTRAINT Small'],
    ["a nested comment over several lines", "(* outer\n(* inner\n*) more\n*) CONSTRAINT Small"],
  ];
  for (const [place, text] of LIVE_AFTER_COMMENT) {
    test(`P-10.1 a CONSTRAINT after ${place} is refused`, () => {
      assertRefusedBeforeChecker(runGuard({ model: appended(text) }), "Normal.cfg uses CONSTRAINT:");
    });
  }

  const afterSpecification = (text) => inBothConfigs((cfg) => cfg.replace("SPECIFICATION Spec", `SPECIFICATION Spec${text}`));
  for (const [place, text] of [
    ["on the line of SPECIFICATION", " UNHEARD_OF Small"],
    ["on the line after SPECIFICATION", "\nUNHEARD_OF Small"],
    ["after CHECK_DEADLOCK TRUE", "\nCHECK_DEADLOCK TRUE UNHEARD_OF Small"],
  ]) {
    test(`P-10.1 an unknown directive ${place} is refused by its own name`, () => {
      assertRefusedBeforeChecker(runGuard({ model: afterSpecification(text) }), "Normal.cfg uses UNHEARD_OF:");
    });
  }

  test("P-10.1 a directive only Broken.cfg has, after a comment that a carriage return ends, is refused", () => {
    const model = { "Broken.cfg": `${MODEL["Broken.cfg"]}\\* note\rCHECK_DEADLOCK FALSE\n` };
    assertRefusedBeforeChecker(runGuard({ model }), "CHECK_DEADLOCK FALSE");
  });

  for (const [ending, name] of [["\r", "carriage returns"], ["\r\n", "carriage returns and newlines"]]) {
    test(`P-10.1 a Broken.cfg whose lines end in ${name} still matches Normal.cfg`, () => {
      assertHolds(runGuard({ model: { "Broken.cfg": MODEL["Broken.cfg"].replaceAll("\n", ending) } }));
    });
  }

  test("P-10.1 a PROPERTY glued to the closing brace of a set keeps the temporal refusal", () => {
    const model = appended("CONSTANT Allowed = {TRUE, FALSE}PROPERTY Live");
    assertRefusedBeforeChecker(runGuard({ model }), "Normal.cfg names a temporal PROPERTY");
  });

  test("P-10.1 a directive that TLC splits from WF_ is refused by name", () => {
    assertRefusedBeforeChecker(runGuard({ model: appended("CONSTANT Fair = WF_CONSTRAINT Small") }), "Normal.cfg uses CONSTRAINT:");
  });

  test("P-10.1 a constant value that TLC splits after WF_ is refused", () => {
    assertRefusedBeforeChecker(runGuard({ model: appended("CONSTANT Fair = WF_x") }), "CONSTANT Fair = WF_x");
  });

  const withAllowed = (normal, broken) => ({
    "Normal.cfg": `${MODEL["Normal.cfg"]}CONSTANT Allowed = ${normal}\n`,
    "Broken.cfg": `${MODEL["Broken.cfg"]}CONSTANT Allowed = ${broken}\n`,
  });

  test("P-10.1 a set written without spaces equals the same set written with them", () => {
    const result = runGuard({ model: withAllowed('{a, "b c", 3}', '{a,"b c",3}') });
    assertHolds(result);
    assert.match(result.stdout, /\(constant SameKey\)$/m);
  });

  test("P-10.1 a second constant changed inside a set is refused", () => {
    assertRefusedBeforeChecker(runGuard({ model: withAllowed('{a,"b c"}', '{a,"b  c"}') }), "changes 2 constants");
  });

  test("P-10.1 text inside a comment that opens on the INVARIANT line stays out of the witness run", () => {
    const comment = "(* other bounds\nCONSTANT MaxAttempts = 9 \\* *)";
    const result = runGuard({ model: inBothConfigs((cfg) => cfg.replace(/^INVARIANT .*$/m, (line) => `${line} ${comment}`)) });
    assertHolds(result);
    assert.match(result.configSeenByChecker("Normal.cfg"), /MaxAttempts = 9/);
    assert.doesNotMatch(result.configSeenByChecker("Witness.cfg"), /MaxAttempts = 9/);
  });

  test("P-10.1 CHECK_DEADLOCK TRUE is accepted", () => {
    assertHolds(runGuard({ model: appended("CHECK_DEADLOCK TRUE") }));
  });

  for (const comment of ["\\* CONSTRAINT Small", "(* CONSTRAINT Small *)", "(* bounds\nCONSTRAINT Small\n*)", "(* outer (* inner *) CONSTRAINT Small *)"]) {
    test(`P-10.1 a CONSTRAINT inside the comment ${JSON.stringify(comment)} is accepted`, () => {
      assertHolds(runGuard({ model: appended(comment) }));
    });
  }
});

describe("files the runner cannot read as TLC does", () => {
  const withLabel = (cfg, value) => `${cfg}CONSTANT Label = "${value}"\n`;
  const labels = (normal, broken) => ({
    "Normal.cfg": withLabel(MODEL["Normal.cfg"], normal),
    "Broken.cfg": withLabel(MODEL["Broken.cfg"], broken),
  });

  for (const [name, character] of [["NUL", "\0"], ["SOH", "\x01"], ["vertical tab", "\v"], ["form feed", "\f"], ["DEL", "\x7f"]]) {
    test(`P-10.1 a ${name} in a quoted constant of Normal.cfg is refused`, () => {
      assertRefusedBeforeChecker(runGuard({ model: labels(character, "?") }), "Normal.cfg holds a control character");
    });

    test(`P-10.1 a ${name} in a quoted constant of Broken.cfg is refused`, () => {
      assertRefusedBeforeChecker(runGuard({ model: labels("?", character) }), "Broken.cfg holds a control character");
    });
  }

  test("P-10.1 a NUL in a comment of Normal.cfg is refused", () => {
    assertRefusedBeforeChecker(runGuard({ model: appended("(* bounds \0 *)") }), "Normal.cfg holds a control character");
  });

  test("P-10.1 a NUL in the broken config of one rule is refused", () => {
    const model = { "Broken.AtMostOneCharge.cfg": `${MODEL["Broken.cfg"]}\\* \0\n` };
    assertRefusedBeforeChecker(runGuard({ model }), "Broken.AtMostOneCharge.cfg holds a control character");
  });

  test("P-10.1 a tab and text outside ASCII in a quoted constant are accepted", () => {
    assertHolds(runGuard({ model: labels("a\t\u00e9", "a\t\u00e9") }));
  });

  for (const file of ["Checkout.tla", "Rules.tla", "lib/Extra.tla"]) {
    test(`P-10.2 a NUL in ${file} is refused`, () => {
      const text = MODEL[file] ?? "---- MODULE Extra ----\n====\n";
      assertRefusedBeforeChecker(runGuard({ model: { [file]: `${text}\0` } }), `${file} holds a control character`);
    });
  }

  for (const file of ["Two\nLines.tla", "two\nlines/Extra.tla"]) {
    test(`P-10.2 the module path ${JSON.stringify(file)} is refused`, () => {
      const model = { [file]: "---- MODULE Extra ----\n====\n" };
      assertRefusedBeforeChecker(runGuard({ model }), `${file.replace("\n", " ")}: the path of this .tla file holds a line break`);
    });
  }
});

describe("models that are already committed", () => {
  const readModel = (...where) => {
    const dir = path.join(COMMITTED_SPECS, ...where);
    const names = fs.readdirSync(dir).filter((name) => /\.(cfg|tla|md)$/.test(name));
    return Object.fromEntries(names.map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")]));
  };

  for (const [spec, guard, rule, constant] of [
    ["guard-integrity", "KI-69", "NoMasquerade", "WriteAhead"],
    ["monotonic-gate-convergence", "KI-14", "NoCloseWithoutCredit", "NotesCredit"],
    ["monotonic-gate-convergence", "KI-2", "NoSilencedBlocker", "LaterOriginals"],
    ["monotonic-gate-convergence", "KI-20", "NoCloseOnUnanswered", "DemoteUnanswered"],
  ]) {
    test(`P-10.4 the committed guard ${guard} is still read, with ${constant} as the constant of its negative control`, () => {
      const output = EXAMPLE_RUNS.Broken.output.replaceAll("AtMostOneCharge", rule);
      const result = runGuard({ base: readModel(`${spec}.guards`, guard), checker: { Broken: { output, exit: EXIT_INVARIANT_VIOLATED } } });
      assertHolds(result);
      assert.ok(result.stdout.includes(`P-1.1: negative control: ${rule} <- Broken.cfg (constant ${constant})\n`), result.stdout);
    });
  }

  for (const [pin, name, construct] of [
    ["P-10.1", "constraint", "CONSTRAINT"],
    ["P-10.1", "exit2", "CONSTRAINT"],
    ["P-10.1", "view2", "VIEW"],
    ["P-10.1", "dead", "CHECK_DEADLOCK FALSE"],
    ["P-10.2", "assume", "ASSUME"],
    ["P-10.2", "inv2", "TLCSet"],
  ]) {
    test(`${pin} the evidence model ${name} is refused by name before the checker starts`, () => {
      assertRefusedBeforeChecker(runGuard({ base: readModel("pdd-guards.evidence", name) }), `uses ${construct}:`);
    });
  }
});

describe("words that limit or stop the check inside a module", () => {
  const inModule = (file, text) => {
    const edited = MODEL[file].replace(/\n====\n$/, () => `\n${text}\n====\n`);
    assert.notEqual(edited, MODEL[file]);
    return { [file]: edited };
  };
  const USES = [
    ["ASSUME", "ASSUME MaxAttempts < 3"],
    ["ASSUMPTION", "ASSUMPTION MaxAttempts < 3"],
    ["AXIOM", "AXIOM MaxAttempts < 3"],
    ["TLCSet", 'Stop == TLCSet("exit", TRUE)'],
    ["TLCSet", "Count == TLCSet(1, sent)"],
  ];
  for (const file of ["Checkout.tla", "Rules.tla"]) {
    for (const [word, text] of USES) {
      test(`P-10.2 ${text} in ${file} is refused by name before the checker starts`, () => {
        assertRefusedBeforeChecker(runGuard({ model: inModule(file, text) }), `${file} uses ${word}:`);
      });
    }
  }

  const STILL_READ_BY_TLC = [
    ["after a nested comment", "(* a (* b *) c *) ASSUME MaxAttempts < 3"],
    ["between strings that hold comment marks", 'Open == "(*"\nASSUME MaxAttempts < 3\nClose == "*)"'],
    ["after a string with an escaped quote", 'Quote == "\\" (*" ASSUME MaxAttempts < 3'],
    ["after a line comment that opens a block", "\\* (*\nASSUME MaxAttempts < 3"],
    ["after a comment that a carriage return ends", "\\* bounds\rASSUME MaxAttempts < 3"],
    ["on a line where /\\ takes the backslash of a comment mark", "Both == TRUE /\\* ASSUME MaxAttempts < 3"],
  ];
  for (const [place, text] of STILL_READ_BY_TLC) {
    test(`P-10.2 an ASSUME ${place} is refused`, () => {
      assertRefusedBeforeChecker(runGuard({ model: inModule("Checkout.tla", text) }), "Checkout.tla uses ASSUME:");
    });
  }

  for (const text of [
    'Stop == [Next]_TLCSet("exit", TRUE)',
    'Stop == <<Next>>_TLCSet("exit", TRUE)',
    'Stop == WF_TLCSet("exit", TRUE)(Next)',
    'Stop == SF_TLCSet("exit", TRUE)(Next)',
    'Stop == TRUE \\inTLCSet("exit", TRUE)',
  ]) {
    test(`P-10.2 the TLCSet that TLC reads in ${text} is refused`, () => {
      assertRefusedBeforeChecker(runGuard({ model: inModule("Checkout.tla", text) }), "Checkout.tla uses TLCSet:");
    });
  }

  test("P-10.2 an ASSUME is refused when the text before the module header opens a comment", () => {
    const { "Checkout.tla": body } = inModule("Checkout.tla", "ASSUME MaxAttempts < 3");
    assertRefusedBeforeChecker(runGuard({ model: { "Checkout.tla": `(* notes\n${body}` } }), "Checkout.tla uses ASSUME:");
  });

  test("P-10.2 an ASSUME in a module in a subdirectory is refused", () => {
    const model = { "lib/Extra.tla": "---- MODULE Extra ----\nASSUME TRUE\n====\n" };
    assertRefusedBeforeChecker(runGuard({ model }), "lib/Extra.tla uses ASSUME:");
  });

  const NOT_USES = [
    ["a line comment", "\\* ASSUME ASSUMPTION AXIOM TLCSet"],
    ["a nested block comment", "(* one (* two *) ASSUME ASSUMPTION\n AXIOM TLCSet *)"],
    ["a string", 'Words == "ASSUME ASSUMPTION AXIOM TLCSet"'],
    ["a longer name", "ASSUMED == TRUE\nMyTLCSet == TRUE\nMy_TLCSet == [Next]_ASSUMED"],
  ];
  for (const file of ["Checkout.tla", "Rules.tla"]) {
    for (const [place, text] of NOT_USES) {
      test(`P-10.2 the words in ${place} of ${file} are accepted`, () => {
        assertHolds(runGuard({ model: inModule(file, text) }));
      });
    }
  }
});

describe("states left on the queue", () => {
  const normalRun = (output, exit = EXIT_CLEAN) => runGuard({ checker: { Normal: { output, exit } } });
  const withQueue = (words) => {
    const complete = recorded("example-normal");
    const edited = complete.replace(", 0 states left on queue", words);
    assert.notEqual(edited, complete);
    return edited;
  };
  const assertNotChecked = (result, reason) => {
    assert.match(result.outcome, /^P-1\.1: NOT CHECKED \(.+\)$/, result.stdout);
    assert.ok(result.outcome.includes(reason), result.outcome);
    assert.equal(result.status, 2);
    assert.deepEqual(result.checkerRuns, ["Normal.cfg"]);
  };

  test("P-10.3 a normal run that stopped with 1 state on its queue is not checked", () => {
    assertNotChecked(normalRun(recorded("early-exit-normal")), "1 states left on its queue");
  });

  test("P-10.3 a normal run that does not report its queue is not checked", () => {
    assertNotChecked(normalRun(withQueue("")), "did not report the states left on its queue");
  });

  test("P-10.3 a queue count whose last group is 000 is not read as 0", () => {
    assertNotChecked(normalRun(withQueue(", 12,000 states left on queue")), "states left on its queue");
  });

  test("P-10.3 the last count decides, not one from a progress line", () => {
    const progress = "Progress(3) at 2026-12-24 21:13:32: 9 states generated, 5 distinct states found, 3 states left on queue.\n";
    assertHolds(normalRun(recorded("example-normal").replace("Model checking completed.", `${progress}Model checking completed.`)));
  });

  const beforeFinish = (output, line) => {
    const edited = output.replace(/^Finished in/m, `${line}\nFinished in`);
    assert.notEqual(edited, output);
    return edited;
  };

  test("P-10.3 other text that quotes 0 states does not replace the count TLC reported", () => {
    const output = beforeFinish(recorded("early-exit-normal"), "Diagnostic: expected 0 states left on queue before publishing.");
    assertNotChecked(normalRun(output), "TLC stopped with 1 states left on its queue");
  });

  test("P-10.3 a statistics line quoted inside other text is not a report", () => {
    const quoted = '"24 states generated, 13 distinct states found, 0 states left on queue."';
    assertNotChecked(normalRun(beforeFinish(withQueue(""), quoted)), "TLC did not report the states left on its queue");
  });

  test("P-10.3 other text that quotes states left does not fail a complete search", () => {
    assertHolds(normalRun(beforeFinish(recorded("example-normal"), "Diagnostic: 3 states left on queue at the last checkpoint.")));
  });

  test("P-10.4 the documented example holds, with SameKey as the constant of its negative control", () => {
    assert.match(EXAMPLE_RUNS.Normal.output, / 0 states left on queue/);
    assert.match(EXAMPLE_RUNS.Witness.output, / 1 states left on queue/);
    assert.match(EXAMPLE_RUNS.Broken.output, / 1 states left on queue/);
    const result = runGuard();
    assertHolds(result);
    assert.match(result.stdout, /^P-1\.1: negative control: AtMostOneCharge <- Broken\.cfg \(constant SameKey\)$/m);
  });

  test("P-10.4 a normal run with a violation and states left is VIOLATED", () => {
    const result = normalRun(recorded("example-broken"), EXIT_INVARIANT_VIOLATED);
    assert.equal(result.outcome, "P-1.1: VIOLATED", result.stdout);
    assert.equal(result.status, 1);
  });
});
