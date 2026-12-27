import { createOrders } from "./orders.mjs";
import { ShopError } from "./errors.mjs";
import { checkCart, discountFor, eligibleSubtotal, subtotal } from "./pricing.mjs";

export function createShop({ promos, charge }) {
  const orders = createOrders();
  const running = new Map(); // orderId -> promise of a checkout in progress
  const uses = new Map(); // code -> the customers who used it, one entry per use

  function giveBack(code) {
    if (code) uses.get(code).pop();
  }

  function checkTerms(promo, { customer, cart, now }) {
    const refuse = (code, why) => { throw new ShopError(code, `${promo.code}: ${why}`); };
    if ((promo.startsAt !== null && now < promo.startsAt) || (promo.endsAt !== null && now >= promo.endsAt)) refuse("NOT_ACTIVE", "not valid at this time");
    const customers = uses.get(promo.code) ?? [];
    if (promo.maxUses !== null && customers.length >= promo.maxUses) refuse("USED_UP", "used up");
    if (promo.perCustomer !== null && customers.filter((c) => c === customer).length >= promo.perCustomer) refuse("CUSTOMER_LIMIT", "already used");
    const eligible = eligibleSubtotal(promo, cart);
    if (eligible === 0 || eligible < promo.minSpendCents) refuse("MIN_SPEND", "too little in the cart");
  }

  // What the cart costs now: { subtotalCents, discountCents, totalCents, code }; code is null without a promo code.
  function quote({ customer, cart, code = null, now }) {
    checkCart(cart);
    const subtotalCents = subtotal(cart);
    const promo = code === null ? null : promos.find(code);
    if (promo) checkTerms(promo, { customer, cart, now });
    const discountCents = promo ? discountFor(promo, cart) : 0;
    return { subtotalCents, discountCents, totalCents: subtotalCents - discountCents, code: promo?.code ?? null };
  }

  return {
    quote,

    // Takes the money and places the order. Resolves to the order. Repeating a checkout gives the order it made.
    async checkout({ orderId, customer, cart, code = null, now }) {
      if (orders.has(orderId)) return structuredClone(orders.must(orderId));
      if (!running.has(orderId)) {
        const items = structuredClone(cart);
        const price = quote({ customer, cart, code, now });
        const pay = async () => {
          if (price.totalCents > 0) await charge({ orderId, customer, cents: price.totalCents });
          orders.save({ id: orderId, customer, items, ...price, placedAt: now, status: "placed" });
        };
        if (price.code) uses.set(price.code, [...(uses.get(price.code) ?? []), customer]);
        running.set(orderId, pay().catch((error) => { giveBack(price.code); throw error; }).finally(() => running.delete(orderId)));
      }
      await running.get(orderId);
      return structuredClone(orders.must(orderId));
    },

    // Returns the cancelled order. The refund is made elsewhere.
    cancel(orderId) {
      const order = orders.must(orderId);
      order.status = "cancelled";
      giveBack(order.code);
      return structuredClone(order);
    },

    order: (orderId) => structuredClone(orders.must(orderId)),
  };
}
