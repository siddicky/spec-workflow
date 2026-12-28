import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.mjs";
import { reserve } from "../src/reserve.mjs";

const mk = () => { const s = createStore(); s.addItem("A", "bolt", 5); s.addItem("B", "nut", 9); return s; };
const code = (c) => (e) => e.code === c;

test("reserve", () => {
  const s = mk();
  assert.deepEqual(reserve(s, "A", 2, "o1"), { orderId: "o1", sku: "A", qty: 2 });
  assert.equal(s.item("A").available, 3);
  assert.deepEqual(reserve(s, "A", 2, "o1"), { orderId: "o1", sku: "A", qty: 2 });
  assert.equal(s.item("A").available, 3);
  assert.throws(() => reserve(s, "A", 3, "o1"), code("ORDER_CONFLICT"));
  assert.throws(() => reserve(s, "B", 2, "o1"), code("ORDER_CONFLICT"));
  assert.equal(reserve(s, "A", 3, "o2").qty, 3);
  assert.equal(s.item("A").available, 0);
  assert.equal(reserve(s, "B", 1, "o3").qty, 1);
});

test("refusals change nothing", () => {
  const s = mk();
  for (const q of [0, -1, 1.5, "2"]) assert.throws(() => reserve(s, "A", q, "o1"), code("BAD_QUANTITY"));
  assert.throws(() => reserve(s, "Z", 1, "o1"), code("UNKNOWN_SKU"));
  assert.throws(() => reserve(s, "A", 6, "o1"), code("OUT_OF_STOCK"));
  assert.equal(s.item("A").available, 5);
  assert.equal(s.reservations().length, 0);
});
