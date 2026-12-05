import assert from "node:assert/strict";
import { test } from "node:test";
import { gateVerdict, observationOf } from "../bin/check-delta.mjs";

test("a capped failure names the cap even without a baseline", () => {
  const output = Array.from({ length: 200 }, (_, i) =>
    `src/f${i}.ts(1,1): error TS2322: incompatible type`
  ).join("\n");
  const observation = observationOf({ exit: 2, output });

  const result = gateVerdict("baseline-delta", null, observation);
  assert.equal(result.verdict, "failed");
  assert.match(result.reason, /signature list capped/);
});
