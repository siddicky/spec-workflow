import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Counterexample review describes the accepted row format", () => {
  const method = readFileSync(
    new URL("../../skills/spec-guard/property-checks.md", import.meta.url),
    "utf8",
  );
  const review = method.split(/^## Counterexample review\s*$/m)[1].split(/^## /m)[0];
  assert.doesNotMatch(
    review,
    /a row has exactly five cells/i,
    "The recorder accepts surplus pipe-delimited text as part of the Note",
  );
});
