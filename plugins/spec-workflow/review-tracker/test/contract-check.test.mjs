import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { contractCoverage, parseSpecContracts, pinLines } from "../server/contract.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_BIN = path.join(HERE, "../bin/contract-check.mjs");
const BLOCK_DISPOSITION = "block: approved postcondition not discharged";

const SPEC_AC1 = `# Example spec

## Acceptance criteria

AC-1 First criterion.

\`\`\`contract
ac: AC-1
requires:
  R1: valid cursor
ensures:
  E1: no duplicates
invariants:
  I1: order kept
\`\`\`
`;

const SPEC_AC1_AC2 = `# Example spec

## Acceptance criteria

AC-1 First criterion.

\`\`\`contract
ac: AC-1
requires:
  R1: valid cursor
ensures:
  E1: no duplicates
invariants:
  I1: order kept
\`\`\`

AC-2 Second criterion.

\`\`\`contract
ac: AC-2
ensures:
  E1: monotonic output
\`\`\`
`;

function buildPlan({ traceAcs = ["AC-1"], pins = [] }) {
  const rows = traceAcs
    .map((ac, i) => `| ${ac} | ${i + 1} | [behavioral_test] [new] \`node --test test/t${i + 1}.test.mjs\` |`)
    .join("\n");
  const pinBlock = pins.map((p) => `- ${p}`).join("\n");
  return `# Example plan

## Steps

1. **Step one.**

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
${rows}

## Pins

${pinBlock}
`;
}

function runCheck(t, specText, planText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contract-check-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const specPath = path.join(dir, "spec.md");
  const planPath = path.join(dir, "spec.plan.md");
  fs.writeFileSync(specPath, specText);
  fs.writeFileSync(planPath, planText);
  const res = spawnSync(process.execPath, [CHECK_BIN, specPath, planPath], { encoding: "utf8" });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json: res.stdout.trim() ? JSON.parse(res.stdout) : null,
  };
}

test("P-3.1 fully mapped spec and plan exit 0 with ok: true", (t) => {
  const plan = buildPlan({
    traceAcs: ["AC-1"],
    pins: ["P-1.1 [AC-1.E1] emits no duplicate entries", "P-1.2 [AC-1.I1] preserves input order"],
  });
  const res = runCheck(t, SPEC_AC1, plan);
  assert.equal(res.status, 0);
  assert.equal(res.stderr, "");
  assert.deepEqual(res.json, {
    ok: true,
    missing: [],
    problems: [],
    unmapped: [],
    unknown: [],
    assumption_problems: [],
    warnings: [],
  });
});

test("P-3.2 unmapped invariant clause exits 1 and names it with block disposition", (t) => {
  const plan = buildPlan({
    traceAcs: ["AC-1"],
    pins: ["P-1.1 [AC-1.E1] emits no duplicate entries"],
  });
  const res = runCheck(t, SPEC_AC1, plan);
  assert.equal(res.status, 1);
  assert.deepEqual(res.json, {
    ok: false,
    missing: [],
    problems: [],
    unmapped: [{ id: "AC-1.I1", disposition: BLOCK_DISPOSITION }],
    unknown: [],
    assumption_problems: [],
    warnings: [],
  });
});

test("P-3.3 unknown citations exit 1 while requires and cross-AC citations are valid and cover clauses", (t) => {
  const badPlan = buildPlan({
    traceAcs: ["AC-1"],
    pins: [
      "P-1.1 [AC-1.E1] emits no duplicate entries",
      "P-1.2 [AC-1.I1] preserves input order",
      "P-1.3 [AC-1.E9] cites nonexistent clause",
    ],
  });
  const badRes = runCheck(t, SPEC_AC1, badPlan);
  assert.equal(badRes.status, 1);
  assert.equal(badRes.json.ok, false);
  assert.deepEqual(badRes.json.unmapped, []);
  assert.deepEqual(badRes.json.unknown, [{ pin: "P-1.3", cite: "AC-1.E9" }]);

  const crossAndRequiresPlan = buildPlan({
    traceAcs: ["AC-1", "AC-2"],
    pins: [
      "P-1.1 [AC-1.E1] emits no duplicate entries",
      "P-1.2 [AC-1.I1] preserves input order",
      "P-1.4 [AC-2.E1] cross-cites another AC's ensures clause",
      "P-1.5 [AC-1.R1] cites an existing requires clause",
    ],
  });
  const okRes = runCheck(t, SPEC_AC1_AC2, crossAndRequiresPlan);
  assert.equal(okRes.status, 0);
  assert.deepEqual(okRes.json, {
    ok: true,
    missing: [],
    problems: [],
    unmapped: [],
    unknown: [],
    assumption_problems: [],
    warnings: [],
  });
});

test("P-3.4 missing contract block exits 1; bad arg count or unreadable file exits 2 on stderr", (t) => {
  const specMissingBlock = `# Example spec

## Acceptance criteria

AC-1 First criterion.

\`\`\`contract
ac: AC-1
ensures:
  E1: ok
\`\`\`

AC-2 Second criterion with no block.
`;
  const plan = buildPlan({
    traceAcs: ["AC-1", "AC-2"],
    pins: ["P-1.1 [AC-1.E1] covers AC-1"],
  });
  const missingRes = runCheck(t, specMissingBlock, plan);
  assert.equal(missingRes.status, 1);
  assert.equal(missingRes.json.ok, false);
  assert.deepEqual(missingRes.json.missing, ["AC-2"]);
  assert.deepEqual(missingRes.json.problems, []);
  assert.deepEqual(missingRes.json.unmapped, []);
  assert.deepEqual(missingRes.json.unknown, []);

  const specWithProblem = `# Example spec

## Acceptance criteria

AC-1 First criterion.

\`\`\`contract
ac: AC-1
ensure:
  E1: typo key
\`\`\`
`;
  const problemRes = runCheck(t, specWithProblem, plan);
  assert.equal(problemRes.status, 1);
  assert.equal(problemRes.json.ok, false);
  assert.ok(problemRes.json.problems.some((p) => p.includes("AC-1") && p.includes("unknown key ensure")));

  const oneArg = spawnSync(process.execPath, [CHECK_BIN, "only-one-arg.md"], { encoding: "utf8" });
  assert.equal(oneArg.status, 2);
  assert.equal(oneArg.stdout, "");
  assert.ok(oneArg.stderr.trim().length > 0);

  const threeArgs = spawnSync(process.execPath, [CHECK_BIN, "a.md", "b.md", "c.md"], { encoding: "utf8" });
  assert.equal(threeArgs.status, 2);
  assert.equal(threeArgs.stdout, "");
  assert.ok(threeArgs.stderr.trim().length > 0);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contract-check-missing-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const existingPlan = path.join(dir, "plan.md");
  fs.writeFileSync(existingPlan, plan);
  const missingFile = spawnSync(process.execPath, [CHECK_BIN, path.join(dir, "no-such-spec.md"), existingPlan], {
    encoding: "utf8",
  });
  assert.equal(missingFile.status, 2);
  assert.equal(missingFile.stdout, "");
  assert.match(missingFile.stderr, /no-such-spec\.md/);
});

test("P-3.5 duplicate ids and pins outside the AC trace table are validated for unknown citations and do not cover clauses", (t) => {
  const outsideUnknownPlan = buildPlan({
    traceAcs: ["AC-1"],
    pins: [
      "P-1.1 [AC-1.E1] covers E1",
      "P-1.2 [AC-1.I1] covers I1",
      "P-9.1 [AC-9.E1] outside trace table with unknown cite",
    ],
  });
  const outsideUnknown = runCheck(t, SPEC_AC1, outsideUnknownPlan);
  assert.equal(outsideUnknown.status, 1);
  assert.equal(outsideUnknown.json.ok, false);
  assert.deepEqual(outsideUnknown.json.unmapped, []);
  assert.deepEqual(outsideUnknown.json.unknown, [{ pin: "P-9.1", cite: "AC-9.E1" }]);

  const dupUnknownPlan = buildPlan({
    traceAcs: ["AC-1"],
    pins: [
      "P-1.1 [AC-1.E1] covers E1",
      "P-1.2 [AC-1.I1] covers I1",
      "P-1.1 [AC-1.E99] duplicate id with unknown cite",
    ],
  });
  const dupUnknown = runCheck(t, SPEC_AC1, dupUnknownPlan);
  assert.equal(dupUnknown.status, 1);
  assert.equal(dupUnknown.json.ok, false);
  assert.deepEqual(dupUnknown.json.unmapped, []);
  assert.deepEqual(dupUnknown.json.unknown, [{ pin: "P-1.1", cite: "AC-1.E99" }]);

  const dupOnlyCoveragePlan = buildPlan({
    traceAcs: ["AC-1"],
    pins: [
      "P-1.1 [AC-1.E1] first P-1.1",
      "P-1.1 [AC-1.I1] second P-1.1 is dropped by parsePlan",
    ],
  });
  const dupOnly = runCheck(t, SPEC_AC1, dupOnlyCoveragePlan);
  assert.equal(dupOnly.status, 1);
  assert.equal(dupOnly.json.ok, false);
  assert.deepEqual(dupOnly.json.unknown, []);
  assert.deepEqual(dupOnly.json.unmapped, [{ id: "AC-1.I1", disposition: BLOCK_DISPOSITION }]);

  const outsideOnlyCoveragePlan = buildPlan({
    traceAcs: ["AC-1"],
    pins: [
      "P-1.1 [AC-1.E1] covers E1",
      "P-9.1 [AC-1.I1] AC-9 is not in the AC trace table",
    ],
  });
  const outsideOnly = runCheck(t, SPEC_AC1, outsideOnlyCoveragePlan);
  assert.equal(outsideOnly.status, 1);
  assert.equal(outsideOnly.json.ok, false);
  assert.deepEqual(outsideOnly.json.unknown, []);
  assert.deepEqual(outsideOnly.json.unmapped, [{ id: "AC-1.I1", disposition: BLOCK_DISPOSITION }]);
});

test("P-3.6 reports both unmapped obligations and unknown citations in one invocation", (t) => {
  const plan = buildPlan({
    traceAcs: ["AC-1", "AC-2"],
    pins: [
      "P-1.1 [AC-1.E1] covers AC-1.E1",
      "P-1.2 [AC-1.E9] unknown clause on AC-1",
      "P-2.1 [AC-3.E1] unknown AC-3 clause",
    ],
  });
  const res = runCheck(t, SPEC_AC1_AC2, plan);
  assert.equal(res.status, 1);
  assert.deepEqual(res.json, {
    ok: false,
    missing: [],
    problems: [],
    unmapped: [
      { id: "AC-1.I1", disposition: BLOCK_DISPOSITION },
      { id: "AC-2.E1", disposition: BLOCK_DISPOSITION },
    ],
    unknown: [
      { pin: "P-1.2", cite: "AC-1.E9" },
      { pin: "P-2.1", cite: "AC-3.E1" },
    ],
    assumption_problems: [],
    warnings: [],
  });
});

test("pinLines preserves order, duplicates, property markers and continuations while ignoring hidden blocks and no-test lines", () => {
  const plan = `# Plan

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`node --test test/a.test.mjs\` |

## Pins

- P-1.1 [property: model] [AC-1.E1] first line
  second line
  Covers: \`src/a.mjs\`
- P-1.1 [AC-1.I1] duplicate id kept in pinLines
- P-9.1 [AC-1.I1] outside trace table kept in pinLines
- AC-2: no test: docs — ignored by pinLines

\`\`\`markdown
- P-1.9 [AC-9.E9] inside fence ignored
\`\`\`

<!-- - P-1.8 [AC-8.E8] inside html comment ignored -->

## Verification

- P-1.7 [AC-7.E7] outside Pins section ignored
`;
  const pins = pinLines(plan);
  assert.deepEqual(pins, [
    { id: "P-1.1", text: "[property: model] [AC-1.E1] first line second line" },
    { id: "P-1.1", text: "[AC-1.I1] duplicate id kept in pinLines" },
    { id: "P-9.1", text: "[AC-1.I1] outside trace table kept in pinLines" },
  ]);

  const { contracts } = parseSpecContracts(SPEC_AC1);
  assert.deepEqual(contractCoverage(contracts, pins), {
    unmapped: [{ id: "AC-1.I1", disposition: BLOCK_DISPOSITION }],
    unknown: [],
  });
});

test("nonexistent spec path exits 2 with cannot read on stderr", () => {
  const missingSpec = path.join(HERE, "nonexistent-spec.md");
  const anyPlan = path.join(HERE, "any-plan.md");
  const res = spawnSync(process.execPath, [CHECK_BIN, missingSpec, anyPlan], { encoding: "utf8" });
  assert.equal(res.status, 2);
  assert.equal(res.stdout, "");
  assert.ok(res.stderr.includes("cannot read"));
});
