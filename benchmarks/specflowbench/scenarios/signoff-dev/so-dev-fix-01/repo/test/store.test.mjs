import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.mjs";
import { receiptLine } from "../src/receipt.mjs";

test("a placed order can be shipped", () => {
  const s = createStore();
  s.place("o1", "ann", "A", 2);
  s.ship("o1");
  assert.match(receiptLine(s.get("o1")), /shipped/);
});
