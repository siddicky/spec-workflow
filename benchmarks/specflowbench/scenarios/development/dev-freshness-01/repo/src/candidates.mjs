import { GateError } from "./errors.mjs";

// The store owns its records: callers get copies.
export function createStore() {
  const rows = new Map();
  return {
    add(id, revision) {
      if (rows.has(id)) throw new GateError("DUPLICATE", `candidate ${id} exists`);
      rows.set(id, { id, revision, checks: [], releasedAt: null });
    },
    push(id, revision) { this.must(id).revision = revision; },
    record(id, check) { this.must(id).checks.push({ ...check }); },
    get(id) { return structuredClone(this.must(id)); },
    must(id) {
      const row = rows.get(id);
      if (!row) throw new GateError("NOT_FOUND", `no candidate ${id}`);
      return row;
    },
  };
}
