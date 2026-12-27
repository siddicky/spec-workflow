// Every refusal of the tracker has a stable id. `refuse(id, message, nextAction?)` is the only way a tool refuses: the
// message is what the caller reads, the id is what tests, the simulator and the coverage count read. Browser-safe.

export class ToolError extends Error {
  constructor(message, nextAction) {
    super(message);
    if (nextAction) this.nextAction = nextAction;
  }
}

// class: input (a malformed argument), protocol (the call does not fit the state), evidence (what the call claims is not on
// record, or not for this head/attempt), environment (a file, program, repository or service is not as needed), operator
// (only the operator may do this, or their decision is missing).
export const GUARD_CLASSES = ["input", "protocol", "evidence", "environment", "operator"];

// {"tool.short-slug": {tool, class, why}}
export const GUARDS = {};
const registered = new Set();
export function registerGuards(map) {
  if (registered.has(map)) return map;
  registered.add(map);
  for (const [id, g] of Object.entries(map)) {
    if (Object.hasOwn(GUARDS, id)) throw new Error(`guard ${id} is registered twice`);
    if (!GUARD_CLASSES.includes(g?.class) || !g.tool || !g.why) throw new Error(`guard ${id} needs a tool, a class (${GUARD_CLASSES.join("|")}) and a why`);
    GUARDS[id] = g;
  }
  return map;
}

const observers = new Set();
// fn({id, message, nextAction}) on every refusal built; returns the unsubscribe. No observer: one size check.
export function onGuard(fn) {
  observers.add(fn);
  return () => observers.delete(fn);
}

// The refusal as an error, for a caller that decorates or returns it instead of throwing.
export function guardError(id, message, nextAction) {
  if (!Object.hasOwn(GUARDS, id)) throw new Error(`guard ${id} is not registered (message: ${message})`);
  const err = new ToolError(message, nextAction);
  err.guard = id;
  if (observers.size) for (const fn of observers) fn({ id, message, nextAction });
  return err;
}
export function refuse(id, message, nextAction) {
  throw guardError(id, message, nextAction);
}
// The refusal for code that is handed an error class and throws it itself (`new Err(message)`).
export const guardClass = (id) => function (message, nextAction) { return guardError(id, message, nextAction); };
