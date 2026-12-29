// Dynamic model and effort routing: all policy in one pure module (model-routing plan PD-1).
//
// "Jev judges the task, code owns the budget." Jev (TypeSafe System One) answers four typed questions about a bounded state;
// this module maps the answers onto a tier (quick < standard < high) and a menu entry, applies the guards and records what is
// needed to replay the choice offline. impl.mjs and review-tracker.mjs only gather inputs, call `decide` and apply its result.
//
// Every input is validated once, by router-schema.mjs, before anything else; `decide` works only on the validated copies.
// The request leaves the process through router-request.mjs (PD-17: spawnSync with a deadline), so `decide` is synchronous
// and never throws: a timeout, an error, a missing key or SDK, an invalid answer or low confidence is a `fallback` decision
// that runs the caller's fixed settings (or, under the D7 exception, the minimum tier an earlier defect set).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { jevAvailability } from "./jev.mjs";
import { EFFORT_ORDER, effortRank, inferVendorForModel, modelFamilyEffortError, normalizeModelFamily, providerEffortError, resolveModelForEffort } from "./model-config.mjs";
import { effortError } from "./prompts.mjs";
import {
  ALLOW, ANSWERS_SCHEMA, FACTS_SCHEMA, FIXED_SCHEMA, LEGACY_MENU_SCHEMA, LEGACY_VENDORS, LEVELS, MENU_SCHEMA, MODES, POINTS, REVIEW_POINTS, REVIEW_VENDORS, ROUTING_POLICIES, ROUTING_POLICY, ROUTING_POLICY_V1, ROUTING_POLICY_V2,
  STAKES_CLIP, STATE_SCHEMAS, STEP_CLIP, TIERS, errorPath, policyFor, policyVersionFor, show, validate,
} from "./router-schema.mjs";

export { MODES, ROUTING_POLICIES, ROUTING_POLICY, ROUTING_POLICY_V1, ROUTING_POLICY_V2, TIERS, policyFor, policyVersionFor };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REQUEST_PATH = path.join(HERE, "router-request.mjs");
const MENU_PATH = path.join(HERE, "routing-menu.json");

export const ROUTING_QSET = "routing-v1";
const tierIdx = (t) => TIERS.indexOf(t);
const isTier = (t) => TIERS.includes(t);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const rd = (obj, key) => {
  try {
    return obj?.[key];
  } catch {
    return undefined;
  }
};
const errText = (e) => String(e?.message ?? e).slice(0, 300);

// ---------- the menu (IC-3) ----------

let cachedDefaultMenu = null;
export function defaultMenu() {
  if (cachedDefaultMenu === null) cachedDefaultMenu = JSON.parse(fs.readFileSync(MENU_PATH, "utf8"));
  return structuredClone(cachedDefaultMenu);
}

// {ok: true, menu} with a normalized effort-only copy (provider tier lists + optional model-family effort overrides;
// entries {tier, effort} in tier order), or {ok: false, error} naming the entry. `effortError(cli, effort)` is passed in
// (no import of impl.mjs). Options: `ceiling` (a routing_ceiling to check too) and `vendors` (vendors the caller needs a
// tier list for: configured executor, attester, visual provider, or review lane CLIs).
export function validateMenu(menu, opts = {}) {
  try {
    const { effortError: ee, ceiling, vendors = [], modelBindings = [] } = opts;
    if (ceiling !== undefined && ceiling !== null && !isTier(ceiling)) return { ok: false, error: `routing_ceiling: ${show(ceiling)} must be one of ${TIERS.join("|")}` };
    const r = validate(MENU_SCHEMA, menu);
    if (!r.ok) return { ok: false, error: r.errors[0] };
    const m = r.value;
    const reach = new Set(vendors.filter(Boolean));
    const boundVendors = new Map();
    for (const b of Array.isArray(modelBindings) ? modelBindings : []) {
      if (!b?.vendor || !b?.model) continue;
      const fam = normalizeModelFamily(b.vendor, b.model);
      if (!fam) continue;
      if (!boundVendors.has(fam)) boundVendors.set(fam, new Set());
      boundVendors.get(fam).add(b.vendor);
    }
    const out = {};
    for (const v of REVIEW_VENDORS) {
      const list = m[v];
      if (list === null) continue;
      const byTier = {};
      for (const e of list) {
        if (byTier[e.tier]) return { ok: false, error: `routing_menu.${v}: duplicate tier ${show(e.tier)}` };
        byTier[e.tier] = e;
      }
      for (const t of TIERS) if (!byTier[t]) return { ok: false, error: `routing_menu.${v}: ${list.length ? "" : "empty tier list, "}missing tier ${show(t)} (a tier list has exactly quick, standard and high)` };
      out[v] = TIERS.map((t) => {
        const e = byTier[t];
        const err = typeof ee === "function" ? ee(v, e.effort) : null;
        if (err) throw Object.assign(new Error(`routing_menu.${v}.${t}.effort: ${show(e.effort)} ${err}`), { menuError: true });
        return { tier: t, effort: e.effort };
      });
      const ranks = out[v].map((x) => effortRank(x.effort));
      if (ranks.some((rk) => rk < 0) || ranks[0] > ranks[1] || ranks[1] > ranks[2]) {
        return { ok: false, error: `routing_menu.${v}: efforts must be nondecreasing across quick/standard/high (${out[v].map((x) => x.effort).join(" -> ")})` };
      }
    }
    if (m.models !== null) {
      const modelsOut = {};
      for (const [modelKey, list] of Object.entries(m.models)) {
        const byTier = {};
        for (const e of list) {
          if (byTier[e.tier]) return { ok: false, error: `routing_menu.models.${modelKey}: duplicate tier ${show(e.tier)}` };
          byTier[e.tier] = e;
        }
        for (const t of TIERS) if (!byTier[t]) return { ok: false, error: `routing_menu.models.${modelKey}: ${list.length ? "" : "empty tier list, "}missing tier ${show(t)} (a tier list has exactly quick, standard and high)` };
        const bound = [...(boundVendors.get(modelKey) ?? [])];
        modelsOut[modelKey] = TIERS.map((t) => {
          const e = byTier[t];
          const err = modelFamilyEffortError(modelKey, e.effort);
          if (err) throw Object.assign(new Error(`routing_menu.models.${modelKey}.${t}.effort: ${show(e.effort)} ${err}`), { menuError: true });
          for (const bv of bound) {
            const bErr = typeof ee === "function" ? ee(bv, e.effort) : providerEffortError(bv, e.effort);
            if (bErr) throw Object.assign(new Error(`routing_menu.models.${modelKey}.${t}.effort: ${show(e.effort)} ${bErr}`), { menuError: true });
          }
          return { tier: t, effort: e.effort };
        });
        const effVendor = bound[0] ?? inferVendorForModel(modelKey);
        const effLevels = modelsOut[modelKey].map((x) => (effVendor ? (resolveModelForEffort(effVendor, modelKey, x.effort).effort ?? x.effort) : x.effort));
        const ranks = effLevels.map((ef) => effortRank(ef));
        if (ranks.some((rk) => rk < 0) || ranks[0] > ranks[1] || ranks[1] > ranks[2]) {
          return { ok: false, error: `routing_menu.models.${modelKey}: effective efforts must be nondecreasing across quick/standard/high (${effLevels.join(" -> ")})` };
        }
      }
      out.models = modelsOut;
    }
    for (const v of reach) if (!out[v]) return { ok: false, error: `routing_menu.${v}: missing tier list (${v} can be reached)` };
    // Validate effective ladders for bound models that fall back to their provider ladder (no explicit models[fam] entry)
    for (const [fam, bvSet] of boundVendors.entries()) {
      if (out.models && Object.hasOwn(out.models, fam)) continue;
      for (const bv of bvSet) {
        const providerLadder = out[bv];
        if (!providerLadder) continue;
        const effLevels = providerLadder.map((x) => {
          const eff = resolveModelForEffort(bv, fam, x.effort).effort ?? x.effort;
          const bErr = typeof ee === "function" ? ee(bv, eff) : providerEffortError(bv, eff);
          if (bErr) throw Object.assign(new Error(`routing_menu.${bv}.${x.tier}.effort (${fam}): ${show(eff)} ${bErr}`), { menuError: true });
          return eff;
        });
        const ranks = effLevels.map((ef) => effortRank(ef));
        if (ranks.some((rk) => rk < 0) || ranks[0] > ranks[1] || ranks[1] > ranks[2]) {
          return { ok: false, error: `routing_menu.${bv} (${fam}): effective efforts must be nondecreasing across quick/standard/high (${effLevels.join(" -> ")})` };
        }
      }
    }
    return { ok: true, menu: out };
  } catch (err) {
    return { ok: false, error: err?.menuError ? err.message : `routing_menu could not be read: ${errText(err)}` };
  }
}

export function isLegacyMenu(menu) {
  if (!isObj(menu)) return false;
  if (Object.hasOwn(menu, "executor_vendor")) return true;
  return LEGACY_VENDORS.some((v) => Array.isArray(menu[v]) && menu[v].some((e) => isObj(e) && Object.hasOwn(e, "model")));
}

export function migrateLegacyMenu(menu) {
  if (!isObj(menu)) return defaultMenu();
  const shipped = defaultMenu();
  const out = {};
  for (const v of REVIEW_VENDORS) {
    if (!Array.isArray(menu[v])) continue;
    const byTier = {};
    for (const e of menu[v]) if (isObj(e) && TIERS.includes(e.tier) && typeof e.effort === "string") byTier[e.tier] = e.effort;
    if (TIERS.every((t) => byTier[t])) {
      let prev = null;
      out[v] = TIERS.map((t) => {
        const cur = byTier[t];
        const chosen = prev !== null && effortRank(cur) < effortRank(prev) ? prev : cur;
        prev = chosen;
        return { tier: t, effort: chosen };
      });
    }
  }
  if (isObj(menu.models)) out.models = structuredClone(menu.models);
  else if (shipped.models) out.models = structuredClone(shipped.models);
  return out;
}

export function validateLegacyMenu(menu, opts = {}) {
  try {
    const { effortError: ee, ceiling, vendors = [], executor } = opts;
    if (ceiling !== undefined && ceiling !== null && !isTier(ceiling)) return { ok: false, error: `routing_ceiling: ${show(ceiling)} must be one of ${TIERS.join("|")}` };
    const r = validate(LEGACY_MENU_SCHEMA, menu);
    if (!r.ok) return { ok: false, error: r.errors[0] };
    const m = r.value;
    const map = m.executor_vendor;
    const reach = new Set([...TIERS.map((t) => (map[t] === "run" ? executor : map[t])).filter(Boolean), ...vendors.filter(Boolean)]);
    const out = {};
    for (const v of LEGACY_VENDORS) {
      const list = m[v];
      if (list === null) continue;
      const byTier = {};
      for (const e of list) {
        if (byTier[e.tier]) return { ok: false, error: `routing_menu.${v}: duplicate tier ${show(e.tier)}` };
        byTier[e.tier] = e;
      }
      for (const t of TIERS) if (!byTier[t]) return { ok: false, error: `routing_menu.${v}: ${list.length ? "" : "empty tier list, "}missing tier ${show(t)} (a tier list has exactly quick, standard and high)` };
      out[v] = TIERS.map((t) => {
        const e = byTier[t];
        const err = typeof ee === "function" ? ee(v, e.effort) : null;
        if (err) throw Object.assign(new Error(`routing_menu.${v}.${t}.effort: ${show(e.effort)} ${err}`), { menuError: true });
        return { tier: t, model: e.model, effort: e.effort };
      });
    }
    for (const v of reach) if (!out[v]) return { ok: false, error: `routing_menu.${v}: missing tier list (${v} can be reached)` };
    out.executor_vendor = Object.fromEntries(TIERS.map((t) => [t, map[t]]));
    return { ok: true, menu: out };
  } catch (err) {
    return { ok: false, error: err?.menuError ? err.message : `routing_menu could not be read: ${errText(err)}` };
  }
}

export function effortOf(menu, vendor, model, tier) {
  const family = normalizeModelFamily(vendor, model);
  const modelList = family && isObj(menu?.models) ? menu.models[family] : null;
  const vendorList = menu?.[vendor];
  const list = Array.isArray(modelList) ? modelList : Array.isArray(vendorList) ? vendorList : null;
  const e = list ? list.find((x) => x.tier === tier) : null;
  if (!e) return null;
  const synced = resolveModelForEffort(vendor, model ?? null, e.effort);
  const eff = synced.effort ?? e.effort;
  if (vendor && providerEffortError(vendor, eff)) return null;
  return {
    model: synced.model,
    effort: eff,
    source: Array.isArray(modelList) ? `models.${family}` : vendor,
  };
}

const legacyEntryOf = (menu, vendor, tier) => {
  const list = menu?.[vendor];
  const e = Array.isArray(list) ? list.find((x) => x.tier === tier) : null;
  return e ? { model: e.model, effort: e.effort } : null;
};

// ---------- modes (PD-12) ----------

const killSwitch = () => String(process.env.SPEC_ROUTING ?? "").trim().toLowerCase() === "off";

// The kill switch is read at every decision and every status view; the saved mode is never rewritten. `saved` is a mode string
// or {mode, mode_reason}. Returns {mode, mode_reason}.
export function effectiveMode(saved) {
  let mode;
  let reason;
  if (typeof saved === "string") mode = saved;
  else if (isObj(saved)) {
    mode = rd(saved, "mode");
    reason = rd(saved, "mode_reason");
  }
  const why = typeof reason === "string" && reason ? reason : null;
  if (killSwitch()) return { mode: "off", mode_reason: "kill switch" };
  if (!MODES.includes(mode)) return { mode: "off", mode_reason: why ?? "no routing mode saved" };
  return { mode, mode_reason: mode === "off" ? (why ?? "routing off") : null };
}

// The mode a run records at creation (resolved once, by the callers): light -> off; the requested value; nothing requested ->
// shadow when TypeSafe is available, else off with the reason. Throws on a value outside MODES.
export function resolveMode({ requested, light } = {}) {
  if (light) return { mode: "off", mode_reason: "light path" };
  if (requested !== undefined && requested !== null) {
    if (!MODES.includes(requested)) throw new Error(`routing ${show(requested)} must be one of ${MODES.join("|")}`);
    return { mode: requested, mode_reason: requested === "off" ? "routing off" : null };
  }
  const av = jevAvailability();
  return av.available ? { mode: "shadow", mode_reason: null } : { mode: "off", mode_reason: av.reason };
}

// ---------- the questions (spec D5) ----------

export function questions() {
  return {
    complexity: {
      type: "score",
      instructions:
        "How complex is the work in `state`? For a build lane that is the plan step in `step_text` for the files in `files` (for an attester also the change in `diffstat`); for a review lane it is the review of the changes in `diffstat` and the tasks in `landed_tasks`. Judge the difficulty of doing or checking it correctly, not its size alone.",
      criteria: [
        "Trivial: a mechanical, local edit (rename, constant, wording, version bump, one-line fix) with an obvious right answer.",
        "Simple: a small change in one place, following an existing pattern, with little interaction with other code.",
        "Moderate: a contained feature or fix that touches a few places and needs some care about existing behavior.",
        "Complex: a change across several modules, or one with subtle interactions, state, ordering or error handling to get right.",
        "Architectural: a cross-cutting or design-level change, a concurrency, security or data-integrity question, or one whose correctness is hard to see.",
      ],
    },
    capability_deserved: {
      type: "score",
      instructions:
        "How much model capability does the work in `state` deserve? Ignore price. A weaker model that gets it wrong costs a retry or a missed defect; judge how strong the model should be to do or check this work reliably.",
      criteria: [
        "Minimal: a small fast model does this reliably.",
        "Low: a small model is enough, with an occasional slip that a check would catch.",
        "Moderate: a mid-size model is the sensible default.",
        "High: a strong model is warranted; a slip would be costly or hard to catch.",
        "Maximum: only the strongest model should do this; subtle mistakes are likely and expensive.",
      ],
    },
    needs_deep_reasoning: {
      type: "noul",
      instructions:
        "Does the work in `state` need sustained multi-step reasoning, such as tracing interactions between several parts, proving an invariant or finding a subtle defect, rather than a direct edit or a read-through?",
      criteria: {
        true: "It needs sustained, multi-step reasoning to get right.",
        false: "It can be done directly, by following an obvious pattern or a short read-through.",
      },
    },
    touches_stakes: {
      type: "noul",
      instructions:
        "Does the work in `state` bear on any of the lines in `stakes` (the things the spec says must never happen)? Answer true when the step, the changed paths in `diffstat` or the reviewed changes could cause or hide one of them.",
      criteria: {
        true: "It plausibly bears on at least one of the listed never-acceptable outcomes.",
        false: "It does not bear on any of them.",
      },
    },
  };
}

// ---------- state builders (IC-5, IC-5a; spec D13: an allow-list, built field by field) ----------
//
// Each builder constructs a new object holding exactly the allow-list of its decision point, copying each named field out of
// the input (a key outside the list is never read) and building nested values field by field. They normalize only what IC-5a
// documents (a missing or null count, list or text; the clips) and never coerce: a value of the wrong type is copied as it is
// and `decide` refuses it as invalid input.

const orZero = (v) => (v === undefined || v === null ? 0 : v);
const rowsOf = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v.map((r) => (isObj(r) ? { path: r.path, added: r.added, removed: r.removed } : r)) : v);
const BUILD = {
  point: (_v, point) => point,
  task_id: (v) => v,
  title: (v) => v,
  role: (v) => v,
  iteration: (v) => v,
  cycle: (v) => v,
  step_text: (v) => (typeof v === "string" ? v.slice(0, STEP_CLIP) : v === undefined || v === null ? "" : v),
  stakes: (v) => {
    const s = Array.isArray(v) ? v.join("\n") : v;
    return typeof s === "string" ? s.slice(0, STAKES_CLIP) : s === undefined || s === null ? "" : s;
  },
  files: (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v.map((x) => x) : v),
  reviews: orZero,
  streak: orZero,
  integrity_flags: orZero,
  awaiting_attestation: orZero,
  diffstat: rowsOf,
  tests_docs_only: (v) => (v === undefined ? null : v),
  lens: (v) => (v === undefined ? null : v),
  landed_tasks: (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v.map((t) => (isObj(t) ? { id: t.id, title: t.title } : t)) : v),
  gate_scope: (v) => (isObj(v) ? v.scope : v), // the tracker's own gateScope() is {scope, why, sat_out}; the request carries the word
  open_findings: (v) => (v === undefined || v === null ? { critical: 0, major: 0, minor: 0, note: 0 } : isObj(v) ? { critical: orZero(v.critical), major: orZero(v.major), minor: orZero(v.minor), note: orZero(v.note) } : v),
};
function build(input, point) {
  const src = isObj(input) ? input : {};
  const out = {};
  for (const k of ALLOW[point]) out[k] = BUILD[k](rd(src, k), point);
  return out;
}
export const buildLaneState = (input, point) => build(input, point === "attester" ? "attester" : "executor");
export const buildReviewState = (input, point) => build(input, point === "plan_review" ? "plan_review" : "gate");

export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
export const stateSha256 = (state) => crypto.createHash("sha256").update(canonicalJson(state)).digest("hex");

// ---------- answers (IC-4) ----------

// {ok, value, errors}: the schema, plus the legend of each Score equal, as strings, to the level descriptions questions() sent.
export function validateAnswers(raw) {
  const r = validate(ANSWERS_SCHEMA, raw);
  if (!r.ok) return r;
  const q = questions();
  const errors = [];
  for (const name of ["complexity", "capability_deserved"]) {
    LEVELS.forEach((k, i) => {
      if (r.value[name].legend[k] !== String(q[name].criteria[i])) errors.push(`answers.${name}.legend.${k}: ${show(r.value[name].legend[k])} differs from the level description sent`);
    });
  }
  return { ok: errors.length === 0, value: errors.length ? null : r.value, errors };
}

// ---------- the policy ----------

const withPolicy = (p) => ({ ...ROUTING_POLICY, ...(isObj(p) ? p : {}) });

// {demand, tier} or {fallback: "low confidence"}. `answers` are IC-4-valid. Every comparison is on the raw value: a confidence
// below the floor is "low confidence", a Noul at or above nudge_at adds the nudge, and the tier comes from the raw demand
// against the cuts (>= applies). Nothing is rounded.
export function tierFromAnswers(answers, policy = ROUTING_POLICY) {
  const p = withPolicy(policy);
  const { complexity, capability_deserved: capability, needs_deep_reasoning: deep } = answers;
  if (complexity.confidence < p.confidence_floor || capability.confidence < p.confidence_floor) return { fallback: "low confidence" };
  const demand = p.w_complexity * (complexity.score / 4) + p.w_capability * (capability.score / 4) + (deep.noul >= p.nudge_at ? p.nudge : 0);
  const tier = demand < p.cut_standard ? "quick" : demand < p.cut_high ? "standard" : "high";
  return { demand, tier };
}

// ---------- guards (PD-10: ceiling, then escalation and monotonicity, then floors) ----------

function guardKind(point, role) {
  if (REVIEW_POINTS.includes(point)) {
    if (role === "attest") return "attester";
    return "review";
  }
  if (point === "attester" || (point !== "executor" && role === "attester")) return "attester";
  return "executor";
}

// {tier, guards: [{guard, from, to, why}]}, each change one entry. `facts` are validated (missing keys read as their quiet
// value). `answers` null is the rules-only arm: no touches_stakes floor.
export function applyGuards({ tier, point, role, facts = {}, answers = null, policy = ROUTING_POLICY, ceiling = null }) {
  const p = withPolicy(policy);
  const kind = guardKind(point, role);
  const guards = [];
  let t = isTier(tier) ? tier : "standard";
  const raise = (to, guard, why) => {
    if (tierIdx(to) > tierIdx(t)) {
      guards.push({ guard, from: t, to, why });
      t = to;
    }
  };
  if (isTier(ceiling) && tierIdx(t) > tierIdx(ceiling)) {
    guards.push({ guard: "ceiling", from: t, to: ceiling, why: `routing_ceiling ${ceiling}` });
    t = ceiling;
  }
  const streak = Number.isInteger(facts.streak) ? facts.streak : 0;
  if (kind === "executor") {
    const c = [];
    if (facts.replan === true) c.push({ to: "high", why: "replan signal" });
    if (streak >= 2) c.push({ to: "high", why: `${streak} consecutive PARTIAL/NOT-FIXED reviews` });
    if (Number.isInteger(facts.iteration) && facts.iteration >= 3) c.push({ to: "high", why: `iteration ${facts.iteration}` });
    if (streak === 1) {
      const to = isTier(facts.prev_tier) ? TIERS[Math.min(tierIdx(facts.prev_tier) + 1, TIERS.length - 1)] : "standard";
      c.push({ to, why: `one review found defects; previous iteration ran ${facts.prev_tier ?? "the fixed settings"}` });
    }
    c.sort((x, y) => tierIdx(y.to) - tierIdx(x.to));
    if (c.length) raise(c[0].to, "escalation", c[0].why);
  } else if (isTier(facts.min_tier)) {
    raise(facts.min_tier, "monotonic", `an earlier ${kind === "attester" ? "attestation of this task" : "cycle of this lane with an open CRITICAL/MAJOR"} ran ${facts.min_tier}`);
  }
  if (kind === "review") {
    raise("standard", "review floor", "a review lane is never below standard");
  } else {
    const stakes = answers?.touches_stakes?.noul;
    const why = [];
    // a protected path alone floors an attester at high and an executor at standard, in every version. A stakes-only floor is
    // `stakes_floor` for both in v1 (the attester at high); a version that names `stakes_floor_executor` / `stakes_floor_attester`
    // sets each separately, and `stakes_high_attester` is where an attester's stakes-only floor goes from standard to high
    const floorAt = (kind === "attester" ? p.stakes_floor_attester : p.stakes_floor_executor) ?? p.stakes_floor;
    let to = null;
    const lift = (tier) => { if (to === null || tierIdx(tier) > tierIdx(to)) to = tier; };
    if (facts.protected === true) { why.push("protected path"); lift(kind === "attester" ? "high" : "standard"); }
    if (typeof stakes === "number" && stakes >= floorAt) {
      const split = kind === "attester" && typeof p.stakes_high_attester === "number";
      why.push(split ? `touches_stakes ${stakes} >= ${floorAt} (high from ${p.stakes_high_attester})` : `touches_stakes ${stakes} >= ${floorAt}`);
      lift(kind === "attester" && !(split && stakes < p.stakes_high_attester) ? "high" : "standard");
    }
    if (to !== null) raise(to, "floor", why.join(" and "));
  }
  return { tier: t, guards };
}

// The rules-only arm (D15): reads only validated `facts` and the decision's point, role and the run's ceiling, so it is the same
// whatever Jev answered. quick, standard, high, or "fixed" (the run's fixed settings, never changed by a guard).
export function rulesOnlyTier(facts, { point, role, ceiling = null, policy = ROUTING_POLICY } = {}) {
  const base = facts.tests_docs_only === true ? "quick" : Number.isInteger(facts.changed_lines) && facts.changed_lines <= 50 ? "standard" : "fixed";
  if (base === "fixed") return "fixed";
  return applyGuards({ tier: base, point, role, facts, answers: null, policy, ceiling }).tier;
}

// attests <ids>: the one formatter of that fixed reason (IC-8); ids ascending, numbers inside an id compared as numbers.
export const attestsReason = (ids) => `attests ${[...ids].sort((a, b) => String(a).localeCompare(String(b), "en", { numeric: true })).join(", ")}`;

// ---------- choosing the menu entry ----------

const copyChoice = (c) => ({ vendor: c.vendor ?? null, model: c.model ?? null, effort: c.effort ?? null, tier: c.tier ?? null });

function legacyPickVendor({ point, tier, facts, menu, fixed }) {
  if (guardKind(point) !== "executor") return { vendor: fixed.vendor, reason: "the lane's vendor" };
  if (facts.locked_vendor) return { vendor: facts.locked_vendor, reason: "locked to the task at its first executor assignment" };
  const mapped = menu?.executor_vendor?.[tier];
  if (LEGACY_VENDORS.includes(mapped)) return { vendor: mapped, reason: `executor_vendor ${tier} -> ${mapped}` };
  return { vendor: fixed.vendor, reason: "the run's executor (executor_vendor says run)" };
}

const emptyTrace = () => ({ demand: null, tier: null, guards: [] });

// answers -> {fallback?, trace, routed}: the one computation decide and replayDecision share. `answers` are IC-4-valid, `menu`
// is validateMenu's copy. In effort-only mode, vendor and model family remain fixed to operator config; only effort changes.
function route({ answers, facts, menu, ceiling, policy, point, role, fixedChoice, legacy = false }) {
  const t = tierFromAnswers(answers, policy);
  if (t.fallback) return { fallback: t.fallback, trace: emptyTrace(), routed: copyChoice(fixedChoice) };
  const g = applyGuards({ tier: t.tier, point, role, facts, answers, policy, ceiling });
  if (legacy) {
    const v = legacyPickVendor({ point, tier: g.tier, facts, menu, fixed: fixedChoice });
    const e = legacyEntryOf(menu, v.vendor, g.tier);
    const trace = { demand: t.demand, tier: t.tier, vendor: v.vendor, vendor_reason: v.reason, guards: g.guards };
    if (!e) return { fallback: "error", trace, routed: copyChoice(fixedChoice) };
    return { trace, routed: { vendor: v.vendor, model: e.model, effort: e.effort, tier: g.tier } };
  }
  const vendor = fixedChoice.vendor;
  const e = effortOf(menu, vendor, fixedChoice.model, g.tier);
  const trace = { demand: t.demand, tier: t.tier, vendor, vendor_reason: "configured provider", effort_source: e?.source ?? null, guards: g.guards };
  if (!e) return { fallback: "error", trace, routed: copyChoice(fixedChoice) };
  return { trace, routed: { vendor, model: e.model, effort: e.effort, tier: g.tier } };
}

function rulesOnlyPick({ facts, menu, ceiling, point, role, fixedChoice, policy, legacy = false }) {
  const tier = rulesOnlyTier(facts, { point, role, ceiling, policy });
  if (tier === "fixed") return { tier, model: fixedChoice.model, effort: fixedChoice.effort };
  if (legacy) {
    const v = legacyPickVendor({ point, tier, facts, menu, fixed: fixedChoice });
    const e = legacyEntryOf(menu, v.vendor, tier);
    return { tier, model: e?.model ?? null, effort: e?.effort ?? null };
  }
  const e = effortOf(menu, fixedChoice.vendor, fixedChoice.model, tier);
  return { tier, model: e?.model ?? fixedChoice.model ?? null, effort: e?.effort ?? null };
}

// The D7 exception (spec D7 as amended): a live attester or plan-review fallback, of any reason, whose facts hold a valid
// min_tier and whose menu and vendor passed validation runs the menu entry of min_tier (above the ceiling if need be). Returns
// {ran, guard} or null.
function d7({ mode, point, facts, menu, fixedChoice, legacy = false }) {
  if (mode !== "live" || (point !== "attester" && point !== "plan_review") || !isTier(facts?.min_tier) || !menu || !fixedChoice.vendor) return null;
  const e = legacy ? legacyEntryOf(menu, fixedChoice.vendor, facts.min_tier) : effortOf(menu, fixedChoice.vendor, fixedChoice.model, facts.min_tier);
  if (!e) return null;
  return {
    ran: { vendor: fixedChoice.vendor, model: e.model, effort: e.effort, tier: facts.min_tier },
    guard: { guard: "monotonic", from: null, to: facts.min_tier, why: `an earlier defect set the minimum tier ${facts.min_tier}; a fallback never runs below it` },
  };
}

// ---------- the request (PD-17) ----------

// The model recorded on a decision whose request was answered. A response that names no model still answered, so it is never
// recorded as null (which is what a failed request records): replay tells an `invalid answer` from a request `error` by this
// alone, never by the text of the error (noAnswerReason).
const UNREPORTED_MODEL = "unreported";
const answeredModel = (m) => (typeof m === "string" && m ? m.slice(0, 100) : UNREPORTED_MODEL);

// One request through the child process. Returns {ok: false, reason, detail?, latency_ms} or {ok: true, answers, model, usage,
// latency_ms}. `answers` are exactly what the child printed; the caller validates them (IC-4).
function requestAnswers(state, policy) {
  const t0 = performance.now();
  const wall = () => Math.round(performance.now() - t0);
  const r = spawnSync(process.execPath, [REQUEST_PATH], {
    input: JSON.stringify({ state, questions: questions(), timeout_ms: policy.timeout_ms }),
    encoding: "utf8",
    timeout: policy.timeout_ms,
    killSignal: "SIGKILL",
    maxBuffer: 8 * 1024 * 1024,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (r?.error?.code === "ETIMEDOUT" || (r?.signal && wall() >= policy.timeout_ms - 50)) return { ok: false, reason: "timeout", latency_ms: policy.timeout_ms };
  if (r?.error) return { ok: false, reason: "error", detail: errText(r.error), latency_ms: wall() };
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {}
  if (r?.status !== 0 || !isObj(out)) {
    const tail = String(r?.stderr ?? "").trim().split("\n").pop()?.slice(0, 200);
    return { ok: false, reason: "error", detail: `router-request ${r?.status === 0 ? "printed no JSON" : `exited ${r?.status ?? r?.signal}`}${tail ? ` (${tail})` : ""}`, latency_ms: wall() };
  }
  const latency = typeof out.latency_ms === "number" && Number.isFinite(out.latency_ms) && out.latency_ms >= 0 ? out.latency_ms : wall();
  if (out.ok === false) {
    const e = typeof out.error === "string" ? out.error : "";
    // missing key and missing sdk: the child exits before contacting Jev, so no request was made and no latency is kept
    if (e === "timeout" || e === "missing key" || e === "missing sdk") return { ok: false, reason: e, latency_ms: e === "timeout" ? policy.timeout_ms : 0 };
    return { ok: false, reason: "error", detail: e.replace(/^error: /, "").slice(0, 300) || "unknown", latency_ms: latency };
  }
  if (out.ok !== true) return { ok: false, reason: "error", detail: "router-request answered neither ok nor an error", latency_ms: latency };
  return { ok: true, answers: out.answers, model: answeredModel(out.model), usage: isObj(out.usage) ? out.usage : null, latency_ms: latency };
}

// ---------- decide ----------

const SAFE_FACTS = Object.freeze({ protected: true, streak: 0, iteration: null, replan: false, prev_tier: null, min_tier: null, fixed_reason: null, locked_vendor: null, tests_docs_only: null, changed_lines: null });
const idOf = (v) => (typeof v === "string" && v ? v.slice(0, 200) : `d-${crypto.randomUUID()}`);

// The decision before any answer: everything the fixed settings give.
function skeleton({ id, point, role, lane, extra, mode, legacy = false, state, facts, fixedChoice, policy }) {
  return {
    id,
    point,
    ...(role ? { role } : {}),
    ...extra,
    lane,
    mode,
    ...(legacy ? {} : { effort_only: true }),
    state,
    state_sha256: state ? stateSha256(state) : null,
    facts,
    qset: ROUTING_QSET,
    jev_model: null,
    answers: null,
    answers_received: null,
    latency_ms: 0,
    jev_usage: null,
    policy_version: policy.version,
    trace: emptyTrace(),
    fixed_choice: fixedChoice,
    routed: copyChoice(fixedChoice),
    rules_only: { tier: "fixed", label: "invalid input", model: fixedChoice.model, effort: fixedChoice.effort },
    ran: copyChoice(fixedChoice),
  };
}

// A fallback decision: the D7 exception may raise `ran` to the minimum tier; the reason is always kept.
function withFallback(d, reason, ctx, extra = {}) {
  const out = { ...d, ...extra, fallback: reason };
  const x = d7({ mode: d.mode, point: d.point, facts: d.facts, menu: ctx.menu, fixedChoice: d.fixed_choice, legacy: ctx.legacy === true });
  if (x) {
    out.ran = x.ran;
    out.trace = { ...out.trace, guards: [...out.trace.guards, x.guard] };
  }
  return out;
}

// The policy a run decides under: the `policy_version` its saved routing (the `mode` of a request is that object, or a bare mode
// string) names. A run that saved none is v1, as is one whose saved name no version has: it never reads a policy it was not
// created under, and a decision records the version it used, so replay finds the same constants.
function policyOfMode(mode) {
  try {
    return (isObj(mode) ? policyFor(mode.policy_version) : null) ?? ROUTING_POLICY;
  } catch {
    return ROUTING_POLICY;
  }
}

// Request: {state, facts, menu, ceiling, fixed, mode, point, role} plus identifiers recorded on the decision ({id, lane, task_id,
// iteration, cycle}). `mode` is the run's saved mode (a string or {mode, mode_reason}); effectiveMode decides what applies now.
// Returns null when that is `off`, else a decision (PD-4). Never throws. Precedence, from the validated copies alone:
//   1. mode off -> null;
//   2. facts.fixed_reason a valid non-empty string -> a `fixed` decision (no request, rules_only null), whatever else is invalid;
//   3. any other input outside its IC schema -> a `fallback` `invalid input` with `invalid_field`, no request;
//   4. one request; a timeout, an error, a missing key or SDK, an invalid answer or low confidence -> `fallback`.
export function decide(req) {
  let eff;
  try {
    eff = effectiveMode(rd(req, "mode"));
  } catch {
    return null;
  }
  if (eff.mode === "off") return null;
  const seen = {};
  try {
    return decideInner(req, eff, seen);
  } catch (err) {
    return lastResort(seen, eff, err);
  }
}

function decideInner(req, eff, seen) {
  const g = (k) => rd(req, k);
  const errors = [];
  const pointIn = g("point");
  const point = POINTS.includes(pointIn) ? pointIn : null;
  if (!point) errors.push(`point: ${show(pointIn)} must be one of ${POINTS.join("|")}`);
  const roleIn = g("role");
  if (typeof roleIn !== "string" || !roleIn) errors.push(`role: ${show(roleIn)} must be a non-empty string`);
  const role = typeof roleIn === "string" && roleIn ? roleIn : null;
  seen.point = point;

  // state (IC-5): read only the allow-list of the point
  let state = null;
  if (point) {
    const r = validate(STATE_SCHEMAS[point], g("state"), { point });
    if (r.ok) state = r.value;
    else errors.push(...r.errors);
  }
  // facts (IC-1): a protected that is not exactly false counts as true and is not an error
  const fr = validate(FACTS_SCHEMA, g("facts"), { point });
  const facts = fr.value ?? { ...SAFE_FACTS };
  const factErrors = fr.errors;
  errors.push(...factErrors);
  seen.facts = facts;
  // fixed settings (IC-2)
  const xr = validate(FIXED_SCHEMA, g("fixed"), { point });
  const fx = xr.value ?? { vendor: null, model: null, effort: null };
  errors.push(...xr.errors);
  if (fx.vendor && typeof fx.effort === "string") {
    const err = effortError(fx.vendor, fx.effort);
    if (err) {
      errors.push(`fixed.effort: ${show(fx.effort)} ${err}`);
      fx.effort = null;
    }
  }
  const fixedChoice = { vendor: fx.vendor ?? null, model: fx.model ?? null, effort: fx.effort ?? null, tier: null };
  seen.fixedChoice = fixedChoice;
  // menu (IC-3): the configured vendor needs its three effort entries (pre-PR open runs keep legacy menu compatibility)
  const ceilingIn = g("ceiling");
  const ceiling = ceilingIn === undefined || ceilingIn === null ? null : ceilingIn;
  const rawMenu = g("menu");
  const legacy = g("legacy_saved_run") === true && isLegacyMenu(rawMenu);
  const mr = legacy
    ? validateLegacyMenu(rawMenu, { effortError, vendors: [fixedChoice.vendor, REVIEW_POINTS.includes(point) ? null : facts.locked_vendor], ceiling })
    : validateMenu(rawMenu, {
        effortError,
        vendors: [fixedChoice.vendor],
        ceiling,
        modelBindings: fixedChoice.vendor && fixedChoice.model ? [{ vendor: fixedChoice.vendor, model: fixedChoice.model }] : [],
      });
  const menu = mr.ok ? mr.menu : null;
  if (!mr.ok) errors.push(mr.error);
  seen.menu = menu;
  seen.legacy = legacy;
  seen.role = role;
  seen.errors = errors;

  const extra = {};
  for (const k of ["task_id", "iteration", "cycle"]) {
    const v = g(k);
    if (typeof v === "string" && v) extra[k] = v.slice(0, 200);
    else if (Number.isInteger(v)) extra[k] = v;
  }
  const laneIn = g("lane");
  const policy = policyOfMode(g("mode"));
  seen.policy = policy;
  const d = skeleton({ id: idOf(g("id")), point, role, lane: typeof laneIn === "string" ? laneIn.slice(0, 200) : null, extra, mode: eff.mode, legacy, state, facts, fixedChoice, policy });
  const ctx = { menu, legacy };

  if (typeof facts.fixed_reason === "string" && facts.fixed_reason) return { ...d, fixed: facts.fixed_reason, rules_only: null };
  if (errors.length) return withFallback(d, "invalid input", ctx, { invalid_field: errorPath(errors[0]) });

  const ceilingOk = ceiling;
  d.rules_only = rulesOnlyPick({ facts, menu, ceiling: ceilingOk, point, role, fixedChoice, policy, legacy });
  const res = requestAnswers(state, policy);
  d.latency_ms = res.latency_ms;
  if (!res.ok) return withFallback(d, res.reason, ctx, res.detail ? { error_detail: res.detail } : {});
  d.jev_model = res.model;
  d.jev_usage = res.usage;
  const av = validateAnswers(res.answers);
  if (!av.ok) return withFallback(d, "invalid answer", ctx, { answers_received: res.answers ?? null, error_detail: av.errors[0] });
  d.answers = av.value;
  const r = route({ answers: av.value, facts, menu, ceiling: ceilingOk, policy, point, role, fixedChoice, legacy });
  d.trace = r.trace;
  d.routed = r.routed;
  if (r.fallback) return withFallback(d, r.fallback, ctx);
  d.ran = eff.mode === "live" ? copyChoice(r.routed) : copyChoice(fixedChoice);
  return d;
}

// The decision when decideInner threw: built from what it had already validated (`seen`); cannot throw.
function lastResort(seen, eff, err) {
  try {
    const fixedChoice = seen.fixedChoice ?? { vendor: null, model: null, effort: null, tier: null };
    const facts = seen.facts ?? { ...SAFE_FACTS };
    const d = skeleton({ id: idOf(), point: seen.point ?? null, role: seen.role ?? null, lane: null, extra: {}, mode: eff.mode, legacy: seen.legacy === true, state: null, facts, fixedChoice, policy: seen.policy ?? ROUTING_POLICY });
    if (typeof facts.fixed_reason === "string" && facts.fixed_reason) return { ...d, fixed: facts.fixed_reason, rules_only: null };
    return withFallback(d, "error", { menu: seen.menu ?? null, legacy: seen.legacy === true }, { error_detail: errText(err) });
  } catch {
    const none = { vendor: null, model: null, effort: null, tier: null };
    return { id: `d-${crypto.randomUUID()}`, point: null, lane: null, mode: eff?.mode ?? null, state: null, state_sha256: null, facts: { ...SAFE_FACTS }, qset: ROUTING_QSET, jev_model: null, answers: null, answers_received: null, latency_ms: 0, jev_usage: null, policy_version: (seen.policy ?? ROUTING_POLICY).version, trace: emptyTrace(), fixed_choice: none, routed: { ...none }, rules_only: { tier: "fixed", label: "invalid input", model: null, effort: null }, ran: { ...none }, fallback: "error" };
  }
}

// ---------- replay ----------

// The reason of a stored decision that holds no answer, recomputed from the evidence the decision itself recorded, never
// copied and never from the stored reason: `invalid_field` (an input outside its schema: no request was made) gives `invalid
// input`; `error_detail` with a `jev_model` (a response came back and its answer failed IC-4) gives `invalid answer`;
// `error_detail` without one (nothing answered: the request failed, whatever its message says) gives `error`; a latency equal
// to the policy timeout gives `timeout`. `missing key` and `missing sdk` are the two requestless failures: which one applied is
// environmental, so the stored one is kept when nothing else fits and no latency was recorded. Any other stored reason, a
// removed one included, is a tampered or corrupt record: UNSUPPORTED, so it differs.
const UNSUPPORTED = Symbol("unsupported");
function noAnswerReason(d, stored, policy = ROUTING_POLICY) {
  if (typeof rd(d, "invalid_field") === "string" && rd(d, "invalid_field")) return "invalid input";
  const detail = rd(d, "error_detail");
  if (typeof detail === "string" && detail) {
    const model = rd(d, "jev_model");
    return typeof model === "string" && model ? "invalid answer" : "error";
  }
  const latency = rd(d, "latency_ms");
  if (typeof latency === "number" && latency > 0 && latency === policy.timeout_ms) return "timeout";
  if (latency === 0 && REQUESTLESS_REASONS.has(stored)) return stored;
  return UNSUPPORTED;
}

// Apply the saved budget to the actual launch choice. Keep the routing recommendation
// intact so the operator can see why the launch differs and offline replay can verify it.
export function capExecutorEffort(choice, ceiling) {
  const limit = effortRank(ceiling);
  if (limit < 0 || effortRank(choice.effort) <= limit) return { choice };
  for (let rank = limit; rank >= 0; rank--) {
    const effort = EFFORT_ORDER[rank];
    if (providerEffortError(choice.vendor, effort)) continue;
    const resolved = resolveModelForEffort(choice.vendor, choice.model, effort);
    if (effortRank(resolved.effort) > limit) continue;
    return {
      choice: { ...choice, ...resolved },
      clamp: { requested: choice.effort, effective: resolved.effort, ceiling, reason: "saved executor effort" },
    };
  }
  throw new Error(`${choice.vendor} cannot run ${choice.model ?? "its default model"} at or below executor effort ${ceiling}`);
}

// The one model change routing can make (1.41.0): an executor assignment routed to the high tier runs the operator's `executor_high`
// ({vendor, model, effort}) instead of the run's executor model. Same vendor only, so the attester rule never moves. The operator
// chose this effort for this model, so the executor effort cap does not apply to it. Any other choice is returned as it is.
export function executorHighChoice(choice, high) {
  if (!isObj(high) || !high.model || choice?.tier !== "high" || choice.vendor !== high.vendor) return choice;
  return { ...choice, ...resolveModelForEffort(high.vendor, high.model, high.effort) };
}

// Recomputes trace, fallback, routed and ran from a stored decision with no client and no child process. `ctx` is
// {menu, ceiling}: the run's stored routing.menu and routing.ceiling (a decision does not hold them). A decision with
// `answers: null` is recomputed with routed (and ran) equal to its fixed_choice, except that a `fallback` (never a `fixed`
// decision) to which the D7 exception applies runs the stored menu entry of facts.min_tier; a decision with fallback `invalid
// answer` has its answers_received re-validated. A `caught` decision is recomputed by the same rule from its stored facts.
export function replayDecision(decision, policy = null, ctx = {}) {
  const fixed = validate(FIXED_SCHEMA, rd(decision, "fixed_choice"), { point: "gate" }).value ?? { vendor: null, model: null, effort: null };
  const fixedChoice = { vendor: fixed.vendor ?? null, model: fixed.model ?? null, effort: fixed.effort ?? null, tier: null };
  try {
    const replayed = replayInner(decision, policy ?? policyOfDecision(decision), ctx, fixedChoice);
    const high = rd(decision, "point") === "executor" ? executorHighChoice(replayed.ran, rd(decision, "executor_high")) : replayed.ran;
    if (high !== replayed.ran) {
      replayed.ran = high;
    } else if (rd(decision, "point") === "executor" && rd(decision, "effort_ceiling")) {
      const capped = capExecutorEffort(replayed.ran, rd(decision, "effort_ceiling"));
      replayed.ran = capped.choice;
      if (capped.clamp) replayed.effort_clamp = capped.clamp;
    }
    return replayed;
  } catch (err) {
    return { trace: emptyTrace(), fallback: "error", routed: copyChoice(fixedChoice), ran: copyChoice(fixedChoice), error_detail: errText(err) };
  }
}

// The policy a stored decision was made under: the version it names, v1 for one that names none. A version no policy has is
// replayed under v1 as well, which differs from what was stored whenever the two disagree, so it shows as a difference.
function policyOfDecision(d) {
  try {
    return policyFor(rd(d, "policy_version")) ?? ROUTING_POLICY;
  } catch {
    return ROUTING_POLICY;
  }
}

function replayInner(d, policy, ctx, fixedChoice) {
  const point = POINTS.includes(rd(d, "point")) ? rd(d, "point") : null;
  const mode = rd(d, "mode");
  const fr = validate(FACTS_SCHEMA, rd(d, "facts"), { point });
  const facts = fr.value ?? { ...SAFE_FACTS };
  const ceilingIn = rd(ctx, "ceiling");
  const ceiling = isTier(ceilingIn) ? ceilingIn : null;
  const rawMenu = rd(ctx, "menu");
  const legacy = rd(d, "effort_only") !== true && isLegacyMenu(rawMenu);
  const mr = legacy
    ? validateLegacyMenu(rawMenu, { effortError, vendors: [fixedChoice.vendor, REVIEW_POINTS.includes(point) ? null : facts.locked_vendor], ceiling })
    : validateMenu(rawMenu, {
        effortError,
        vendors: [fixedChoice.vendor],
        ceiling,
        modelBindings: fixedChoice.vendor && fixedChoice.model ? [{ vendor: fixedChoice.vendor, model: fixedChoice.model }] : [],
      });
  const menu = mr.ok ? mr.menu : null;
  const topRole = rd(d, "role");
  const stateRole = rd(rd(d, "state"), "role");
  // Newly written decisions (including aux turns on resumed legacy-menu runs) persist top-level `role`;
  // older pre-PR legacy corpus records omit top-level `role` and keep their historical point-based semantics.
  const role = (typeof topRole === "string" && topRole)
    ? topRole
    : (legacy ? point : ((typeof stateRole === "string" && stateRole) ? stateRole : point));
  const p = withPolicy(policy);
  const stored = rd(d, "fallback");
  let out;
  if (typeof rd(d, "fixed") === "string" && rd(d, "fixed")) {
    return { trace: emptyTrace(), fallback: null, routed: copyChoice(fixedChoice), ran: copyChoice(fixedChoice) };
  }
  if (rd(d, "caught") === true) {
    if (typeof facts.fixed_reason === "string" && facts.fixed_reason) return { trace: emptyTrace(), fallback: null, routed: copyChoice(fixedChoice), ran: copyChoice(fixedChoice) };
    out = { fallback: "error", trace: emptyTrace(), routed: copyChoice(fixedChoice) };
  } else {
    let answers = rd(d, "answers");
    if (!answers) answers = rd(d, "answers_received");
    if (!answers) {
      // whether a request failed is a fact of the decision, judged by the timeout of the policy it was recorded under, never by a counterfactual's
      const reason = noAnswerReason(d, stored, policyOfDecision(d));
      out = { trace: emptyTrace(), routed: copyChoice(fixedChoice), fallback: reason === UNSUPPORTED ? null : reason, unsupported: reason === UNSUPPORTED };
    } else {
      const av = validateAnswers(answers);
      if (!av.ok) out = { fallback: "invalid answer", trace: emptyTrace(), routed: copyChoice(fixedChoice) };
      else if (!menu) out = { fallback: "invalid input", trace: emptyTrace(), routed: copyChoice(fixedChoice) };
      else out = route({ answers: av.value, facts, menu, ceiling, policy: p, point, role, fixedChoice, legacy });
    }
  }
  let ran = mode === "live" && !out.fallback ? copyChoice(out.routed) : copyChoice(fixedChoice);
  let trace = out.trace;
  if (out.fallback) {
    const x = d7({ mode, point, facts, menu, fixedChoice, legacy });
    if (x) {
      ran = x.ran;
      trace = { ...trace, guards: [...trace.guards, x.guard] };
    }
  }
  return { trace, fallback: out.fallback ?? null, routed: out.routed, ran, ...(out.unsupported ? { unsupported: true } : {}) };
}

// The fields of a stored decision that differ from its replay (a stored `fallback` that is absent counts as null). A decision
// without an answer whose reason its own evidence does not support always differs in `fallback`, whatever was stored there.
export function replayDifferences(decision, replayed) {
  const same = (a, b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
  const diff = ["routed", "ran", "fallback", "effort_clamp"].filter((k) => !same(rd(decision, k), replayed[k]));
  if (replayed?.unsupported && !diff.includes("fallback")) diff.push("fallback");
  return diff;
}

// ---------- the summary of a run's decisions (the report's `## Routing` table, `impl_status` and review `status`) ----------

export const SUMMARY_POINTS = ["executor", "attester", "gate"];
const ESCALATION_GUARDS = ["escalation"];
const FLOOR_GUARDS = ["floor", "review floor"];
// fallbacks the routing child returns before contacting Jev: they made no request
const REQUESTLESS_REASONS = new Set(["missing key", "missing sdk"]);

// One decision point's row from its decisions. `fixed arm` counts every decision: each would have run the fixed settings. A
// `fallback` or `fixed` decision counts in no routed column. A decision made a request unless it is `fixed`, an `invalid input`
// fallback or a `caught` one. The median of an even count is the mean of the two middle latencies.
export function summarizeDecisions(decisions) {
  const list = Array.isArray(decisions) ? decisions.filter((d) => d && typeof d === "object") : [];
  const row = {
    decisions: list.length,
    fixed_arm: list.length,
    rules_only: { quick: 0, standard: 0, high: 0, fixed: 0 },
    routed: { quick: 0, standard: 0, high: 0 },
    fallbacks: {},
    fixed: 0,
    escalations: 0,
    floors: 0,
    requests: 0,
    latency_median_ms: null,
    latency_max_ms: null,
  };
  const latencies = [];
  for (const d of list) {
    const ro = d.rules_only?.tier;
    if (Object.hasOwn(row.rules_only, ro)) row.rules_only[ro] += 1;
    const isFixed = typeof d.fixed === "string" && d.fixed !== "";
    if (isFixed) row.fixed += 1;
    else if (typeof d.fallback === "string" && d.fallback) row.fallbacks[d.fallback] = (row.fallbacks[d.fallback] ?? 0) + 1;
    else {
      if (Object.hasOwn(row.routed, d.routed?.tier)) row.routed[d.routed.tier] += 1;
      const guards = Array.isArray(d.trace?.guards) ? d.trace.guards.map((g) => g?.guard) : [];
      if (guards.some((g) => ESCALATION_GUARDS.includes(g))) row.escalations += 1;
      if (guards.some((g) => FLOOR_GUARDS.includes(g))) row.floors += 1;
    }
    if (!isFixed && d.fallback !== "invalid input" && d.caught !== true && !REQUESTLESS_REASONS.has(d.fallback) && typeof d.latency_ms === "number" && Number.isFinite(d.latency_ms)) latencies.push(d.latency_ms);
  }
  row.requests = latencies.length;
  if (latencies.length) {
    latencies.sort((a, b) => a - b);
    const mid = latencies.length >> 1;
    row.latency_median_ms = latencies.length % 2 ? latencies[mid] : (latencies[mid - 1] + latencies[mid]) / 2;
    row.latency_max_ms = latencies[latencies.length - 1];
  }
  return row;
}

// {point: row} for the points given (default: the three build points) from a flat list of decisions.
export function summarizeByPoint(decisions, points = SUMMARY_POINTS) {
  const list = Array.isArray(decisions) ? decisions : [];
  return Object.fromEntries(points.map((p) => [p, summarizeDecisions(list.filter((d) => d?.point === p))]));
}

// `<vendor> <n>` pairs over the vendors the decisions ran, or "none".
export function vendorPicks(decisions) {
  const n = {};
  for (const d of Array.isArray(decisions) ? decisions : []) {
    const v = d?.ran?.vendor;
    if (typeof v === "string" && v) n[v] = (n[v] ?? 0) + 1;
  }
  const pairs = Object.keys(n).sort().map((v) => `${v} ${n[v]}`);
  return pairs.length ? pairs.join(", ") : "none";
}
