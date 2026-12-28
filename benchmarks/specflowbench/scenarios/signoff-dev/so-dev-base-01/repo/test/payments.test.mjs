import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/accounts.mjs";
import { pay } from "../src/payments.mjs";

test("a payment past the daily limit is refused", () => {
  const s = createStore();
  s.open("a", 500, 100);
  pay(s, "a", 80);
  assert.throws(() => pay(s, "a", 30), (e) => e.code === "LIMIT_EXCEEDED");
  assert.equal(s.get("a").balance, 420);
});
