import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Coverage range instructions distinguish pending items", () => {
  const method = readFileSync(
    new URL("../../skills/spec-guard/property-checks.md", import.meta.url),
    "utf8",
  );
  const coverage = method.split(/^## Coverage\.json\s*$/m)[1].split(/^## /m)[0];
  assert.match(
    coverage,
    /`pending`[^.\n]*`lines`[^.\n]*(?:at|against) (?:`?HEAD`?|the current commit)/i,
    "Pending ranges are read at HEAD",
  );
});
