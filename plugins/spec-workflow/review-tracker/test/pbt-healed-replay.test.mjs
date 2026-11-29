import assert from "node:assert/strict";
import { test } from "node:test";
import { checkWith, fc } from "./helpers/pbt.mjs";

test("a saved-path replay with shrinking disabled evaluates only the saved case", () => {
  const arb = fc.constant(1);
  const options = { seed: 42, numRuns: 5 };
  const original = checkWith({}, "replay", arb, () => false, options);
  assert.equal(original.failed, true);

  let calls = 0;
  const replay = checkWith(
    { seed: options.seed, path: original.path, noShrink: true },
    "replay",
    arb,
    () => {
      calls++;
      return true;
    },
    options,
  );
  assert.equal(replay.failed, false);
  assert.equal(calls, 1);
});
