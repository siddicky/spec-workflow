import assert from "node:assert/strict";
import test from "node:test";
import { canonicalJson } from "../bin/study-canonical.mjs";

test("canonical JSON preserves sparse array positions as null", () => {
  assert.equal(canonicalJson(Array(2)), "[null,null]");
});
