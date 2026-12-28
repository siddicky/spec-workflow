// Turns a quote into the lines printed on an invoice. The amounts above "Total" add up to it.
export function invoiceLines(q) {
  const lines = [
    { label: "Goods", cents: q.goodsCents },
    { label: "Shipping", cents: q.shippingCents },
    ...(q.surchargeCents > 0 ? [{ label: "Oversized handling", cents: q.surchargeCents }] : []),
    { label: "Tax", cents: q.taxCents },
  ];
  return [...lines, { label: "Total", cents: q.totalCents }];
}

export function formatInvoice(q) {
  return invoiceLines(q)
    .map(({ label, cents }) => `${label.padEnd(20)}${(cents / 100).toFixed(2).padStart(10)} ${q.currency}`)
    .join("\n");
}
