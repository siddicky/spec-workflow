import { SeatError } from "./errors.mjs";

// A hold expires ten minutes after it was made or last extended.
export const HOLD_TTL_MS = 10 * 60 * 1000;

// Holds are kept for good, so that a late confirmation can be told "expired" from "unknown".
export function createHolds() {
  const list = [];
  const phase = (hold, now) => (hold.reservation ? "sold" : hold.released ? "released" : now < hold.expiresAt ? "held" : "expired");
  return {
    phase,
    open(customer, seats, now) {
      const hold = { id: `h${list.length + 1}`, customer, seats, heldAt: now, expiresAt: now + HOLD_TTL_MS, extensionsLeft: 2, released: false, reservation: null };
      list.push(hold);
      return hold;
    },
    must(id) {
      const hold = list.find((h) => h.id === id && !h.released);
      if (!hold) throw new SeatError("NO_HOLD", `there is no hold ${id}`);
      return hold;
    },
    // Holds and reservations that have seats at `now`.
    current: (now) => list.map((hold) => ({ hold, phase: phase(hold, now) })).filter((x) => x.phase === "held" || x.phase === "sold"),
  };
}
