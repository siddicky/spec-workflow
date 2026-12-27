import { ShopError } from "./errors.mjs";

// An order: { id, customer, items, subtotalCents, discountCents, totalCents, code, placedAt, status: "placed" | "cancelled" }
export function createOrders() {
  const orders = new Map();
  return {
    has: (id) => orders.has(id),
    save(order) {
      if (orders.has(order.id)) throw new ShopError("DUPLICATE_ORDER", `order ${order.id} exists`);
      orders.set(order.id, structuredClone(order));
    },
    must(id) {
      const order = orders.get(id);
      if (!order) throw new ShopError("NO_ORDER", `there is no order ${id}`);
      return order;
    },
    all: () => [...orders.values()],
  };
}
