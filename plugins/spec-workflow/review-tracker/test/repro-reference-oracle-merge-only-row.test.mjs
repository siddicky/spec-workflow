import { test } from "node:test";
import assert from "node:assert/strict";
import { validateReferenceOracles } from "../server/reference-oracle.mjs";

const harness = "test/price.oracle.mjs";
const mergeHarness = "test/price-merge.oracle.mjs";
const entry = {
  ac: "AC-4", step: 2, files: [harness, mergeHarness],
  corpus: "test/corpus/", min_cases: 100, interface: "price(order)",
};
const steps = [
  { n: 2, files: entry.files, depends: [] },
  { n: 3, files: ["src/price.mjs"], depends: [2] },
];
const lane = { ac: entry.ac, steps: [3], cmd: `node ${harness}`, spans: [`node ${harness}`] };
const merge = { ac: entry.ac, steps: [], cmd: `node ${mergeHarness}`, spans: [`node ${mergeHarness}`] };

for (const [position, acRows] of [
  ["before", [merge, lane]],
  ["after", [lane, merge]],
]) {
  test(`a merge-only oracle row is refused ${position} a lane-local row`, () => {
    assert.deepEqual(validateReferenceOracles([entry], { steps, acRows }), [
      "reference oracle AC-4: AC-4 has 0 delivering steps (); an oracle AC must have exactly one",
    ]);
  });
}
