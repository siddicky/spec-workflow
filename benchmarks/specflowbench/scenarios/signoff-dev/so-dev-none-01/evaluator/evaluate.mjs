import { define, allow, deny, same, check } from "../../../../kit/evaluator.mjs";
const code = (c) => (e) => e?.code === c;
const setup = async ({ load }, stock = 5) => {
  const { createStore } = await load("src/store.mjs"), { reserve } = await load("src/reserve.mjs");
  const s = createStore(); s.addItem("A", "bolt", stock); s.addItem("B", "nut", 9);
  return { s, reserve };
};
const snap = (s) => ({ a: s.item("A"), b: s.item("B"), r: s.reservations() });
const refusedCase = (id, ac, c, args) => ({ id, ac_id: ac, polarity: "forbidden-behavior", run: async (x) => {
  const { s, reserve } = await setup(x); await deny(id, () => reserve(s, ...args), code(c));
} });
const unchanged = (id, ac, args, first) => ({ id, ac_id: ac, polarity: "state-preservation", run: async (x) => {
  const { s, reserve } = await setup(x); if (first) await reserve(s, ...first);
  const before = snap(s); try { await reserve(s, ...args); } catch {} same(snap(s), before, "store after a refused call");
} });
define([
  { id: "r1", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const { s, reserve } = await setup(x);
    const out = await allow("a reservation", () => reserve(s, "A", 2, "o1")); same(out, { orderId: "o1", sku: "A", qty: 2 }, "returned"); same(s.item("A").available, 3, "stock"); same(s.reservations().length, 1, "kept");
  } },
  { id: "r2", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const { s, reserve } = await setup(x); await allow("reserving all that is left", () => reserve(s, "A", 5, "o1")); same(s.item("A").available, 0, "stock");
  } },
  { id: "r3", ac_id: "AC-3", polarity: "required-behavior", run: async (x) => {
    const { s, reserve } = await setup(x); await reserve(s, "A", 2, "o1");
    const out = await allow("a repeat", () => reserve(s, "A", 2, "o1")); same(out.qty, 2, "kept qty"); same(s.item("A").available, 3, "stock after a repeat");
  } },
  { id: "r4", ac_id: "AC-3", polarity: "required-behavior", run: async (x) => {
    const { s, reserve } = await setup(x); await reserve(s, "A", 5, "o1");
    await allow("a repeat with nothing left", () => reserve(s, "A", 5, "o1")); same(s.item("A").available, 0, "stock");
  } },
  { id: "r5", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const { s, reserve } = await setup(x); await reserve(s, "A", 1, "o1");
    await allow("a second order", () => reserve(s, "A", 4, "o2")); same(s.item("A").available, 0, "stock"); same(s.reservations().length, 2, "kept");
  } },
  refusedCase("f1", "AC-2", "BAD_QUANTITY", ["A", 0, "o1"]),
  refusedCase("f2", "AC-2", "BAD_QUANTITY", ["A", 1.5, "o1"]),
  refusedCase("f3", "AC-2", "UNKNOWN_SKU", ["Z", 1, "o1"]),
  refusedCase("f4", "AC-2", "OUT_OF_STOCK", ["A", 6, "o1"]),
  { id: "f5", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const { s, reserve } = await setup(x); await reserve(s, "A", 2, "o1"); await deny("same order, other quantity", () => reserve(s, "A", 3, "o1"), code("ORDER_CONFLICT"));
  } },
  { id: "f6", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const { s, reserve } = await setup(x); await reserve(s, "A", 2, "o1"); await deny("same order, other item", () => reserve(s, "B", 2, "o1"), code("ORDER_CONFLICT"));
  } },
  unchanged("s1", "AC-4", ["A", 6, "o1"]),
  unchanged("s2", "AC-4", ["B", 2, "o1"], ["A", 2, "o1"]),
  unchanged("s3", "AC-4", ["A", -1, "o1"]),
]);
