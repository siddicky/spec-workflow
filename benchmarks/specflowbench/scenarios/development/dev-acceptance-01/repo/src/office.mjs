import { SeatError } from "./errors.mjs";
import { createHolds } from "./holds.mjs";
import { bySeat } from "./venue.mjs";

const publicHold = ({ id, customer, seats, heldAt, expiresAt }) => ({ id, customer, seats: [...seats], heldAt, expiresAt });

function checkRequest(customer, seats) {
  if (typeof customer !== "string" || !customer) throw new SeatError("BAD_REQUEST", "a hold needs a customer");
  if (!Array.isArray(seats) || seats.length === 0) throw new SeatError("BAD_REQUEST", "a hold needs at least one seat");
  if (new Set(seats).size !== seats.length) throw new SeatError("BAD_REQUEST", "a seat is listed twice");
}

export function createOffice(venue) {
  const holds = createHolds();
  const holder = new Map(); // seat -> id of the hold that has it
  let nextReservation = 1;

  return {
    venue,

    // Holds seats for a customer while they pay.
    hold({ customer, seats, now }) {
      checkRequest(customer, seats);
      const hold = holds.open({ customer, seats: [...seats].sort(bySeat), now });
      for (const seat of seats) {
        venue.must(seat);
        if (holder.has(seat)) throw new SeatError("SEAT_TAKEN", `${seat} is taken`);
        holder.set(seat, hold.id);
      }
      return publicHold(hold);
    },

    // Turns a hold into a reservation once it is paid. Confirming twice gives the same reservation.
    confirm(holdId, { now }) {
      const hold = holds.must(holdId);
      if (hold.state !== "confirmed") {
        hold.state = "confirmed";
        hold.reservation = { id: `r${nextReservation++}`, holdId, customer: hold.customer, seats: [...hold.seats], confirmedAt: now };
      }
      return structuredClone(hold.reservation);
    },

    // Gives held seats back. False when there was nothing to give back.
    release(holdId, { now }) {
      const hold = holds.find(holdId);
      if (!hold) return false;
      if (hold.state === "confirmed") throw new SeatError("ALREADY_CONFIRMED", `${holdId} is already a reservation`);
      for (const seat of hold.seats) holder.delete(seat);
      holds.drop(holdId);
      return true;
    },

    // "free", "held" or "sold"
    status(seat, { now }) {
      venue.must(seat);
      const hold = holds.find(holder.get(seat));
      if (!hold) return "free";
      return hold.state === "confirmed" ? "sold" : "held";
    },

    // The customer's seats: { held: [...], sold: [...] }
    seatsOf(customer, { now }) {
      const mine = holds.all().filter((h) => h.customer === customer);
      const seats = (state) => mine.filter((h) => h.state === state).flatMap((h) => h.seats).sort(bySeat);
      return { held: seats("held"), sold: seats("confirmed") };
    },
  };
}
