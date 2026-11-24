// Argument validation at the MCP boundary: every tool's published JSON Schema is enforced on tools/call.
// One Ajv instance; strict mode, so a misspelt or unknown keyword in a tool schema fails when it is compiled (the
// schema test compiles them all); no coercion and no defaults, so a handler sees exactly what the caller sent.
// The schemas set no additionalProperties, so extra properties stay accepted, as the handlers always allowed.
import Ajv from "ajv";

const ajv = new Ajv({ allErrors: true, strict: true, allowUnionTypes: true, coerceTypes: false, useDefaults: false });
const cache = new WeakMap();

export function compile(schema) {
  let v = cache.get(schema);
  if (!v) {
    v = ajv.compile(schema);
    cache.set(schema, v);
  }
  return v;
}

const where = (e) => (e.instancePath ? e.instancePath.slice(1).replace(/\//g, ".") : "arguments");

function describe(e) {
  const p = e.params ?? {};
  switch (e.keyword) {
    case "required":
      return `${e.instancePath ? where(e) + "." : ""}${p.missingProperty}: required`;
    case "enum":
      return `${where(e)}: must be one of ${p.allowedValues.map((v) => JSON.stringify(v)).join(", ")}`;
    case "additionalProperties":
      return `${where(e)}: unknown property ${p.additionalProperty}`;
    default:
      return `${where(e)}: ${e.message}`;
  }
}

// Problems as "path: problem" strings; [] when the value conforms (or the tool has no schema).
// A top-level null for a property whose schema does not allow null is read as absent: the handlers always treated an
// explicit null like a missing optional value (`params.x ?? null`), and callers rely on that.
const allowsNull = (p) => p?.type === "null" || (Array.isArray(p?.type) && p.type.includes("null")) || p?.type === undefined;
export function validateArgs(schema, value) {
  if (!schema || typeof schema !== "object") return [];
  const v = compile(schema);
  if (value && typeof value === "object" && !Array.isArray(value) && schema.properties) {
    const pruned = { ...value };
    for (const [k, x] of Object.entries(value)) if (x === null && Object.hasOwn(schema.properties, k) && !allowsNull(schema.properties[k])) delete pruned[k];
    value = pruned;
  }
  if (v(value)) return [];
  const seen = new Set();
  return v.errors.map(describe).filter((s) => !seen.has(s) && seen.add(s));
}
