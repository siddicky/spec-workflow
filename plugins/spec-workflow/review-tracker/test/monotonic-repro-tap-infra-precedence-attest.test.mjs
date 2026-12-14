import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

const cases = [
  ["incomplete", "1..2\n"],
  ["cancelled", `not ok 2 - stopped
  ---
  type: 'test'
  failureType: 'testTimeoutFailure'
  ...
1..2
# cancelled 1
`],
  ["hook failure", `not ok 2 - hook
  ---
  type: 'test'
  failureType: 'hookFailed'
  ...
1..2
`],
];

for (const [name, tail] of cases) {
  test(name, () => {
    const report = "TAP version 13\nok 1 - first test passed\n" + tail;
    const result = classifyRun({
      phase: "validate",
      cmd: "node --test tests/repro.test.mjs",
      exit: 1,
      report,
      text: "# tests 0",
      monotonicGate: true,
    });
    assert.equal(result.class, "unresolved");
    assert.equal(result.unresolved_kind, "infra");
  });
}
