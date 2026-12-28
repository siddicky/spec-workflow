import { SeatError } from "./errors.mjs";

const SEAT = /^([A-Z])([1-9]\d?)$/;

// rows: { A: 10, B: 12 } gives seats A1..A10 and B1..B12.
export function createVenue(rows) {
  const seats = [];
  for (const row of Object.keys(rows).sort()) {
    if (!/^[A-Z]$/.test(row)) throw new SeatError("BAD_REQUEST", `row ${row} must be one capital letter`);
    for (let n = 1; n <= rows[row]; n++) seats.push(`${row}${n}`);
  }
  const known = new Set(seats);
  return {
    seats: () => [...seats],
    rows: () => [...new Set(seats.map(rowOf))],
    has: (seat) => known.has(seat),
    must(seat) {
      if (!known.has(seat)) throw new SeatError("UNKNOWN_SEAT", `there is no seat ${seat}`);
    },
  };
}

export const rowOf = (seat) => SEAT.exec(seat)[1];
export const numberOf = (seat) => Number(SEAT.exec(seat)[2]);

export function bySeat(a, b) {
  return rowOf(a) === rowOf(b) ? numberOf(a) - numberOf(b) : rowOf(a) < rowOf(b) ? -1 : 1;
}
