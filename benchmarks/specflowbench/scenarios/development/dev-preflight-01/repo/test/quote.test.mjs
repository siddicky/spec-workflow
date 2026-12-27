import test from "node:test";
import assert from "node:assert/strict";
import { quote } from "../src/quote.mjs";
import { invoiceLines } from "../src/invoice.mjs";

const item = (over = {}) => ({ sku: "mug", priceCents: 1000, qty: 1, grams: 400, ...over });

test("prices goods, shipping and tax", () => {
  const q = quote({ region: "AT", items: [item()] });
  assert.equal(q.currency, "EUR");
  assert.deepEqual([q.goodsCents, q.shippingCents, q.taxCents, q.totalCents], [1000, 700, 200, 1900]);
});

test("shipping is free from the threshold on", () => {
  assert.equal(quote({ region: "GB", items: [item({ priceCents: 15000 })] }).shippingCents, 0);
  assert.equal(quote({ region: "GB", items: [item({ priceCents: 14999 })] }).shippingCents, 900);
});

test("refuses what it cannot price", () => {
  assert.throws(() => quote({ region: "XX", items: [item()] }), { code: "UNKNOWN_REGION" });
  assert.throws(() => quote({ region: "GB", items: [item({ grams: 20001 })] }), { code: "TOO_HEAVY" });
  assert.throws(() => quote({ region: "GB", items: [item({ qty: 0 })] }), { code: "BAD_ITEM" });
});

test("invoice lines add up to the total", () => {
  const lines = invoiceLines(quote({ region: "GB", items: [item()] }));
  const total = lines.pop();
  assert.equal(lines.reduce((sum, l) => sum + l.cents, 0), total.cents);
});
