import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  assumptionsSha256,
  classifyAssumptionChanges,
  parseSpecAssumptions,
  undefinedAssumptionIds,
} from "../server/contract.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_BIN = path.join(HERE, "../bin/contract-check.mjs");
const FENCE = "```";

function specWithRegistry(registryBody, { blocks = 1 } = {}) {
  const block = `${FENCE}assumptions\n${registryBody}${FENCE}\n`;
  return `# Example spec

## Assumptions

${Array.from({ length: blocks }, () => block).join("\n")}
## Acceptance criteria

AC-1 First criterion.
`;
}

const VALID_REGISTRY = `A-1:
  claim: "db has snapshot isolation"
  check: "node scripts/iso.mjs"
A-2:
  claim: "api keeps order"
`;

const EXPECTED_VALID = {
  "A-1": { claim: "db has snapshot isolation", check: "node scripts/iso.mjs" },
  "A-2": { claim: "api keeps order" },
};

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

test("P-1.1 a valid registry parses to the exact structure and hashes canonically", () => {
  const parsed = parseSpecAssumptions(specWithRegistry(VALID_REGISTRY));
  assert.deepEqual(parsed, { assumptions: EXPECTED_VALID, problems: [] });
  assert.equal(Object.hasOwn(parsed.assumptions["A-2"], "check"), false);

  assert.deepEqual(parseSpecAssumptions("# Spec\n\n## Acceptance criteria\n\nAC-1 One.\n"), {
    assumptions: {},
    problems: [],
  });
  assert.deepEqual(parseSpecAssumptions("# Spec\n\n## Assumptions\n\nNone yet.\n"), { assumptions: {}, problems: [] });

  const expectedSha = sha256(
    '{"A-1":{"check":"node scripts/iso.mjs","claim":"db has snapshot isolation"},"A-2":{"claim":"api keeps order"}}',
  );
  assert.equal(assumptionsSha256(parsed.assumptions), expectedSha);

  const reordered = `A-2: {claim: "api keeps order"}
A-1:
      check: "node scripts/iso.mjs"
      claim: "db has snapshot isolation"
`;
  const reparsed = parseSpecAssumptions(specWithRegistry(reordered));
  assert.deepEqual(reparsed.problems, []);
  assert.equal(assumptionsSha256(reparsed.assumptions), expectedSha);
});

test("P-1.1 claim and check keep their decoded YAML text as written", () => {
  const body = `A-1:
  claim: |
    db has snapshot isolation
  check: "  node scripts/iso.mjs  "
A-2:
  claim: |-
    api keeps order
`;
  assert.deepEqual(parseSpecAssumptions(specWithRegistry(body)), {
    assumptions: {
      "A-1": { claim: "db has snapshot isolation\n", check: "  node scripts/iso.mjs  " },
      "A-2": { claim: "api keeps order" },
    },
    problems: [],
  });
});

test("P-1.1 only assumptions fences inside the Assumptions section are read", () => {
  const spec = `# Spec

## Background

${FENCE}assumptions
A-9: {claim: "outside the section"}
${FENCE}

## Assumptions

${FENCE}yaml
A-8: {claim: "not an assumptions fence"}
${FENCE}

${FENCE}assumptions
A-1: {claim: "inside"}
${FENCE}
`;
  assert.deepEqual(parseSpecAssumptions(spec), { assumptions: { "A-1": { claim: "inside" } }, problems: [] });
});

const MALFORMED = [
  ["invalid YAML", "A-1: [unclosed\n", "YAML"],
  ["a key that is not A-<n>", 'B-1: {claim: "x"}\n', "bad assumption id B-1"],
  ["an unknown entry key", 'A-1: {claim: "x", claims: "y"}\n', "A-1: unknown key claims"],
  ["an empty claim", 'A-1: {claim: ""}\n', "A-1: claim must be a non-empty string"],
  ["the same id twice", 'A-1: {claim: "x"}\nA-1: {claim: "y"}\n', "A-1"],
];

for (const [name, body, expected] of MALFORMED) {
  test(`P-1.2 refuses ${name} with one problem naming it`, () => {
    const parsed = parseSpecAssumptions(specWithRegistry(body));
    assert.deepEqual(parsed.assumptions, {});
    assert.equal(parsed.problems.length, 1, JSON.stringify(parsed.problems));
    assert.ok(parsed.problems[0].includes(expected), `${JSON.stringify(parsed.problems[0])} lacks ${expected}`);
  });
}

test("P-1.2 refuses two assumptions blocks", () => {
  const parsed = parseSpecAssumptions(specWithRegistry('A-1: {claim: "x"}\n', { blocks: 2 }));
  assert.deepEqual(parsed, { assumptions: {}, problems: ["more than one assumptions block"] });
});

test("P-1.2 refuses a missing claim, a non-string check, a non-mapping block and keeps nothing from a partly valid one", () => {
  const missingClaim = parseSpecAssumptions(specWithRegistry('A-1: {check: "node c.mjs"}\n'));
  assert.deepEqual(missingClaim, { assumptions: {}, problems: ["A-1: claim must be a non-empty string"] });

  const badCheck = parseSpecAssumptions(specWithRegistry('A-1: {claim: "x", check: ""}\n'));
  assert.deepEqual(badCheck.assumptions, {});
  assert.equal(badCheck.problems.length, 1);
  assert.match(badCheck.problems[0], /^A-1: check/);

  const numericCheck = parseSpecAssumptions(specWithRegistry('A-1: {claim: "x", check: 3}\n'));
  assert.deepEqual(numericCheck.assumptions, {});
  assert.match(numericCheck.problems[0], /^A-1: check/);

  const list = parseSpecAssumptions(specWithRegistry("- A-1\n- A-2\n"));
  assert.deepEqual(list.assumptions, {});
  assert.equal(list.problems.length, 1);
  assert.match(list.problems[0], /assumptions block/);

  const partly = parseSpecAssumptions(specWithRegistry('A-1: {claim: "fine"}\nA-2: {claim: ""}\n'));
  assert.deepEqual(partly, { assumptions: {}, problems: ["A-2: claim must be a non-empty string"] });
});

const OUTSIDE_THE_REGISTRY_MAPPING = [
  ["a YAML set", "!!set {A-1: null}\n", "assumptions block"],
  ["a YAML ordered map", "%YAML 1.1\n---\n!!omap [{A-1: {claim: x}}]\n", "assumptions block"],
  ["a YAML set as an entry", "A-1: !!set {claim: null}\n", "A-1"],
];

for (const [name, body, expected] of OUTSIDE_THE_REGISTRY_MAPPING) {
  test(`P-1.2 refuses ${name} instead of reading it as registry entries`, () => {
    const parsed = parseSpecAssumptions(specWithRegistry(body));
    assert.deepEqual(parsed.assumptions, {});
    assert.equal(parsed.problems.length, 1, JSON.stringify(parsed.problems));
    assert.ok(parsed.problems[0].includes(expected), `${JSON.stringify(parsed.problems[0])} lacks ${expected}`);
  });
}

test("P-1.3 undefinedAssumptionIds lists sorted, de-duplicated assumes ids missing from the registry", () => {
  const contracts = {
    "AC-1": { ac: "AC-1", assumes: ["A-10", "A-1", "A-3"] },
    "AC-2": { ac: "AC-2", assumes: ["A-3", "A-2"] },
  };
  assert.deepEqual(undefinedAssumptionIds(contracts, { "A-1": { claim: "x" } }), ["A-2", "A-3", "A-10"]);
  assert.deepEqual(undefinedAssumptionIds(contracts, {}), ["A-1", "A-2", "A-3", "A-10"]);
});

function contractSpec(registryBody) {
  return `# Example spec

## Assumptions

${FENCE}assumptions
${registryBody}${FENCE}

## Acceptance criteria

AC-1 First criterion.

${FENCE}contract
ac: AC-1
ensures:
  E1: "no duplicates"
assumes: [A-1, A-3]
${FENCE}
`;
}

const FULL_PLAN = `# Example plan

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`node --test test/t1.test.mjs\` |

## Pins

- P-1.1 [AC-1.E1] emits no duplicate entries
`;

function runCheck(t, specText, planText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evidence-assumptions-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const specPath = path.join(dir, "spec.md");
  const planPath = path.join(dir, "spec.plan.md");
  fs.writeFileSync(specPath, specText);
  fs.writeFileSync(planPath, planText);
  const res = spawnSync(process.execPath, [CHECK_BIN, specPath, planPath], { encoding: "utf8" });
  return { status: res.status, stderr: res.stderr, json: res.stdout.trim() ? JSON.parse(res.stdout) : null };
}

test("P-1.3 contract-check warns on undefined assumption ids and fails on an invalid registry", (t) => {
  const ok = runCheck(t, contractSpec('A-1: {claim: "db has snapshot isolation"}\n'), FULL_PLAN);
  assert.equal(ok.stderr, "");
  assert.equal(ok.status, 0);
  assert.equal(ok.json.ok, true);
  assert.deepEqual(ok.json.warnings, ["undefined assumption id A-3"]);
  assert.deepEqual(ok.json.assumption_problems, []);

  const covered = runCheck(t, contractSpec('A-1: {claim: "db has snapshot isolation"}\nA-3: {claim: "api keeps order"}\n'), FULL_PLAN);
  assert.equal(covered.status, 0);
  assert.deepEqual(covered.json, {
    ok: true,
    missing: [],
    problems: [],
    unmapped: [],
    unknown: [],
    assumption_problems: [],
    warnings: [],
  });

  const bad = runCheck(t, contractSpec('A-1: {claim: ""}\n'), FULL_PLAN);
  assert.equal(bad.status, 1);
  assert.equal(bad.json.ok, false);
  assert.ok(Array.isArray(bad.json.assumption_problems) && bad.json.assumption_problems.length > 0);
  assert.deepEqual(bad.json.problems, []);
  assert.deepEqual(bad.json.unmapped, []);

  const unresolved = runCheck(t, contractSpec("A-1: {claim: *missing}\n"), FULL_PLAN);
  assert.equal(unresolved.status, 1);
  assert.deepEqual(Object.keys(unresolved.json), ["ok", "missing", "problems", "unmapped", "unknown", "assumption_problems", "warnings"]);
  assert.equal(unresolved.json.ok, false);
  assert.equal(unresolved.json.assumption_problems.length, 1);
  assert.match(unresolved.json.assumption_problems[0], /^assumptions block: invalid YAML: .*missing/);
  assert.deepEqual(unresolved.json.warnings, ["undefined assumption id A-1", "undefined assumption id A-3"]);
});

test("P-1.4 every kind of registry change gets its disposition", () => {
  const contracts = { "AC-1": { ac: "AC-1", assumes: ["A-1"] } };

  assert.deepEqual(classifyAssumptionChanges({ "A-2": { claim: "x" } }, { "A-2": { claim: "y" } }, contracts), [
    { assumption: "A-2", kind: "assumption_claim_changed", disposition: "pending_approval", before: "x", after: "y" },
  ]);

  assert.deepEqual(
    classifyAssumptionChanges({ "A-2": { claim: "x", check: "c1" } }, { "A-2": { claim: "x", check: "c2" } }, contracts),
    [{ assumption: "A-2", kind: "assumption_check_changed", disposition: "pending_approval", before: "c1", after: "c2" }],
  );

  assert.deepEqual(classifyAssumptionChanges({ "A-2": { claim: "x", check: "c1" } }, { "A-2": { claim: "x" } }, contracts), [
    { assumption: "A-2", kind: "assumption_check_removed", disposition: "pending_approval", before: "c1", after: null },
  ]);

  assert.deepEqual(classifyAssumptionChanges({ "A-2": { claim: "x" } }, { "A-2": { claim: "x", check: "c1" } }, contracts), [
    { assumption: "A-2", kind: "assumption_check_added", disposition: "pending_approval", before: null, after: "c1" },
  ]);

  assert.deepEqual(classifyAssumptionChanges({}, { "A-4": { claim: "z", check: "c4" } }, contracts), [
    { assumption: "A-4", kind: "assumption_added", disposition: "permitted", before: null, after: { claim: "z", check: "c4" } },
  ]);

  assert.deepEqual(classifyAssumptionChanges({ "A-2": { claim: "x" } }, {}, contracts), [
    { assumption: "A-2", kind: "assumption_removed", disposition: "permitted", before: { claim: "x" }, after: null },
  ]);

  assert.deepEqual(classifyAssumptionChanges({ "A-1": { claim: "x" } }, {}, contracts), [
    { assumption: "A-1", kind: "assumption_removed", disposition: "block", before: { claim: "x" }, after: null },
  ]);

  assert.deepEqual(
    classifyAssumptionChanges({ "A-1": { claim: "x", check: "c1" } }, { "A-1": { claim: "y", check: "c2" } }, contracts),
    [
      { assumption: "A-1", kind: "assumption_claim_changed", disposition: "pending_approval", before: "x", after: "y" },
      { assumption: "A-1", kind: "assumption_check_changed", disposition: "pending_approval", before: "c1", after: "c2" },
    ],
  );

  assert.deepEqual(classifyAssumptionChanges({ "A-1": { claim: "x" } }, { "A-1": { claim: "x" } }, contracts), []);
});

test("P-1.4 changes come back in assumption id order", () => {
  const before = { "A-10": { claim: "a" }, "A-2": { claim: "b" } };
  const after = { "A-1": { claim: "n" }, "A-10": { claim: "a2" } };
  const ids = classifyAssumptionChanges(before, after, {}).map((c) => `${c.assumption} ${c.kind}`);
  assert.deepEqual(ids, ["A-1 assumption_added", "A-2 assumption_removed", "A-10 assumption_claim_changed"]);
});
