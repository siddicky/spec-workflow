import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("AC-7 maintain does not direct operators to exclude every new writer", () => {
  const skill = readFileSync(
    new URL("../../skills/spec-guard/SKILL.md", import.meta.url),
    "utf8",
  );
  const maintain = skill.split("\n").find((line) => line.startsWith("- **Maintain**"));
  assert.ok(maintain, "the skill documents maintain mode");
  assert.doesNotMatch(
    maintain,
    /a new writer is listed in `excluded_writers` with a reason/,
    "a writer of the guarded state must be covered; exclusions are for irrelevant matches",
  );
});
