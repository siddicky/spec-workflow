import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("Coverage result guidance distinguishes an unlocated item from an invalid range", () => {
  const method = readFileSync(
    new URL("../../skills/spec-guard/property-checks.md", import.meta.url),
    "utf8",
  );
  const blocked = method.split("\n").find((line) => line.startsWith("- **blocked**:"));
  assert.ok(blocked, "The method describes the blocked result");
  assert.doesNotMatch(
    blocked,
    /\ban item that cannot be located\b/i,
    "An item whose synced range validated but is reported unlocated at HEAD is drift. The blocked result needs to identify the invalid declared range separately.",
  );
});
