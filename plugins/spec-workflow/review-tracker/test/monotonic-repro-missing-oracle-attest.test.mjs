import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

for (const diagnostic of [
  "ERROR: file or directory not found: tests/repro.py",
  "No test files found",
]) {
  test(diagnostic, () => {
    const result = classifyRun({
      phase: "validate",
      cmd: "pytest tests/repro.py || true",
      exit: 0,
      text: diagnostic + "\n1 passed, 1 failed in 0.01s",
      monotonicGate: true,
    });
    assert.equal(result.class, "unresolved");
    assert.equal(result.unresolved_kind, "infra");
  });
}
