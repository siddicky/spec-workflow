import { AppError } from "./errors.mjs";

const refuse = (code) => { throw new AppError(code, code.toLowerCase()); };

export function reserve(store, sku, qty, orderId) {
  Number.isInteger(qty) && qty > 0 || refuse("BAD_QUANTITY");
  const item = store.item(sku) ?? refuse("UNKNOWN_SKU");
  const before = store.reservation(orderId);
  if (before) return before.sku === sku && before.qty === qty ? before : refuse("ORDER_CONFLICT");
  item.available >= qty || refuse("OUT_OF_STOCK");
  const row = { orderId, sku, qty };
  store.keep(row);
  store.take(sku, qty);
  return row;
}
