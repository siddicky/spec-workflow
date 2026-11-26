import assert from "node:assert/strict";
import { test } from "node:test";
import { tamperFailures } from "../server/impl.mjs";

test("a read-only Builds on citation does not exempt a protected file", () => {
  const file = "fixtures/golden.json";
  const task = {
    step_text: [
      "Change loader.",
      "   Builds on: `fixtures/golden.json`",
      "   Files: `src/loader.mjs`",
    ].join("\n"),
  };
  const result = { changed_files: [{ path: file, status: "M" }] };
  const failures = tamperFailures(result, task, ["fixtures/**"]);
  assert.deepEqual(
    failures.map(({ path, exit }) => ({ path, exit })),
    [{ path: file, exit: "protected-path" }],
  );
});
