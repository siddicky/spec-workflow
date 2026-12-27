import { rowOf, numberOf } from "./venue.mjs";

// One printable line per seat of a reservation.
export function ticketLines(reservation) {
  return reservation.seats.map((seat, i) => {
    const place = `row ${rowOf(seat)}, seat ${numberOf(seat)}`;
    return `${reservation.id}-${i + 1}  ${place}  ${reservation.customer}`;
  });
}
