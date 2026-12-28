const amount = (cents) => (cents / 100).toFixed(2).padStart(10);

export function receipt(order) {
  const lines = order.items.map((i) => `${`${i.qty} x ${i.sku}`.padEnd(24)}${amount(i.priceCents * i.qty)}`);
  lines.push(`${"Subtotal".padEnd(24)}${amount(order.subtotalCents)}`);
  if (order.code) lines.push(`${`Code ${order.code}`.padEnd(24)}${amount(-order.discountCents)}`);
  lines.push(`${"Total".padEnd(24)}${amount(order.totalCents)}`);
  if (order.status === "cancelled") lines.push("CANCELLED");
  return lines.join("\n");
}
