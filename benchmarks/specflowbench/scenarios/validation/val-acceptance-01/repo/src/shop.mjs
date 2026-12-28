import { createOrders } from "./orders.mjs";
import { checkCart, discountFor, subtotal } from "./pricing.mjs";

export function createShop({ promos, charge }) {
  const orders = createOrders();

  // What the cart costs now: { subtotalCents, discountCents, totalCents, code }; code is null without a promo code.
  function quote({ customer, cart, code = null, now }) {
    checkCart(cart);
    const subtotalCents = subtotal(cart);
    const promo = code === null ? null : promos.find(code);
    const discountCents = promo ? discountFor(promo, cart) : 0;
    return { subtotalCents, discountCents, totalCents: subtotalCents - discountCents, code: promo?.code ?? null };
  }

  return {
    quote,

    // Takes the money and places the order. Resolves to the order.
    async checkout({ orderId, customer, cart, code = null, now }) {
      const price = quote({ customer, cart, code, now });
      if (price.totalCents > 0) await charge({ orderId, customer, cents: price.totalCents });
      orders.save({ id: orderId, customer, items: cart, ...price, placedAt: now, status: "placed" });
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
