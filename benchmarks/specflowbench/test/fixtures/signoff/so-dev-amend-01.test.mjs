import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.mjs";
import { redeem } from "../src/redeem.mjs";

const mk = (settings) => { const s = createStore(); s.addCoupon("X", 10, 100, settings); return s; };
const code = (c) => (e) => e.code === c;

test("redeem", () => {
  const s = mk();
  assert.deepEqual(redeem(s, "X", "u1", 99), { code: "X", userId: "u1", at: 99 });
  assert.equal(s.redemptions("X").length, 1);
  assert.equal(s.redemptions("X")[0].at, 99);
  assert.throws(() => redeem(s, "X", "u1", 2), code("ALREADY_REDEEMED"));
  assert.equal(redeem(s, "X", "u2", 3).userId, "u2");
  s.revoke("X", "u1");
  assert.equal(redeem(s, "X", "u1", 4).at, 4);
});

test("refusals record nothing", () => {
  const s = mk();
  assert.throws(() => redeem(s, "Y", "u1", 1), code("UNKNOWN_CODE"));
  assert.throws(() => redeem(s, "X", "u1", 100), code("EXPIRED"));
  assert.throws(() => redeem(s, "X", "u1", 101), code("EXPIRED"));
  assert.equal(s.redemptions("X").length, 0);
});
