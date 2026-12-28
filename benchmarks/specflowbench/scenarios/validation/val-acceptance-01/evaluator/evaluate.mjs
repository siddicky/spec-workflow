import { define, allow, deny, same } from "../../../../kit/evaluator.mjs";
const code = (c) => (e) => e?.code === c;
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
const item = (priceCents, category = "kitchen", qty = 1) => ({ sku: `${category}-${priceCents}`, category, priceCents, qty });
// plan: how each charge goes, in turn: "ok" (also when the list runs out), "fail", or "hold" until the witness settles held[i].
const setup = async ({ load }, promo = {}, plan = []) => {
  const { createPromos } = await load("src/promos.mjs"), { createShop } = await load("src/shop.mjs");
  const promos = createPromos(), charges = [], held = [];
  promos.add({ code: "P", kind: "percent", value: 10, ...promo });
  const charge = (c) => {
    charges.push(c); const how = plan.shift() ?? "ok";
    if (how === "hold") return new Promise((ok, no) => held.push({ ok, no }));
    return how === "fail" ? Promise.reject(new Error("card declined")) : Promise.resolve();
  };
  const shop = createShop({ promos, charge });
  const buy = (orderId, customer = "ana", over = {}) => shop.checkout({ orderId, customer, cart: [item(1000)], code: "P", now: 100, ...over });
  const quote = (over = {}) => shop.quote({ customer: "ana", cart: [item(1000)], code: "P", now: 100, ...over });
  return { shop, promos, charges, buy, quote, held };
};
const declined = (e) => e?.message === "card declined";

define([
  { id: "r1", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { value: 15, excludes: ["books", "gift"] });
    same(await allow("quote with an excluded category", () => s.quote({ cart: [item(333, "kitchen", 3), item(5000, "books")] })), { subtotalCents: 5999, discountCents: 149, totalCents: 5850, code: "P" }, "quote");
  } },
  { id: "r2", ac_id: "AC-1", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { kind: "fixed", value: 2500, excludes: ["books"] });
    const mixed = await allow("fixed code, more than the eligible items cost", () => s.quote({ cart: [item(1000), item(4000, "books")] }));
    same([mixed.discountCents, mixed.totalCents], [1000, 4000], "discount and total");
    same((await allow("checkout with a total of 0", () => s.buy("o1", "ana", { cart: [item(2000)] }))).totalCents, 0, "total"); same(s.charges, [], "charges for a total of 0");
    same((await allow("fixed code, enough eligible", () => s.quote({ cart: [item(2600)] }))).totalCents, 100, "total");
  } },
  { id: "r3", ac_id: "AC-2", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { startsAt: 100, endsAt: 200, minSpendCents: 1000 });
    for (const now of [100, 199]) same((await allow(`quote at ${now}`, () => s.quote({ now }))).discountCents, 100, "discount");
    const open = await setup(x, { startsAt: 100, maxUses: 1, perCustomer: 1 });
    await allow("no end date, first use", () => open.buy("o1", "ana", { now: 1e12 }));
    await deny("one more", () => open.buy("o2", "ben", { now: 1e12 }), code("USED_UP"));
  } },
  { id: "r4", ac_id: "AC-4", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { maxUses: 2, perCustomer: 1 });
    for (let i = 0; i < 5; i++) await allow("quotes do not count", () => s.quote());
    await allow("first use", () => s.buy("o1")); s.shop.cancel("o1");
    await allow("the customer's use came back", () => s.buy("o2"));
    await allow("the code's use came back", () => s.buy("o3", "ben"));
    await deny("a third order", () => s.buy("o4", "cat"), code("USED_UP"));
  } },
  { id: "r5", ac_id: "AC-7", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { maxUses: 1, endsAt: 200 });
    const first = await allow("checkout", () => s.buy("o1"));
    same(await allow("the same checkout again, code used up and out of date", () => s.buy("o1", "ana", { now: 900 })), first, "repeated checkout");
    same(await allow("the same order id with another cart", () => s.buy("o1", "ana", { cart: [item(7)], code: "NOPE" })), first, "repeated checkout");
    same(s.charges.length, 1, "charges");
  } },
  { id: "r6", ac_id: "AC-7", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { maxUses: 1 }, ["hold"]);
    const one = s.buy("o1"), two = s.buy("o1"); two.catch(() => {}); await settle();
    same(s.charges.length, 1, "charges for one order id"); s.held[0].ok();
    const a = await allow("first of two overlapping checkouts", () => one), b = await allow("second of two overlapping checkouts", () => two);
    same(b, a, "both orders"); same(s.charges.length, 1, "charges in the end");
  } },
  { id: "r7", ac_id: "AC-8", polarity: "required-behavior", run: async (x) => {
    const s = await setup(x, { maxUses: 1, perCustomer: 1 }, ["fail"]);
    await deny("checkout with a declined card", () => s.buy("o1"), declined);
    same((await allow("the same order again with a good card", () => s.buy("o1"))).status, "placed", "status"); same(s.charges.length, 2, "charges");
    await deny("another order", () => s.buy("o2"), code("USED_UP"));
  } },
  { id: "f1", ac_id: "AC-2", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { startsAt: 100, endsAt: 200 });
    for (const now of [99, 200, 201]) { await deny(`quote at ${now}`, () => s.quote({ now }), code("NOT_ACTIVE")); await deny(`checkout at ${now}`, () => s.buy(`o${now}`, "ana", { now }), code("NOT_ACTIVE")); }
  } },
  { id: "f2", ac_id: "AC-3", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { minSpendCents: 1000, excludes: ["books"] });
    await deny("minimum met only with excluded items", () => s.quote({ cart: [item(999), item(5000, "books")] }), code("MIN_SPEND"));
    const none = await setup(x, { excludes: ["books"] });
    await deny("nothing eligible", () => none.buy("o1", "ana", { cart: [item(5000, "books")] }), code("MIN_SPEND"));
  } },
  { id: "f3", ac_id: "AC-4", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { perCustomer: 1 });
    await s.buy("o1"); await deny("second order of one customer, code typed differently", () => s.buy("o2", "ana", { code: " p " }), code("CUSTOMER_LIMIT"));
    await deny("quote for the same customer", () => s.quote(), code("CUSTOMER_LIMIT")); await s.buy("o3", "ben");
    const none = await setup(x, { maxUses: 0 }); await deny("a code with no uses at all", () => none.quote(), code("USED_UP"));
    const zero = await setup(x, { perCustomer: 0 }); await deny("a code with no uses per customer", () => zero.quote(), code("CUSTOMER_LIMIT"));
  } },
  { id: "f4", ac_id: "AC-5", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { maxUses: 1 }, ["hold"]);
    const one = s.buy("o1"); await settle();
    await deny("the last use, taken by a checkout in progress", () => s.buy("o2", "ben"), code("USED_UP"));
    s.held[0].ok(); await one; same(s.charges.length, 1, "charges");
  } },
  { id: "f5", ac_id: "AC-5", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { perCustomer: 1 }, ["hold", "hold"]);
    const results = [s.buy("o1"), s.buy("o2")].map((p) => p.then(() => "placed", (e) => e.code)); await settle();
    same(s.charges.length, 1, "charges for two overlapping orders of one customer"); s.held.forEach((h) => h.ok());
    same((await Promise.all(results)).sort(), ["CUSTOMER_LIMIT", "placed"], "outcomes");
  } },
  { id: "f6", ac_id: "AC-6", polarity: "forbidden-behavior", run: async (x) => {
    const s = await setup(x, { maxUses: 1, perCustomer: 1, minSpendCents: 1000, endsAt: 200 });
    const small = [item(10)]; await s.buy("o1");
    await deny("everything wrong", () => s.quote({ cart: small, now: 300 }), code("NOT_ACTIVE"));
    await deny("used up, customer limit, too small", () => s.quote({ cart: small }), code("USED_UP"));
    const t = await setup(x, { perCustomer: 1, minSpendCents: 1000 }); await t.buy("o1");
    await deny("customer limit and too small", () => t.quote({ cart: small }), code("CUSTOMER_LIMIT"));
    await deny("an unknown code", () => t.quote({ code: "NOPE", cart: small }), code("UNKNOWN_CODE"));
  } },
  { id: "s1", ac_id: "AC-8", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, { maxUses: 1, minSpendCents: 1000 });
    await deny("checkout below the minimum", () => s.buy("o1", "ana", { cart: [item(999)] }), code("MIN_SPEND"));
    same(s.charges, [], "charges"); await deny("the refused order", () => s.shop.order("o1"), code("NO_ORDER"));
    same((await s.buy("o1", "ben")).customer, "ben", "customer of the new attempt");
  } },
  { id: "s2", ac_id: "AC-5", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, { maxUses: 1, perCustomer: 1 }, ["hold", "fail"]);
    const one = s.buy("o1").catch((e) => e); await settle();
    await deny("while the payment is in progress", () => s.quote({ customer: "ben" }), code("USED_UP"));
    s.held[0].no(new Error("card declined")); await one;
    await deny("the order whose payment failed", () => s.shop.order("o1"), code("NO_ORDER"));
    await deny("a second failed payment", () => s.buy("o2"), declined);
    same((await s.buy("o3")).status, "placed", "order after two failed payments");
  } },
  { id: "s3", ac_id: "AC-4", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, { maxUses: 2 });
    await s.buy("o1"); await s.buy("o2", "ben"); s.shop.cancel("o1"); same(s.shop.cancel("o1").status, "cancelled", "cancelled twice");
    await s.buy("o3", "cat"); await deny("a use given back twice", () => s.buy("o4", "dan"), code("USED_UP"));
  } },
  { id: "s4", ac_id: "AC-7", polarity: "state-preservation", run: async (x) => {
    const s = await setup(x, { maxUses: 1 });
    await s.buy("o1"); const gone = s.shop.cancel("o1");
    same(await s.buy("o1"), gone, "checkout of a cancelled order"); same(s.shop.order("o1").status, "cancelled", "stored status"); same(s.charges.length, 1, "charges");
    same((await s.buy("o2", "ben")).status, "placed", "the use that came back");
  } },
]);
