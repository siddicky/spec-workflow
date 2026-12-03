import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { assignStudyV2 } from "../bin/study-roster.mjs";

test("assignment reports an existing target when a regular-file path ends in a slash", () => {
  const existingFile = fileURLToPath(import.meta.url);
  assert.throws(
    () => assignStudyV2({}, [], `${existingFile}/`),
    /study directory already exists/,
  );
});
