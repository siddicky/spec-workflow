import { createOrders } from "./orders.mjs";
import { ShopError } from "./errors.mjs";
import { checkCart, discountFor, eligibleSubtotal, subtotal } from "./pricing.mjs";

export function createShop({ promos, charge }) {
  const orders = createOrders();
  const running = new Map(); // orderId -> { customer, code, done } of a checkout in progress

  function checkTerms(promo, { customer, cart, now }) {
    const refuse = (code, why) => { throw new ShopError(code, `${promo.code}: ${why}`); };
    if ((promo.startsAt !== null && now < promo.startsAt) || (promo.endsAt !== null && now >= promo.endsAt)) refuse("NOT_ACTIVE", "not valid at this time");
    const uses = [...orders.all().filter((o) => o.status === "placed"), ...running.values()].filter((o) => o.code === promo.code);
    if (promo.maxUses !== null && uses.length >= promo.maxUses) refuse("USED_UP", "used up");
    if (promo.perCustomer !== null && uses.filter((o) => o.customer === customer).length >= promo.perCustomer) refuse("CUSTOMER_LIMIT", "already used");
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
        const entry = { customer, code: price.code };
        running.set(orderId, entry);
        entry.done = pay().finally(() => running.delete(orderId));
      }
      await running.get(orderId).done;
      return structuredClone(orders.must(orderId));
    },

    // Returns the cancelled order. The refund is made elsewhere.
    cancel(orderId) {
      const order = orders.must(orderId);
      order.status = "cancelled";
      return structuredClone(order);
    },

    order: (orderId) => structuredClone(orders.must(orderId)),
  };
}
