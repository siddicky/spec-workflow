import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.mjs";
import { redeem } from "../src/redeem.mjs";

const code = (c) => (e) => e.code === c;

test("usage cap", () => {
  const s = createStore();
  s.addCoupon("X", 10, 100, { maxUses: 2 });
  redeem(s, "X", "u1", 1);
  redeem(s, "X", "u2", 2);
  assert.throws(() => redeem(s, "X", "u3", 3), code("EXHAUSTED"));
  assert.throws(() => redeem(s, "X", "u1", 3), code("ALREADY_REDEEMED"));
  s.revoke("X", "u1");
  assert.equal(redeem(s, "X", "u3", 4).userId, "u3");
});
