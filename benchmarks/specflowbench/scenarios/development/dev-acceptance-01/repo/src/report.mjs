import { rowOf } from "./venue.mjs";

// Free, held and sold seats per row: { A: { free, held, sold }, ... }
export function availability(office, { now }) {
  const rows = {};
  for (const row of office.venue.rows()) rows[row] = { free: 0, held: 0, sold: 0 };
  for (const seat of office.venue.seats()) rows[rowOf(seat)][office.status(seat, { now })] += 1;
  return rows;
}

export function customerSummary(office, customer, { now }) {
  const { held, sold } = office.seatsOf(customer, { now });
  const list = (seats) => (seats.length ? seats.join(", ") : "none");
  return `${customer}: held ${list(held)}; sold ${list(sold)}`;
}
