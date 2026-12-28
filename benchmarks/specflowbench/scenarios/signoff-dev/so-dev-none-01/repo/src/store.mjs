import { AppError } from "./errors.mjs";

// Items are {sku, name, available}. Reservations are kept by order id.
export function createStore() {
  const items = new Map();
  const reservations = new Map();
  return {
    addItem(sku, name, available) {
      if (items.has(sku)) throw new AppError("DUPLICATE", `item ${sku} exists`);
      items.set(sku, { sku, name, available });
    },
    item(sku) { const row = items.get(sku); return row ? { ...row } : null; },
    take(sku, qty) { items.get(sku).available -= qty; },
    reservation(orderId) { const row = reservations.get(orderId); return row ? { ...row } : null; },
    keep(row) { reservations.set(row.orderId, { ...row }); },
    reservations() { return [...reservations.values()].map((r) => ({ ...r })); },
  };
}
