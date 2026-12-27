import { ShopError } from "./errors.mjs";

export function checkCart(cart) {
  if (!Array.isArray(cart) || cart.length === 0) throw new ShopError("BAD_CART", "the cart is empty");
  for (const { sku, priceCents, qty } of cart) {
    if (!Number.isInteger(priceCents) || priceCents < 0) throw new ShopError("BAD_CART", `${sku}: bad price`);
    if (!Number.isInteger(qty) || qty < 1) throw new ShopError("BAD_CART", `${sku}: bad quantity`);
  }
}

export const subtotal = (items) => items.reduce((sum, item) => sum + item.priceCents * item.qty, 0);

// The part of the cart that the code applies to.
export const eligibleSubtotal = (promo, cart) => subtotal(cart.filter((item) => !promo.excludes.includes(item.category)));

export function discountFor(promo, cart) {
  const cents = eligibleSubtotal(promo, cart);
  return promo.kind === "percent" ? Math.floor((cents * promo.value) / 100) : Math.min(promo.value, cents);
}
