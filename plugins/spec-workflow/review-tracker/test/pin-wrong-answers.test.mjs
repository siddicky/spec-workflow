import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, initGitRepo, PLUGIN_ROOT, TRACKER_ROOT } from "./helpers/env.mjs";
import { createNewRulesBuild, makeRepo, planText, runtimeFor } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-pin-wrong-");
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const { parsePlan } = await import("../server/impl.mjs");
const { pinLines } = await import("../server/contract.mjs");

const CONTRACT_CHECK = path.join(TRACKER_ROOT, "bin", "contract-check.mjs");
const PREVIEW_PLAN = path.join(PLUGIN_ROOT, "skills", "spec-flow", "scripts", "preview_plan.mjs");
const NODE_CHECK = "[behavioral_test] [new] `node --test a.test.mjs`";

const SPEC = `# Spec

## Acceptance criteria

**AC-1. It returns 4.**
\`\`\`contract
ac: AC-1
ensures:
  E1: "it returns 4"
\`\`\`
`;

const planWith = (pins, { check = NODE_CHECK, steps = "1", extra = "" } = {}) => `# Plan
> Status: APPROVED by user on 2026-12-24

## Steps

1. **Return 4.** Files: \`a.mjs\`, \`a.test.mjs\`.
   Depends on: none
2. **Use it.** Files: \`b.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | ${steps} | ${check} |

## Pins

${pins}
${extra}`;

const parse = (plan) => parsePlan(plan, process.env.PATH, env.root);

function contractCheck(plan) {
  const spec = path.join(env.root, "s.md");
  const file = path.join(env.root, "s.plan.md");
  fs.writeFileSync(spec, SPEC);
  fs.writeFileSync(file, plan);
  const ran = spawnSync(process.execPath, [CONTRACT_CHECK, spec, file], { encoding: "utf8", env: cleanChildEnv() });
  assert.equal(ran.stderr, "");
  return { status: ran.status, ...JSON.parse(ran.stdout) };
}

const PIN = "- P-1.1 [AC-1.E1] returns 4";
const WRONG = "  Wrong answer: returns 5";
const NO_TWIN = "  no twin: absence, nothing runs";
const DETAILS = "\n[details]: /docs/reason\n";

test("P-1.1 a wrong answer and a no-twin reason are fields of the pin, not part of its behaviour", () => {
  const cases = [
    ["indented line", WRONG, { wrong_answer: "returns 5" }],
    ["nested bullet", "  - Wrong answer: returns 5", { wrong_answer: "returns 5" }],
    ["emphasis and lower case", "  **wrong answer:** returns 5", { wrong_answer: "returns 5" }],
    ["emphasis before the colon, in a bullet", "  * _Wrong Answer_: returns 5", { wrong_answer: "returns 5" }],
    ["emphasis around the whole line", "  **Wrong answer: returns 5**", { wrong_answer: "returns 5" }],
    ["emphasis around the whole line, closed on the next", "  **Wrong answer: returns 5\n  for the same input**", { wrong_answer: "returns 5 for the same input" }],
    ["emphasis inside the label", "  **Wrong** answer: returns 5", { wrong_answer: "returns 5" }],
    ["emphasis around the value", "  Wrong answer: **returns 5**", { wrong_answer: "returns 5" }],
    ["emphasis closed against the text", "  **Wrong answer:**returns 5", { wrong_answer: "returns 5" }],
    ["markers that are not emphasis", "  **Wrong answer:** returns 2 * 3 for `a_b*`", { wrong_answer: "returns 2 * 3 for `a_b*`" }],
    ["tab indentation", "\t- Wrong answer: returns 5\n\t  for the same input", { wrong_answer: "returns 5 for the same input" }],
    ["code in the text", "  Wrong answer: `5`", { wrong_answer: "`5`" }],
    ["continued", "  Wrong answer: returns 5\n  for the same input", { wrong_answer: "returns 5 for the same input" }],
    ["after another nested bullet", "  - see the spec\n  - Wrong answer: returns 5", { wrong_answer: "returns 5" }],
    ["no twin", NO_TWIN, { no_twin: "absence, nothing runs" }],
    ["no twin, emphasised bullet", "  - **No twin:** absence, nothing runs", { no_twin: "absence, nothing runs" }],
  ];
  for (const [label, lines, fields] of cases) {
    const plan = planWith(`- P-1.1 [AC-3.E1] returns 4\n${lines}\n- P-1.2 returns 6\n${NO_TWIN}`);
    const expected = [
      { id: "P-1.1", text: "[AC-3.E1] returns 4", ...fields },
      { id: "P-1.2", text: "returns 6", no_twin: "absence, nothing runs" },
    ];
    const parsed = parse(plan);
    assert.deepEqual(parsed.acs[0].pins, expected, `parsePlan: ${label}`);
    assert.deepEqual(pinLines(plan), expected, `pinLines: ${label}`);
    assert.deepEqual(parsed.twin_problems, [], label);
  }
});

test("P-1.1 behaviour text that continues before the line stays in the pin", () => {
  const plan = planWith(`${PIN}\n  for every input\n${WRONG}`);
  for (const pin of [parse(plan).acs[0].pins[0], pinLines(plan)[0]]) {
    assert.deepEqual(pin, { id: "P-1.1", text: "[AC-1.E1] returns 4 for every input", wrong_answer: "returns 5" });
  }
});

test("P-1.1 a line that is not indented under the pin does not belong to it", () => {
  const plan = planWith(`${PIN}\n\nWrong answer: returns 5`);
  for (const pin of [parse(plan).acs[0].pins[0], pinLines(plan)[0]]) assert.deepEqual(pin, { id: "P-1.1", text: "[AC-1.E1] returns 4" });
  assert.equal(parse(plan).twin_problems.length, 1);
});

test("P-1.1 a line after a blank line, or no deeper than the pin's bullet, is neither the pin's field nor its behaviour", () => {
  const detached = [
    ["after a blank line", `${PIN}\n\n${WRONG}`],
    ["level with an indented pin", `  ${PIN}\n${WRONG}\n    for the same input`],
    ["bullet beside an indented pin", `  ${PIN}\n  - Wrong answer: returns 5\n    for the same input`],
  ];
  for (const [label, pins] of detached) {
    const parsed = parse(planWith(pins));
    for (const pin of [parsed.acs[0].pins[0], pinLines(planWith(pins))[0]]) assert.deepEqual(pin, { id: "P-1.1", text: "[AC-1.E1] returns 4" }, label);
    assert.equal(parsed.twin_problems.length, 1, label);
    assert.match(parsed.twin_problems[0], /^P-1\.1:/, label);
  }
});

test("P-1.1 a pin written after a wrong answer is still a pin", () => {
  const plan = planWith(`${PIN}\n  - Wrong answer: returns 5\n- P-1.2 returns 6\n${NO_TWIN}\n  - P-1.3 returns 7\n    no twin: absence`);
  for (const pins of [parse(plan).acs[0].pins, pinLines(plan)]) {
    assert.deepEqual(pins, [
      { id: "P-1.1", text: "[AC-1.E1] returns 4", wrong_answer: "returns 5" },
      { id: "P-1.2", text: "returns 6", no_twin: "absence, nothing runs" },
      { id: "P-1.3", text: "returns 7", no_twin: "absence" },
    ]);
  }
});

test("P-1.1 an odd layout is read exactly by both readers, or reported with the pin's id", () => {
  const FENCE = "`".repeat(3);
  const readExactly = [
    ["emphasis at the start of a continued line", "  Wrong answer: returns\n  **5** for the same input", "returns 5 for the same input"],
    ["emphasis that opens on one line and closes on the next", "  Wrong answer: returns **5\n  for the** same input", "returns 5 for the same input"],
    ["every kind of emphasis", "  Wrong answer: _returns_ ***5*** __twice__", "returns 5 twice"],
    ["emphasis markers in code", "  Wrong answer: returns `**5**` or ``a`_b_``", "returns `**5**` or ``a`_b_``"],
    ["markers that are text", "  Wrong answer: snake_case_name is 2 * 3", "snake_case_name is 2 * 3"],
    ["brackets and a comparison in the text", "  Wrong answer: returns [0] when a < b", "returns [0] when a < b"],
    ["numbered item", "  1. Wrong answer: returns 5\n     for the same input", "returns 5 for the same input"],
    ["continued twice, each line deeper", "  Wrong answer: returns 5\n    for the\n      same input", "returns 5 for the same input"],
    ["a continued line that starts with a number", "  Wrong answer: returns\n  5 for the same input", "returns 5 for the same input"],
    ["covers after the line", "  Wrong answer: returns 5\n  Covers: `a.mjs`", "returns 5"],
    ["a bullet beside the pin", "  Wrong answer: returns 5\n- a note\n  about the list", "returns 5"],
    ["a heading beside the pin", "  Wrong answer: returns 5\n### More", "returns 5"],
    ["code padded with one space", "  Wrong answer: returns ` x `", "returns ` x `"],
    ["code padded with two spaces, continued", "  Wrong answer: returns `  x  `\n  for the same input", "returns `  x  ` for the same input"],
    ["code padded around a backtick", "  Wrong answer: returns `` ` ``", "returns `` ` ``"],
    ["code that is only a marker", "  Wrong answer: `*`", "`*`"],
    ["code that is only a marker, emphasised", "  **Wrong answer:** **`_`**", "`_`"],
    ["entity in the label", "  Wrong answer&#58; returns 5", "returns 5"],
    ["emphasis within a word of the label", "  Wrong ans**wer**: returns 5", "returns 5"],
    ["brackets with no link definition, and a bare address", "  Wrong answer: returns a[0] and [x], see https://example.test/a", "returns a[0] and [x], see https://example.test/a"],
    ["code on each of two lines", "  Wrong answer: returns `  x`\n  then ``y`  ``", "returns `  x` then ``y`  ``"],
    ["escaped backtick", "  Wrong answer: returns \\` and 5", "returns ` and 5"],
    ["an empty list", "  Wrong answer: []", "[]"],
  ];
  const cannotRead = (line) => `cannot read the line "${line}" under it`;
  const reported = [
    ["heading", "  Wrong answer: returns 5\n  ### Notes", cannotRead("### Notes")],
    ["quote", "  Wrong answer: returns 5\n  > quoted", cannotRead("> quoted")],
    ["table row", "  Wrong answer: returns 5\n  | a | b |", cannotRead("| a | b |")],
    ["HTML block", "  Wrong answer: returns 5\n  <div>6</div>", cannotRead("<div>6</div>")],
    ["HTML comment", "  Wrong answer: returns 5\n  <!-- 6 -->", cannotRead("<!-- 6 -->")],
    ["code fence", `  Wrong answer: returns\n  ${FENCE}\n  5\n  ${FENCE}`, cannotRead(FENCE)],
    ["tilde fence", "  Wrong answer: returns\n  ~~~\n  5\n  ~~~", cannotRead("~~~")],
    ["nested bullet", "  Wrong answer: returns 5\n  - a note", cannotRead("- a note")],
    ["bare bullet", "  Wrong answer: returns 5\n  -\n    a note", cannotRead("-")],
    ["numbered bullet", "  Wrong answer: returns 5\n  2) a note", cannotRead("2) a note")],
    ["underline", "  Wrong answer: returns 5\n  ===", cannotRead("===")],
    ["spaced rule", "  Wrong answer: returns 5\n  _ _ _", cannotRead("_ _ _")],
    ["shallower than the text it continues", "  - Wrong answer: returns 5\n   for the same input", cannotRead("for the same input")],
    ["not indented", "  Wrong answer: returns\n5 for the same input", cannotRead("5 for the same input")],
    ["text after covers", "  Wrong answer: returns 5\n  Covers: `a.mjs`\n  for the same input", cannotRead("for the same input")],
    ["a second line after a blank one", "  Wrong answer: returns 5\n\n  no twin: absence", cannotRead("no twin: absence")],
    ["a second line beside the pin", "  Wrong answer: returns 5\n- Wrong answer: returns 6", cannotRead("- Wrong answer: returns 6")],
    ["emphasis that never closes", "  **Wrong answer: returns 5", cannotRead("**Wrong answer: returns 5")],
    ["label in code", "  `Wrong answer: returns 5`", cannotRead("`Wrong answer: returns 5`")],
    ["HTML in the text", "  Wrong answer: returns Promise<string>", cannotRead("Wrong answer: returns Promise<string>")],
    ["table without outer pipes", "  Wrong answer: returns 5\n  Input | Output\n  --- | ---\n  zero | 5", cannotRead("--- | ---")],
    ["aligned table without outer pipes", "  Wrong answer: Input | Output\n  :--|--:\n  zero | 5", cannotRead(":--|--:")],
    ["label in a quote", "  > Wrong answer: returns 5", cannotRead("> Wrong answer: returns 5")],
    ["hard line break", "  Wrong answer: returns 5\\\n  for the same input", cannotRead("Wrong answer: returns 5\\ for the same input")],
    ["inline link", "  Wrong answer: returns [5](x)", cannotRead("Wrong answer: returns [5](x)")],
    ["reference link", "  Wrong answer: returns [5][details]", cannotRead("Wrong answer: returns [5][details]")],
    ["collapsed reference link", "  Wrong answer: returns [details][]", cannotRead("Wrong answer: returns [details][]")],
    ["shortcut reference link", "  Wrong answer: returns 5\n  see [details]", cannotRead("Wrong answer: returns 5 see [details]")],
    ["autolink", "  Wrong answer: see <https://example.test/a>", cannotRead("Wrong answer: see <https://example.test/a>")],
    ["image", "  Wrong answer: returns ![5](x.png)", cannotRead("Wrong answer: returns ![5](x.png)")],
    ["HTML around the value", "  Wrong answer: returns <b>5</b>", cannotRead("Wrong answer: returns <b>5</b>")],
    ["strikethrough", "  Wrong answer: returns ~~5~~", cannotRead("Wrong answer: returns ~~5~~")],
    ["code that closes on the next line", "  Wrong answer: returns `  x  \n  y  `", cannotRead("Wrong answer: returns `  x y  `")],
    ["double-backtick code that closes on the next line", "  Wrong answer: returns ``  x`\n  y  ``", cannotRead("Wrong answer: returns ``  x` y  ``")],
    ["code that never closes", "  Wrong answer: returns `x", cannotRead("Wrong answer: returns `x")],
    ["code that never closes, on a continued line", "  Wrong answer: returns 5\n  for `x", cannotRead("Wrong answer: returns 5 for `x")],
    ["label in a link", "  [Wrong answer: returns 5](x)", cannotRead("[Wrong answer: returns 5](x)")],
    ["label in brackets", "  [Wrong answer: returns 5]", cannotRead("[Wrong answer: returns 5]")],
    ["label in an image", "  ![Wrong answer: returns 5](x.png)", cannotRead("![Wrong answer: returns 5](x.png)")],
    ["label in quotation marks", '  "Wrong answer: returns 5"', cannotRead('"Wrong answer: returns 5"')],
    ["value, then the other label in a reference link", "  Wrong answer: returns 5\n  [no twin: absence][details]", "has both"],
    ["value, then the same label in a reference link", "  Wrong answer: returns 5\n  [Wrong answer: returns 6][details]", 'has 2 "Wrong answer:" lines'],
    ["value, then the other label in brackets with no link definition", "  Wrong answer: returns 5\n  [no twin: absence][nowhere]", "has both"],
    ["value, then the same label in an inline link", "  Wrong answer: returns 5\n  [Wrong answer: returns 6](x)", 'has 2 "Wrong answer:" lines'],
    ["value, then the other label linked before its colon", "  Wrong answer: returns 5\n  [no twin][details]: absence", "has both"],
    ["value, then only the words of the other label in brackets", "  Wrong answer: returns 5\n  [no twin]: absence", "has both"],
    ["value, then the other label in indented code", "  Wrong answer: returns 5\n\n        no twin: absence", cannotRead("no twin: absence")],
    ["value, then the other label in a fence", `  Wrong answer: returns 5\n\n  ${FENCE}\n  no twin: absence\n  ${FENCE}`, cannotRead("no twin: absence")],
    ["label in a checked task", "  - [x] Wrong answer: returns 5", cannotRead("[x] Wrong answer: returns 5")],
    ["value, then the other label in an image", "  Wrong answer: returns 5\n  ![no twin: absence](x.png)", "has both"],
    ["value, then the other label after a dash and a quotation mark", '  Wrong answer: returns 5\n  — "no twin: absence"', "has both"],
    ["value, then the other label with emphasis inside", "  Wrong answer: returns 5\n  no t**win**: absence", "has both"],
    ["value, then the other label with an entity", "  no twin: absence\n  Wrong answer&#58; returns 5", "has both"],
    ["value, then the same label with emphasis inside", "  Wrong answer: returns 5\n  Wrong ans**wer**: returns 6", 'has 2 "Wrong answer:" lines'],
    ["value, then the other label in a quote", "  Wrong answer: returns 5\n  > no twin: absence", "has both"],
    ["empty, then the other label with emphasis inside", "  Wrong answer:\n  no t**win**: absence", "has both"],
    ["empty, then the other label with an entity", "  no twin:\n  Wrong answer&#58; returns 5", "has both"],
    ["empty, then the same label with an entity", "  Wrong answer:\n  Wrong answer&#58; returns 5", 'has 2 "Wrong answer:" lines'],
  ];
  const withoutValue = [
    ["text on the next line only", "  Wrong answer:\n    returns 5", "is empty"],
    ["text on the next two lines only", "  - no twin:\n    absence,\n    nothing runs", "is empty"],
    ["emphasis opened on the label's line, text on the next", "  **Wrong answer:\n  returns 5**", "is empty"],
    ["empty, then a table without outer pipes", "  Wrong answer:\n  Input | Output\n  --- | ---\n  zero | 5", "is empty"],
    ["empty, then an aligned table without outer pipes", "  no twin:\n  Input | Output\n  :--|--:\n  zero | 5", "is empty"],
    ["only a blank in code", "  Wrong answer: ` `", "is empty"],
    ["empty, then a heading", "  Wrong answer:\n  ### Notes", "is empty"],
    ["empty, then a fence", `  no twin:\n  ${FENCE}\n  5\n  ${FENCE}`, "is empty"],
    ["empty, then covers", "  Wrong answer:\n  Covers: `a.mjs`\n  returns 5", "is empty"],
    ["only markers", "  Wrong answer: ****", "is empty"],
    ["in a comment", "  <!-- Wrong answer: returns 5 -->", "has no"],
    ["in a code fence", `  ${FENCE}\n  Wrong answer: returns 5\n  ${FENCE}`, "has no"],
  ];
  const read = (label, lines) => {
    const plan = planWith(`- P-1.1 returns 4\n${lines}\n\n- P-1.2 returns 6\n${NO_TWIN}`, { extra: DETAILS });
    const { acs, twin_problems } = parse(plan);
    const pins = pinLines(plan);
    assert.deepEqual(acs[0].pins, pins, label);
    assert.deepEqual(pins.map(({ id, text }) => [id, text]), [["P-1.1", "returns 4"], ["P-1.2", "returns 6"]], label);
    assert.deepEqual(contractCheck(plan).twin_problems, twin_problems, label);
    return { pin: pins[0], twin_problems };
  };
  for (const [label, lines, value] of readExactly) {
    assert.deepEqual(read(label, lines), { pin: { id: "P-1.1", text: "returns 4", wrong_answer: value }, twin_problems: [] }, label);
  }
  const readRefused = ([label, lines, message]) => {
    const { pin, twin_problems } = read(label, lines);
    assert.equal(twin_problems.length, 1, label);
    assert.ok(twin_problems[0].startsWith("P-1.1: ") && twin_problems[0].includes(message), `${label}: ${twin_problems[0]}`);
    return pin;
  };
  reported.forEach(readRefused);
  for (const entry of withoutValue) assert.deepEqual(readRefused(entry), { id: "P-1.1", text: "returns 4" }, entry[0]);
});

test("P-1.2 every line that begins a pin needs its own line, whatever the plan does with that pin", () => {
  const begun = [
    ["repeated id, behaviour on the next line", "- P-1.1\n  returns 6"],
    ["repeated id without behaviour", "- **P-1.1**"],
    ["property marker without behaviour", "- P-1.1 [property: model]"],
    ["nested under a pin that has its line", "  - P-1.1 returns 6"],
    ["an id with a letter after it", "- P-1.1a returns 6"],
  ];
  for (const [label, line] of begun) {
    const { twin_problems } = contractCheck(planWith(`${PIN}\n${WRONG}\n${line}`));
    assert.equal(twin_problems.length, 1, label);
    assert.match(twin_problems[0], /^P-1\.1A?: has no/, label);
    assert.deepEqual(contractCheck(planWith(`${PIN}\n${WRONG}\n${line}\n  ${NO_TWIN}`)).twin_problems, [], label);
  }
});

const DECLARATIONS = [
  ["wrong_answer", "Wrong answer:", "returns 5", "- "],
  ["no_twin", "no twin:", "absence, nothing runs", "1. "],
].flatMap(([field, label, value, marker]) => ["", marker].map((written) => ({
  name: `${written}${label}`,
  first: `  ${written}${label} ${value}`,
  empty: `  ${written}${label}`,
  column: " ".repeat(2 + written.length),
  field,
  value,
  isListItem: written !== "",
})));

function readByAll(pins, label) {
  const plan = planWith(pins);
  const { acs, twin_problems } = parse(plan);
  const listed = pinLines(plan);
  const checked = contractCheck(plan);
  assert.deepEqual(acs[0].pins, listed, label);
  assert.deepEqual(checked.twin_problems, twin_problems, label);
  assert.equal(checked.status, twin_problems.length ? 1 : 0, label);
  return { listed, twin_problems };
}

test("P-1.2 an id with a colon, a dash or a bracket after it begins a pin of its own under any declaration", () => {
  const entries = [
    ["P-1.2: returns 6", "returns 6"],
    ["P-1.2 : returns 6", "returns 6"],
    ["P-1.2 - returns 6", "returns 6"],
    ["P-1.2 – returns 6", "returns 6"],
    ["P-1.2 — returns 6", "returns 6"],
    ["P-1.2 [AC-1.E1] returns 6", "[AC-1.E1] returns 6"],
    ["**P-1.2**: returns 6", "returns 6"],
    ["**P-1.2:** returns 6", "returns 6"],
    ["`P-1.2` [AC-1.E1] returns 6", "[AC-1.E1] returns 6"],
    ["p-1.2: returns 6", "returns 6"],
  ];
  for (const { name, first, column, field, value } of DECLARATIONS) {
    for (const [i, [entry, text]] of entries.entries()) {
      for (const indent of i ? [column] : new Set(["  ", column, `${column}    `])) {
        const label = `${name}, then "${indent}${entry}"`;
        const above = { id: "P-1.1", text: "[AC-1.E1] returns 4", [field]: value };
        const without = readByAll(`${PIN}\n${first}\n${indent}${entry}`, label);
        assert.deepEqual(without.listed, [above, { id: "P-1.2", text }], label);
        assert.equal(without.twin_problems.length, 1, label);
        assert.match(without.twin_problems[0], /^P-1\.2: has no/, label);

        const withOwn = readByAll(`${PIN}\n${first}\n${indent}${entry}\n${indent}  - no twin: absence`, label);
        assert.deepEqual(withOwn, { listed: [above, { id: "P-1.2", text, no_twin: "absence" }], twin_problems: [] }, label);
      }
    }
  }
});

test("P-1.2 an id with other text or nothing after it continues a declaration in a list item, and cannot be read under any other", () => {
  const lines = [
    ["P-1.2 returns 6", "P-1.2 returns 6"],
    ["P-1.2 instead of P-1.1", "P-1.2 instead of P-1.1"],
    ["**P-1.2** returns 6", "P-1.2 returns 6"],
    ["P-1.2, then P-1.1", "P-1.2, then P-1.1"],
    ["P-1.2 `-1`", "P-1.2 `-1`"],
    ["P-1.2", "P-1.2"],
    ["**P-1.2**", "P-1.2"],
    ["P-1.2.", "P-1.2."],
  ];
  for (const { name, first, empty, column, field, value, isListItem } of DECLARATIONS) {
    for (const [i, [line, continued]] of lines.entries()) {
      for (const indent of i ? [column] : [column, `${column}    `]) {
        const label = `${name}, then "${indent}${line}"`;
        const pin = (fieldValue) => [{ id: "P-1.1", text: "[AC-1.E1] returns 4", [field]: fieldValue }];
        const refusal = [`P-1.1: cannot read the line "${line}" under it`];
        assert.deepEqual(
          readByAll(`${PIN}\n${first}\n${indent}${line}`, label),
          isListItem ? { listed: pin(`${value} ${continued}`), twin_problems: [] } : { listed: pin(value), twin_problems: refusal },
          label,
        );
        assert.deepEqual(
          readByAll(`${PIN}\n${first}\n${indent}${line}\n${indent}for the same input`, label),
          isListItem ? { listed: pin(`${value} ${continued} for the same input`), twin_problems: [] } : { listed: pin(value), twin_problems: refusal },
          label,
        );
        if (!isListItem) {
          assert.deepEqual(readByAll(`${PIN}\n${first}\n${indent}${line}\n${indent}Wrong answer: returns 7`, label), { listed: pin(value), twin_problems: refusal }, label);
        }
        const { listed, twin_problems } = readByAll(`${PIN}\n${empty}\n${indent}${line}`, label);
        assert.deepEqual(listed, [{ id: "P-1.1", text: "[AC-1.E1] returns 4" }], label);
        assert.equal(twin_problems.length, 1, label);
        assert.match(twin_problems[0], /^P-1\.1: .*is empty/, label);
      }
    }
  }
});

test("P-1.2 an id under a declaration that has no pin above it is still reported", () => {
  for (const { name, first, column } of DECLARATIONS.filter(({ isListItem }) => !isListItem)) {
    const { twin_problems } = readByAll(`${PIN}\n${WRONG}\n- AC-2: no test: absence\n${first}\n${column}P-1.2 returns 6`, name);
    assert.equal(twin_problems.length, 1, name);
    assert.match(twin_problems[0], /^P-1\.2: has no/, name);
  }
});

test("P-1.2 a line that begins with a pin's id but is not read as a pin is reported, with or without a line under it", () => {
  const unread = [
    "- [P-1.2] returns 6", "- [P-1.2](x) returns 6", "- [P-1.2][details] returns 6", "- [ ] P-1.2 returns 6", "- [x] P-1.2 returns 6",
    "> - P-1.2 returns 6", "- (P-1.2) returns 6", "### P-1.2 returns 6",
  ];
  for (const line of unread) {
    for (const written of [line, `${line}\n${NO_TWIN}`]) {
      const plan = planWith(`${PIN}\n${WRONG}\n${written}`, { extra: DETAILS });
      const { twin_problems } = contractCheck(plan);
      assert.deepEqual(twin_problems, [`P-1.2: cannot read the line "${line}" as a pin`]);
      assert.deepEqual(parse(plan).twin_problems, twin_problems);
      for (const pins of [parse(plan).acs[0].pins, pinLines(plan)]) assert.deepEqual(pins.map(({ id }) => id), ["P-1.1"], line);
    }
  }
});

test("P-1.2 the pins of every Pins section are checked, in order, and the build still uses the pins of one", () => {
  const cases = [
    ["two equal headings", "## Pins", "P-1.2"],
    ["two different headings", "## Pins for edge cases", "P-1.1"],
    ["emphasised heading", "## **Pins**", "P-1.1"],
    ["linked heading", "## [Pins](#pins)", "P-1.1"],
    ["reference-linked heading", "## [Pins][details]", "P-1.1"],
    ["heading in code", "## `Pins`", "P-1.1"],
    ["heading in capitals after other characters", "## → (PINS) for edge cases", "P-1.1"],
    ["underlined heading in another section", "## Notes\n\n**Pins** for edge cases\n---", "P-1.1"],
  ];
  const problemIds = (plan) => {
    const { twin_problems } = contractCheck(plan);
    assert.deepEqual(parse(plan).twin_problems, twin_problems);
    return twin_problems.map((problem) => problem.split(":")[0]);
  };
  for (const [label, heading, built] of cases) {
    const withLines = (first, second) => planWith(`${PIN}\n${first}\n\n${heading}\n\n- P-1.2 returns 6\n${second}`, { extra: DETAILS });
    assert.deepEqual(problemIds(withLines(WRONG, NO_TWIN)), [], label);
    assert.deepEqual(problemIds(withLines("", NO_TWIN)), ["P-1.1"], label);
    assert.deepEqual(problemIds(withLines(WRONG, "  no twin:")), ["P-1.2"], label);
    assert.deepEqual(problemIds(withLines("", "")), ["P-1.1", "P-1.2"], label);
    for (const pins of [parse(withLines(WRONG, NO_TWIN)).acs[0].pins, pinLines(withLines(WRONG, NO_TWIN))]) {
      assert.deepEqual(pins.map(({ id }) => id), [built], label);
    }
  }
});

test("P-1.2 an underlined Pins heading in a Pins section is checked once, and one in another section ends at the next heading", () => {
  const underlined = "Pins\n----\n\n- P-1.2 returns 6\n";
  const inPins = planWith(`${PIN}\n${WRONG}\n\n${underlined}`);
  const inNotes = planWith(`${PIN}\n${WRONG}\n\n## Notes\n\n${underlined}\nMore\n----\n\n- P-1.3 is explained here`);
  for (const plan of [inPins, inNotes]) {
    const { twin_problems } = contractCheck(plan);
    assert.equal(twin_problems.length, 1, twin_problems.join("\n"));
    assert.match(twin_problems[0], /^P-1\.2: has no/);
    assert.deepEqual(parse(plan).twin_problems, twin_problems);
  }
});

test("P-1.2 every row of a criterion is checked", () => {
  const plan = planWith(`${PIN}\n${WRONG}`, { check: `${NODE_CHECK} |\n| AC-1 | 2 | [behavioral_test] \`go test ./...\`` });
  const { twin_problems } = contractCheck(plan);
  assert.equal(twin_problems.length, 1);
  assert.match(twin_problems[0], /^P-1\.1: .*go test.*no twin:/);
  assert.deepEqual(parse(plan).twin_problems, twin_problems);
});

test("P-1.2 the first span that runs something decides, and no later one replaces it", () => {
  const EXAMPLE = "(example: `node --test a.test.mjs`)";
  const accepted = [
    ["tag, flag and file names before the command", "`[behavioral_test]` `--test` `a.mjs` `test/a.test.mjs` `node --test a.test.mjs`"],
    ["trivial command before it", "[behavioral_test] `true`, then `node --test a.test.mjs`"],
    ["every command that shows no result", "[behavioral_test] `:` `echo checking` `printf 'a b'` `exit 0` `node --test a.test.mjs`"],
    ["a test file's path that labels its command", "[behavioral_test] `./a.test.mjs`: `node --test a.test.mjs`"],
    ["a source file named before its command", "[behavioral_test] source file `src/answer.mjs`: `node --test a.test.mjs`"],
    ["files named before their command", "[behavioral_test] [new] files `src/a.mjs`, `src/b.mjs`: `node --test a.test.mjs`"],
  ];
  const refused = [
    ["test file run by its path", `[behavioral_test] run \`../a.test.mjs\` ${EXAMPLE}`],
    ["absolute path", `[behavioral_test] \`/opt/check.test.mjs\` ${EXAMPLE}`],
    ["script by path before a colon", "[behavioral_test] `./check.mjs`: `node --test a.test.mjs`"],
    ["script in a directory", `[behavioral_test] \`scripts/check.py\` ${EXAMPLE}`],
    ["shell script", `[behavioral_test] \`check.sh\` ${EXAMPLE}`],
    ["echo and another command", `[behavioral_test] \`echo a; go test ./...\` ${EXAMPLE}`],
    ["true or another command", `[behavioral_test] \`true \\|\\| go test ./...\` ${EXAMPLE}`],
    ["echo in a directory", `[behavioral_test] \`./tools/echo checking\` ${EXAMPLE}`],
    ["true in a parent directory", `[behavioral_test] \`../tools/true\` ${EXAMPLE}`],
    ["true by its absolute path", `[behavioral_test] \`/bin/true\` ${EXAMPLE}`],
    ["negated true", `[behavioral_test] \`! true\` ${EXAMPLE}`],
    ["true after an assignment", `[behavioral_test] \`X=1 true\` ${EXAMPLE}`],
    ["quoted echo", `[behavioral_test] \`"echo" checking\` ${EXAMPLE}`],
    ["a program whose name begins with echo", `[behavioral_test] \`echo-check a\` ${EXAMPLE}`],
    ["echo into a file", `[behavioral_test] \`echo a > b\` ${EXAMPLE}`],
    ["blank code", `[behavioral_test] \` \` ${EXAMPLE}`],
    ["static tag in code", "`[static_assertion]` `node --test a.test.mjs`"],
    ["no command", "[behavioral_test] `a.test.mjs`"],
    ["run before a test file's path", "[behavioral_test] run `./scripts/check.test.mjs`: `node --test a.test.mjs`"],
    ["execute before a file", "[behavioral_test] execute `scripts/check.test.mjs`: `node --test a.test.mjs`"],
    ["via before a file", "[behavioral_test] via `check.mjs`, `node --test a.test.mjs`"],
    ["run before a tag and a file", "run [behavioral_test] `scripts/check.mjs`: `node --test a.test.mjs`"],
    ["a word between the file and the next span", "[behavioral_test] `check.mjs` or `node --test a.test.mjs`"],
    ["a dash between the file and the next span", "[behavioral_test] `check.mjs` - `node --test a.test.mjs`"],
    ["shell script before a colon", "[behavioral_test] file `scripts/check.sh`: `node --test a.test.mjs`"],
    ["program with no extension before a colon", "[behavioral_test] file `scripts/check`: `node --test a.test.mjs`"],
    ["program with a version before a colon", "[behavioral_test] `python3.12`: `node --test a.test.mjs`"],
    ["home path before a colon", "[behavioral_test] file `~/check.mjs`: `node --test a.test.mjs`"],
    ["a test file's path before a comma", "[behavioral_test] `./a.test.mjs`, `node --test a.test.mjs`"],
  ];
  const problemsWith = (check) => {
    const plan = planWith(`${PIN}\n${WRONG}`, { check });
    const { twin_problems } = contractCheck(plan);
    assert.deepEqual(parse(plan).twin_problems, twin_problems, check);
    return twin_problems;
  };
  for (const [label, check] of accepted) assert.deepEqual(problemsWith(check), [], label);
  for (const [label, check] of refused) {
    const found = problemsWith(check);
    assert.equal(found.length, 1, label);
    assert.match(found[0], /^P-1\.1: .*no twin:/, label);
  }
});

test("P-1.2 contract-check refuses a plan with a pin that has no usable wrong answer or reason, and names the pin", () => {
  const refused = [
    ["no line", PIN],
    ["empty wrong answer", `${PIN}\n  Wrong answer:`],
    ["empty emphasised wrong answer", `${PIN}\n  **Wrong answer:**`],
    ["empty no twin", `${PIN}\n  no twin:`],
    ["both kinds", `${PIN}\n${WRONG}\n${NO_TWIN}`],
    ["two wrong answers", `${PIN}\n${WRONG}\n  Wrong answer: returns 6`],
    ["static assertion", `${PIN}\n${WRONG}`, { check: "[static_assertion] [new] `node --test a.test.mjs`" }],
    ["a runner with no report", `${PIN}\n${WRONG}`, { check: "[behavioral_test] [new] `go test ./...`" }],
    ["only emphasis markers", `${PIN}\n  **Wrong answer: **`],
    ["a wrapper with an example", `${PIN}\n${WRONG}`, { check: "[behavioral_test] [new] `./scripts/check.py` (replaces `node --test a.test.mjs`)" }],
    ["a file, then a runner with no report", `${PIN}\n${WRONG}`, { check: "[behavioral_test] [new] `a.test.mjs`: `go test ./...`, not `node --test a.test.mjs`" }],
    ["a repeated id with no line", `${PIN}\n${WRONG}\n- P-1.1 returns 4 for one`],
  ];
  for (const [label, pins, options] of refused) {
    const plan = planWith(`${pins}\n- P-1.2 returns 6\n${NO_TWIN}`, options);
    const result = contractCheck(plan);
    assert.equal(result.status, 1, label);
    assert.equal(result.ok, false, label);
    assert.equal(result.twin_problems.length, 1, label);
    assert.match(result.twin_problems[0], /^P-1\.1\b/, label);
    assert.deepEqual(parse(plan).twin_problems, result.twin_problems, label);
  }
});

test("P-1.2 contract-check accepts one valid line per pin, whether or not the check's program is installed", () => {
  const accepted = [
    ["wrong answer", WRONG, NODE_CHECK],
    ["encore", WRONG, "[behavioral_test] [new] `encore test a.test.ts`"],
    ["artisan", WRONG, "[behavioral_test] [new] `php artisan test --filter Example`"],
    ["a file named before the command", WRONG, "[behavioral_test] [new] `a.test.mjs`: `node --test a.test.mjs`"],
    ["no twin on a static assertion", NO_TWIN, "[static_assertion] [new] `test -f a.mjs`"],
    ["no twin on a runner with no report", NO_TWIN, "[behavioral_test] [new] `go test ./...`"],
  ];
  for (const [label, line, check] of accepted) {
    const result = contractCheck(planWith(`${PIN}\n${line}`, { check }));
    assert.deepEqual(result.twin_problems, [], label);
    assert.equal(result.ok, true, label);
    assert.equal(result.status, 0, label);
  }
});

test("P-1.2 a wrong answer needs a check that can fail only when one step delivers the criterion", () => {
  const plan = planWith(`${PIN}\n${WRONG}`, { steps: "1, 2", check: "[static_assertion] [new] `test -f a.mjs`" });
  assert.deepEqual(contractCheck(plan).twin_problems, []);
});

test("P-1.2 a wrong answer on a pin whose check is a reference oracle's harness is refused", () => {
  const options = {
    check: "[behavioral_test] [new] `node ref/harness.test.mjs`",
    extra: "\n## Reference oracles\n\n- AC-1: reference step 2; files `ref/impl.mjs`, `ref/harness.test.mjs`; corpus `ref/corpus/`; interface `f(x)`\n",
  };
  assert.match(contractCheck(planWith(`${PIN}\n${WRONG}`, options)).twin_problems.join("\n"), /^P-1\.1\b.*oracle/);
  assert.deepEqual(contractCheck(planWith(`${PIN}\n${NO_TWIN}`, options)).twin_problems, []);
});

test("P-1.3 a build starts from an approved plan whose pins have no such lines, and the preview only warns", async () => {
  const opts = { steps: 1, extra: "\n## Pins\n\n- P-1.1 The file exists.\n" };
  const repo = makeRepo(env.root, "old-plan-repo", { stateDir: env.stateDir });
  const plan = path.join(env.root, "old.plan.md");
  fs.writeFileSync(plan, planText(opts));

  const parsed = parsePlan(planText(opts), process.env.PATH, repo);
  assert.deepEqual(parsed.problems, []);
  assert.equal(parsed.twin_problems.length, 1);

  const run = await createNewRulesBuild(tools, env.root, { name: "old", repo, plan, plan_opts: opts, runtime: runtimeFor(["AC-1", "P-1.1"]) });
  assert.equal(run.resumed, false);
  assert.equal(run.preflight.ready, true);

  const { dir } = initGitRepo(path.join(env.root, "preview"));
  const ran = spawnSync(process.execPath, [PREVIEW_PLAN, plan, dir], { encoding: "utf8", env: cleanChildEnv() });
  assert.equal(ran.status, 0, ran.stderr);
  const preview = JSON.parse(ran.stdout);
  assert.deepEqual(preview.problems, []);
  assert.ok(preview.warnings.some((warning) => warning.includes(parsed.twin_problems[0])), preview.warnings.join("\n"));
});
