import assert from "node:assert/strict";
import test from "node:test";
import { parsePlan } from "../server/impl.mjs";

const parse = (text) => parsePlan(text, process.env.PATH, process.cwd());

const makePlan = (acRows, { steps = 1 } = {}) => {
  const stepLines = Array.from({ length: steps }, (_, i) => {
    const n = i + 1;
    const dep = n === 1 ? "none" : `step ${n - 1}`;
    return `${n}. Implement part ${n}.\n   Files: \`src/part-${n}.mjs\`\n   Depends on: ${dep}`;
  }).join("\n");
  return [
    "## Steps",
    "",
    stepLines,
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    ...acRows,
    "",
  ].join("\n");
};

test("P-6.1 parsePlan extracts witness_polarity for single, multiple, and duplicate polarity tags alongside existing tags", () => {
  const plan = makePlan(
    [
      "| AC-1 | 1 | [behavioral_test] [new] [required-behavior] `node --version` |",
      "| AC-2 | 1 | [regression_check] [existing] [forbidden-behavior] `node --version` |",
      "| AC-3 | 2 | [static_assertion] [state-preservation] `node --version` |",
      "| AC-4 | 1 | [behavioral_test] [new] [forbidden-behavior] [required-behavior] `node --version` |",
      "| AC-5 | 1 | [state-preservation] [required-behavior] [forbidden-behavior] `node --version` |",
      "| AC-6 | 1 | [required-behavior] [required-behavior] `node --version` |",
      "| AC-7 | 1 | [state-preservation] [forbidden-behavior] [state-preservation] `node --version` |",
      "| AC-8 | 1 | `node --version` [state-preservation] |",
      "| AC-9 | 1, 2 | [behavioral_test] [new] [required-behavior] `node --version` |",
      `| AC-10 | 1 | [behavioral_test] \`node -e "console.log('[forbidden-behavior]')"\` |`,
    ],
    { steps: 2 },
  );

  const parsed = parse(plan);
  assert.deepEqual(parsed.problems, []);

  assert.equal(parsed.acs[0].check.check_kind, "behavioral_test");
  assert.equal(parsed.acs[0].check.behavior, "new");
  assert.equal(parsed.acs[0].check.witness_polarity, "required-behavior");
  assert.equal(parsed.tasks[0].local_checks[0].witness_polarity, "required-behavior");

  assert.equal(parsed.acs[1].check.check_kind, "regression_check");
  assert.equal(parsed.acs[1].check.behavior, "existing");
  assert.equal(parsed.acs[1].check.witness_polarity, "forbidden-behavior");

  assert.equal(parsed.acs[2].check.check_kind, "static_assertion");
  assert.equal(parsed.acs[2].check.behavior, undefined);
  assert.equal(parsed.acs[2].check.witness_polarity, "state-preservation");

  assert.deepEqual(parsed.acs[3].check.witness_polarity, ["forbidden-behavior", "required-behavior"]);
  assert.deepEqual(parsed.acs[4].check.witness_polarity, ["state-preservation", "required-behavior", "forbidden-behavior"]);
  assert.equal(parsed.acs[5].check.witness_polarity, "required-behavior");
  assert.deepEqual(parsed.acs[6].check.witness_polarity, ["state-preservation", "forbidden-behavior"]);
  assert.equal(parsed.acs[7].check.witness_polarity, "state-preservation");

  assert.equal(parsed.acs[8].local, false);
  assert.equal(parsed.acs[8].check.witness_polarity, "required-behavior");
  assert.equal(parsed.mergeChecks[0].witness_polarity, "required-behavior");

  assert.equal(Object.hasOwn(parsed.acs[9].check, "witness_polarity"), false);
});

test("P-6.2 parsePlan warns non-blockingly on one-sided forbidden-behavior and preserves untagged legacy plans", () => {
  const oneSided = parse(
    makePlan(["| AC-1 | 1 | [behavioral_test] [new] [forbidden-behavior] `node --version` |"]),
  );
  assert.deepEqual(oneSided.problems, []);
  assert.equal(oneSided.warnings.length, 1);
  assert.match(oneSided.warnings[0], /AC-1/);
  assert.match(oneSided.warnings[0], /over-restrictive/i);

  const forbiddenWithStateOnly = parse(
    makePlan(["| AC-1 | 1 | [behavioral_test] [forbidden-behavior] [state-preservation] `node --version` |"]),
  );
  assert.deepEqual(forbiddenWithStateOnly.problems, []);
  assert.equal(forbiddenWithStateOnly.warnings.length, 1);
  assert.match(forbiddenWithStateOnly.warnings[0], /AC-1/);
  assert.match(forbiddenWithStateOnly.warnings[0], /over-restrictive/i);

  const splitAcrossDifferentAcs = parse(
    makePlan(
      [
        "| AC-1 | 1 | [behavioral_test] [new] [forbidden-behavior] `node --version` |",
        "| AC-2 | 2 | [behavioral_test] [new] [required-behavior] `node --version` |",
      ],
      { steps: 2 },
    ),
  );
  assert.deepEqual(splitAcrossDifferentAcs.problems, []);
  assert.equal(splitAcrossDifferentAcs.warnings.length, 1);
  assert.match(splitAcrossDifferentAcs.warnings[0], /AC-1/);
  assert.doesNotMatch(splitAcrossDifferentAcs.warnings[0], /AC-2/);

  const pairedSameCell = parse(
    makePlan(["| AC-1 | 1 | [behavioral_test] [new] [forbidden-behavior] [required-behavior] `node --version` |"]),
  );
  assert.deepEqual(pairedSameCell.problems, []);
  assert.deepEqual(pairedSameCell.warnings, []);

  const pairedSameAcRows = parse(
    makePlan([
      "| AC-1 | 1 | [behavioral_test] [new] [forbidden-behavior] `node --version` |",
      "| AC-1 | 1 | [behavioral_test] [new] [required-behavior] `node --version` |",
    ]),
  );
  assert.deepEqual(pairedSameAcRows.problems, []);
  assert.deepEqual(pairedSameAcRows.warnings, []);

  const requiredOrStateOnly = parse(
    makePlan(
      [
        "| AC-1 | 1 | [behavioral_test] [required-behavior] `node --version` |",
        "| AC-2 | 2 | [static_assertion] [state-preservation] `node --version` |",
      ],
      { steps: 2 },
    ),
  );
  assert.deepEqual(requiredOrStateOnly.problems, []);
  assert.deepEqual(requiredOrStateOnly.warnings, []);

  const legacy = parse(
    makePlan(
      [
        "| AC-1 | 1 | [behavioral_test] [new] `node --version` |",
        "| AC-2 | 2 | [regression_check] [existing] `node --version` |",
        "| AC-3 | 1, 2 | `node --version` |",
      ],
      { steps: 2 },
    ),
  );
  assert.deepEqual(legacy.problems, []);
  assert.deepEqual(legacy.warnings, []);
  for (const ac of legacy.acs) {
    assert.equal(Object.hasOwn(ac.check, "witness_polarity"), false);
  }
  assert.deepStrictEqual(legacy.acs, [
    {
      ac: "AC-1",
      steps: [1],
      check: { cmd: "node --version", check_kind: "behavioral_test", behavior: "new" },
      local: true,
    },
    {
      ac: "AC-2",
      steps: [2],
      check: { cmd: "node --version", check_kind: "regression_check", behavior: "existing" },
      local: true,
    },
    {
      ac: "AC-3",
      steps: [1, 2],
      check: { cmd: "node --version", check_kind: undefined, behavior: undefined },
      local: false,
    },
  ]);
  assert.deepStrictEqual(legacy.tasks[0].local_checks, [
    { ac: "AC-1", cmd: "node --version", check_kind: "behavioral_test", behavior: "new" },
  ]);
  assert.deepStrictEqual(legacy.mergeChecks, [
    { ac: "AC-3", cmd: "node --version", check_kind: undefined, behavior: undefined },
  ]);
});
