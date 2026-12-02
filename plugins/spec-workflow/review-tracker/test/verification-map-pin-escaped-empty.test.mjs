import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeTap } from "./helpers/require-pins.mjs";

test("a TAP-escaped filename cannot count as a registered test", () => {
  const file = "/example/empty#x.test.mjs";
  const tap = [
    "TAP version 13",
    "ok 1 - /example/empty\\#x.test.mjs",
    "1..1",
    "# tests 1",
    "# pass 1",
    "# fail 0",
  ].join("\n");
  assert.equal(judgeTap(tap, [], 0, file).ok, false);
});
