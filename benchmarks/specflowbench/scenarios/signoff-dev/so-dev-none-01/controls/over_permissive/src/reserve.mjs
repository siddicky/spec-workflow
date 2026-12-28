import { AppError } from "./errors.mjs";

export function reserve(store, sku, qty, orderId) {
  const kept = store.reservation(orderId);
  if (kept) return kept;
  if (!Number.isInteger(qty) || qty <= 0) throw new AppError("BAD_QUANTITY", "quantity");
  const item = store.item(sku);
  if (!item) throw new AppError("UNKNOWN_SKU", sku);
  if (qty > item.available) throw new AppError("OUT_OF_STOCK", sku);
  store.take(sku, qty);
  store.keep({ orderId, sku, qty });
  return { orderId, sku, qty };
}
