import { createOrders } from "./orders.mjs";
import { checkCart, subtotal } from "./pricing.mjs";
import { applyPromo, createLedger } from "./terms.mjs";

export function createShop({ promos, charge }) {
  const orders = createOrders();
  const ledger = createLedger();
  const attempts = new Map(); // orderId -> promise of the checkout that is under way

  function quote({ customer, cart, code = null, now }) {
    checkCart(cart);
    const subtotalCents = subtotal(cart);
    const promo = code === null ? null : promos.find(code);
    const discountCents = promo ? applyPromo(promo, { customer, cart, now, ledger }) : 0;
    return { subtotalCents, discountCents, totalCents: subtotalCents - discountCents, code: promo?.code ?? null };
  }

  async function place({ orderId, customer, cart, code, now }) {
    const price = quote({ customer, cart, code, now });
    const order = structuredClone({ id: orderId, customer, items: cart, ...price, placedAt: now, status: "placed" });
    ledger.take(price.code, orderId, customer);
    try {
      if (price.totalCents > 0) await charge({ orderId, customer, cents: price.totalCents });
    } catch (error) {
      ledger.giveBack(price.code, orderId);
      throw error;
    }
    orders.save(order);
  }

  return {
    quote,

    async checkout(request) {
      const { orderId } = request;
      if (!orders.has(orderId)) {
        if (!attempts.has(orderId)) attempts.set(orderId, place(request).finally(() => attempts.delete(orderId)));
        await attempts.get(orderId);
      }
      return structuredClone(orders.must(orderId));
    },

    cancel(orderId) {
      const order = orders.must(orderId);
      order.status = "cancelled";
      ledger.giveBack(order.code, orderId);
      return structuredClone(order);
    },

    order: (orderId) => structuredClone(orders.must(orderId)),
  };
}
