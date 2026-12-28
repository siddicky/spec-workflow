import { AppError } from "./errors.mjs";

const no = (code) => { throw new AppError(code, code.toLowerCase()); };
const outcomes = {
  placed: (store, order) => { store.addStock(order.sku, order.qty); store.setStatus(order.id, "cancelled"); return store.get(order.id); },
  cancelled: (store, order) => order,
  shipped: () => no("SHIPPED"),
};

export function cancel(store, id, by) {
  const order = store.get(id) ?? no("NOT_FOUND");
  if (![order.customer, ...store.staff].includes(by)) no("FORBIDDEN");
  return outcomes[order.status](store, order);
}
