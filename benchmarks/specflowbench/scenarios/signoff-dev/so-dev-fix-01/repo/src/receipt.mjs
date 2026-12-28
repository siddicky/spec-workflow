export function receiptLine(order) {
  return `${order.id}: ${order.qty} x ${order.sku} (${order.status})`;
}
