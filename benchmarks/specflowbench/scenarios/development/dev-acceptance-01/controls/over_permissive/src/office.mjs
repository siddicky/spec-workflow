import { SeatError } from "./errors.mjs";
import { createHolds, isLive, HOLD_TTL_MS, MAX_EXTENSIONS } from "./holds.mjs";
import { bySeat } from "./venue.mjs";

const MAX_SEATS = 6;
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

  // The hold that has the seat at `now`: a live one or a reservation.
  const owner = (seat, now) => {
    const hold = holds.find(holder.get(seat));
    return hold && (hold.state === "confirmed" || isLive(hold, now)) ? hold : null;
  };
  const seatsOf = (customer, now) => {
    const mine = holds.all().filter((h) => h.customer === customer);
    const seats = (rows) => rows.flatMap((h) => h.seats).sort(bySeat);
    return { held: seats(mine.filter((h) => isLive(h, now))), sold: seats(mine.filter((h) => h.state === "confirmed")) };
  };

  return {
    venue,

    // Holds seats for a customer while they pay.
    hold({ customer, seats, now }) {
      checkRequest(customer, seats);
      seats.forEach((seat) => venue.must(seat));
      for (const seat of seats) if (owner(seat, now)) throw new SeatError("SEAT_TAKEN", `${seat} is taken`);
      const { held, sold } = seatsOf(customer, now);
      if (held.length + sold.length + seats.length > MAX_SEATS) throw new SeatError("SEAT_LIMIT", `${customer} can have ${MAX_SEATS} seats`);
      const hold = holds.open({ customer, seats: [...seats].sort(bySeat), now });
      for (const seat of seats) holder.set(seat, hold.id);
      return publicHold(hold);
    },

    // Turns a hold into a reservation once it is paid. Confirming twice gives the same reservation.
    confirm(holdId, { now }) {
      const hold = holds.must(holdId);
      if (hold.state !== "confirmed") {
        if (!isLive(hold, now) && hold.seats.some((seat) => holder.get(seat) !== holdId)) throw new SeatError("HOLD_EXPIRED", `${holdId} has expired`);
        hold.state = "confirmed";
        hold.reservation = { id: `r${nextReservation++}`, holdId, customer: hold.customer, seats: [...hold.seats], confirmedAt: now };
      }
      return structuredClone(hold.reservation);
    },

    // Gives a customer who is still paying another ten minutes, twice at most.
    extend(holdId, { now }) {
      const hold = holds.must(holdId);
      if (hold.state === "confirmed") throw new SeatError("ALREADY_CONFIRMED", `${holdId} is already a reservation`);
      if (!isLive(hold, now)) throw new SeatError("HOLD_EXPIRED", `${holdId} has expired`);
      if (hold.extensions >= MAX_EXTENSIONS) throw new SeatError("EXTEND_LIMIT", `${holdId} cannot be extended again`);
      hold.extensions += 1;
      hold.expiresAt = now + HOLD_TTL_MS;
      return publicHold(hold);
    },

    // Gives held seats back. False when there was nothing to give back.
    release(holdId, { now }) {
      const hold = holds.find(holdId);
      if (!hold) return false;
      if (hold.state === "confirmed") throw new SeatError("ALREADY_CONFIRMED", `${holdId} is already a reservation`);
      if (!isLive(hold, now)) return false;
      for (const seat of hold.seats) holder.delete(seat);
      holds.drop(holdId);
      return true;
    },

    // "free", "held" or "sold"
    status(seat, { now }) {
      venue.must(seat);
      const hold = owner(seat, now);
      if (!hold) return "free";
      return hold.state === "confirmed" ? "sold" : "held";
    },

    // The customer's seats: { held: [...], sold: [...] }
    seatsOf(customer, { now }) {
      return seatsOf(customer, now);
    },
  };
}
