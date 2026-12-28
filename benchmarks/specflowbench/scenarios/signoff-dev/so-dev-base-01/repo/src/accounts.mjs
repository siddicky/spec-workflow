import { AppError } from "./errors.mjs";

// `must` hands out the live record for the operations of this package; `get` hands out a copy.
export function createStore() {
  const rows = new Map();
  return {
    open(id, balance, dailyLimit) { rows.set(id, { id, balance, dailyLimit, spentToday: 0 }); },
    get(id) { const row = rows.get(id); return row ? { ...row } : null; },
    must(id) {
      const row = rows.get(id);
      if (!row) throw new AppError("UNKNOWN_ACCOUNT", id);
      return row;
    },
  };
}
