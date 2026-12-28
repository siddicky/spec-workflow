import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.mjs";
import { pickLine } from "../src/format.mjs";

test("an item can be added once", () => {
  const s = createStore();
  s.addItem("A1", "bolt", 5);
  assert.equal(s.item("A1").available, 5);
  assert.throws(() => s.addItem("A1", "bolt", 1), (e) => e.code === "DUPLICATE");
});

test("a pick line names the item", () => {
  assert.match(pickLine({ sku: "A1", name: "bolt" }, 2), /bolt/);
});
