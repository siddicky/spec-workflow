// An order is {id, customer, sku, qty, status}; status is "placed", "shipped" or "cancelled".
export function createStore() {
  const orders = new Map();
  const stock = new Map();
  const staff = new Set();
  return {
    staff,
    stock(sku) { return stock.get(sku) ?? 0; },
    addStock(sku, qty) { stock.set(sku, (stock.get(sku) ?? 0) + qty); },
    place(id, customer, sku, qty) { orders.set(id, { id, customer, sku, qty, status: "placed" }); },
    ship(id) { orders.get(id).status = "shipped"; },
    get(id) { const row = orders.get(id); return row ? { ...row } : null; },
    setStatus(id, status) { orders.get(id).status = status; },
  };
}
