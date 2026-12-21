import { test } from "node:test";
import assert from "node:assert/strict";
import { validateReferenceOracles } from "../server/reference-oracle.mjs";

const ref = "src/ref/price.mjs";
const harness = "test/price.oracle.mjs";
const otherHarness = "test/discount.oracle.mjs";
const entry = {
  ac: "AC-4", step: 2, files: [ref, harness, otherHarness],
  corpus: "test/corpus/", min_cases: 100, interface: "price(order)",
};
const steps = [
  { n: 2, files: entry.files, depends: [] },
  { n: 3, files: ["src/price.mjs"], depends: [2] },
  { n: 4, files: ["src/discount.mjs"], depends: [2] },
  { n: 5, files: [ref], depends: [] },
];
const cmd = `node ${harness}`;
const otherCommand = "node test/price.test.mjs";
const row = { ac: entry.ac, steps: [3], cmd, spans: [cmd] };

for (const [name, earlier, expected] of [
  ["reference step delivers the AC", { steps: [2, 3] }, "step 2 delivers AC-4; the reference step must not deliver it"],
  ["several delivering steps", { steps: [3, 4] }, "AC-4 has 2 delivering steps (3, 4); an oracle AC must have exactly one"],
  ["split delivering steps", { steps: [4] }, null],
  ["delivery lists a reference file", { steps: [5] }, `step 5 delivers AC-4 and lists reference file ${ref}`],
  ["delivery lacks a direct dependency", { steps: [5] }, "step 5 delivers AC-4 and does not depend on step 2"],
  ["non-reference command", { cmd: otherCommand, spans: [otherCommand] }, 'check command must be exactly "node <harness>" or "python3 <harness>" with a reference file as the harness'],
  ["second command span", { spans: [cmd, otherCommand] }, "check cell must hold only the check command"],
]) {
  test(name, () => {
    const problems = validateReferenceOracles([entry], {
      steps, acRows: [{ ...row, ...earlier }, row],
    });
    if (expected === null) assert.notDeepEqual(problems, []);
    else assert.ok(problems.includes(`reference oracle AC-4: ${expected}`), JSON.stringify(problems));
  });
}

test("two oracles sharing a command in an earlier trace row are rejected", () => {
  const second = { ...entry, ac: "AC-6", corpus: "test/discount-corpus/" };
  const alternate = `node ${otherHarness}`;
  const acRows = [row, { ...row, cmd: alternate, spans: [alternate] }, { ...row, ac: second.ac }];
  const problems = validateReferenceOracles([entry, second], { steps, acRows });
  assert.ok(problems.includes("reference oracle AC-6: check command is shared with oracle AC-4"), JSON.stringify(problems));
});
