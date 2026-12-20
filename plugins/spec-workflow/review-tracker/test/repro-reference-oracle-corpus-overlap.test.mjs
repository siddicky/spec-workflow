import { test } from "node:test";
import assert from "node:assert/strict";
import { validateReferenceOracles } from "../server/reference-oracle.mjs";

const ref = "src/ref/price.mjs";
const harness = "test/price.oracle.mjs";
const files = [ref, harness];
const steps = [
  { n: 2, files, depends: [] },
  { n: 3, files: ["src/price.mjs"], depends: [2] },
];
const cmd = `node ${harness}`;
const acRows = [{ ac: "AC-4", steps: [3], cmd, spans: [cmd] }];

for (const corpus of ["./src/ref/", "src/./ref/", "src//ref/"]) {
  test(`detects reference file under ${corpus}`, () => {
    const entry = { ac: "AC-4", step: 2, files, corpus, min_cases: 100, interface: "price(order)" };
    assert.deepEqual(validateReferenceOracles([entry], { steps, acRows }), [
      `reference oracle AC-4: corpus ${corpus} overlaps reference file ${ref}`,
    ]);
  });
}
