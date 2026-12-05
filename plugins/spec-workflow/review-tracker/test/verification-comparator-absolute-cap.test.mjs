import assert from "node:assert/strict";
import { test } from "node:test";
import { gateVerdict, observationOf } from "../bin/check-delta.mjs";

test("an absolute failure names the signature cap", () => {
  const output = Array.from({ length: 200 }, (_, index) =>
    `src/f${index}.ts(1,1): error TS2322: incompatible type`
  ).join("\n");
  const candidate = observationOf({ exit: 2, output });

  const result = gateVerdict("absolute", null, candidate);
  assert.equal(result.verdict, "failed");
  assert.match(result.reason, /signature list capped/);
});
