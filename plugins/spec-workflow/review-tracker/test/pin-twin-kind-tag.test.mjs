import assert from "node:assert/strict";
import { test } from "node:test";
import { planTwinProblems } from "../server/impl.mjs";

function diagnostics(check, ...pins) {
  return planTwinProblems([
    "## Steps", "", "1. **Check the answer.** Files: `a.test.mjs`.", "   Depends on: none",
    "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
    `| AC-1 | 1 | ${check} |`, "", "## Pins", "", ...pins,
  ].join("\n"));
}

test("P-1.2 a literal kind in a test selector cannot replace the declared static kind", () => {
  const found = diagnostics(
    "[static_assertion] `pytest 'test_trace.py::test_checks_kind[behavioral_test]'`",
    "- P-1.1 pins a static invariant", "  Wrong answer: the invariant is missing",
  );
  assert.equal(found.length, 1);
  assert.match(found[0], /^P-1\.1:/);
});
