import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("Coverage instructions distinguish an invalid writer exclusion from drift", () => {
  const method = readFileSync(
    new URL("../../skills/spec-guard/property-checks.md", import.meta.url),
    "utf8",
  );
  const coverage = method.split(/^## Coverage\.json\s*$/m)[1]
    ?.split(/^## /m)[0] ?? "";
  const rule = coverage.split("\n").find((line) => line.startsWith("- `writers`"));

  assert.ok(rule, "The coverage section explains writer exclusions");
  assert.doesNotMatch(
    rule,
    /regular file at HEAD[^.]*\b(?:is|becomes) stale\b/i,
    "A missing exclusion file is a coverage validation error that blocks recording",
  );
});
