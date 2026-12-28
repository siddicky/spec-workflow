// Text for the picking list.
export function pickLine(item, qty) {
  return `${item.sku.padEnd(8)} ${String(qty).padStart(4)}  ${item.name}`;
}

export function pickList(store) {
  return store.reservations().map((r) => pickLine(store.item(r.sku), r.qty)).join("\n");
}
