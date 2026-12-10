// Verification maps (S03): the manifest contract, the feature inventory, the execution / cleanup / credit records.
//
// A repo's approved environment recipe starts services and nothing more. A verification map is a second, separately
// approved file, <repo>/.spec-ralph/verification/manifest.json (git-excluded like the recipe), that says how to drive
// one feature of the running application and what to observe. It is never part of the recipe's approval: this module
// does not read or write the approval record (<stateDir>/environments/).
//
// Map state lives at <stateDir>/verification-maps/<sha256 of recipeRoot(repo)>/:
//   credit.json                       the only file recordCredit writes; credit comes only from a passing execution
//   executions/<execution_id>.json    the execution record (writeExecution)
//   executions/<execution_id>.cleanup.json   the cleanup record (writeCleanup)
//   evidence/<execution_id>/          artifacts and bundle.json
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { loadRecipe, recipeRoot } from "./environment.mjs";
import { claimCheckProblem, CHECK_LEVELS } from "./orbstack.mjs";
import { withFileLock } from "./workspace.mjs";

export const MAP_DIR = ".spec-ralph/verification";
export const MAP_FILE = "manifest.json";
export const SCHEMA_VERSION = 1;

export const TOP_KEYS = ["schema_version", "features"];
export const FEATURE_KEYS = ["id", "title", "covers", "source_paths", "procedure_doc", "helpers", "launch", "doctor", "drive", "evidence", "side_effects", "cleanup"];
const REQUIRED_FEATURE_KEYS = FEATURE_KEYS.filter((k) => k !== "side_effects");
// the union of every step key; each section accepts its own subset (see STEP_SECTION_KEYS)
export const STEP_KEYS = ["name", "service", "argv", "expected", "observation", "timeout_sec", "artifact_path", "level", "kind", "phase", "effect"];
const BASE_STEP_KEYS = ["name", "service", "argv", "expected", "observation", "timeout_sec", "artifact_path", "level"];
const STEP_SECTION_KEYS = {
  doctor: BASE_STEP_KEYS,
  cleanup: BASE_STEP_KEYS,
  drive: [...BASE_STEP_KEYS, "kind"],
  evidence: [...BASE_STEP_KEYS, "kind", "phase", "effect"],
};
// a claim whose every field is valid: fieldProblem swaps in one field of a step at a time
const VALID_CLAIM_FIELDS = { claim: "feature.step", service: "app", argv: ["true"], expected: "ok", observation: "ok", timeout_sec: 120 };
const HELPER_KEYS = ["path", "sha256"];
const LAUNCH_KEYS = ["services"];
const SIDE_EFFECT_KEYS = ["none"];
const DRIVE_KINDS = ["precondition", "action"];
const EVIDENCE_KINDS = ["visible", "side_effect"];
const EVIDENCE_PHASES = ["before", "after"];

export const EXECUTION_KEYS = ["execution_id", "repo", "feature_id", "feature_sha256", "map_sha256", "environment_sha256", "revision", "control_of", "status", "worktree", "deployment", "phases", "artifacts", "classification", "control_execution_id", "environment_changed_since_credit", "started_at", "finished_at"];
export const CREDIT_KEYS = ["schema_version", "features"];
export const CREDIT_ENTRY_KEYS = ["feature_sha256", "execution_id", "revision", "environment_sha256", "credited_at"];
export const CLEANUP_KEYS = ["execution_id", "ok", "steps", "removed", "residual", "worktree_removed", "finished_at"];
export const PHASE_NAMES = ["launch", "doctor", "drive", "evidence"];

// classification value -> one-line meaning
export const CLASSIFICATIONS = {
  pass: "Every phase passed: the feature works as its procedure says.",
  environment_blocked: "The environment could not run the procedure (no approved recipe, Launch failed, or a Doctor environment or readiness check failed), so nothing is learned about the feature.",
  instance_mismatch: "The deployment is not the one this run started: a container belongs to another project, or the running source is not the requested revision.",
  procedure_drift: "The procedure no longer fits the application: a helper changed, a precondition failed, or the same procedure fails on the revision that once passed.",
  product_defect: "The procedure passes on the credited revision but fails now: the product changed and the feature broke.",
  unclassified: "An action or evidence step failed for a feature never credited, so there is no known-good revision to compare against.",
};

// ---- small helpers

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmptyString = (v) => typeof v === "string" && v.length > 0;
const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const EXECUTION_ID = /^i-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const DEPLOYMENT_ID = /^[0-9a-f]{32}$/;
const EVIDENCE_ID = /^E-[0-9a-f]{32}$/;
const isoTime = (v) => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v) && !Number.isNaN(Date.parse(v));

// Validation reads untrusted JSON: a value is type-checked before any string, array or object operation, and a value that
// is put in a message goes through show(), which cannot throw.
const show = (v) => {
  try {
    const out = JSON.stringify(v);
    return typeof out === "string" ? out : String(typeof v);
  } catch {
    return typeof v;
  }
};
// equality key of a raw value: equal values collide whatever their type (42 and "42" do not)
const rawKey = (v) => `${typeof v}:${show(v)}`;
const safeString = (v) => (typeof v === "string" ? v : show(v));

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
const inside = (root, file) => file === root || file.startsWith(root + path.sep);
const git = (dir, args) =>
  spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// ---- state directory

export const mapStateDir = (stateDir, repo) => path.join(path.resolve(String(stateDir)), "verification-maps", sha256(recipeRoot(repo)));
const creditFile = (stateDir, repo) => path.join(mapStateDir(stateDir, repo), "credit.json");
export const executionPath = (stateDir, repo, executionId) => {
  if (!EXECUTION_ID.test(executionId ?? "")) throw new Error("invalid execution id");
  return path.join(mapStateDir(stateDir, repo), "executions", `${executionId}.json`);
};
export const cleanupPath = (stateDir, repo, executionId) => {
  if (!EXECUTION_ID.test(executionId ?? "")) throw new Error("invalid execution id");
  return path.join(mapStateDir(stateDir, repo), "executions", `${executionId}.cleanup.json`);
};
export const evidenceDir = (stateDir, repo, executionId) => {
  if (!EXECUTION_ID.test(executionId ?? "")) throw new Error("invalid execution id");
  return path.join(mapStateDir(stateDir, repo), "evidence", executionId);
};

// ---- manifest validation

function unknownKeys(obj, allowed, where) {
  return Object.keys(obj).filter((k) => !allowed.includes(k)).map((k) => `${where}: unknown key ${JSON.stringify(k)}`);
}

// repo-relative path: no absolute form, no "..", no backslash tricks. -> normalized value or null
function relPath(raw) {
  if (!nonEmptyString(raw) || raw.includes("\0") || path.isAbsolute(raw) || raw.startsWith("~") || /^[A-Za-z]:/.test(raw) || raw.includes("\\")) return null;
  const value = path.posix.normalize(raw);
  if (value === "." || value === ".." || value.startsWith("../")) return null;
  return value;
}

// Every check below is independent of every other: no check is skipped, short-circuited or turned into an else-branch
// because another one failed. A uniqueness check runs on the raw value, whatever its format.
function stepProblems(feature, section, step, index, names, rawFeatureId) {
  const label = (name) => `${feature} ${section}[${name ?? index}]`;
  if (!isObject(step)) return [`${label()}: a step must be an object`];
  const where = label(typeof step.name === "string" ? step.name : undefined);
  const problems = unknownKeys(step, STEP_SECTION_KEYS[section], where);
  if (typeof step.name !== "string" || !ID.test(step.name)) problems.push(`${where}: name must match ${ID}`);
  if (step.name !== undefined) {
    const key = rawKey(step.name);
    if (names.has(key)) problems.push(`${where}: duplicate step name ${show(step.name)} in feature ${feature}`);
    names.add(key);
  }
  const { kind, phase, effect } = step;
  // one independent check per field: claimCheckProblem stops at its first problem, so it only decides single fields here
  const fieldProblem = (field, message) => {
    try {
      const probe = { ...VALID_CLAIM_FIELDS, [field]: step[field] };
      if (claimCheckProblem(probe)) problems.push(`${where}: ${message}`);
    } catch (e) {
      problems.push(`${where}: ${field} could not be checked: ${safeString(e?.message)}`);
    }
  };
  fieldProblem("service", "service must be a service name (letters, digits, _ . -)");
  fieldProblem("argv", "argv must be a non-empty list of strings with no NUL characters");
  fieldProblem("expected", "expected must be one non-empty line of at most 1000 characters");
  fieldProblem("observation", "observation must be a non-empty string of at most 1000 characters");
  fieldProblem("timeout_sec", "timeout_sec must be an integer from 1 through 600");
  fieldProblem("artifact_path", "artifact_path must be a non-empty path of at most 1000 characters inside the verification service, with no \"..\" or control characters");
  fieldProblem("level", `level must be one of ${CHECK_LEVELS.join(", ")}`);
  // the claim id OrbStack receives is composed from two manifest fields: the runtime's own validator decides it
  if (typeof rawFeatureId === "string" && typeof step.name === "string") {
    try {
      if (claimCheckProblem({ ...VALID_CLAIM_FIELDS, claim: `${rawFeatureId}.${step.name}` })) {
        problems.push(`${where}: the claim id ${JSON.stringify(`${rawFeatureId}.${step.name}`)} (<feature>.<step>) is rejected by OrbStack (at most 128 characters from letters, digits and _ . : / -)`);
      }
    } catch (e) {
      problems.push(`${where}: the claim id could not be checked: ${safeString(e?.message)}`);
    }
  }
  if (section === "drive") {
    if (kind === undefined) problems.push(`${where}: a drive step needs a kind (${DRIVE_KINDS.join(" or ")})`);
    else if (!DRIVE_KINDS.includes(kind)) problems.push(`${where}: kind must be ${DRIVE_KINDS.join(" or ")}`);
  }
  if (section === "evidence") {
    if (!EVIDENCE_KINDS.includes(kind)) problems.push(`${where}: kind must be ${EVIDENCE_KINDS.join(" or ")}`);
    if (!EVIDENCE_PHASES.includes(phase)) problems.push(`${where}: phase must be ${EVIDENCE_PHASES.join(" or ")}`);
    if (kind === "side_effect" && (typeof effect !== "string" || !ID.test(effect))) problems.push(`${where}: a side_effect step needs an effect id matching ${ID}`);
    else if (effect !== undefined && (typeof effect !== "string" || !ID.test(effect))) problems.push(`${where}: effect must match ${ID}`);
  }
  return problems;
}

function featureShapeProblems(feature, entry, index) {
  const id = isObject(entry) && typeof entry.id === "string" ? entry.id : `#${index}`;
  if (!isObject(entry)) return [`feature ${id}: must be an object`];
  const problems = unknownKeys(entry, FEATURE_KEYS, `feature ${id}`);
  for (const key of REQUIRED_FEATURE_KEYS) if (!Object.hasOwn(entry, key)) problems.push(`feature ${id}: missing ${key}`);
  if (Object.hasOwn(entry, "id") && (typeof entry.id !== "string" || !ID.test(entry.id))) problems.push(`feature ${id}: id must match ${ID}`);
  if (Object.hasOwn(entry, "title") && !nonEmptyString(entry.title)) problems.push(`feature ${id}: title must be a non-empty string`);
  for (const key of ["covers", "source_paths"]) {
    if (!Object.hasOwn(entry, key)) continue;
    if (!Array.isArray(entry[key]) || !entry[key].length || entry[key].some((v) => !nonEmptyString(v))) problems.push(`feature ${id}: ${key} must be a non-empty list of strings`);
  }
  if (Array.isArray(entry.source_paths)) {
    for (const p of entry.source_paths) if (nonEmptyString(p) && relPath(p) === null) problems.push(`feature ${id}: source_paths entry ${JSON.stringify(p)} must be repo-relative`);
  }
  if (Object.hasOwn(entry, "procedure_doc") && !nonEmptyString(entry.procedure_doc)) problems.push(`feature ${id}: procedure_doc must be a path relative to ${MAP_DIR}`);
  if (Object.hasOwn(entry, "helpers")) {
    if (!Array.isArray(entry.helpers)) problems.push(`feature ${id}: helpers must be a list`);
    else {
      const helperPaths = new Set();
      entry.helpers.forEach((h, i) => {
        if (!isObject(h)) return problems.push(`feature ${id} helpers[${i}]: must be an object`);
        if (h.path !== undefined) {
          const key = rawKey(h.path);
          if (helperPaths.has(key)) problems.push(`feature ${id} helpers[${i}]: duplicate helper path ${show(h.path)}`);
          helperPaths.add(key);
        }
        problems.push(...unknownKeys(h, HELPER_KEYS, `feature ${id} helpers[${i}]`));
        if (!nonEmptyString(h.path)) problems.push(`feature ${id} helpers[${i}]: path must be a non-empty string`);
        if (typeof h.sha256 !== "string" || !HEX64.test(h.sha256)) problems.push(`feature ${id} helpers[${i}]: sha256 must be 64 hex characters`);
      });
    }
  }
  // a malformed launch lists no services: every step's service is then reported as not launched
  const services = isObject(entry.launch) && Array.isArray(entry.launch.services) ? entry.launch.services : [];
  if (Object.hasOwn(entry, "launch")) {
    if (!isObject(entry.launch)) problems.push(`feature ${id}: launch must be an object`);
    else {
      problems.push(...unknownKeys(entry.launch, LAUNCH_KEYS, `feature ${id} launch`));
      if (!Array.isArray(entry.launch.services) || !services.length || services.some((s) => !nonEmptyString(s))) problems.push(`feature ${id}: launch.services must be a non-empty list of service names`);
    }
  }
  if (Object.hasOwn(entry, "side_effects")) {
    if (!isObject(entry.side_effects)) problems.push(`feature ${id}: side_effects must be an object`);
    else {
      problems.push(...unknownKeys(entry.side_effects, SIDE_EFFECT_KEYS, `feature ${id} side_effects`));
      if (!nonEmptyString(entry.side_effects.none)) problems.push(`feature ${id}: side_effects.none must be a non-empty reason`);
    }
  }
  const names = new Set();
  // a missing or malformed section counts as an empty one for every coverage check below
  const sections = {};
  for (const section of ["doctor", "drive", "evidence", "cleanup"]) {
    sections[section] = [];
    if (!Object.hasOwn(entry, section)) continue;
    if (!Array.isArray(entry[section])) {
      problems.push(`feature ${id}: ${section} must be a list of steps`);
      continue;
    }
    sections[section] = entry[section];
    entry[section].forEach((step, i) => {
      problems.push(...stepProblems(id, section, step, i, names, entry.id));
      if (isObject(step) && nonEmptyString(step.service) && !services.includes(step.service)) {
        problems.push(`feature ${id} ${section}[${typeof step.name === "string" ? step.name : i}]: service ${JSON.stringify(step.service)} is not in launch.services`);
      }
    });
  }
  if (!sections.doctor.length) problems.push(`feature ${id}: doctor must have at least one step`);
  if (!sections.drive.length) problems.push(`feature ${id}: drive must have at least one step`);
  const evidence = sections.evidence.filter(isObject);
  if (!evidence.some((s) => s.kind === "visible")) problems.push(`feature ${id}: evidence needs at least one visible step`);
  const sideEffects = evidence.filter((s) => s.kind === "side_effect");
  const none = isObject(entry.side_effects) && nonEmptyString(entry.side_effects.none);
  if (!sideEffects.length && !none) problems.push(`feature ${id}: evidence needs a side_effect step, or side_effects.none with the reason there is none`);
  const effects = [...new Set(sideEffects.map((s) => s.effect).filter((e) => typeof e === "string"))];
  for (const effect of effects) {
    for (const phase of EVIDENCE_PHASES) {
      if (!sideEffects.some((s) => s.effect === effect && s.phase === phase)) problems.push(`feature ${id}: side effect ${JSON.stringify(effect)} has no ${phase} step`);
    }
  }
  return problems;
}

// The schema-only part of validateMap: no file system. -> [problem]
export function validateShape(map) {
  if (!isObject(map)) return ["the manifest must be a JSON object"];
  // every manifest-level problem names the feature(s) the manifest declares, so no diagnostic is feature-less
  const ids = Array.isArray(map.features) ? map.features.filter((e) => isObject(e) && typeof e.id === "string").map((e) => e.id) : [];
  const who = ids.length ? `manifest (feature ${ids.join(", ")})` : "manifest";
  const problems = unknownKeys(map, TOP_KEYS, who);
  if (map.schema_version !== SCHEMA_VERSION) problems.push(`${who}: schema_version must be ${SCHEMA_VERSION}`);
  if (!Array.isArray(map.features) || !map.features.length) {
    problems.push(`${who}: features must be a non-empty list`);
    return problems;
  }
  const seen = new Set();
  map.features.forEach((entry, i) => {
    if (isObject(entry) && entry.id !== undefined) {
      const key = rawKey(entry.id);
      if (seen.has(key)) problems.push(`feature ${safeString(entry.id)}: duplicate feature id`);
      seen.add(key);
    }
    try {
      problems.push(...featureShapeProblems(map.features[i], entry, i));
    } catch (e) {
      problems.push(`feature ${isObject(entry) && typeof entry.id === "string" ? entry.id : `#${i}`}: the schema checks failed: ${safeString(e?.message)}`);
    }
  });
  return problems;
}

const isTracked = (root, rel) => git(root, ["ls-files", "--error-unmatch", "--", rel]).status === 0 && git(root, ["cat-file", "-e", `HEAD:${rel}`]).status === 0;

// isTracked for every one of `rels` in two spawns instead of two per path -> Map rel -> boolean. Only a plain path (letters,
// digits, `_ . - /` and a blank inside; no pathspec magic, no line break) is asked here, and only a "blob" or "tree" answer of
// `cat-file --batch-check` and a clean `ls-files --error-unmatch` of all of them at once are taken: whatever else (a gitlink,
// a path the index lacks, any other status) is asked one path at a time as before.
function trackedBatch(root, rels) {
  const out = new Map();
  const plain = [...new Set(rels)].filter((rel) => rel.split("/").every((seg) => /^(?!\.\.?$)[A-Za-z0-9_.-]+(?: [A-Za-z0-9_.-]+)*$/.test(seg)));
  if (plain.length) {
    const inIndex = git(root, ["ls-files", "--error-unmatch", "--", ...plain]).status === 0;
    const cat = inIndex ? spawnSync("git", ["-C", root, "cat-file", "--batch-check"], { input: plain.map((rel) => `HEAD:${rel}\n`).join(""), encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }) : null;
    const lines = cat && cat.status === 0 && !cat.error ? cat.stdout.split("\n") : null;
    if (lines) lines.pop();
    if (lines && lines.length === plain.length) {
      plain.forEach((rel, i) => {
        if (/^[0-9a-f]{40,64} (?:blob|tree) \d+$/.test(lines[i])) out.set(rel, true);
      });
    }
  }
  return out;
}

// the file checks of one feature
function featureFileProblems(root, entry, recipe, index, trackedOf = new Map()) {
  const id = typeof entry.id === "string" ? entry.id : `#${index}`;
  const problems = [];
  const mapDir = path.join(root, MAP_DIR);
  if (typeof entry.procedure_doc === "string" && entry.procedure_doc) {
    const doc = path.resolve(mapDir, entry.procedure_doc);
    const lexicallyOutside = path.isAbsolute(entry.procedure_doc) || !inside(path.resolve(mapDir), doc);
    const present = isFile(doc);
    if (lexicallyOutside) problems.push(`feature ${id}: procedure_doc ${JSON.stringify(entry.procedure_doc)} is outside ${MAP_DIR}`);
    if (!present) problems.push(`feature ${id}: procedure_doc ${JSON.stringify(entry.procedure_doc)} is missing`);
    if (present && !lexicallyOutside && !inside(real(mapDir), real(doc))) problems.push(`feature ${id}: procedure_doc ${JSON.stringify(entry.procedure_doc)} is outside ${MAP_DIR}`);
  }
  const realRoot = real(root);
  // a literal source path may be missing or untracked (deleted or renamed after the credited revision: the feature is then
  // stale, not invalid); only a path that exists and resolves outside the repo is rejected
  for (const source of Array.isArray(entry.source_paths) ? entry.source_paths : []) {
    const rel = relPath(source);
    if (rel === null || /[*?[\]{}]/.test(rel)) continue; // not repo-relative (reported by the shape checks) or a pattern
    const file = path.resolve(root, rel);
    if (fs.existsSync(file) && !inside(realRoot, real(file))) problems.push(`feature ${id} source_paths entry ${JSON.stringify(source)}: path is outside the repo`);
  }
  const seenHelpers = new Set();
  for (const helper of Array.isArray(entry.helpers) ? entry.helpers : []) {
    if (!isObject(helper) || !nonEmptyString(helper.path)) continue;
    // a duplicate entry is reported by the shape checks; its file-level diagnostics are identical to the first entry's, but its
    // digest is declared independently and is checked on its own
    const duplicate = seenHelpers.has(helper.path);
    seenHelpers.add(helper.path);
    const where = `feature ${id} helper ${helper.path}`;
    const rel = relPath(helper.path);
    const file = rel === null ? null : path.resolve(root, rel);
    const lexicallyOutside = file === null || !inside(path.resolve(root), file);
    if (lexicallyOutside) {
      if (!duplicate) problems.push(`${where}: path is outside the repo`);
      continue; // no repo-relative path exists to look up, read or ask git about
    }
    // existence, containment, tracking and digest are four independent checks of the same file
    let bytes = null;
    if (!inside(realRoot, real(file))) {
      if (!duplicate) problems.push(`${where}: path is outside the repo`);
    } else {
      try {
        bytes = fs.readFileSync(file);
      } catch {
        if (!duplicate) problems.push(`${where}: file is missing`);
      }
    }
    const tracked = trackedOf.has(rel) ? trackedOf.get(rel) : isTracked(root, rel);
    if (!tracked && !duplicate) problems.push(`${where}: file is not tracked at HEAD`);
    if (bytes !== null && typeof helper.sha256 === "string" && HEX64.test(helper.sha256) && sha256(bytes) !== helper.sha256) problems.push(`${where}: sha256 does not match the file's bytes`);
  }
  if (recipe && Array.isArray(entry.launch?.services)) {
    for (const name of entry.launch.services) {
      if (nonEmptyString(name) && !recipe.services.includes(name)) problems.push(`feature ${id}: launch.services lists ${JSON.stringify(name)}, which the environment recipe does not list`);
    }
  }
  return problems;
}

// Every problem of a map, schema and files; never stops at the first. -> [problem]
// `loadedRecipe`: the result of loadRecipe(root) when the caller has it already; it is read from disk otherwise.
export function validateMap(root, map, loadedRecipe = null) {
  const problems = validateShape(map);
  if (!isObject(map) || !Array.isArray(map.features)) return problems;
  let recipe = null;
  try {
    const loaded = loadedRecipe ?? loadRecipe(root);
    if (loaded.exists && !loaded.problems.length && Array.isArray(loaded.recipe?.services)) recipe = loaded.recipe;
  } catch {
    recipe = null;
  }
  // one batched answer for the helper files git is asked about; a path it does not settle is asked on its own later
  let trackedOf = new Map();
  try {
    const helperRels = [];
    for (const entry of map.features) {
      for (const helper of isObject(entry) && Array.isArray(entry.helpers) ? entry.helpers : []) {
        const rel = isObject(helper) && nonEmptyString(helper.path) ? relPath(helper.path) : null;
        if (rel !== null && inside(path.resolve(root), path.resolve(root, rel))) helperRels.push(rel);
      }
    }
    trackedOf = trackedBatch(root, helperRels);
  } catch {
    trackedOf = new Map();
  }
  map.features.forEach((entry, i) => {
    if (!isObject(entry)) return;
    try {
      problems.push(...featureFileProblems(root, entry, recipe, i, trackedOf));
    } catch (e) {
      problems.push(`feature ${typeof entry.id === "string" ? entry.id : `#${i}`}: the file checks failed: ${safeString(e?.message)}`);
    }
  });
  return problems;
}

// ---- feature hash

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  return value;
}

// SHA-256 over: JSON.stringify of the entry with keys sorted recursively, then the bytes of its procedure_doc, then each
// helper's `path:sha256` (as the manifest declares it), in manifest order. No separators.
export function featureHash(root, feature) {
  const hash = crypto.createHash("sha256");
  hash.update(JSON.stringify(canonical(feature)));
  let doc;
  try {
    const mapDir = path.resolve(root, MAP_DIR);
    const file = path.resolve(mapDir, typeof feature?.procedure_doc === "string" ? feature.procedure_doc : "");
    doc = inside(mapDir, file) ? fs.readFileSync(file) : Buffer.alloc(0);
  } catch {
    doc = Buffer.alloc(0);
  }
  hash.update(doc);
  for (const helper of Array.isArray(feature?.helpers) ? feature.helpers : []) hash.update(`${isObject(helper) ? safeString(helper.path) : show(helper)}:${isObject(helper) ? safeString(helper.sha256) : ""}`);
  return hash.digest("hex");
}

// -> { path, root, exists, map, sha256, problems, recipe, features: [{id, sha256, entry}] }
// recipe: "available" when a valid recipe file exists (the launch.services check ran), else "unavailable"
export function loadMap(repo) {
  const root = recipeRoot(repo);
  const file = path.join(root, MAP_DIR, MAP_FILE);
  const loadedRecipe = loadRecipe(root);
  const recipe = loadedRecipe.exists && !loadedRecipe.problems.length ? "available" : "unavailable";
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    return { path: file, root, exists: false, map: null, sha256: null, problems: [`no verification map at ${file}`], recipe, features: [] };
  }
  const hash = sha256(bytes);
  let map;
  try {
    map = JSON.parse(bytes.toString("utf8"));
  } catch (e) {
    return { path: file, root, exists: true, map: null, sha256: hash, problems: [`the verification map is not valid JSON: ${e.message}`], recipe, features: [] };
  }
  const problems = validateMap(root, map, loadedRecipe);
  // schema v1 is single-repo: a workspace root has no recipe of its own and is refused
  if (fs.existsSync(path.join(root, ".spec-workspace.json"))) problems.unshift("verification maps are single-repo in schema v1");
  const features = isObject(map) && Array.isArray(map.features)
    ? map.features.filter((e) => isObject(e) && typeof e.id === "string").map((entry) => ({ id: entry.id, sha256: featureHash(root, entry), entry }))
    : [];
  return { path: file, root, exists: true, map, sha256: hash, problems, recipe, features };
}

// ---- record validators: each -> [problem]

function phaseProblems(name, phase) {
  if (!isObject(phase)) return [`phases.${name} must be an object`];
  const problems = [];
  if (typeof phase.ran !== "boolean") problems.push(`phases.${name}.ran must be a boolean`);
  if (phase.ran === true || phase.ok !== undefined) if (typeof phase.ok !== "boolean") problems.push(`phases.${name}.ok must be a boolean`);
  if (phase.ran === true || phase.steps !== undefined) {
    if (!Array.isArray(phase.steps)) problems.push(`phases.${name}.steps must be a list`);
    else {
      phase.steps.forEach((s, i) => {
        const w = `phases.${name}.steps[${i}]`;
        if (!isObject(s)) return problems.push(`${w} must be an object`);
        for (const k of Object.keys(s)) if (!["name", "kind", "phase", "evidence_id", "outcome", "reason", "exit_code", "timed_out"].includes(k)) problems.push(`${w}: unknown key ${JSON.stringify(k)}`);
        if (!nonEmptyString(s.name)) problems.push(`${w}.name must be a non-empty string`);
        if (!nonEmptyString(s.outcome)) problems.push(`${w}.outcome must be a non-empty string`);
        for (const k of ["kind", "phase", "reason"]) if (s[k] !== undefined && typeof s[k] !== "string") problems.push(`${w}.${k} must be a string`);
        if (s.evidence_id !== undefined && (typeof s.evidence_id !== "string" || !EVIDENCE_ID.test(s.evidence_id))) problems.push(`${w}.evidence_id must be an E-<32 hex> id`);
        if (s.exit_code !== undefined && s.exit_code !== null && !Number.isInteger(s.exit_code)) problems.push(`${w}.exit_code must be an integer or null`);
        if (s.timed_out !== undefined && typeof s.timed_out !== "boolean") problems.push(`${w}.timed_out must be a boolean`);
      });
    }
  }
  if (phase.ran === true || phase.problems !== undefined) {
    if (!Array.isArray(phase.problems) || phase.problems.some((p) => typeof p !== "string")) problems.push(`phases.${name}.problems must be a list of strings`);
  }
  for (const k of Object.keys(phase)) if (!["ran", "ok", "steps", "problems"].includes(k)) problems.push(`phases.${name}: unknown key ${JSON.stringify(k)}`);
  return problems;
}

// The single predicate for "this record really is a pass", derived from the recorded results and never from a summary flag:
// launch, doctor, drive and evidence each ran and are ok, and every step result in them has outcome "verified". With a
// feature entry it also requires a result for every step of that feature's current procedure.
export function passProblems(record, entry = null) {
  const problems = [];
  for (const name of PHASE_NAMES) {
    const phase = record?.phases?.[name];
    if (!isObject(phase) || phase.ran !== true || phase.ok !== true) {
      problems.push(`a pass needs phases.${name} to have run and succeeded`);
      continue;
    }
    const steps = Array.isArray(phase.steps) ? phase.steps.filter(isObject) : [];
    for (const s of steps) if (s.outcome !== "verified") problems.push(`a pass needs every step verified: phases.${name} step ${JSON.stringify(s.name)} is ${JSON.stringify(s.outcome)}`);
    if (name === "launch" && !steps.length) problems.push("a pass needs at least one verified phases.launch step result");
    if (entry && name !== "launch" && Array.isArray(entry[name])) {
      for (const want of entry[name]) {
        if (isObject(want) && !steps.some((s) => s.name === want.name)) problems.push(`a pass needs a result for ${name} step ${JSON.stringify(want.name)}`);
      }
    }
  }
  if (!isObject(record?.deployment) || !DEPLOYMENT_ID.test(record.deployment.deployment_id ?? "")) problems.push("a pass needs a deployment with a deployment_id");
  return problems;
}

export function validateExecution(record, entry = null) {
  if (!isObject(record)) return ["an execution record must be an object"];
  const problems = unknownKeys(record, EXECUTION_KEYS, "execution");
  for (const key of EXECUTION_KEYS) if (!Object.hasOwn(record, key)) problems.push(`execution: missing ${key}`);
  if (problems.length) return problems;
  const r = record;
  if (!EXECUTION_ID.test(r.execution_id ?? "")) problems.push("execution_id must be i-<uuid>");
  if (!nonEmptyString(r.repo)) problems.push("repo must be a non-empty string");
  if (typeof r.feature_id !== "string" || !ID.test(r.feature_id)) problems.push("feature_id must be a feature id");
  for (const key of ["feature_sha256", "map_sha256"]) if (typeof r[key] !== "string" || !HEX64.test(r[key])) problems.push(`${key} must be 64 hex characters`);
  if (r.environment_sha256 !== null && (typeof r.environment_sha256 !== "string" || !HEX64.test(r.environment_sha256))) problems.push("environment_sha256 must be 64 hex characters or null");
  if (!nonEmptyString(r.revision) || /\s/.test(r.revision)) problems.push("revision must be a non-empty string");
  if (r.control_of !== null && !EXECUTION_ID.test(r.control_of ?? "")) problems.push("control_of must be null or an execution id");
  if (!["running", "finished"].includes(r.status)) problems.push('status must be "running" or "finished"');
  if (r.worktree !== null && !nonEmptyString(r.worktree)) problems.push("worktree must be a path or null");
  if (r.deployment !== null) {
    if (!isObject(r.deployment)) problems.push("deployment must be null or an object");
    else {
      problems.push(...unknownKeys(r.deployment, ["run_id", "deployment_id", "project"], "deployment"));
      if (!/^[ri]-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(r.deployment.run_id ?? "")) problems.push("deployment.run_id must be an id");
      if (!DEPLOYMENT_ID.test(r.deployment.deployment_id ?? "")) problems.push("deployment.deployment_id must be 32 hex characters");
      if (!/^specwf-[0-9a-f]{32}$/.test(r.deployment.project ?? "")) problems.push("deployment.project must be specwf-<deployment id>");
    }
  }
  if (!isObject(r.phases)) problems.push("phases must be an object");
  else {
    for (const k of Object.keys(r.phases)) if (!PHASE_NAMES.includes(k)) problems.push(`phases: unknown key ${JSON.stringify(k)}`);
    for (const name of PHASE_NAMES) problems.push(...phaseProblems(name, r.phases[name]));
  }
  if (!Array.isArray(r.artifacts)) problems.push("artifacts must be a list");
  else {
    r.artifacts.forEach((a, i) => {
      if (!isObject(a)) return problems.push(`artifacts[${i}] must be an object`);
      problems.push(...unknownKeys(a, ["step", "artifact_path", "sha256", "saved_as"], `artifacts[${i}]`));
      for (const k of ["step", "artifact_path", "saved_as"]) if (!nonEmptyString(a[k])) problems.push(`artifacts[${i}].${k} must be a non-empty string`);
      if (typeof a.sha256 !== "string" || !HEX64.test(a.sha256)) problems.push(`artifacts[${i}].sha256 must be 64 hex characters`);
    });
  }
  if (r.control_execution_id !== null && !EXECUTION_ID.test(r.control_execution_id ?? "")) problems.push("control_execution_id must be null or an execution id");
  if (typeof r.environment_changed_since_credit !== "boolean") problems.push("environment_changed_since_credit must be a boolean");
  if (!isoTime(r.started_at)) problems.push("started_at must be an ISO time");
  if (r.status === "running") {
    if (r.classification !== null) problems.push("a running record has classification null");
    if (r.finished_at !== null) problems.push("a running record has finished_at null");
    if (r.control_execution_id !== null) problems.push("a running record has control_execution_id null");
  } else if (r.status === "finished") {
    if (r.classification === "pass") problems.push(...passProblems(r, entry));
    if (typeof r.classification !== "string" || !Object.hasOwn(CLASSIFICATIONS, r.classification)) problems.push(`classification must be one of ${Object.keys(CLASSIFICATIONS).join(", ")}`);
    if (!isoTime(r.finished_at)) problems.push("a finished record has finished_at as an ISO time");
  }
  if (r.environment_sha256 === null) {
    if (r.status !== "finished" || r.classification !== "environment_blocked" || r.deployment !== null) {
      problems.push("environment_sha256 is null only on a finished environment_blocked record with no deployment");
    }
  }
  return problems;
}

export function validateCredit(credit) {
  if (!isObject(credit)) return ["credit must be an object"];
  const problems = unknownKeys(credit, CREDIT_KEYS, "credit");
  if (credit.schema_version !== SCHEMA_VERSION) problems.push(`credit: schema_version must be ${SCHEMA_VERSION}`);
  if (!isObject(credit.features)) {
    problems.push("credit: features must be an object");
    return problems;
  }
  for (const [id, entry] of Object.entries(credit.features)) {
    const w = `credit.features.${id}`;
    if (!ID.test(id)) problems.push(`${w}: not a feature id`);
    if (!isObject(entry)) {
      problems.push(`${w} must be an object`);
      continue;
    }
    problems.push(...unknownKeys(entry, CREDIT_ENTRY_KEYS, w));
    for (const k of ["feature_sha256", "environment_sha256"]) if (typeof entry[k] !== "string" || !HEX64.test(entry[k])) problems.push(`${w}.${k} must be 64 hex characters`);
    if (!EXECUTION_ID.test(entry.execution_id ?? "")) problems.push(`${w}.execution_id must be i-<uuid>`);
    if (!nonEmptyString(entry.revision) || /\s/.test(entry.revision)) problems.push(`${w}.revision must be a non-empty string`);
    if (!isoTime(entry.credited_at)) problems.push(`${w}.credited_at must be an ISO time`);
  }
  return problems;
}

export function validateCleanup(record) {
  if (!isObject(record)) return ["a cleanup record must be an object"];
  const problems = unknownKeys(record, CLEANUP_KEYS, "cleanup");
  for (const key of CLEANUP_KEYS) if (!Object.hasOwn(record, key)) problems.push(`cleanup: missing ${key}`);
  if (problems.length) return problems;
  if (!EXECUTION_ID.test(record.execution_id ?? "")) problems.push("execution_id must be i-<uuid>");
  if (typeof record.ok !== "boolean") problems.push("ok must be a boolean");
  if (!Array.isArray(record.steps) || record.steps.some((s) => !isObject(s))) problems.push("steps must be a list of objects");
  if (!Array.isArray(record.removed) || record.removed.some((d) => typeof d !== "string" || !DEPLOYMENT_ID.test(d))) problems.push("removed must be a list of deployment ids");
  if (!Array.isArray(record.residual) || record.residual.some((r) => !(nonEmptyString(r) || (isObject(r) && nonEmptyString(r.id))))) problems.push("residual must be a list of resource ids");
  if (typeof record.worktree_removed !== "boolean") problems.push("worktree_removed must be a boolean");
  if (!isoTime(record.finished_at)) problems.push("finished_at must be an ISO time");
  return problems;
}

// ---- execution and cleanup records

// -> the record, or null when there is none (or it is not valid JSON)
export const readExecution = (stateDir, repo, executionId) => readJsonFile(executionPath(stateDir, repo, executionId));

// Refuses (throws, writes nothing) a record that fails validateExecution. The only writer of executions/<id>.json.
export function writeExecution(stateDir, repo, record) {
  // with the feature entry loadable, a finished pass must carry a result for every current step
  let entry = null;
  if (isObject(record) && typeof record.feature_id === "string") {
    try {
      entry = loadMap(repo).features.find((f) => f.id === record.feature_id)?.entry ?? null;
    } catch {
      entry = null;
    }
  }
  const problems = validateExecution(record, entry);
  if (problems.length) throw new Error(`invalid execution record: ${problems.join("; ")}`);
  writeJson(executionPath(stateDir, repo, record.execution_id), record);
  return record;
}

export const readCleanup = (stateDir, repo, executionId) => readJsonFile(cleanupPath(stateDir, repo, executionId));

// The only writer of executions/<id>.cleanup.json. Refuses a record that fails validateCleanup.
export function writeCleanup(stateDir, repo, record) {
  const problems = validateCleanup(record);
  if (problems.length) throw new Error(`invalid cleanup record: ${problems.join("; ")}`);
  writeJson(cleanupPath(stateDir, repo, record.execution_id), record);
  return record;
}

// ---- credit

// -> { schema_version: 1, features: {...} }; an absent file is an empty credit; a present but invalid file throws
export function readCredit(stateDir, repo) {
  const file = creditFile(stateDir, repo);
  if (!fs.existsSync(file)) return { schema_version: SCHEMA_VERSION, features: {} };
  const credit = readJsonFile(file);
  const problems = validateCredit(credit);
  if (problems.length) throw new Error(`credit.json is invalid: ${problems.join("; ")}`);
  return credit;
}

// Credits a feature from one finished, passing, cleaned-up execution of its exact current procedure. Throws, and writes
// nothing, unless every condition holds. Never reads or writes the recipe approval record.
export function recordCredit(stateDir, repo, { execution_id, expect } = {}) {
  const refuse = (why) => { throw new Error(`nothing was credited: ${why}`); };
  if (!EXECUTION_ID.test(execution_id ?? "")) refuse("execution_id must be i-<uuid>");
  const record = readExecution(stateDir, repo, execution_id);
  if (!record) refuse(`no execution record for ${execution_id}`);
  const recordProblems = validateExecution(record);
  if (recordProblems.length) refuse(`the execution record is invalid: ${recordProblems.join("; ")}`);
  if (record.status !== "finished") refuse("the execution has not finished");
  if (record.classification !== "pass") refuse(`the execution is classified ${record.classification}, not pass`);
  if (record.control_of !== null) refuse("a control run is never credited");
  const loaded = loadMap(repo);
  const passIssues = passProblems(record, loaded.features.find((f) => f.id === record.feature_id)?.entry ?? null);
  if (passIssues.length) refuse(`the recorded results are not a pass: ${passIssues.join("; ")}`);
  if (real(record.repo) !== real(recipeRoot(repo))) refuse("the execution belongs to another repo");
  const cleanup = readCleanup(stateDir, repo, execution_id);
  if (!cleanup || validateCleanup(cleanup).length) refuse("the execution has no valid cleanup record");
  if (cleanup.ok !== true || cleanup.residual.length) refuse("the execution's cleanup is not clean");
  if (loaded.problems.length) refuse(`the map is invalid: ${loaded.problems.join("; ")}`);
  const feature = loaded.features.find((f) => f.id === record.feature_id);
  if (!feature) refuse(`the map has no feature ${record.feature_id}`);
  if (record.feature_sha256 !== feature.sha256) refuse("the execution ran an older version of the feature");
  if (typeof expect !== "string" || !/^[0-9a-f]{8,64}$/.test(expect) || !feature.sha256.startsWith(expect)) refuse("expect must be a prefix (at least 8 hex characters) of the feature hash");
  if (record.environment_sha256 === null) refuse("the execution has no environment hash");
  const entry = { feature_sha256: feature.sha256, execution_id, revision: record.revision, environment_sha256: record.environment_sha256, credited_at: new Date().toISOString() };
  const file = creditFile(stateDir, repo);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withFileLock(`${file}.lock`, () => {
    const credit = readCredit(stateDir, repo);
    credit.features[record.feature_id] = entry;
    const problems = validateCredit(credit);
    if (problems.length) refuse(`the credit would be invalid: ${problems.join("; ")}`);
    writeJson(file, credit);
    return entry;
  });
}

// ---- inventory

// A source path git reads as a plain path: no pathspec magic, no glob, no `.` or `..`, no empty or blank-edged segment.
const PLAIN_SOURCE = (source) => source.split("/").every((seg) => /^(?!\.\.?$)[A-Za-z0-9_.-]+(?: [A-Za-z0-9_.-]+)*$/.test(seg));

// Which of `groups` ({rev, sources}[]) changed between its revision and HEAD, as `git diff --name-only <rev> HEAD -- <sources>`
// answers it (stale: nonzero status or any output) for each group's own sources -> boolean[] in the groups' order.
// Groups with the same revision share one `diff --name-only --no-renames -z <rev> HEAD -- <every group's sources>`. Its answer
// settles a group when the diff is empty (each group's own diff is a subset of it) and, with a non-empty diff, a group of plain
// paths when a changed file is at or under one of them. Every other case (a failing diff, a glob or magic path, a changed file
// that is a directory prefix of a source: a gitlink) is asked by the group's own query, unchanged.
// --no-renames: with the pathspec limited to the union, a rename between two features' paths would show only its new name.
function staleGroups(root, groups) {
  const own = (g) => {
    const diff = git(root, ["diff", "--name-only", g.rev, "HEAD", "--", ...g.sources]);
    return diff.status !== 0 || Boolean(diff.stdout.trim());
  };
  const result = new Array(groups.length);
  const byRev = new Map();
  groups.forEach((g, i) => {
    if (!byRev.has(g.rev)) byRev.set(g.rev, []);
    byRev.get(g.rev).push(i);
  });
  for (const [rev, indexes] of byRev) {
    if (indexes.length < 2) {
      for (const i of indexes) result[i] = own(groups[i]);
      continue;
    }
    const union = [...new Set(indexes.flatMap((i) => groups[i].sources))];
    const r = spawnSync("git", ["-C", root, "diff", "--name-only", "--no-renames", "-z", rev, "HEAD", "--", ...union], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 256 * 1024 * 1024 });
    let changed = null;
    if (r.status === 0 && !r.error) {
      try {
        changed = new TextDecoder("utf-8", { fatal: true }).decode(r.stdout).split("\0").filter((f) => f !== "");
      } catch {
        changed = null;
      }
    }
    for (const i of indexes) {
      const g = groups[i];
      if (changed === null) result[i] = own(g);
      else if (!changed.length) result[i] = false;
      else if (!g.sources.every(PLAIN_SOURCE) || g.sources.some((src) => changed.some((f) => src.startsWith(f + "/")))) result[i] = own(g);
      else result[i] = changed.some((f) => g.sources.some((src) => f === src || f.startsWith(src + "/")));
    }
  }
  return result;
}

// one row per feature: {id, feature_sha256, covers, source_paths, status}; status: credited | stale | draft
export function featureStatus(stateDir, repo) {
  const loaded = loadMap(repo);
  let credit;
  try {
    credit = readCredit(stateDir, repo);
  } catch {
    credit = { features: {} };
  }
  const rows = loaded.features.map(({ id, sha256: hash, entry }) => {
    const credited = credit.features[id];
    let status = "draft";
    let pending = null;
    if (credited && credited.feature_sha256 === hash) {
      status = "credited";
      const sources = Array.isArray(entry.source_paths) ? entry.source_paths.filter(nonEmptyString) : [];
      if (sources.length) pending = { rev: credited.revision, sources };
    }
    return { row: { id, feature_sha256: hash, covers: entry.covers, source_paths: entry.source_paths, status }, pending };
  });
  // an unknown credited revision cannot be compared: stale, never silently credited
  const checks = rows.filter((r) => r.pending);
  const stale = staleGroups(loaded.root, checks.map((r) => r.pending));
  checks.forEach((r, i) => { if (stale[i]) r.row.status = "stale"; });
  return rows.map((r) => r.row);
}
