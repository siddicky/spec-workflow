import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { parseReferenceOracleSection, validateReferenceOracles, oracleDigest, harnessFacts, judgeOracleRow } from "../server/reference-oracle.mjs";

const tick = (p) => `\`${p}\``;
const REF = "src/ref/price.mjs";
const HARNESS = "test/oracle/price.oracle.mjs";
const CORPUS = "test/oracle/corpus/price/";
const CMD_ERROR = 'reference oracle AC-4: check command must be exactly "node <harness>" or "python3 <harness>" with a reference file as the harness';

const fields = {
  step: "reference step 2",
  files: `files ${tick(REF)}, ${tick(HARNESS)}`,
  corpus: `corpus ${tick(CORPUS)}`,
  min: "min cases 200",
  iface: "interface price(order) in src/price.mjs",
};
const bullet = (over = {}, ac = "AC-4") => {
  const f = { ...fields, ...over };
  return `- ${ac}: ${Object.values(f).filter((v) => v !== null).join("; ")}`;
};

const ENTRY = { ac: "AC-4", step: 2, files: [REF, HARNESS], corpus: CORPUS, min_cases: 200, interface: "price(order) in src/price.mjs" };

test("P-1.1 a well-formed bullet parses into one oracle entry", () => {
  assert.deepEqual(parseReferenceOracleSection(bullet()), { entries: [ENTRY], problems: [] });
  assert.deepEqual(parseReferenceOracleSection(`Oracles for this plan:\n\n${bullet()}\n`), { entries: [ENTRY], problems: [] });
});

test("P-1.1 min cases defaults to 100", () => {
  const { entries, problems } = parseReferenceOracleSection(bullet({ min: null }));
  assert.deepEqual(problems, []);
  assert.deepEqual(entries, [{ ...ENTRY, min_cases: 100 }]);
});

test("an empty section parses to no entries and no problems", () => {
  assert.deepEqual(parseReferenceOracleSection(""), { entries: [], problems: [] });
});

test("P-1.2 each malformed bullet gives exactly its problem", () => {
  const cases = [
    [bullet({ extra: "seed 3" }), "reference oracle AC-4: unknown field seed"],
    [bullet({ step: null }), "reference oracle AC-4: no reference step"],
    [bullet({ files: null }), "reference oracle AC-4: no files"],
    [bullet({ corpus: null }), "reference oracle AC-4: no corpus"],
    [bullet({ corpus: `corpus ${tick("a/")}, ${tick("b/")}` }), "reference oracle AC-4: corpus must be one directory ending in /"],
    [bullet({ corpus: `corpus ${tick("test/oracle/corpus/price")}` }), "reference oracle AC-4: corpus must be one directory ending in /"],
    [bullet({ min: "min cases 0" }), "reference oracle AC-4: min cases must be a positive integer"],
    [bullet({ min: "min cases 2.5" }), "reference oracle AC-4: min cases must be a positive integer"],
    [bullet({ min: "min cases -3" }), "reference oracle AC-4: min cases must be a positive integer"],
    [bullet({ iface: null }), "reference oracle AC-4: no interface"],
    [bullet({ iface: "interface" }), "reference oracle AC-4: no interface"],
  ];
  for (const [text, problem] of cases) {
    const parsed = parseReferenceOracleSection(text);
    assert.deepEqual(parsed.problems, [`${problem} in "${text}"`], text);
    assert.deepEqual(parsed.entries, [], text);
  }
});

test("P-1.2 two bullets for one AC are declared twice", () => {
  const second = bullet({ min: null });
  const parsed = parseReferenceOracleSection(`${bullet()}\n${second}`);
  assert.deepEqual(parsed.problems, [`reference oracle AC-4: declared twice in "${second}"`]);
  assert.deepEqual(parsed.entries, [ENTRY]);
});

const STEPS = [
  { n: 2, files: [REF, HARNESS], depends: [] },
  { n: 3, files: ["src/price.mjs"], depends: [2] },
];
const ROWS = [{ ac: "AC-4", steps: [3], cmd: `node ${HARNESS}` }];

const withStep = (n, over) => STEPS.map((s) => (s.n === n ? { ...s, ...over } : s));
const withRow = (over) => ROWS.map((r) => ({ ...r, ...over }));

test("P-1.3 a consistent oracle validates with no problems", () => {
  assert.deepEqual(validateReferenceOracles([ENTRY], { steps: STEPS, acRows: ROWS }), []);
  assert.deepEqual(validateReferenceOracles([ENTRY], { steps: STEPS, acRows: withRow({ cmd: `python3 ${HARNESS}`, spans: [`python3 ${HARNESS}`] }) }), []);
  assert.deepEqual(validateReferenceOracles([], { steps: STEPS, acRows: ROWS }), []);
});

test("P-1.3 each inconsistency gives exactly its problem", () => {
  const cases = [
    [[{ ...ENTRY, ac: "AC-9" }], STEPS, ROWS, "reference oracle AC-9: AC-9 is not in the AC trace table"],
    [[{ ...ENTRY, step: 7 }], STEPS, ROWS, "reference oracle AC-4: step 7 does not exist"],
    [[ENTRY], withStep(2, { files: [REF] }), ROWS, `reference oracle AC-4: step 2 does not list ${HARNESS} in Files:`],
    [[ENTRY], STEPS, withRow({ steps: [2, 3] }), "reference oracle AC-4: step 2 delivers AC-4; the reference step must not deliver it"],
    [[ENTRY], withStep(3, { files: ["src/price.mjs", REF] }), ROWS, `reference oracle AC-4: step 3 delivers AC-4 and lists reference file ${REF}`],
    [[ENTRY], withStep(3, { depends: [] }), ROWS, "reference oracle AC-4: step 3 delivers AC-4 and does not depend on step 2"],
    [[{ ...ENTRY, corpus: "src/ref/" }], STEPS, ROWS, `reference oracle AC-4: corpus src/ref/ overlaps reference file ${REF}`],
    [[ENTRY], STEPS, [...ROWS, { ac: "AC-5", steps: [2], cmd: "node x/y.mjs" }], "reference oracle AC-4: reference step 2 delivers AC-5; a reference step delivers no AC"],
    [[ENTRY], STEPS, withRow({ spans: [`node ${HARNESS}`, "node x/other.mjs"] }), "reference oracle AC-4: check cell must hold only the check command"],
    [
      [ENTRY],
      [...STEPS, { n: 4, files: ["src/other.mjs"], depends: [2] }],
      withRow({ steps: [3, 4] }),
      "reference oracle AC-4: AC-4 has 2 delivering steps (3, 4); an oracle AC must have exactly one",
    ],
  ];
  for (const [entries, steps, acRows, problem] of cases) {
    assert.deepEqual(validateReferenceOracles(entries, { steps, acRows }), [problem], problem);
  }
});

test("P-1.3 a step that depends on the reference step only transitively is refused", () => {
  const steps = [...withStep(3, { depends: [5] }), { n: 5, files: ["src/mid.mjs"], depends: [2] }];
  assert.deepEqual(validateReferenceOracles([ENTRY], { steps, acRows: ROWS }), ["reference oracle AC-4: step 3 delivers AC-4 and does not depend on step 2"]);
});

test("P-1.3 every check command other than node or python3 with a reference file as harness is refused", () => {
  const commands = [
    "node src/price.check.mjs",
    `node ${HARNESS} src/price.check.mjs`,
    "npm run oracle",
    `npx vitest ${HARNESS}`,
    `node evil ${HARNESS}`,
    `node -rmod ${HARNESS}`,
    `python3 -mevil ${HARNESS}`,
    `NODE_OPTIONS=x node ${HARNESS}`,
    `node ${HARNESS} && echo ok`,
    `node\t${HARNESS}`,
    `node  ${HARNESS}`,
    ` node ${HARNESS}`,
    `node ${HARNESS} `,
    `python ${HARNESS}`,
    `node ./${HARNESS}`,
    `node $(${HARNESS})`,
    null,
  ];
  for (const cmd of commands) {
    assert.deepEqual(validateReferenceOracles([ENTRY], { steps: STEPS, acRows: withRow({ cmd }) }), [CMD_ERROR], String(cmd));
  }
});

test("P-1.3 a harness path that starts with - is refused even when it is a reference file", () => {
  const entry = { ...ENTRY, files: [REF, "-harness.mjs"] };
  const steps = withStep(2, { files: [REF, "-harness.mjs"] });
  assert.deepEqual(validateReferenceOracles([entry], { steps, acRows: withRow({ cmd: "node -harness.mjs" }) }), [CMD_ERROR]);
});

test("P-1.3 two oracle ACs sharing one check command: the later one is refused", () => {
  const ac6 = { ...ENTRY, ac: "AC-6", corpus: "test/oracle/corpus/b/" };
  const acRows = [...ROWS, { ac: "AC-6", steps: [3], cmd: `node ${HARNESS}` }];
  assert.deepEqual(validateReferenceOracles([ENTRY, ac6], { steps: STEPS, acRows }), ["reference oracle AC-6: check command is shared with oracle AC-4"]);
});

test("a corpus directory inside a reference file path overlaps it", () => {
  assert.deepEqual(validateReferenceOracles([{ ...ENTRY, corpus: `${REF}/cases/` }], { steps: STEPS, acRows: ROWS }), [
    `reference oracle AC-4: corpus ${REF}/cases/ overlaps reference file ${REF}`,
  ]);
});

const sha = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

test("P-4.1 oracleDigest hashes sorted path NUL sha256 LF lines", () => {
  assert.equal(oracleDigest([{ path: "b", sha256: "2" }, { path: "a", sha256: "1" }]), sha("a\u00001\nb\u00002\n"));
  assert.equal(oracleDigest([]), sha(""));
});

test("oracleDigest sorts paths in UTF-8 byte order, not UTF-16 order", () => {
  const astral = "\u{1F600}.mjs";
  const bmp = "\uFF21.mjs";
  assert.equal(oracleDigest([{ path: astral, sha256: "1" }, { path: bmp, sha256: "2" }]), sha(`${bmp}\u00002\n${astral}\u00001\n`));
});

test("P-4.1 harnessFacts reads one AC's lines and ignores other ACs", () => {
  assert.deepEqual(harnessFacts("REFERENCE AC-4: cases=200 seed=42 corpus=2\nREFERENCE AC-4: holds\nREFERENCE AC-5: COUNTEREXAMPLE x.json", "AC-4"), {
    holds: true,
    cases: 200,
    seed: "42",
    corpus: 2,
    counterexamples: [],
  });
});

test("harnessFacts: last counts line wins, counterexamples in output order, holds only as the exact line", () => {
  const log = [
    "REFERENCE AC-4: cases=10 seed=1 corpus=0",
    "REFERENCE AC-4: COUNTEREXAMPLE c/b.json",
    "REFERENCE AC-40: holds",
    "REFERENCE AC-4: holds ",
    " REFERENCE AC-4: holds",
    "REFERENCE AC-4: cases=300 seed=0xbeef corpus=3",
    "REFERENCE AC-4: COUNTEREXAMPLE c/a.json",
    "REFERENCE AC-4: cases=5 seed= corpus=1",
    "REFERENCE AC-4: cases=5.5 seed=1 corpus=1",
  ].join("\n");
  assert.deepEqual(harnessFacts(log, "AC-4"), { holds: false, cases: 300, seed: "0xbeef", corpus: 3, counterexamples: ["c/b.json", "c/a.json"] });
  assert.deepEqual(harnessFacts("nothing here", "AC-4"), { holds: false, cases: null, seed: null, corpus: null, counterexamples: [] });
  assert.equal(harnessFacts("REFERENCE AC-4: holds\r\n", "AC-4").holds, true);
});

const FILES = [
  { path: REF, sha256: "aa" },
  { path: HARNESS, sha256: "bb" },
];
const GOOD = {
  ac: "AC-4",
  exit: 0,
  facts: { holds: true, cases: 200, seed: "42", corpus: 2, counterexamples: [] },
  minCases: 200,
  frozenFiles: FILES,
  startFiles: FILES,
  endFiles: FILES,
  approvedPaths: [],
  corpusFiles: 2,
  fileProblem: null,
};
const judge = (over = {}, facts = {}) => judgeOracleRow({ ...GOOD, ...over, facts: { ...GOOD.facts, ...facts } });
const reason = (text) => ({ pass: false, reason: text });
const CHANGED = [{ path: REF, sha256: "cc" }, FILES[1]];

test("P-4.1 a row meeting every condition passes", () => {
  assert.deepEqual(judge(), { pass: true, reason: null });
  const { approvedPaths, ...withoutApproved } = GOOD;
  assert.deepEqual(judgeOracleRow(withoutApproved), { pass: true, reason: null });
});

test("P-4.2 a counterexample is the reason whatever else fails", () => {
  const ce = { counterexamples: ["c/x.json", "c/y.json"] };
  assert.deepEqual(judge({}, ce), reason("reference oracle AC-4: counterexample c/x.json"));
  assert.deepEqual(judge({ fileProblem: "boom", endFiles: CHANGED }, ce), reason("reference oracle AC-4: counterexample c/x.json"));
  assert.deepEqual(judge({ exit: 1 }, ce), reason("reference oracle AC-4: counterexample c/x.json"));
});

test("P-4.2 a failing exit with no counterexample has no oracle reason", () => {
  assert.deepEqual(judge({ exit: 1 }), { pass: false, reason: null });
  assert.deepEqual(judge({ exit: 1, fileProblem: "boom", frozenFiles: null }, { holds: false }), { pass: false, reason: null });
});

test("P-4.2 each failed condition gives the first reason in order", () => {
  const cases = [
    [{ fileProblem: "reference oracle AC-4: no pre-run snapshot", endFiles: CHANGED, frozenFiles: null }, {}, "reference oracle AC-4: no pre-run snapshot"],
    [{ endFiles: CHANGED, frozenFiles: null }, {}, "reference oracle AC-4: reference files changed during the check"],
    [{ frozenFiles: null }, { holds: false }, "reference oracle AC-4 not landed"],
    [{ frozenFiles: CHANGED }, { holds: false }, "reference oracle AC-4: reference digest differs from the frozen one"],
    [{ frozenFiles: [FILES[0]] }, {}, "reference oracle AC-4: reference digest differs from the frozen one"],
    [{}, { holds: false, seed: null }, "reference oracle AC-4: no holds line"],
    [{}, { seed: null, cases: 5 }, "reference oracle AC-4: no seed"],
    [{}, { seed: "", cases: 5 }, "reference oracle AC-4: no seed"],
    [{}, { cases: 5, corpus: 0 }, "reference oracle AC-4: ran 5 cases, needs 200"],
    [{}, { cases: 150 }, "reference oracle AC-4: ran 150 cases, needs 200"],
    [{}, { cases: 199 }, "reference oracle AC-4: ran 199 cases, needs 200"],
    [{ minCases: 50 }, { cases: 49 }, "reference oracle AC-4: ran 49 cases, needs 50"],
    [{}, { corpus: 1 }, "reference oracle AC-4: corpus 1 of 2 cases replayed"],
    [{ corpusFiles: 0 }, {}, "reference oracle AC-4: corpus 2 of 0 cases replayed"],
  ];
  for (const [over, facts, text] of cases) assert.deepEqual(judge(over, facts), reason(text), text);
});

test("P-4.2 the case count must reach min cases, not just be positive", () => {
  assert.deepEqual(judge({ minCases: 50 }, { cases: 50 }), { pass: true, reason: null });
  assert.deepEqual(judge({ minCases: 200 }, { cases: 200 }), { pass: true, reason: null });
  assert.deepEqual(judge({ minCases: 100 }, { cases: 5 }), reason("reference oracle AC-4: ran 5 cases, needs 100"));
});

test("the judge compares cases against the supplied min cases with no substitute default", () => {
  const huge = 2 ** 53;
  assert.deepEqual(judge({ minCases: huge }, { cases: 100 }), reason(`reference oracle AC-4: ran 100 cases, needs ${huge}`));
  assert.deepEqual(judge({ minCases: 1 }, { cases: 1 }), { pass: true, reason: null });
  assert.deepEqual(judge({ minCases: 101 }, { cases: 100 }), reason("reference oracle AC-4: ran 100 cases, needs 101"));
});

test("a later trace row for an oracle AC does not hide problems in an earlier row", () => {
  const steps = [...STEPS, { n: 4, files: ["src/other.mjs"], depends: [2] }];
  assert.deepEqual(validateReferenceOracles([ENTRY], { steps, acRows: [{ ...ROWS[0], steps: [4] }, ROWS[0]] }), [
    "reference oracle AC-4: AC-4 has 2 delivering steps (4, 3); an oracle AC must have exactly one",
  ]);
  assert.deepEqual(validateReferenceOracles([ENTRY], { steps: STEPS, acRows: [{ ...ROWS[0], steps: [2, 3] }, ROWS[0]] }), [
    "reference oracle AC-4: step 2 delivers AC-4; the reference step must not deliver it",
  ]);
  assert.deepEqual(validateReferenceOracles([ENTRY], { steps: STEPS, acRows: [{ ...ROWS[0], cmd: "npm test" }, ROWS[0]] }), [CMD_ERROR]);
});

test("every trace row of an oracle AC needs exactly one delivering step, whatever the row order", () => {
  const steps = [...STEPS, { n: 4, files: ["src/other.mjs"], depends: [2] }];
  const mergeOnly = { ...ROWS[0], steps: [] };
  const twoSteps = { ...ROWS[0], steps: [3, 4] };
  for (const acRows of [[mergeOnly, ROWS[0]], [ROWS[0], mergeOnly]]) {
    assert.deepEqual(validateReferenceOracles([ENTRY], { steps, acRows }), [
      "reference oracle AC-4: AC-4 has 0 delivering steps (); an oracle AC must have exactly one",
    ]);
  }
  for (const acRows of [[twoSteps, ROWS[0]], [ROWS[0], twoSteps]]) {
    assert.deepEqual(validateReferenceOracles([ENTRY], { steps, acRows }), [
      "reference oracle AC-4: AC-4 has 2 delivering steps (3, 4); an oracle AC must have exactly one",
    ]);
  }
});

test("each trace row's delivering step is checked for its dependency and reference files", () => {
  const steps = [...STEPS, { n: 5, files: [REF], depends: [] }];
  for (const acRows of [[{ ...ROWS[0], steps: [5] }, ROWS[0]], [ROWS[0], { ...ROWS[0], steps: [5] }]]) {
    const problems = validateReferenceOracles([ENTRY], { steps, acRows });
    assert.ok(problems.includes(`reference oracle AC-4: step 5 delivers AC-4 and lists reference file ${REF}`), JSON.stringify(problems));
    assert.ok(problems.includes("reference oracle AC-4: step 5 delivers AC-4 and does not depend on step 2"), JSON.stringify(problems));
  }
});

test("corpus overlap compares normalized directory spellings", () => {
  for (const corpus of ["src/ref/", "./src/ref/", "src/./ref/", "src//ref/"]) {
    assert.deepEqual(validateReferenceOracles([{ ...ENTRY, corpus }], { steps: STEPS, acRows: ROWS }), [
      `reference oracle AC-4: corpus ${corpus} overlaps reference file ${REF}`,
    ]);
  }
  assert.deepEqual(validateReferenceOracles([{ ...ENTRY, corpus: "src/refs/" }], { steps: STEPS, acRows: ROWS }), []);
});

test("P-4.2 an approved path is the only file allowed to differ from the freeze", () => {
  assert.deepEqual(judge({ startFiles: CHANGED, endFiles: CHANGED, approvedPaths: [REF] }), { pass: true, reason: null });
  assert.deepEqual(judge({ startFiles: CHANGED, endFiles: CHANGED, approvedPaths: [] }), reason("reference oracle AC-4: reference digest differs from the frozen one"));
  const bothChanged = [CHANGED[0], { path: HARNESS, sha256: "dd" }];
  assert.deepEqual(judge({ startFiles: bothChanged, endFiles: bothChanged, approvedPaths: [REF] }), reason("reference oracle AC-4: reference digest differs from the frozen one"));
});

test("an approved file that changes while the check runs still fails", () => {
  assert.deepEqual(judge({ startFiles: FILES, endFiles: CHANGED, approvedPaths: [REF] }), reason("reference oracle AC-4: reference files changed during the check"));
});
