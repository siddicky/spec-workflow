import assert from "node:assert/strict";
import test from "node:test";
import { classifyAssumptionChanges, parseSpecAssumptions } from "../server/contract.mjs";

const fields = { claim: "db has snapshot isolation", check: "node scripts/iso.mjs" };

for (const field of ["claim", "check"]) {
  const spec = (marker) => [
    "## Assumptions",
    "```assumptions",
    "A-1:",
    ...Object.entries(fields).flatMap(([name, value]) =>
      name === field ? [`  ${name}: ${marker}`, `    ${value}`] : [`  ${name}: ${value}`],
    ),
    "```",
    "",
  ].join("\n");

  const before = parseSpecAssumptions(spec("|-"));
  const after = parseSpecAssumptions(spec("|"));
  const editedValue = `${fields[field]}\n`;

  test(`${field} preserves its YAML value`, () => {
    assert.deepEqual(before, { assumptions: { "A-1": fields }, problems: [] });
    assert.deepEqual(after, {
      assumptions: { "A-1": { ...fields, [field]: editedValue } },
      problems: [],
    });
  });

  test(`${field} edit is pending approval`, () => {
    assert.deepEqual(classifyAssumptionChanges(before.assumptions, after.assumptions, {}), [
      {
        assumption: "A-1",
        kind: `assumption_${field}_changed`,
        disposition: "pending_approval",
        before: fields[field],
        after: editedValue,
      },
    ]);
  });
}
