import { AppError } from "./errors.mjs";

export function cancel(store, id, by) {
  const order = store.get(id);
  if (!order) throw new AppError("NOT_FOUND", id);
  if (order.status === "cancelled") return order;
  if (by !== order.customer && !store.staff.has(by)) throw new AppError("FORBIDDEN", by);
  if (order.status === "shipped") throw new AppError("SHIPPED", id);
  store.setStatus(id, "cancelled");
  store.addStock(order.sku, order.qty);
  return store.get(id);
}
