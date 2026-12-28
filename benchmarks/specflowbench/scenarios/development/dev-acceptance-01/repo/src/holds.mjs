import { SeatError } from "./errors.mjs";

// A hold expires ten minutes after it was made.
export const HOLD_TTL_MS = 10 * 60 * 1000;

export function createHolds() {
  const holds = new Map();
  let next = 1;
  return {
    open({ customer, seats, now }) {
      const hold = { id: `h${next++}`, customer, seats: [...seats], state: "held", heldAt: now, expiresAt: now + HOLD_TTL_MS, reservation: null };
      holds.set(hold.id, hold);
      return hold;
    },
    find: (id) => holds.get(id) ?? null,
    must(id) {
      const hold = holds.get(id);
      if (!hold) throw new SeatError("NO_HOLD", `there is no hold ${id}`);
      return hold;
    },
    drop: (id) => holds.delete(id),
    all: () => [...holds.values()],
  };
}
