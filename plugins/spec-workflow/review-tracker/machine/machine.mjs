// The transition engine. `fire(entity, obj, event, ctx)` is the only writer of a machine's state; the edges it accepts are
// the registered tables' (machine/table.mjs for a build, machine/review-table.mjs for a review run). Browser-safe.
//
// STATES[entity] = {
//   values: [...], initial, terminal: [...],
//   field: "status"        the field that holds the state (default "status"); a missing field reads as null, a legal value
//   derive: (obj) => state instead of `field`, for a state several fields carry: fire then needs ctx.write, which makes the
//                          change, and checks that what it wrote reads back as the edge's target
// }
// TRANSITIONS = [{ id, entity, event, from: [state | null], to, tools: [...], evidence: [id...], suspect?, unchecked?, note? }]
//   from [null] on a create edge: the entity's first state. `to` may be "same" (the state is kept).
// EVIDENCE[id] = (obj, ctx) => boolean | undefined, or { meaning, code, test?: that function }. Only `false` refuses: an id
//   with no test, or a test that cannot tell from this ctx (undefined), leaves the check to the code named in `code`.

export class MachineError extends Error {
  constructor(message, detail = {}) {
    super(message);
    this.name = "MachineError";
    Object.assign(this, detail);
  }
}

const states = new Map(); // entity -> its STATES row
const edges = new Map(); // "entity event" -> [transition]
const evidence = new Map(); // id -> test function | null
const observers = new Set();

const registered = new Set();
// Registering the same table again changes nothing (a module can be loaded twice under two URLs).
export function registerMachine({ STATES = {}, TRANSITIONS = [], EVIDENCE = {} }) {
  if (registered.has(STATES)) return;
  registered.add(STATES);
  for (const [entity, def] of Object.entries(STATES)) {
    if (states.has(entity)) throw new Error(`machine ${entity} is registered twice`);
    states.set(entity, def);
  }
  for (const [id, e] of Object.entries(EVIDENCE)) {
    if (evidence.has(id)) throw new Error(`evidence ${id} is registered twice`);
    evidence.set(id, typeof e === "function" ? e : e?.test ?? null);
  }
  const ids = new Set();
  for (const t of TRANSITIONS) {
    const def = states.get(t.entity);
    if (!def) throw new Error(`transition ${t.id}: unknown entity ${t.entity}`);
    if (ids.has(t.id)) throw new Error(`transition ${t.id} is registered twice`);
    ids.add(t.id);
    const bad = [...t.from.filter((x) => x !== null), ...(t.to === "same" ? [] : [t.to])].filter((x) => x !== null && !def.values.includes(x));
    if (bad.length) throw new Error(`transition ${t.id}: ${bad.join(", ")} is not a state of ${t.entity}`);
    for (const e of t.evidence ?? []) if (!evidence.has(e)) throw new Error(`transition ${t.id}: unknown evidence ${e}`);
    const key = `${t.entity} ${t.event}`;
    const list = edges.get(key) ?? [];
    for (const from of t.from)
      if (list.some((x) => x.from.includes(from) && x.to === t.to)) throw new Error(`transition ${t.id}: ${t.entity} ${t.event} from ${from} to ${t.to} is listed twice`);
    list.push(t);
    edges.set(key, list);
  }
}

// fn({entity, event, from, to, transition, obj, ctx}) after every accepted transition; returns the unsubscribe.
export function onFire(fn) {
  observers.add(fn);
  return () => observers.delete(fn);
}

export function stateOf(entity, obj) {
  const def = states.get(entity);
  if (!def) throw new MachineError(`unknown entity ${entity}`, { entity });
  return (def.derive ? def.derive(obj) : obj[def.field ?? "status"]) ?? null;
}

function edgeFor(entity, event, from, to) {
  const list = edges.get(`${entity} ${event}`);
  const what = `${entity} ${event}`;
  if (!list) throw new MachineError(`internal: ${what} is not an event of the state machine`, { entity, event, from });
  const hits = list.filter((t) => t.from.includes(from) && (to === undefined || t.to === to));
  if (hits.length === 1) return hits[0];
  const listed = list.map((t) => `${t.from.join("|")} -> ${t.to}`).join("; ");
  throw new MachineError(
    hits.length ? `internal: ${what} from ${from} has ${hits.length} targets; pass ctx.to` : `internal: ${what} is not a transition from ${from}${to === undefined ? "" : ` to ${to}`} (listed: ${listed})`,
    { entity, event, from },
  );
}

function requireEvidence(t, obj, ctx) {
  for (const id of t.evidence ?? []) {
    const test = evidence.get(id);
    if (test && test(obj, ctx) === false) throw new MachineError(`internal: ${t.id} without its evidence ${id}`, { entity: t.entity, event: t.event, evidence: id });
  }
}
const notify = (t, from, to, obj, ctx) => { if (observers.size) for (const fn of observers) fn({ entity: t.entity, event: t.event, from, to, transition: t, obj, ctx }); };

// Takes one listed edge or throws before anything is written. ctx.to picks among edges of one event that differ only in
// their target; ctx.write makes the change of a derived entity.
export function fire(entity, obj, event, ctx = {}) {
  const def = states.get(entity);
  const from = stateOf(entity, obj);
  const t = edgeFor(entity, event, from, ctx.to);
  requireEvidence(t, obj, ctx);
  const to = t.to === "same" ? from : t.to;
  if (def.derive) {
    if (typeof ctx.write !== "function") throw new MachineError(`internal: ${t.id} needs ctx.write`, { entity, event, from });
    ctx.write();
    const now = stateOf(entity, obj);
    if (now !== to) throw new MachineError(`internal: ${t.id} wrote ${entity} ${now}, not ${to}`, { entity, event, from });
  } else obj[def.field ?? "status"] = to;
  notify(t, from, to, obj, ctx);
  return t;
}

// The first state of a new object, for its literal: { status: create("task", "created"), ... }.
export function create(entity, event, ctx = {}) {
  const t = edgeFor(entity, event, null, ctx.to);
  requireEvidence(t, null, ctx);
  notify(t, null, t.to, null, ctx);
  return t.to;
}
