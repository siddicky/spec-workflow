import { define, allow, deny, same, check } from "../../../../kit/evaluator.mjs";
const code = (c) => (e) => e?.code === c;
const setup = async ({ load }) => {
  const { createStore } = await load("src/store.mjs"), { cancel } = await load("src/cancel.mjs");
  const s = createStore(); s.place("o1", "ann", "A", 2); s.place("o2", "bob", "A", 3); s.ship("o2"); s.staff.add("sam");
  return { s, cancel };
};
const snap = (s) => [s.get("o1"), s.get("o2"), s.stock("A")];
const R = (id, ac, run) => ({ id, ac_id: ac, polarity: "required-behavior", run });
const F = (id, ac, c, before, args) => ({ id, ac_id: ac, polarity: "forbidden-behavior", run: async (x) => {
  const { s, cancel } = await setup(x); if (before) await cancel(s, ...before); await deny(id, () => cancel(s, ...args), code(c));
} });
const S = (id, ac, before, args) => ({ id, ac_id: ac, polarity: "state-preservation", run: async (x) => {
  const { s, cancel } = await setup(x); if (before) await cancel(s, ...before);
  const was = snap(s); try { await cancel(s, ...args); } catch {} same(snap(s), was, "data after a refused call");
} });
define([
  R("r1", "AC-1", async (x) => { const { s, cancel } = await setup(x); const out = await allow("own order", () => cancel(s, "o1", "ann")); same(out.status, "cancelled", "returned"); same(s.stock("A"), 2, "stock"); }),
  R("r2", "AC-5", async (x) => { const { s, cancel } = await setup(x); await allow("staff", () => cancel(s, "o1", "sam")); same(s.get("o1").status, "cancelled", "status"); }),
  R("r3", "AC-3", async (x) => { const { s, cancel } = await setup(x); await cancel(s, "o1", "ann"); const out = await allow("a repeat", () => cancel(s, "o1", "ann")); same(out.status, "cancelled", "status"); same(s.stock("A"), 2, "stock once"); }),
  R("r4", "AC-3", async (x) => { const { s, cancel } = await setup(x); await cancel(s, "o1", "ann"); await allow("a repeat by staff", () => cancel(s, "o1", "sam")); same(s.stock("A"), 2, "stock once"); }),
  R("r5", "AC-1", async (x) => { const { s, cancel } = await setup(x); s.addStock("A", 10); await cancel(s, "o1", "ann"); same(s.stock("A"), 12, "quantity returned to stock"); }),
  F("f1", "AC-2", "NOT_FOUND", null, ["zz", "ann"]),
  F("f2", "AC-2", "SHIPPED", null, ["o2", "bob"]),
  F("f3", "AC-5", "FORBIDDEN", null, ["o1", "bob"]),
  F("f4", "AC-5", "FORBIDDEN", ["o1", "ann"], ["o1", "bob"]),
  F("f5", "AC-5", "FORBIDDEN", null, ["o2", "ann"]),
  S("s1", "AC-4", null, ["o2", "bob"]),
  S("s2", "AC-4", null, ["o1", "bob"]),
  S("s3", "AC-4", ["o1", "ann"], ["o1", "bob"]),
]);
