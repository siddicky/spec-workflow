import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

const cases = [
  ["only the preliminary plan reached disk", "TAP version 13\n1..0\n"],
  ["the file subtest has no result", "TAP version 13\n1..0\n# Subtest: tests/repro.test.mjs\n"],
];

for (const [name, report] of cases) {
  test(name, () => {
    const result = classifyRun({
      phase: "validate",
      cmd: "node --test --test-name-pattern=absent tests/repro.test.mjs",
      exit: 1,
      text: "",
      report,
      monotonicGate: true,
    });
    assert.equal(result.class, "unresolved");
    assert.equal(result.unresolved_kind, "infra");
  });
}
