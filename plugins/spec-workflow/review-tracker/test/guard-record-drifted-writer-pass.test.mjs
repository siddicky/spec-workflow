import assert from "node:assert/strict";
import { test } from "node:test";
import { renderSection } from "../../skills/spec-guard/scripts/guard-record.mjs";

test("AC-5 a recorded pass with a new writer does not claim model checked", () => {
  const attempt = {
    slug: "demo",
    attempt: "20261101T000000Z-001",
    outcome: "pass",
    coverage: {
      items: [{ repo: "repo", path: "src/a.js", symbol: "f", drift: null }],
      report: ["new writer src/b.js:7"],
      new_writers: [{ repo: "repo", path: "src/b.js", line: 7 }],
    },
  };

  const section = renderSection("KI-1", [attempt]);
  assert.doesNotMatch(section, /^  - model checker: model checked\b/m);
});
