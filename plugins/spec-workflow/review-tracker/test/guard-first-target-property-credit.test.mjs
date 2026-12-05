import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the publication property requires a credited pass under the pinned checker", () => {
  const file = new URL(
    "../../../../.claude/specs/guard-integrity.guards/KI-69/Property.md",
    import.meta.url,
  );
  const property = readFileSync(file, "utf8").split(/\r?\n\r?\n/)[1];
  assert.match(property, /\bcredited pass\b[^.!?]*\bpinned checker\b/i);
});
