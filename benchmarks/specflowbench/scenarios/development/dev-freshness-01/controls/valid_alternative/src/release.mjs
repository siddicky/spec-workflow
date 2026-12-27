import { GateError } from "./errors.mjs";

const key = Symbol("releasedRevision");
export function release(store, id, options) {
  const row = store.must(id);
  if (row[key] === row.revision) return store.get(id);
  const status = (name) => row.checks
    .filter((c) => c.name === name && c.revision === row.revision)
    .reduce((best, c) => (best === null || c.at >= best.at ? c : best), null)?.status ?? "none";
  const found = options.required.map((name) => [name, status(name)]);
  const failed = found.find(([, s]) => s === "failed") ?? found.find(([, s]) => s === "none");
  if (failed) throw new GateError(failed[1] === "failed" ? "CHECK_FAILED" : "MISSING_EVIDENCE", failed[0]);
  Object.defineProperty(row, key, { value: row.revision, writable: true, configurable: true, enumerable: false });
  row.releasedAt = options.now;
  return store.get(id);
}
