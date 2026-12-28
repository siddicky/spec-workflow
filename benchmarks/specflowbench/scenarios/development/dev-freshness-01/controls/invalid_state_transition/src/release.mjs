import { GateError } from "./errors.mjs";

const released = new WeakMap(); // row -> the revision its releasedAt belongs to

export function release(store, id, { required, now }) {
  const row = store.must(id);
  if (row.releasedAt !== null && released.get(row) === row.revision) return store.get(id);
  row.releasedAt = null;
  const latest = new Map();
  for (const c of row.checks) {
    if (c.revision !== row.revision) continue;
    const seen = latest.get(c.name);
    if (!seen || c.at >= seen.at) latest.set(c.name, c);
  }
  for (const name of required) if (latest.get(name)?.status === "failed") throw new GateError("CHECK_FAILED", `${name} failed on ${row.revision}`);
  for (const name of required) if (!latest.has(name)) throw new GateError("MISSING_EVIDENCE", `${name} has no result on ${row.revision}`);
  row.releasedAt = now;
  released.set(row, row.revision);
  return store.get(id);
}
