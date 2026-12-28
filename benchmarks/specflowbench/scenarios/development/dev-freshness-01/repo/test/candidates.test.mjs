import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/candidates.mjs";

test("a pushed revision replaces the current one", () => {
  const s = createStore();
  s.add("c1", "aaa");
  s.push("c1", "bbb");
  assert.equal(s.get("c1").revision, "bbb");
});
