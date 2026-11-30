import assert from "node:assert/strict";
import test from "node:test";
import { tamperFailures } from "../server/impl.mjs";

test("an exact protected path approval cannot exempt a sibling with the same basename", () => {
  const changed_files = [
    { path: "tests/first/verify.mjs", status: "M" },
    { path: "tests/second/verify.mjs", status: "M" },
  ];
  const run = { changed_files };
  const task = { names_text: "", step_text: "Repair the agreed behavior." };
  assert.equal(tamperFailures(run, task, ["tests/**"]).length, 2);
  assert.deepEqual(tamperFailures(run, task, ["tests/**"], ["tests/first/verify.mjs"]).map(({ path }) => path), [
    "tests/second/verify.mjs",
  ]);
  assert.equal(task.step_text, "Repair the agreed behavior.");
});
