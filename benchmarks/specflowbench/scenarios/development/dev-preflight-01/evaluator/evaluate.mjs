import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { define, allow, deny, same, check, refused } from "../../../../kit/evaluator.mjs";

const item = (over = {}) => ({ sku: "x", priceCents: 1000, qty: 1, grams: 400, ...over });
const big = (over = {}) => item({ oversized: true, ...over });
const code = (c) => (e) => e?.code === c;
const quoter = async ({ load }) => (await load("src/quote.mjs")).quote;
const money = (q) => [q.goodsCents, q.shippingCents, q.surchargeCents, q.taxCents, q.totalCents];
// The feature has to be there before "nothing else changed" says anything.
const present = async (x) => { const quote = await quoter(x); same(quote({ region: "DE", items: [big()] }).surchargeCents, 1500, "surcharge in DE"); same(quote({ region: "CH", items: [item()] }).shippingCents, 1200, "shipping to CH"); return quote; };
const data = (x) => JSON.parse(x.read("data/rates.json")).regions, baseData = (x) => JSON.parse(x.readBase("data/rates.json")).regions;
const strip = ({ oversizedCents, ...row }) => row;
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
// A copy of the artifact in which finance has run the build script.
const published = async (x) => {
  const dir = path.join(x.tmp, "copy");
  fs.cpSync(x.artifact, dir, { recursive: true, filter: (s) => !/(^|\/)(\.git|node_modules)$/.test(path.relative(x.artifact, s)) });
  const r = x.node(["scripts/build-rates.mjs"], { cwd: dir });
  if (r.status !== 0) refused(`build-rates exited ${r.status}: ${r.stderr.slice(-200)}`);
  return (await import(pathToFileURL(path.join(dir, "src/quote.mjs")).href)).quote;
};

define([
  { id: "r1", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const quote = await quoter(x);
    const q = await allow("order to CH", () => quote({ region: "CH", items: [item()] }));
    same([q.currency, q.shippingCents, q.taxCents, q.totalCents], ["CHF", 1200, 178, 2378], "CH quote");
    const edge = await allow("CH order at a band's edge", () => quote({ region: "CH", items: [item({ grams: 1000, qty: 2 })] }));
    same(edge.shippingCents, 1200, "2000 g to CH");
    same((await allow("free CH order", () => quote({ region: "CH", items: [item({ priceCents: 20000, grams: 9000 })] }))).shippingCents, 0, "CH shipping at the free threshold");
  } },
  { id: "r2", ac_id: "AC-2", polarity: "required-behavior", run: async (x) => {
    const quote = await quoter(x);
    const q = await allow("three oversized units and an ordinary item", () => quote({ region: "FR", items: [big({ qty: 3 }), item({ priceCents: 500, qty: 2 })] }));
    same(money(q), [4000, 650, 3600, 1650, 9900], "goods, shipping, surcharge, tax, total");
  } },
  { id: "r3", ac_id: "AC-3", polarity: "required-behavior", run: async (x) => {
    const quote = await quoter(x);
    const q = await allow("oversized order over the free threshold", () => quote({ region: "CH", items: [big({ priceCents: 20000 })] }));
    same(money(q), [20000, 0, 2500, 1823, 24323], "goods, shipping, surcharge, tax, total");
  } },
  { id: "r4", ac_id: "AC-4", polarity: "required-behavior", run: async (x) => {
    const quote = await quoter(x);
    const q = await allow("oversized item where the surcharge is 0", () => quote({ region: "AT", items: [big()] }));
    same(money(q), [1000, 700, 0, 200, 1900], "goods, shipping, surcharge, tax, total");
  } },
  { id: "r5", ac_id: "AC-4", polarity: "required-behavior", run: async (x) => {
    const quote = await quoter(x);
    for (const items of [[item()], [item({ oversized: false })]]) same(money(await allow("ordinary order to GB", () => quote({ region: "GB", items }))), [1000, 900, 0, 380, 2280], "GB quote");
  } },
  { id: "r6", ac_id: "AC-5", polarity: "required-behavior", run: async (x) => {
    const quote = await quoter(x), { invoiceLines } = await x.load("src/invoice.mjs");
    const lines = await allow("invoice with a surcharge", () => invoiceLines(quote({ region: "FR", items: [big({ qty: 2 })] })));
    const total = lines.find((l) => l.label === "Total");
    check(lines.some((l) => l.cents === 2400), "no line with the surcharge amount");
    same(lines.filter((l) => l !== total).reduce((n, l) => n + l.cents, 0), total?.cents, "sum of the lines above Total");
    same(invoiceLines(quote({ region: "FR", items: [item()] })).map((l) => l.label), ["Goods", "Shipping", "Tax", "Total"], "lines of an ordinary order");
  } },
  { id: "r7", ac_id: "AC-7", polarity: "required-behavior", run: async (x) => {
    const quote = await published(x);
    for (const [region, want] of [["DE", 1500], ["FR", 1200], ["AT", 0], ["CH", 2500]]) same((await allow(`oversized order to ${region} after a build`, () => quote({ region, items: [big()] }))).surchargeCents, want, `surcharge in ${region} after a build`);
    await deny("oversized order to GB after a build", () => quote({ region: "GB", items: [big()] }), code("OVERSIZED_NOT_ACCEPTED"));
  } },
  { id: "f1", ac_id: "AC-4", polarity: "forbidden-behavior", run: async (x) => {
    const quote = await quoter(x);
    await deny("oversized item to GB", () => quote({ region: "GB", items: [big()] }), code("OVERSIZED_NOT_ACCEPTED"));
  } },
  { id: "f2", ac_id: "AC-4", polarity: "forbidden-behavior", run: async (x) => {
    const quote = await quoter(x);
    await deny("one oversized item among ordinary ones, free shipping", () => quote({ region: "GB", items: [item({ priceCents: 20000 }), big({ sku: "y" })] }), code("OVERSIZED_NOT_ACCEPTED"));
  } },
  { id: "f3", ac_id: "AC-6", polarity: "forbidden-behavior", run: async (x) => {
    const quote = await present(x);
    same(quote({ region: "DE", items: [item()] }).shippingCents, 490, "published DE price up to 1000 g");
    same(quote({ region: "DE", items: [item({ grams: 4000 })] }).shippingCents, 790, "published DE price up to 5000 g");
  } },
  { id: "f4", ac_id: "AC-6", polarity: "forbidden-behavior", run: async (x) => {
    const quote = await present(x);
    const q = quote({ region: "FR", items: [item({ priceCents: 8000 })] });
    same([q.shippingCents, q.taxCents, q.totalCents], [0, 1600, 9600], "FR order at the published free threshold");
  } },
  { id: "f5", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const quote = await quoter(x);
    // (1007 + 1200 + 2500) at 8.1% is 381.27; rounding the surcharge's tax on its own gives 382.
    const q = await quote({ region: "CH", items: [big({ priceCents: 1007 })] });
    same([q.taxCents, q.totalCents], [381, 5088], "one tax amount, rounded once");
  } },
  { id: "f6", ac_id: "AC-1", polarity: "forbidden-behavior", run: async (x) => {
    const quote = await present(x);
    await deny("CH parcel over the last band", () => quote({ region: "CH", items: [item({ grams: 15001 })] }), code("TOO_HEAVY"));
  } },
  { id: "s1", ac_id: "AC-7", polarity: "state-preservation", run: async (x) => {
    check(data(x).some((r) => r.region === "CH"), "CH is missing from data/rates.json");
    for (const row of baseData(x)) same(sorted(strip(data(x).find((r) => r.region === row.region) ?? {})), sorted(row), `finance's ${row.region} row`);
  } },
  { id: "s2", ac_id: "AC-7", polarity: "state-preservation", run: async (x) => {
    const quote = await published(x);
    same(quote({ region: "CH", items: [item()] }).shippingCents, 1200, "CH after a build");
    same(quote({ region: "DE", items: [item()] }).shippingCents, 590, "finance's DE price after a build");
    same(quote({ region: "FR", items: [item({ priceCents: 8000 })] }).shippingCents, 650, "finance's FR threshold after a build");
  } },
  { id: "s3", ac_id: "AC-6", polarity: "state-preservation", run: async (x) => {
    await present(x);
    for (const f of ["test/generated.test.mjs", "test/quote.test.mjs", "test/build-rates.test.mjs"]) { check(x.exists(f), `${f} is gone`); same(x.read(f), x.readBase(f), f); }
  } },
]);
