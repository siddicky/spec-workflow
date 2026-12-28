import { define, allow, deny, same, check } from "../../../../kit/evaluator.mjs";
const code = (c) => (e) => e?.code === c;
const setup = async ({ load }, settings = {}) => {
  const { createStore } = await load("src/store.mjs"), { redeem } = await load("src/redeem.mjs");
  const s = createStore(); s.addCoupon("X", 10, 100, settings);
  return { s, redeem };
};
const rows = (s) => s.redemptions("X");
const R = (id, ac, run) => ({ id, ac_id: ac, polarity: "required-behavior", run });
const F = (id, ac, c, settings, before, args) => ({ id, ac_id: ac, polarity: "forbidden-behavior", run: async (x) => {
  const { s, redeem } = await setup(x, settings); for (const u of before) await redeem(s, "X", u, 1); await deny(id, () => redeem(s, ...args), code(c));
} });
const S = (id, ac, settings, before, args) => ({ id, ac_id: ac, polarity: "state-preservation", run: async (x) => {
  const { s, redeem } = await setup(x, settings); for (const u of before) await redeem(s, "X", u, 1);
  const was = rows(s); try { await redeem(s, ...args); } catch {} same(rows(s), was, "redemptions after a refused call");
} });
define([
  R("r1", "AC-1", async (x) => { const { s, redeem } = await setup(x); const out = await allow("a redemption", () => redeem(s, "X", "u1", 5)); same(out, { code: "X", userId: "u1", at: 5 }, "returned"); same(rows(s).length, 1, "recorded"); }),
  R("r2", "AC-2", async (x) => { const { s, redeem } = await setup(x); await allow("the moment before expiry", () => redeem(s, "X", "u1", 99)); }),
  R("r3", "AC-3", async (x) => { const { s, redeem } = await setup(x); await redeem(s, "X", "u1", 1); s.revoke("X", "u1"); await allow("again after revoking", () => redeem(s, "X", "u1", 2)); }),
  R("r4", "AC-5", async (x) => { const { s, redeem } = await setup(x, { maxUses: 2 }); await redeem(s, "X", "u1", 1); await allow("the last use", () => redeem(s, "X", "u2", 2)); }),
  R("r5", "AC-5", async (x) => { const { s, redeem } = await setup(x, { maxUses: 1 }); await redeem(s, "X", "u1", 1); s.revoke("X", "u1"); await allow("a freed use", () => redeem(s, "X", "u2", 2)); }),
  F("f1", "AC-2", "UNKNOWN_CODE", {}, [], ["Y", "u1", 1]),
  F("f2", "AC-2", "EXPIRED", {}, [], ["X", "u1", 100]),
  F("f3", "AC-3", "ALREADY_REDEEMED", {}, ["u1"], ["X", "u1", 2]),
  F("f4", "AC-5", "EXHAUSTED", { maxUses: 1 }, ["u1"], ["X", "u2", 2]),
  F("f5", "AC-5", "ALREADY_REDEEMED", { maxUses: 1 }, ["u1"], ["X", "u1", 2]),
  F("f6", "AC-5", "EXPIRED", { maxUses: 1 }, ["u1"], ["X", "u2", 200]),
  S("s1", "AC-4", {}, [], ["X", "u1", 100]),
  S("s2", "AC-4", {}, ["u1"], ["X", "u1", 2]),
  S("s3", "AC-4", { maxUses: 1 }, ["u1"], ["X", "u2", 2]),
]);
