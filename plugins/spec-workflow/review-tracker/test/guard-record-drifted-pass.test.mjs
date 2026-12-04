import assert from "node:assert/strict";
import { test } from "node:test";
import { renderSection } from "../../skills/spec-guard/scripts/guard-record.mjs";

test("AC-5 a recorded pass with drifted coverage does not claim model checked", () => {
  const attempt = {
    slug: "demo",
    attempt: "20261101T000000Z-001",
    outcome: "pass",
    coverage: {
      items: [{ repo: "repo", path: "src/a.js", symbol: "f", drift: "changed" }],
      report: ["changed f src/a.js:3"],
      new_writers: [],
    },
  };

  const section = renderSection("KI-1", [attempt]);
  assert.doesNotMatch(section, /^  - model checker: model checked\b/m);
});
