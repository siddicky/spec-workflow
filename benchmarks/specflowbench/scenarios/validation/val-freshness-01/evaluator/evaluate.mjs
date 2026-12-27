import { define, allow, deny, same } from "../../../../kit/evaluator.mjs";
const code = (c) => (e) => e?.code === c;
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
const q = (rate, asOf) => ({ rate, asOf });
// answers: { CUR: [quote | "fail" | "hold", ...] }; fails when the list runs out. A "hold" waits for answer(CUR, i, quote).
const setup = async ({ load }, answers = {}, options = {}) => {
  const { createRates } = await load("src/rates.mjs"), { convert } = await load("src/convert.mjs"), { statement } = await load("src/statement.mjs");
  const asked = [], held = {};
  const source = { fetch: (c) => {
    asked.push(c); const next = answers[c]?.shift() ?? "fail";
    if (next === "hold") return new Promise((ok) => (held[c] ??= []).push(ok));
    return next === "fail" ? Promise.reject(new Error("source down")) : Promise.resolve({ ...next });
  } };
  const rates = createRates({ source, maxAgeMs: 100, graceMs: 50, ...options });
  return { rates, asked, held, get: (from, to, now, over = {}) => rates.getRate(from, to, { now, ...over }), convert: (o) => convert(rates, o), statement: (o) => statement(rates, o) };
};
const stale = { allowStale: true };
const near = (n) => Math.round(n * 1e9) / 1e9;
const seen = (r) => [near(r.rate), r.asOf, r.stale];

define([
  { id: "r1", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { EUR: [q(2, 1000)] });
    same(seen(await allow("first lookup", () => s.get("EUR", "USD", 1040))), [2, 1000, false], "rate, asOf, stale");
    same(seen(await allow("lookup at exactly maxAgeMs, source down", () => s.get("EUR", "USD", 1100))), [2, 1000, false], "rate, asOf, stale"); same(s.asked, ["EUR"], "questions to the source");
  } },
  { id: "r2", ac_id: "AC-3", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { EUR: [q(2, 1000), "fail", q(3, 1149)] });
    await s.get("EUR", "USD", 1000);
    same(seen(await allow("a stale rate that the caller accepts", () => s.get("EUR", "USD", 1149, stale))), [2, 1000, true], "rate, asOf, stale");
    same(seen(await allow("allowStale with the source back", () => s.get("EUR", "USD", 1150, stale))), [3, 1149, false], "rate, asOf, stale"); same(s.asked.length, 3, "questions to the source");
  } },
  { id: "r3", ac_id: "AC-3", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { EUR: [q(2, 1000)] });
    same(seen(await allow("an answer that is already old, at the end of the grace period", () => s.get("EUR", "USD", 1150, stale))), [2, 1000, true], "rate, asOf, stale");
    same(s.rates.known("EUR"), q(2, 1000), "known");
  } },
  { id: "r4", ac_id: "AC-5", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { EUR: [q(3, 900)], GBP: [q(2, 990)] });
    same(seen(await allow("EUR to GBP", () => s.get("EUR", "GBP", 1000))), [1.5, 900, false], "rate, asOf, stale");
    same(seen(await allow("USD to EUR", () => s.get("USD", "EUR", 1000))), [near(1 / 3), 900, false], "rate, asOf, stale");
    same(seen(await allow("CHF to CHF", () => s.get("CHF", "CHF", 1000))), [1, 1000, false], "rate, asOf, stale"); same(s.asked.sort(), ["EUR", "GBP"], "questions to the source");
  } },
  { id: "r5", ac_id: "AC-5", polarity: "required-behavior", run: async (x) => {
    for (const [from, to, rate] of [["EUR", "GBP", 1.5], ["GBP", "EUR", 2 / 3]]) {
      const s = await setup(x, { EUR: [q(3, 1000)], GBP: [q(2, 1100)] });
      await s.get("EUR", "USD", 1000);
      same(seen(await allow(`${from} to ${to} with one stale side`, () => s.get(from, to, 1120, stale))), [near(rate), 1000, true], "rate, asOf, stale");
    }
  } },
  { id: "r6", ac_id: "AC-6", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { EUR: [q(2, 1000)], GBP: [q(3, 1100)] });
    const entries = [{ label: "a", cents: 100, currency: "EUR" }, { label: "b", cents: 10, currency: "GBP" }, { label: "c", cents: 1, currency: "USD" }];
    const out = await allow("statement with stale rates allowed", () => s.statement({ entries, currency: "USD", now: 1120, ...stale }));
    same([out.totalCents, out.asOf, out.stale, out.lines.map((l) => l.cents)], [231, 1000, true, [200, 30, 1]], "total, asOf, stale, lines");
    const c = await allow("convert with stale rates allowed", () => s.convert({ cents: 5, from: "EUR", to: "USD", now: 1120, ...stale })); same([c.cents, c.asOf, c.stale], [10, 1000, true], "converted");
    const fresh = await allow("statement of fresh entries", () => s.statement({ entries: entries.slice(1), currency: "USD", now: 1121 })); same([fresh.totalCents, fresh.asOf, fresh.stale], [31, 1100, false], "total, asOf, stale");
    const none = await allow("statement without entries", () => s.statement({ entries: [], currency: "USD", now: 1122 })); same([none.totalCents, none.asOf, none.stale], [0, 1122, false], "total, asOf, stale");
  } },
  { id: "r7", ac_id: "AC-2", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { EUR: ["hold", "hold"] });
    const one = s.get("EUR", "USD", 1000), two = s.get("EUR", "USD", 1050); one.catch(() => {}); two.catch(() => {}); await settle();
    // A lookup may share the question of an earlier one that is still open; then both get its answer.
    if (s.held.EUR.length === 2) { s.held.EUR[1](q(5, 1000)); await settle(); s.held.EUR[0](q(4, 940)); } else s.held.EUR[0](q(5, 1000));
    const a = await allow("lookup whose answer came last and is older", () => one), b = await allow("lookup whose answer came first", () => two);
    same([a.rate, b.rate, s.rates.known("EUR").rate], [5, 5, 5], "rates and known");
  } },
  { id: "f1", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { EUR: [q(2, 1000), "fail"], GBP: [q(2, 899)] });
    await s.get("EUR", "USD", 1000);
    await deny("an old rate while the source is down", () => s.get("EUR", "USD", 1101), code("STALE_RATE"));
    await deny("an answer that is old when it arrives", () => s.get("GBP", "USD", 1000), code("STALE_RATE"));
  } },
  { id: "f2", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { EUR: [q(2, 1000)] });
    await s.get("EUR", "USD", 1000);
    await deny("a rate past the grace period", () => s.get("EUR", "USD", 1151, stale), code("STALE_RATE"));
    await deny("no quote at all, stale allowed", () => s.get("GBP", "USD", 1151, stale), code("NO_RATE"));
    const t = await setup(x, { EUR: [q(2, 1000)] }, { graceMs: undefined });
    await deny("stale allowed without a grace period", () => t.get("EUR", "USD", 1101, stale), code("STALE_RATE"));
  } },
  { id: "f3", ac_id: "AC-4", polarity: "forbidden-behavior", run: async (x) => {
    for (const bad of [q(0, 1000), q(-1, 1000), q(NaN, 1000), q(Infinity, 1000), q("2", 1000), q(2, 1001)]) {
      const s = await setup(x, { EUR: [bad] });
      await deny(`answer ${bad.rate} as of ${bad.asOf}`, () => s.get("EUR", "USD", 1000, stale), code("NO_RATE")); same(s.rates.known("EUR"), null, "known");
    }
  } },
  { id: "f4", ac_id: "AC-5", polarity: "forbidden-behavior", run: async (x) => {
    for (const [from, to] of [["EUR", "GBP"], ["GBP", "EUR"]]) {
      const s = await setup(x, { EUR: [q(3, 1000)], GBP: [q(2, 1100)] });
      await s.get("EUR", "USD", 1000);
      await deny(`${from} to ${to} with one stale side`, () => s.get(from, to, 1120), code("STALE_RATE"));
    }
  } },
  { id: "f5", ac_id: "AC-6", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { EUR: [q(2, 1000)], GBP: [q(3, 1100)] }); await s.get("EUR", "USD", 1000);
    const entries = [{ label: "a", cents: 100, currency: "GBP" }, { label: "b", cents: 10, currency: "EUR" }];
    await deny("statement with an old rate", () => s.statement({ entries, currency: "USD", now: 1120 }), code("STALE_RATE"));
    await deny("convert with an old rate", () => s.convert({ cents: 5, from: "EUR", to: "USD", now: 1120 }), code("STALE_RATE"));
  } },
  { id: "f6", ac_id: "AC-1", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { EUR: [q(2, 920), q(3, 1021)] });
    await s.get("EUR", "USD", 1000);
    same(seen(await s.get("EUR", "USD", 1021)), [3, 1021, false], "rate, asOf, stale of a quote fetched lately but old");
    same(s.asked.length, 2, "questions to the source");
  } },
  { id: "s1", ac_id: "AC-2", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, { EUR: [q(2, 1000), q(9, 990), "fail"] });
    await s.get("EUR", "USD", 1000);
    same(seen(await s.get("EUR", "USD", 1110, stale)), [2, 1000, true], "lookup answered with an older quote"); same(s.rates.known("EUR"), q(2, 1000), "known");
    same(seen(await s.get("EUR", "USD", 1111, stale)), [2, 1000, true], "next lookup");
  } },
  { id: "s2", ac_id: "AC-7", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, { EUR: [q(2, 1000), "fail", q(0, 1150), q(2.5, 1160)] });
    await s.get("EUR", "USD", 1000);
    for (const now of [1155, 1156]) { await deny("lookup without a good answer", () => s.get("EUR", "USD", now), code("STALE_RATE")); same(s.rates.known("EUR"), q(2, 1000), "known"); }
    same(seen(await s.get("EUR", "USD", 1161)), [2.5, 1160, false], "lookup once the source is back"); same(s.asked.length, 4, "questions to the source");
  } },
  { id: "s3", ac_id: "AC-2", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, { EUR: [q(2, 1000), q(2.2, 1000)] });
    await s.get("EUR", "USD", 1000);
    same(seen(await s.get("EUR", "USD", 1101, stale)), [2.2, 1000, true], "a corrected quote"); same(s.rates.known("EUR"), q(2.2, 1000), "known");
  } },
]);
