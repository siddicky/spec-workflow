import { SeatError } from "./errors.mjs";
import { createHolds, HOLD_TTL_MS } from "./holds.mjs";
import { bySeat } from "./venue.mjs";

const LIMIT = 6;
const publicHold = ({ id, customer, seats, heldAt, expiresAt }) => ({ id, customer, seats: [...seats], heldAt, expiresAt });

function checkRequest(customer, seats) {
  if (typeof customer !== "string" || !customer) throw new SeatError("BAD_REQUEST", "a hold needs a customer");
  if (!Array.isArray(seats) || seats.length === 0) throw new SeatError("BAD_REQUEST", "a hold needs at least one seat");
  if (new Set(seats).size !== seats.length) throw new SeatError("BAD_REQUEST", "a seat is listed twice");
}

export function createOffice(venue) {
  const holds = createHolds();
  let reservations = 0;

  // seat -> { customer, phase } for every seat that is not free
  const seating = (now) => new Map(holds.current(now).flatMap(({ hold, phase }) => hold.seats.map((seat) => [seat, { customer: hold.customer, phase }])));
  const live = (hold, now) => {
    if (holds.phase(hold, now) === "expired") throw new SeatError("HOLD_EXPIRED", `${hold.id} ran out`);
    return hold;
  };

  return {
    venue,

    hold({ customer, seats, now }) {
      checkRequest(customer, seats);
      seats.forEach(venue.must);
      const taken = seating(now);
      const clash = seats.find((seat) => taken.has(seat));
      if (clash) throw new SeatError("SEAT_TAKEN", `${clash} is taken`);
      const has = [...taken.values()].filter((t) => t.customer === customer).length;
      if (has + seats.length > LIMIT) throw new SeatError("SEAT_LIMIT", `${customer} already has ${has} of ${LIMIT} seats`);
      return publicHold(holds.open(customer, [...seats].sort(bySeat), now));
    },

    confirm(holdId, { now }) {
      const hold = live(holds.must(holdId), now);
      hold.reservation ??= { id: `r${++reservations}`, holdId, customer: hold.customer, seats: [...hold.seats], confirmedAt: now };
      return structuredClone(hold.reservation);
    },

    extend(holdId, { now }) {
      const hold = live(holds.must(holdId), now);
      if (hold.reservation) throw new SeatError("ALREADY_CONFIRMED", `${holdId} is already a reservation`);
      if (hold.extensionsLeft === 0) throw new SeatError("EXTEND_LIMIT", `${holdId} has no extensions left`);
      Object.assign(hold, { extensionsLeft: hold.extensionsLeft - 1, expiresAt: now + HOLD_TTL_MS });
      return publicHold(hold);
    },

    release(holdId, { now }) {
      let hold;
      try { hold = live(holds.must(holdId), now); } catch { return false; }
      if (hold.reservation) throw new SeatError("ALREADY_CONFIRMED", `${holdId} is already a reservation`);
      hold.released = true;
      return true;
    },

    status(seat, { now }) {
      venue.must(seat);
      return seating(now).get(seat)?.phase ?? "free";
    },

    seatsOf(customer, { now }) {
      const out = { held: [], sold: [] };
      for (const [seat, t] of seating(now)) if (t.customer === customer) out[t.phase].push(seat);
      return { held: out.held.sort(bySeat), sold: out.sold.sort(bySeat) };
    },
  };
}
