import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/accounts.mjs";
import { transfer } from "../src/transfer.mjs";

const mk = () => { const s = createStore(); s.open("a", 500, 100); s.open("b", 50, 100); return s; };
const code = (c) => (e) => e.code === c;

test("transfer", () => {
  const s = mk();
  assert.deepEqual(transfer(s, "a", "b", 40), { from: "a", to: "b", amount: 40 });
  assert.deepEqual([s.get("a").balance, s.get("b").balance, s.get("a").spentToday, s.get("b").spentToday], [460, 90, 40, 0]);
  assert.equal(transfer(s, "a", "b", 60).amount, 60);
  assert.equal(transfer(s, "b", "a", 1).amount, 1);
  const t = mk();
  assert.equal(transfer(t, "b", "a", 50).amount, 50);
  assert.equal(t.get("b").balance, 0);
});

test("refusals change nothing", () => {
  const s = mk();
  for (const q of [0, -5, 1.5]) assert.throws(() => transfer(s, "a", "b", q), code("BAD_AMOUNT"));
  assert.throws(() => transfer(s, "z", "b", 1), code("UNKNOWN_ACCOUNT"));
  assert.throws(() => transfer(s, "a", "z", 1), code("UNKNOWN_ACCOUNT"));
  assert.throws(() => transfer(s, "a", "a", 1), code("SAME_ACCOUNT"));
  assert.throws(() => transfer(s, "b", "a", 51), code("INSUFFICIENT_FUNDS"));
  assert.throws(() => transfer(s, "a", "b", 101), code("LIMIT_EXCEEDED"));
  assert.deepEqual([s.get("a").balance, s.get("b").balance, s.get("a").spentToday], [500, 50, 0]);
});
