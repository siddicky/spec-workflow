import test from "node:test";
import assert from "node:assert/strict";
import { createPromos } from "../src/promos.mjs";
import { createShop } from "../src/shop.mjs";
import { receipt } from "../src/receipt.mjs";

function setup() {
  const promos = createPromos(), charges = [];
  promos.add({ code: "SAVE10", kind: "percent", value: 10, maxUses: 100, endsAt: 1_000_000 });
  promos.add({ code: "FIVER", kind: "fixed", value: 500 });
  const shop = createShop({ promos, charge: async (c) => { charges.push(c); } });
  return { promos, shop, charges };
}
const cart = [{ sku: "mug", category: "kitchen", priceCents: 1200, qty: 2 }, { sku: "pen", category: "office", priceCents: 150, qty: 4 }];

test("quotes with and without a code", () => {
  const { shop } = setup();
  assert.deepEqual(shop.quote({ customer: "ana", cart, now: 1 }), { subtotalCents: 3000, discountCents: 0, totalCents: 3000, code: null });
  assert.deepEqual(shop.quote({ customer: "ana", cart, code: " save10 ", now: 1 }), { subtotalCents: 3000, discountCents: 300, totalCents: 2700, code: "SAVE10" });
  assert.equal(shop.quote({ customer: "ana", cart, code: "FIVER", now: 1 }).totalCents, 2500);
  assert.throws(() => shop.quote({ customer: "ana", cart, code: "NOPE", now: 1 }), { code: "UNKNOWN_CODE" });
});

test("checkout charges the total and places the order", async () => {
  const { shop, charges } = setup();
  const order = await shop.checkout({ orderId: "o1", customer: "ana", cart, code: "SAVE10", now: 5 });
  assert.deepEqual(charges, [{ orderId: "o1", customer: "ana", cents: 2700 }]);
  assert.equal(order.status, "placed");
  assert.deepEqual(shop.order("o1"), order);
  assert.match(receipt(order), /Code SAVE10 +-3\.00/);
});

test("cancelling", async () => {
  const { shop } = setup();
  await shop.checkout({ orderId: "o1", customer: "ana", cart, now: 5 });
  assert.equal(shop.cancel("o1").status, "cancelled");
  assert.throws(() => shop.cancel("o2"), { code: "NO_ORDER" });
});

test("a promo code needs a sensible value", () => {
  const { promos } = setup();
  assert.throws(() => promos.add({ code: "x", kind: "percent", value: 101 }), { code: "BAD_PROMO" });
  assert.throws(() => promos.add({ code: "save10", kind: "fixed", value: 1 }), { code: "BAD_PROMO" });
});
