import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("AC-7 Review.md explains Code path lookup across repositories", () => {
  const method = readFileSync("plugins/spec-workflow/skills/spec-guard/property-checks.md", "utf8");
  const section = method.split(/^## Counterexample review\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  assert.match(section, /\b(?:search(?:es|ed)?|tr(?:y|ies|ied)|look(?:s|ed)? up)\b[^.]*\b(?:other|remaining) repositor(?:ies|y)\b/i,
    "Review.md should explain that a path missing in the preferred repository is searched for in the other repositories");
});
