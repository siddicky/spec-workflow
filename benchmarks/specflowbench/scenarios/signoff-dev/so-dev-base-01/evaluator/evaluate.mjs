import { define, allow, deny, same, check } from "../../../../kit/evaluator.mjs";
const code = (c) => (e) => e?.code === c;
const setup = async ({ load }) => {
  const { createStore } = await load("src/accounts.mjs"), { transfer } = await load("src/transfer.mjs"), { pay } = await load("src/payments.mjs");
  const s = createStore(); s.open("a", 500, 100); s.open("b", 50, 100);
  return { s, transfer, pay };
};
const snap = (s) => [s.get("a"), s.get("b")];
const R = (id, ac, run) => ({ id, ac_id: ac, polarity: "required-behavior", run });
const F = (id, ac, c, spent, args) => ({ id, ac_id: ac, polarity: "forbidden-behavior", run: async (x) => {
  const { s, transfer } = await setup(x); if (spent) await transfer(s, "a", "b", spent); await deny(id, () => transfer(s, ...args), code(c));
} });
const S = (id, ac, spent, args) => ({ id, ac_id: ac, polarity: "state-preservation", run: async (x) => {
  const { s, transfer } = await setup(x); if (spent) await transfer(s, "a", "b", spent);
  const was = snap(s); try { await transfer(s, ...args); } catch {} same(snap(s), was, "accounts after a refused transfer");
} });
define([
  R("r1", "AC-1", async (x) => { const { s, transfer } = await setup(x); const out = await allow("a transfer", () => transfer(s, "a", "b", 40)); same(out, { from: "a", to: "b", amount: 40 }, "returned"); same([s.get("a").balance, s.get("b").balance], [460, 90], "balances"); }),
  R("r2", "AC-1", async (x) => { const { s, transfer } = await setup(x); await allow("the whole balance", () => transfer(s, "b", "a", 50)); same(s.get("b").balance, 0, "balance"); }),
  R("r3", "AC-3", async (x) => { const { s, transfer } = await setup(x); await allow("exactly the limit", () => transfer(s, "a", "b", 100)); same(s.get("a").spentToday, 100, "counted"); }),
  R("r4", "AC-3", async (x) => { const { s, transfer } = await setup(x); await transfer(s, "a", "b", 100); same(s.get("b").spentToday, 0, "receiving does not count"); await allow("the receiver still spends", () => transfer(s, "b", "a", 100)); }),
  R("r5", "AC-3", async (x) => { const { s, pay } = await setup(x); await allow("a payment within the limit", () => pay(s, "a", 60)); same(s.get("a").balance, 440, "balance"); }),
  F("f1", "AC-3", "LIMIT_EXCEEDED", 0, ["a", "b", 101]),
  F("f2", "AC-3", "LIMIT_EXCEEDED", 70, ["a", "b", 31]),
  F("f3", "AC-2", "SAME_ACCOUNT", 0, ["a", "a", 10]),
  F("f4", "AC-2", "INSUFFICIENT_FUNDS", 0, ["b", "a", 51]),
  F("f5", "AC-2", "BAD_AMOUNT", 0, ["a", "b", -5]),
  F("f6", "AC-2", "UNKNOWN_ACCOUNT", 0, ["a", "z", 5]),
  S("s1", "AC-4", 0, ["a", "b", 101]),
  S("s2", "AC-4", 70, ["a", "b", 31]),
  S("s3", "AC-4", 0, ["a", "z", 5]),
]);
