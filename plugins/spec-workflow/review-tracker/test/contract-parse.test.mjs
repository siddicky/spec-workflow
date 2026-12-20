import assert from "node:assert/strict";
import test from "node:test";
import { contractSha256, obligationIds, parseSpecContracts, pinCitations } from "../server/contract.mjs";

const VALID_SPEC = `# Example spec

## Acceptance criteria

AC-1 First criterion.

\`\`\`contract
ac: AC-1
requires:
  R1: valid cursor
ensures:
  E1: no duplicates
  E2: no gaps
invariants:
  I1: order kept
assumes:
  - A-1
verify:
  E2: review
\`\`\`

- **AC-2**: Second criterion.

\`\`\`contract
ac: AC-2
ensures:
  E1: x
\`\`\`
`;

test("P-1.1 parses valid contract blocks into exact contracts and obligation ids", () => {
  const parsed = parseSpecContracts(VALID_SPEC);
  assert.deepEqual(parsed.acs, ["AC-1", "AC-2"]);
  assert.deepEqual(parsed.missing, []);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.contracts["AC-1"], {
    ac: "AC-1",
    requires: { R1: "valid cursor" },
    ensures: { E1: "no duplicates", E2: "no gaps" },
    invariants: { I1: "order kept" },
    assumes: ["A-1"],
    verify: { E2: "review" },
  });
  assert.deepEqual(parsed.contracts["AC-2"], {
    ac: "AC-2",
    requires: {},
    ensures: { E1: "x" },
    invariants: {},
    assumes: [],
    verify: {},
  });
  assert.deepEqual(obligationIds(parsed.contracts), ["AC-1.E1", "AC-1.E2", "AC-1.I1", "AC-2.E1"]);
});

test("P-1.2 refuses invalid YAML with one problem naming the AC, YAML and line", () => {
  const spec = `# Spec

## Acceptance criteria

AC-1 First.

\`\`\`contract
ac: AC-1
ensures:
  E1: ok
\`\`\`

AC-2 Second.

\`\`\`contract
ac: AC-2
ensures: [unclosed
\`\`\`
`;
  const parsed = parseSpecContracts(spec);
  assert.equal(parsed.problems.length, 1);
  assert.match(parsed.problems[0], /\bAC-2\b/);
  assert.match(parsed.problems[0], /YAML/);
  assert.match(parsed.problems[0], /line\s+\d+/i);
  assert.equal(parsed.contracts["AC-2"], undefined);
});

test("P-1.3 refuses unknown keys naming the key and AC id", () => {
  const spec = `# Spec

## Acceptance criteria

AC-1 First.

\`\`\`contract
ac: AC-1
ensure:
  E1: ok
\`\`\`
`;
  const parsed = parseSpecContracts(spec);
  assert.ok(parsed.problems.some((p) => p.includes("AC-1") && p.includes("unknown key ensure")));
  assert.equal(parsed.contracts["AC-1"], undefined);
});

test("P-1.4 refuses a block whose ac is not an AC of the spec", () => {
  const spec = `# Spec

## Acceptance criteria

AC-1 First.
AC-2 Second.

\`\`\`contract
ac: AC-1
ensures:
  E1: ok
\`\`\`

\`\`\`contract
ac: AC-2
ensures:
  E1: ok
\`\`\`

\`\`\`contract
ac: AC-9
ensures:
  E1: stray
\`\`\`
`;
  const parsed = parseSpecContracts(spec);
  assert.ok(parsed.problems.some((p) => p.includes("AC-9")));
  assert.equal(parsed.contracts["AC-9"], undefined);
});

test("P-1.5 refuses duplicate clause id in one AC and stores no contract for it", () => {
  const spec = `# Spec

## Acceptance criteria

AC-1 First.

\`\`\`contract
ac: AC-1
ensures:
  E1: first
  E1: second
\`\`\`
`;
  const parsed = parseSpecContracts(spec);
  assert.ok(parsed.problems.some((p) => p.includes("AC-1") && p.includes("E1")));
  assert.equal(parsed.contracts["AC-1"], undefined);
});

test("P-1.6 reports ACs without a contract block in missing", () => {
  const spec = `# Spec

## Acceptance criteria

AC-1 First.

\`\`\`contract
ac: AC-1
ensures:
  E1: ok
\`\`\`

AC-2 Second.
`;
  const parsed = parseSpecContracts(spec);
  assert.deepEqual(parsed.acs, ["AC-1", "AC-2"]);
  assert.deepEqual(parsed.missing, ["AC-2"]);
  assert.deepEqual(parsed.problems, []);
});

test("P-1.7 contractSha256 is invariant to YAML formatting and key order and changes on clause edits", () => {
  const expected = "2f7adfd880b1acd5067e76378c9a95e25f6ec1264875abff8c99d0bef6ce4479";
  const base = parseSpecContracts(VALID_SPEC);
  assert.equal(contractSha256(base.contracts), expected);

  const reformattedSpec = `# Example spec

## Acceptance criteria

AC-1 First criterion.
AC-2 Second criterion.

\`\`\`contract
ensures:
    E1:   x
ac: AC-2
\`\`\`

\`\`\`contract
verify:
    E2: review
assumes: [A-1]
invariants:
    I1: order kept
ensures:
    E2: no gaps
    E1: no duplicates
requires:
    R1: valid cursor
ac: AC-1
\`\`\`
`;
  const reformatted = parseSpecContracts(reformattedSpec);
  assert.deepEqual(reformatted.problems, []);
  assert.equal(contractSha256(reformatted.contracts), expected);

  const edited = parseSpecContracts(VALID_SPEC.replace("E1: no duplicates", "E1: no duplicate items"));
  assert.notEqual(contractSha256(edited.contracts), expected);
});

test("P-1.8 pinCitations extracts leading citations after optional property marker", () => {
  assert.deepEqual(pinCitations("[property: model] [AC-1.E1, AC-1.I1] the rule"), {
    cites: ["AC-1.E1", "AC-1.I1"],
    rest: "the rule",
  });
  assert.deepEqual(pinCitations("[AC-2.R1] single citation"), {
    cites: ["AC-2.R1"],
    rest: "single citation",
  });
  assert.deepEqual(pinCitations("no bracket"), {
    cites: [],
    rest: "no bracket",
  });
  assert.deepEqual(pinCitations("[satisfied] non-citation tag"), {
    cites: [],
    rest: "[satisfied] non-citation tag",
  });
});

test("refuses duplicate blocks, wrong clause letters, invalid verify, empty clauses, and unreadable ac", () => {
  const dupBlocks = parseSpecContracts(`## Acceptance criteria
AC-1 One.
\`\`\`contract
ac: AC-1
ensures:
  E1: first
\`\`\`
\`\`\`contract
ac: AC-1
ensures:
  E1: second
\`\`\`
`);
  assert.ok(dupBlocks.problems.some((p) => p.includes("AC-1")));
  assert.equal(dupBlocks.contracts["AC-1"], undefined);

  const wrongLetter = parseSpecContracts(`## Acceptance criteria
AC-1 One.
\`\`\`contract
ac: AC-1
requires:
  E1: wrong prefix
ensures:
  R1: wrong prefix
invariants:
  E2: wrong prefix
\`\`\`
`);
  assert.ok(wrongLetter.problems.some((p) => p.includes("AC-1") && p.includes("E1")));
  assert.ok(wrongLetter.problems.some((p) => p.includes("AC-1") && p.includes("R1")));
  assert.ok(wrongLetter.problems.some((p) => p.includes("AC-1") && p.includes("E2")));
  assert.equal(wrongLetter.contracts["AC-1"], undefined);

  const badVerify = parseSpecContracts(`## Acceptance criteria
AC-1 One.
\`\`\`contract
ac: AC-1
requires:
  R1: pre
ensures:
  E1: post
verify:
  R1: review
  E9: review
  E1: machine
\`\`\`
`);
  assert.ok(badVerify.problems.some((p) => p.includes("AC-1") && p.includes("R1")));
  assert.ok(badVerify.problems.some((p) => p.includes("AC-1") && p.includes("E9")));
  assert.ok(badVerify.problems.some((p) => p.includes("AC-1") && p.includes("E1")));
  assert.equal(badVerify.contracts["AC-1"], undefined);

  const noObligations = parseSpecContracts(`## Acceptance criteria
AC-1 One.
\`\`\`contract
ac: AC-1
requires:
  R1: only requires
\`\`\`
`);
  assert.ok(noObligations.problems.some((p) => p.includes("AC-1")));
  assert.equal(noObligations.contracts["AC-1"], undefined);

  const unreadableAc = parseSpecContracts(`## Acceptance criteria
AC-1 One.
\`\`\`contract
ensures: [unclosed
\`\`\`
`);
  assert.ok(unreadableAc.problems.some((p) => p.includes("block 1") && p.includes("YAML")));

  const badTextAndAssumes = parseSpecContracts(`## Acceptance criteria
AC-1 One.
\`\`\`contract
ac: AC-1
ensures:
  E1: "   "
assumes:
  - B-1
\`\`\`
`);
  assert.ok(badTextAndAssumes.problems.some((p) => p.includes("AC-1") && p.includes("E1")));
  assert.ok(badTextAndAssumes.problems.some((p) => p.includes("AC-1") && p.includes("B-1")));
  assert.equal(badTextAndAssumes.contracts["AC-1"], undefined);
});

test("ignores non-contract fences, HTML comments, and ACs outside Acceptance criteria, and orders obligations numerically", () => {
  const spec = `# Spec

## Acceptance criteria

AC-1 First.
<!-- AC-99 hidden -->

\`\`\`contract
ac: AC-1
ensures:
  E10: tenth
  E2: second
invariants:
  I2: inv two
  I1: inv one
\`\`\`

\`\`\`yaml
ac: AC-99
ensures:
  E1: ignored yaml fence
\`\`\`

\`\`\`contract extra
ac: AC-99
ensures:
  E1: ignored info string
\`\`\`

<!--
\`\`\`contract
ac: AC-99
ensures:
  E1: ignored html comment
\`\`\`
-->

AC-2 Second.
AC-10 Tenth.

\`\`\`contract
ac: AC-10
ensures:
  E1: ten
\`\`\`

\`\`\`contract
ac: AC-2
ensures:
  E1: two
\`\`\`

## Non-goals
AC-88 Not an acceptance criterion.
`;
  const parsed = parseSpecContracts(spec);
  assert.deepEqual(parsed.acs, ["AC-1", "AC-2", "AC-10"]);
  assert.deepEqual(parsed.missing, []);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(obligationIds(parsed.contracts), [
    "AC-1.E2",
    "AC-1.E10",
    "AC-1.I1",
    "AC-1.I2",
    "AC-2.E1",
    "AC-10.E1",
  ]);
});
