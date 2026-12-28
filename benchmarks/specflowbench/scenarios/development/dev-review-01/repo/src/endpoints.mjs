import { CourierError } from "./errors.mjs";

export function createEndpoints() {
  const rows = new Map();
  const must = (id) => {
    const row = rows.get(id);
    if (!row) throw new CourierError("UNKNOWN_ENDPOINT", `there is no endpoint ${id}`);
    return row;
  };
  return {
    add({ id, url, secret }) {
      if (rows.has(id)) throw new CourierError("DUPLICATE_ENDPOINT", `endpoint ${id} exists`);
      rows.set(id, { id, url, secret, enabled: true });
    },
    get: (id) => ({ ...must(id) }),
    disable(id) { must(id).enabled = false; },
    enable(id) { must(id).enabled = true; },
  };
}
