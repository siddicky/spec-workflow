import assert from "node:assert/strict";
import { test } from "node:test";
import { mutationsOf } from "../server/mutation-rules.mjs";

const header = [
  "---- MODULE M ----",
  "EXTENDS Naturals",
  "VARIABLES a, b",
  "vars == <<a, b>>",
];

const cases = [
  ["stutter gated by enabledness", ["Step == a' = a + 1 /\\ UNCHANGED b"],
    "Done == ~ENABLED Step /\\ UNCHANGED vars", null],
  ["stutter through an alias", ["Stutter == UNCHANGED vars"],
    "Done == a = 1 /\\ Stutter", null],
  ["negated stutter", [],
    "Step == a = 1 /\\ ~UNCHANGED vars", "Step == a # 1 /\\ ~UNCHANGED vars"],
  ["unchanged sum permits both variables to change", ["total == a + b"],
    "Step == a = 1 /\\ UNCHANGED total", "Step == a # 1 /\\ UNCHANGED total"],
];

for (const [name, helpers, definition, expected] of cases) {
  test(name, () => {
    const source = [...header, ...helpers, definition, "===="].join("\n");
    const lines = new Set([header.length + helpers.length + 1]);
    const changes = mutationsOf(source, "tla", { lines });
    if (expected === null) {
      assert.deepEqual(changes, []);
    } else {
      assert.ok(changes.some(({ after }) => after === expected));
    }
  });
}
