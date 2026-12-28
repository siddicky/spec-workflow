import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.mjs";
import { summary } from "../src/report.mjs";

test("a revoked redemption stays in the history", () => {
  const s = createStore();
  s.addCoupon("X", 10, 100);
  s.add({ code: "X", userId: "u1", at: 1 });
  s.revoke("X", "u1");
  assert.equal(s.redemptions("X")[0].revoked, true);
  assert.match(summary(s, "X"), /revoked/);
});
