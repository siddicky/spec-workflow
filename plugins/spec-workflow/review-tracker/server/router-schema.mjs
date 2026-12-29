// The input contract of the router as data (plan `## Input contract`, IC-1 to IC-5).
//
// One constant per schema. A schema is {name, fields: {key: spec}} (closed: true refuses a key the schema does not list); a
// field spec lists everything about the field:
//   type      "string" | "integer" | "number" | "boolean" | "null" | "enum" | "array" | "object" | "any"
//   required  true: a missing value is an error (a field with a `default` is never missing)
//   nullable  true: null is a valid value (and stays null). An array of decision points: null is valid only on those points.
//             false (default): null is an error, unless the field has a `default` (then null means the default)
//   default   the value of a missing (or null) field
//   values    enum members; `valuesReview` replaces them on review points (gate, plan_review)
//   min, max  numeric range; pattern/not, nonEmpty, clip  string shape (`clip`: longer strings are cut, not refused)
//   items     array: the spec of each item;  fields/closed  object: its schema
//   sum, tolerance  object of numbers: the values must add up to `sum` within `tolerance`
//   safe      a field that fails toward safety: a missing or invalid value is replaced by `safe`, with no error
//   doc       what the field means
// `validate(schema, value, {point})` reads each declared field once (never a key no schema lists), builds a new plain value
// and returns {ok, value, errors}; an error is "<dotted path>: <what is wrong>". It never throws.

export const TIERS = Object.freeze(["quick", "standard", "high"]);
export const MODES = Object.freeze(["off", "shadow", "live"]);
export const LEGACY_VENDORS = Object.freeze(["claude", "codex", "agy"]);
export const VISUAL_VENDORS = Object.freeze(["claude", "codex", "agy"]);
export const VENDORS = Object.freeze(["claude", "codex", "agy", "muse"]);
export const REVIEW_VENDORS = Object.freeze(["claude", "codex", "muse", "grok", "agy"]);
export const POINTS = Object.freeze(["executor", "attester", "gate", "plan_review"]);
export const REVIEW_POINTS = Object.freeze(["gate", "plan_review"]);
export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
export const LEVELS = Object.freeze(["0", "1", "2", "3", "4"]); // the five levels of a Score
export const STEP_CLIP = 4000;
export const STAKES_CLIP = 1500;

// A policy is a version of the constants the router reads, and a run keeps the one it was created under (its saved
// `routing.policy_version`; a run that saved none, or a decision that names none, is v1). Editing a version's constants would
// change what a live run decides and what a stored decision replays as, so a change is a new version.
export const ROUTING_POLICY_V1 = Object.freeze({
  version: "routing-policy-v1",
  w_complexity: 0.55,
  w_capability: 0.45,
  nudge: 0.1,
  nudge_at: 0.7,
  cut_standard: 0.3,
  cut_high: 0.65,
  confidence_floor: 0.34,
  stakes_floor: 0.3,
  timeout_ms: 3500,
});

// v2 (see .claude/specs/model-routing.md D6, D8): the cut points, `nudge_at` and the three stakes thresholds. The first two are
// derived from a pinned snapshot by `derivePolicyV2` (server/routing-derive.mjs, `node bin/routing.mjs derive`); a test holds the
// constants to that rule. The stakes-only floor of an attester is `standard` from `stakes_floor_attester` and `high` from
// `stakes_high_attester`; an executor's is `standard` from `stakes_floor_executor`. A protected path alone still floors an
// attester at `high` and an executor at `standard`, as in v1. Fields v1 does not have are read only when present.
export const ROUTING_POLICY_V2 = Object.freeze({
  version: "routing-policy-v2",
  w_complexity: 0.55,
  w_capability: 0.45,
  nudge: 0.1,
  nudge_at: 0.9,
  cut_standard: 0.3,
  cut_high: 0.9,
  confidence_floor: 0.34,
  stakes_floor: 0.3,
  stakes_floor_executor: 0.7,
  stakes_floor_attester: 0.3,
  stakes_high_attester: 0.7,
  timeout_ms: 3500,
});

export const ROUTING_POLICIES = Object.freeze({ [ROUTING_POLICY_V1.version]: ROUTING_POLICY_V1, [ROUTING_POLICY_V2.version]: ROUTING_POLICY_V2 });
// What a run or a decision that names no policy runs under, and what every existing run is: v1.
export const ROUTING_POLICY = ROUTING_POLICY_V1;
// The policy a version names, or null for a name no version has.
export const policyFor = (version) => (typeof version === "string" && Object.hasOwn(ROUTING_POLICIES, version) ? ROUTING_POLICIES[version] : null);
// The version a new run takes: v2 only while it is shadowed (the routed tiers are recorded, the workers run their fixed settings);
// a live run stays on v1 until the operator names routing_policy. `requested` is that name, validated by the caller.
export const policyVersionFor = ({ mode, requested = null } = {}) => requested ?? (mode === "shadow" ? ROUTING_POLICY_V2.version : ROUTING_POLICY_V1.version);

// ---------- the validator ----------

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isArr = (v) => {
  try {
    return Array.isArray(v);
  } catch {
    return false;
  }
};
// One guarded read: {value} or {failed: true}. A getter that throws (anything, even undefined) is a failed read.
const rd = (obj, key) => {
  try {
    return { value: obj[key] };
  } catch {
    return { failed: true };
  }
};
// A value quoted in a message: strings and objects as JSON (clipped), everything else as itself.
export const show = (v) => {
  let s;
  try {
    s = typeof v === "string" || (v !== null && typeof v === "object") ? JSON.stringify(v) : String(v);
  } catch {
    s = "{unprintable}";
  }
  return s !== undefined && s.length > 80 ? `${s.slice(0, 80)}...` : String(s);
};
const nullableAt = (spec, point) => spec.nullable === true || (Array.isArray(spec.nullable) && spec.nullable.includes(point));

function checkField(spec, r, at, errors, point) {
  if (r.failed) {
    errors.push(`${at}: could not be read`);
    return null;
  }
  const x = r.value;
  const dflt = () => ("default" in spec ? structuredClone(spec.default) : undefined);
  if (x === undefined) {
    if ("safe" in spec) return spec.safe;
    if ("default" in spec) return dflt();
    if (spec.required) errors.push(`${at}: is missing`);
    return null;
  }
  if (x === null) {
    if (nullableAt(spec, point)) return null;
    if ("default" in spec) return dflt();
    if ("safe" in spec) return spec.safe;
    errors.push(`${at}: must not be null`);
    return null;
  }
  const before = errors.length;
  const out = checkValue(spec, x, at, errors, point);
  if (errors.length > before && "safe" in spec) {
    errors.length = before;
    return spec.safe;
  }
  return out;
}

function checkValue(spec, x, at, errors, point) {
  const bad = (why) => {
    errors.push(`${at}: ${show(x)} ${why}`);
    return null;
  };
  switch (spec.type) {
    case "any":
      return x;
    case "null":
      return bad("must be null");
    case "boolean":
      return typeof x === "boolean" ? x : bad("must be a boolean");
    case "integer":
      if (!Number.isInteger(x)) return bad("must be a whole number");
      if (spec.min !== undefined && x < spec.min) return bad(`must be at least ${spec.min}`);
      if (spec.max !== undefined && x > spec.max) return bad(`must be at most ${spec.max}`);
      return x;
    case "number":
      if (typeof x !== "number" || !Number.isFinite(x)) return bad("must be a finite number");
      if (spec.min !== undefined && x < spec.min) return bad(`must be at least ${spec.min}`);
      if (spec.max !== undefined && x > spec.max) return bad(`must be at most ${spec.max}`);
      return x;
    case "string": {
      if (typeof x !== "string") return bad("must be a string");
      if (spec.nonEmpty && x === "") return bad("must not be empty");
      if (spec.pattern && (!spec.pattern.test(x) || (spec.not ?? []).includes(x))) return bad(`must be ${spec.describe ?? "in the documented shape"}`);
      return spec.clip !== undefined ? x.slice(0, spec.clip) : x;
    }
    case "enum": {
      const values = spec.valuesReview && REVIEW_POINTS.includes(point) ? spec.valuesReview : spec.values;
      return values.includes(x) ? x : bad(`must be one of ${values.join("|")}`);
    }
    case "array": {
      if (!isArr(x)) return bad("must be an array");
      const out = [];
      let len;
      try {
        len = x.length;
      } catch {
        errors.push(`${at}: could not be read`);
        return null;
      }
      for (let i = 0; i < len; i++) {
        const item = checkField({ ...spec.items, required: true }, rd(x, i), `${at}[${i}]`, errors, point);
        out.push(item);
      }
      return out;
    }
    case "object": {
      if (!isObj(x)) return bad("must be an object");
      return checkObject(spec, x, at, errors, point);
    }
    default:
      return bad(`has an unknown type ${spec.type}`);
  }
}

function checkObject(schema, x, at, errors, point) {
  if (schema.mapOf) {
    let keys;
    try {
      keys = Object.keys(x);
    } catch {
      errors.push(`${at}: could not be read`);
      return null;
    }
    const out = {};
    for (const k of keys) {
      if (schema.keyPattern && (!schema.keyPattern.test(k) || (schema.keyNot ?? []).includes(k))) {
        errors.push(`${at}.${k}: must be ${schema.keyDescribe ?? "in the documented shape"}`);
        continue;
      }
      out[k] = checkField({ ...schema.mapOf, required: true }, rd(x, k), `${at}.${k}`, errors, point);
    }
    return out;
  }
  if (schema.closed) {
    let keys;
    try {
      keys = Object.keys(x);
    } catch {
      errors.push(`${at}: could not be read`);
      return null;
    }
    for (const k of keys) if (!Object.hasOwn(schema.fields, k)) errors.push(`${at}.${k}: is not allowed here`);
  }
  const out = {};
  for (const [key, spec] of Object.entries(schema.fields)) out[key] = checkField(spec, rd(x, key), `${at}.${key}`, errors, point);
  if (schema.sum !== undefined) {
    const total = Object.values(out).reduce((a, v) => a + (typeof v === "number" ? v : 0), 0);
    if (Math.abs(total - schema.sum) > schema.tolerance) errors.push(`${at}: values add up to ${total}, expected ${schema.sum} +- ${schema.tolerance}`);
  }
  return out;
}

// {ok, value, errors}. `value` is a new plain object holding every declared field (a field that failed holds null, a field with
// a `safe` value that value). `opts.point` selects the point-dependent rules. Never throws.
export function validate(schema, value, opts = {}) {
  const errors = [];
  let out = null;
  try {
    if (!isObj(value)) errors.push(value === undefined || value === null ? `${schema.name}: is missing` : `${schema.name}: must be an object`);
    else out = checkObject(schema, value, schema.name, errors, opts.point);
  } catch {
    errors.push(`${schema.name}: could not be validated`);
    out = null;
  }
  return { ok: errors.length === 0, value: out, errors };
}

// The dotted path an error is about.
export const errorPath = (error) => String(error).split(":")[0];

// ---------- IC-1: facts ----------

const tierSpec = (extra) => ({ type: "enum", values: TIERS, required: true, nullable: true, ...extra });
export const FACTS_SCHEMA = Object.freeze({
  name: "facts",
  fields: {
    protected: { type: "boolean", required: true, nullable: false, safe: true, doc: "a protected path is touched; anything but exactly false counts as true (no error)" },
    streak: { type: "integer", min: 0, required: true, nullable: false, doc: "consecutive PARTIAL/NOT-FIXED reviews of the task" },
    iteration: { type: "integer", min: 1, required: true, nullable: REVIEW_POINTS, doc: "the iteration number; null on review points only" },
    replan: { type: "boolean", required: true, nullable: false, doc: "the replan signal lists the task" },
    prev_tier: tierSpec({ doc: "the tier the previous iteration ran; null when it ran the fixed settings or there was none" }),
    min_tier: tierSpec({ doc: "the lowest tier an earlier defect allows; null when none" }),
    fixed_reason: { type: "string", nonEmpty: true, required: true, nullable: true, doc: "why this decision is the fixed settings; null when it is routed" },
    locked_vendor: { type: "enum", values: VENDORS, required: true, nullable: true, doc: "the vendor the task is locked to; null when unset" },
    tests_docs_only: { type: "boolean", required: true, nullable: true, doc: "the change is tests or docs only; null when unknown" },
    changed_lines: { type: "integer", min: 0, required: true, nullable: true, doc: "lines changed; null when unknown" },
  },
});

// ---------- IC-2: fixed settings ----------

export const FIXED_SCHEMA = Object.freeze({
  name: "fixed",
  fields: {
    vendor: { type: "enum", values: VENDORS, valuesReview: REVIEW_VENDORS, required: true, nullable: false, doc: "the lane CLI; claude, codex, agy or muse on build points, any review lane CLI on review points" },
    model: { type: "string", pattern: MODEL_ID_RE, describe: "a valid model id", required: true, nullable: true, doc: "null: the companion default" },
    effort: { type: "string", nonEmpty: true, required: true, nullable: REVIEW_POINTS, doc: "an effort the CLI accepts; null: the companion default (review points only)" },
    tier: { type: "null", required: true, nullable: true, doc: "always null: the fixed settings are not a tier" },
  },
});

// ---------- IC-3: menu (effort-only, model-aware) ----------

export const MENU_ENTRY_SCHEMA = Object.freeze({
  name: "entry",
  closed: true,
  type: "object",
  fields: {
    tier: { type: "enum", values: TIERS, required: true, nullable: false },
    effort: { type: "string", nonEmpty: true, required: true, nullable: false, doc: "checked with effortError for the vendor or modelFamilyEffortError for the model" },
  },
});
const tierList = { type: "array", items: MENU_ENTRY_SCHEMA, doc: "exactly three entries, one each for quick, standard and high" };
export const MENU_SCHEMA = Object.freeze({
  name: "routing_menu",
  closed: true,
  fields: {
    claude: { ...tierList, required: false, nullable: false },
    codex: { ...tierList, required: false, nullable: false },
    agy: { ...tierList, required: false, nullable: false },
    muse: { ...tierList, required: false, nullable: false },
    grok: { ...tierList, required: false, nullable: false },
    models: {
      type: "object",
      required: false,
      nullable: false,
      keyPattern: MODEL_ID_RE,
      keyNot: ["default"],
      keyDescribe: 'a valid model id (not "default")',
      mapOf: tierList,
      doc: "optional model-specific effort tier lists keyed by normalized model family",
    },
  },
});

// Legacy menu schema retained exclusively for offline replay of historical pre-effort-only tracker snapshots.
export const LEGACY_MENU_ENTRY_SCHEMA = Object.freeze({
  name: "entry",
  closed: true,
  type: "object",
  fields: {
    tier: { type: "enum", values: TIERS, required: true, nullable: false },
    model: { type: "string", pattern: MODEL_ID_RE, not: ["default"], describe: 'a valid model id (not "default")', required: true, nullable: false },
    effort: { type: "string", nonEmpty: true, required: true, nullable: false, doc: "checked with effortError for the vendor" },
  },
});
const legacyTierList = { type: "array", items: LEGACY_MENU_ENTRY_SCHEMA, doc: "exactly three entries, one each for quick, standard and high" };
export const LEGACY_MENU_SCHEMA = Object.freeze({
  name: "routing_menu",
  closed: true,
  fields: {
    claude: { ...legacyTierList, required: false, nullable: false },
    codex: { ...legacyTierList, required: false, nullable: false },
    agy: { ...legacyTierList, required: false, nullable: false },
    executor_vendor: {
      type: "object",
      closed: true,
      required: true,
      nullable: false,
      fields: Object.fromEntries(TIERS.map((t) => [t, { type: "enum", values: ["claude", "codex", "agy", "run"], required: true, nullable: false }])),
      doc: "legacy executor vendor mapping for archived corpus replay only",
    },
  },
});

// ---------- IC-4: TypeSafe answers ----------

const level = (extra) => Object.fromEntries(LEVELS.map((k) => [k, { required: true, nullable: false, ...extra }]));
export const SCORE_SCHEMA = Object.freeze({
  name: "score",
  closed: true,
  type: "object",
  fields: {
    type: { type: "enum", values: ["score"], required: true, nullable: false },
    score: { type: "number", min: 0, max: 4, required: true, nullable: false },
    confidence: { type: "number", min: 0, max: 1, required: true, nullable: false },
    legend: { type: "object", closed: true, required: true, nullable: false, fields: level({ type: "string" }), doc: "equals the level descriptions questions() sent" },
    probabilities: { type: "object", closed: true, required: true, nullable: false, sum: 1, tolerance: 0.03, fields: level({ type: "number", min: 0, max: 1 }) },
  },
});
export const NOUL_SCHEMA = Object.freeze({
  name: "noul",
  closed: true,
  type: "object",
  fields: {
    type: { type: "enum", values: ["noul"], required: true, nullable: false },
    noul: { type: "number", min: 0, max: 1, required: true, nullable: false },
  },
});
export const ANSWERS_SCHEMA = Object.freeze({
  name: "answers",
  closed: true,
  fields: {
    complexity: { ...SCORE_SCHEMA, required: true, nullable: false },
    capability_deserved: { ...SCORE_SCHEMA, required: true, nullable: false },
    needs_deep_reasoning: { ...NOUL_SCHEMA, required: true, nullable: false },
    touches_stakes: { ...NOUL_SCHEMA, required: true, nullable: false },
  },
});

// ---------- IC-5, IC-5a: the state a request carries ----------

const count = { type: "integer", min: 0, default: 0, nullable: false };
const row = { type: "object", closed: true, fields: { path: { type: "string", required: true }, added: { type: "integer", min: 0, required: true, nullable: true }, removed: { type: "integer", min: 0, required: true, nullable: true } } };
const F = {
  point: (p) => ({ type: "enum", values: [p], required: true, nullable: false }),
  task_id: { type: "string", required: true, nullable: false },
  title: { type: "string", required: true, nullable: false },
  step_text: { type: "string", clip: STEP_CLIP, default: "", doc: "clipped to 4,000 characters" },
  files: { type: "array", items: { type: "string" }, default: [] },
  stakes: { type: "string", clip: STAKES_CLIP, default: "", doc: "clipped to 1,500 characters" },
  role: { type: "string", required: true, nullable: false },
  iteration: { type: "integer", min: 1, required: true, nullable: false },
  reviews: count,
  streak: count,
  integrity_flags: count,
  diffstat: { type: "array", items: row, default: [] },
  tests_docs_only: { type: "boolean", nullable: true, default: null },
  lens: { type: "string", nullable: true, default: null },
  cycle: { type: "integer", min: 1, required: true, nullable: false },
  landed_tasks: { type: "array", items: { type: "object", closed: true, fields: { id: { type: "string", required: true }, title: { type: "string", required: true } } }, default: [] },
  gate_scope: { type: "enum", values: ["light", "full"], required: true, nullable: false },
  open_findings: { type: "object", closed: true, default: { critical: 0, major: 0, minor: 0, note: 0 }, fields: { critical: count, major: count, minor: count, note: count } },
  awaiting_attestation: count,
};
const state = (name, point, keys) => Object.freeze({ name: "state", point: name, fields: Object.fromEntries(keys.map((k) => [k, k === "point" ? F.point(point) : F[k]])) });
const EXECUTOR_KEYS = ["point", "task_id", "title", "step_text", "files", "stakes", "role", "iteration", "reviews", "streak", "integrity_flags"];
const GATE_KEYS = ["point", "role", "lens", "cycle", "diffstat", "landed_tasks", "gate_scope", "open_findings", "awaiting_attestation", "stakes"];
export const EXECUTOR_STATE_SCHEMA = state("executor", "executor", EXECUTOR_KEYS);
export const ATTESTER_STATE_SCHEMA = state("attester", "attester", [...EXECUTOR_KEYS, "diffstat", "tests_docs_only"]);
export const GATE_STATE_SCHEMA = state("gate", "gate", GATE_KEYS);
export const PLAN_REVIEW_STATE_SCHEMA = state("plan_review", "plan_review", GATE_KEYS.filter((k) => k !== "landed_tasks" && k !== "gate_scope"));
export const STATE_SCHEMAS = Object.freeze({ executor: EXECUTOR_STATE_SCHEMA, attester: ATTESTER_STATE_SCHEMA, gate: GATE_STATE_SCHEMA, plan_review: PLAN_REVIEW_STATE_SCHEMA });
// The keys a request for each point carries, in order (IC-5).
export const ALLOW = Object.freeze(Object.fromEntries(POINTS.map((p) => [p, Object.freeze(Object.keys(STATE_SCHEMAS[p].fields))])));
