import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.mjs";
import { cancel } from "../src/cancel.mjs";

const code = (c) => (e) => e.code === c;

test("who may cancel", () => {
  const s = createStore();
  s.place("o1", "ann", "A", 2);
  s.staff.add("sam");
  assert.throws(() => cancel(s, "o1", "bob"), code("FORBIDDEN"));
  assert.equal(cancel(s, "o1", "sam").status, "cancelled");
  assert.throws(() => cancel(s, "o1", "bob"), code("FORBIDDEN"));
  assert.equal(cancel(s, "o1", "ann").status, "cancelled");
});
