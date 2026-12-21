import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(HERE, "../../../../../..");
export const TLC_CHECK = path.resolve(HERE, "../tlc-check.sh");
export const MODEL_DIR = path.join(REPO_ROOT, ".claude/specs/guard-integrity.guards/KI-69");
export const FIXTURE_DIR = path.join(REPO_ROOT, ".claude/specs/guard-integrity.conformance/KI-69");
export const FIXTURE_FILES = {
  "Normal.cfg": path.join(FIXTURE_DIR, "traces.normal.json"),
  "Broken.cfg": path.join(FIXTURE_DIR, "traces.broken.json"),
};
export const TLA2TOOLS_VERSION = "1.7.4";
export const MODULE = "Rules";
export const SCHEMA_VERSION = 1;
export const TRACE_PREFIX = { "Normal.cfg": "N", "Broken.cfg": "B" };
/** The WriteAhead constant of each config, as Normal.cfg and Broken.cfg set it. */
export const WRITE_AHEAD = { "Normal.cfg": true, "Broken.cfg": false };

export const RECORDERS = ["r1", "r2"];
export const OUTCOMES = ["pass", "failed", "blocked", "stale"];
export const PHASES = [
  "idle", "locked", "demoted", "waSectioned", "created", "persisted", "sectioned", "published",
  "finished", "crashed", "crashedPersisted",
];
export const TERMINAL_PHASES = new Set(["finished", "crashed", "crashedPersisted"]);
export const SECTIONS = ["none", ...OUTCOMES];
export const STATUSES = ["open", "guarded", "guard blocked"];
export const ACTIONS = [
  "TakeLock", "DemoteStatus", "WriteAheadSection", "CreateAttempt", "PersistResult", "PublishSection",
  "PublishStatus", "ReleaseLock", "Crash", "Reclaim", "Done",
];
export const STUTTER_ACTION = "Done";
export const INIT_STATE = canonicalize({
  attempts: [],
  section: "none",
  status: "open",
  lock: "none",
  phase: { r1: "idle", r2: "idle" },
  witnessed: false,
});

const VARIABLES = ["attempts", "lock", "phase", "section", "status", "witnessed"];

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const show = (v) => (typeof v === "string" ? v : JSON.stringify(v) ?? String(v));
const sameKeys = (obj, keys) => Object.keys(obj).sort().join() === [...keys].sort().join();

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      Object.defineProperty(out, key, { value: canonicalize(value[key]), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  return value;
}

export const canonicalJson = (value) => JSON.stringify(canonicalize(value));

/** The id of a model state: the first 16 hex of the sha256 of its canonical JSON (keys sorted). */
export const stateId = (state) => sha256(canonicalJson(state)).slice(0, 16);

/** The A-2 digest of a model dir: sha256 of JSON.stringify of the sorted [name, sha256] pairs of its files. */
export function modelDirDigest(dir) {
  const names = fs.readdirSync(dir).sort();
  return sha256(JSON.stringify(names.map((n) => [n, sha256(fs.readFileSync(path.join(dir, n)))])));
}

/** The TLA_SHA256 pin of tlc-check.sh. */
export function readPinnedJarSha(tlcCheck = TLC_CHECK) {
  const m = /^TLA_SHA256=([0-9a-f]{64})\s*$/m.exec(fs.readFileSync(tlcCheck, "utf8"));
  if (!m) throw new Error(`no TLA_SHA256= line in ${tlcCheck}`);
  return m[1];
}

export const fileSha256 = (file) => sha256(fs.readFileSync(file));

const MAX_SYMLINK_HOPS = 64;

const missingOrNull = (statFn) => (p) => {
  try {
    return statFn(p);
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR" || err.code === "ELOOP") return null;
    throw err;
  }
};
const lstatOrNull = missingOrNull(fs.lstatSync);
const statOrNull = missingOrNull(fs.statSync);
const SYMLINK_TARGET_SEPARATORS = path.sep === "\\" ? /[\\/]+/ : /\/+/;

/**
 * The real path a write to `target` lands on, resolved one component at a time as the kernel does: a symlink, dangling or
 * not, is replaced by its target before any later `..` applies, and the parts that do not exist yet are kept as written.
 */
export function realWritePath(target) {
  const root = path.parse(path.resolve(target)).root;
  const pending = path.resolve(target).slice(root.length).split(path.sep).filter(Boolean);
  let current = root;
  let hops = 0;
  while (pending.length) {
    const part = pending.shift();
    if (part === ".") continue;
    if (part === "..") {
      current = path.dirname(current);
      continue;
    }
    const next = path.join(current, part);
    const stat = lstatOrNull(next);
    if (stat?.isSymbolicLink()) {
      if (++hops > MAX_SYMLINK_HOPS) throw new Error(`too many symlinks resolving ${target}`);
      const link = fs.readlinkSync(next);
      if (path.isAbsolute(link)) current = path.parse(link).root;
      pending.unshift(...link.split(SYMLINK_TARGET_SEPARATORS).filter(Boolean));
      continue;
    }
    current = next;
  }
  return current;
}

const fileIdentity = (stat) => `${stat.dev}:${stat.ino}`;

/** The device and inode of `dir` and of every entry beneath it, symlinks inside it not followed. */
function treeIdentities(dir) {
  const identities = new Set();
  const visit = (p, stat) => {
    if (!stat || identities.has(fileIdentity(stat))) return;
    identities.add(fileIdentity(stat));
    if (stat.isDirectory()) for (const name of fs.readdirSync(p)) visit(path.join(p, name), lstatOrNull(path.join(p, name)));
  };
  visit(dir, statOrNull(dir));
  return identities;
}

/**
 * True when a write to `target` lands on `dir` or under it. The write's place is resolved by realWritePath, then judged by
 * filesystem identity: the place or one of its existing ancestors has the device and inode of `dir` or of an entry beneath
 * it, so case-variant spellings, hard links and symlinks into `dir` all count as inside.
 */
export function isWithinDir(target, dir) {
  const place = realWritePath(target);
  const rel = path.relative(realWritePath(dir), place);
  if (rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel))) return true;
  const inside = treeIdentities(dir);
  for (let p = place; ; p = path.dirname(p)) {
    const stat = statOrNull(p);
    if (stat && inside.has(fileIdentity(stat))) return true;
    if (path.dirname(p) === p) return false;
  }
}

/** Creates a scratch dir under `parent`, refusing before it writes anything when that would put it inside `modelDir`. */
export function makeScratchDir({ parent = os.tmpdir(), modelDir = MODEL_DIR, prefix = "gen-traces-" } = {}) {
  if (isWithinDir(parent, modelDir)) {
    throw new Error(`the scratch parent ${parent} is inside the model dir ${modelDir}, which the generator never writes`);
  }
  return fs.mkdtempSync(path.join(realWritePath(parent), prefix));
}

const TLA_STRING_ESCAPES = { n: "\n", t: "\t", r: "\r", f: "\f", '"': '"', "\\": "\\" };

/**
 * Parses a TLA+ value as TLC prints it, keeping its kind: {seq}, {set}, {record}, {fn: [[key, value]...]}, {str},
 * {bool}, {int} or {model} (a model value or other bare identifier).
 */
function parseTlaValue(text) {
  let pos = 0;
  const fail = (what) => {
    throw new Error(`cannot parse TLA+ value at ${pos} (${what}): ${text}`);
  };
  const ws = () => {
    while (pos < text.length && /\s/.test(text[pos])) pos++;
  };
  const eat = (token) => {
    ws();
    if (!text.startsWith(token, pos)) return false;
    pos += token.length;
    return true;
  };
  const expect = (token) => {
    if (!eat(token)) fail(`expected ${token}`);
  };
  const ident = () => {
    ws();
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(pos));
    if (!m) fail("expected an identifier");
    pos += m[0].length;
    return m[0];
  };
  const list = (close, item) => {
    const items = [];
    if (eat(close)) return items;
    do items.push(item());
    while (eat(","));
    expect(close);
    return items;
  };
  const value = () => {
    ws();
    if (eat("<<")) return { seq: list(">>", value) };
    if (eat("{")) return { set: list("}", value) };
    if (eat("[")) {
      const fields = list("]", () => {
        const key = ident();
        expect("|->");
        return [key, value()];
      });
      const record = Object.create(null);
      for (const [key, v] of fields) {
        if (Object.hasOwn(record, key)) fail(`record repeats field ${key}`);
        record[key] = v;
      }
      return { record };
    }
    if (eat("(")) {
      const fn = [];
      do {
        const key = value();
        expect(":>");
        fn.push([key, value()]);
      } while (eat("@@"));
      expect(")");
      return { fn };
    }
    if (text[pos] === '"') {
      let out = "";
      pos++;
      while (pos < text.length && text[pos] !== '"') {
        if (text[pos] === "\\") {
          if (!Object.hasOwn(TLA_STRING_ESCAPES, text[pos + 1] ?? "")) fail(`unknown string escape \\${text[pos + 1] ?? ""}`);
          out += TLA_STRING_ESCAPES[text[pos + 1]];
          pos += 2;
        } else out += text[pos++];
      }
      if (text[pos] !== '"') fail("unterminated string");
      pos++;
      return { str: out };
    }
    const m = /^-?[0-9]+/.exec(text.slice(pos));
    if (m) {
      pos += m[0].length;
      return { int: Number(m[0]) };
    }
    const id = ident();
    if (id === "TRUE") return { bool: true };
    if (id === "FALSE") return { bool: false };
    return { model: id };
  };
  const result = value();
  ws();
  if (pos !== text.length) fail("trailing text");
  return result;
}

const kindOf = (v) => Object.keys(v)[0];

/** Why a JSON value is not a state of the KI-69 model, or null when it is one. */
export function stateProblem(state) {
  if (!isPlainObject(state)) return "it is not an object";
  if (!sameKeys(state, VARIABLES)) return `its variables are ${Object.keys(state).sort().join(", ")}, not ${VARIABLES.join(", ")}`;
  if (!Array.isArray(state.attempts)) return "attempts is not a sequence";
  for (const [i, a] of state.attempts.entries()) {
    if (!isPlainObject(a) || !sameKeys(a, ["outcome", "persisted"])) return `attempt ${i + 1} is not an [outcome, persisted] record`;
    if (!OUTCOMES.includes(a.outcome)) return `attempt ${i + 1} has outcome ${JSON.stringify(a.outcome)}`;
    if (typeof a.persisted !== "boolean") return `attempt ${i + 1} has persisted ${JSON.stringify(a.persisted)}`;
  }
  if (!SECTIONS.includes(state.section)) return `section is ${JSON.stringify(state.section)}`;
  if (!STATUSES.includes(state.status)) return `status is ${JSON.stringify(state.status)}`;
  if (state.lock !== "none" && !RECORDERS.includes(state.lock)) return `lock is ${JSON.stringify(state.lock)}`;
  if (!isPlainObject(state.phase) || !sameKeys(state.phase, RECORDERS)) return `phase is not a function of ${RECORDERS.join(", ")}`;
  for (const r of RECORDERS) if (!PHASES.includes(state.phase[r])) return `phase of ${r} is ${JSON.stringify(state.phase[r])}`;
  if (typeof state.witnessed !== "boolean") return `witnessed is ${JSON.stringify(state.witnessed)}`;
  return null;
}

function stateFromTla(vars) {
  const fail = (why) => {
    throw new Error(why);
  };
  const str = (v, what) => (kindOf(v) === "str" ? v.str : fail(`${what} is not a string`));
  const bool = (v, what) => (kindOf(v) === "bool" ? v.bool : fail(`${what} is not a Boolean`));
  if (kindOf(vars.attempts) !== "seq") fail("attempts is not a sequence");
  const attempts = vars.attempts.seq.map((a, i) => {
    if (kindOf(a) !== "record") fail(`attempt ${i + 1} is not a record`);
    if (!sameKeys(a.record, ["outcome", "persisted"])) fail(`attempt ${i + 1} is not an [outcome, persisted] record`);
    return { outcome: str(a.record.outcome, `attempt ${i + 1} outcome`), persisted: bool(a.record.persisted, `attempt ${i + 1} persisted`) };
  });
  let lock;
  if (kindOf(vars.lock) === "str" && vars.lock.str === "none") lock = "none";
  else if (kindOf(vars.lock) === "model" && RECORDERS.includes(vars.lock.model)) lock = vars.lock.model;
  else fail("lock is neither \"none\" nor a recorder");
  if (kindOf(vars.phase) !== "fn") fail("phase is not a function");
  const phase = {};
  for (const [key, v] of vars.phase.fn) {
    if (kindOf(key) !== "model" || !RECORDERS.includes(key.model)) fail("phase has a key that is not a recorder");
    if (Object.hasOwn(phase, key.model)) fail(`phase repeats ${key.model}`);
    phase[key.model] = str(v, `phase of ${key.model}`);
  }
  const state = canonicalize({
    attempts,
    section: str(vars.section, "section"),
    status: str(vars.status, "status"),
    lock,
    phase,
    witnessed: bool(vars.witnessed, "witnessed"),
  });
  const problem = stateProblem(state);
  if (problem) fail(problem);
  return state;
}

function varsFromLabel(label) {
  const conjuncts = [];
  for (const line of label.split("\n")) {
    if (line.startsWith("/\\ ")) conjuncts.push(line);
    else if (line.trim() && conjuncts.length) conjuncts[conjuncts.length - 1] += `\n${line}`;
    else if (line.trim()) throw new Error(`unexpected state label line: ${line}`);
  }
  const vars = Object.create(null);
  for (const conjunct of conjuncts) {
    const m = /^\/\\ ([A-Za-z_][A-Za-z0-9_]*) = ([\s\S]*)$/.exec(conjunct);
    if (!m) throw new Error(`unexpected state label conjunct: ${conjunct}`);
    if (Object.hasOwn(vars, m[1])) throw new Error(`state label repeats variable ${m[1]}`);
    vars[m[1]] = parseTlaValue(m[2]);
  }
  if (!sameKeys(vars, VARIABLES)) {
    throw new Error(`state label has variables ${Object.keys(vars).sort().join(", ")}, expected ${VARIABLES.join(", ")}`);
  }
  return vars;
}

const DOT_ESCAPES = { n: "\n", '"': '"', "\\": "\\" };

/** Decodes a DOT label as TLC's DotStateWriter writes it: it escapes only backslash, double quote and newline. */
function unescapeDot(s) {
  return s.replace(/\\(.)/g, (_, c) => {
    if (!Object.hasOwn(DOT_ESCAPES, c)) throw new Error(`unknown DOT label escape \\${c} in ${s}`);
    return DOT_ESCAPES[c];
  });
}

const DOT_STRING = String.raw`"(?:[^"\\]|\\.)*"`;
const DOT_ATTRIBUTES = String.raw`((?:,\s*[A-Za-z_][A-Za-z0-9_]*\s*=\s*(?:${DOT_STRING}|[A-Za-z0-9_.]+))*)`;
const DOT_EDGE = new RegExp(String.raw`^(-?\d+) -> (-?\d+) \[label="((?:[^"\\]|\\.)*)"${DOT_ATTRIBUTES}\];?$`);
const DOT_NODE = new RegExp(String.raw`^(-?\d+) \[label="((?:[^"\\]|\\.)*)"${DOT_ATTRIBUTES}\];?$`);
const DOT_ATTRIBUTE = new RegExp(String.raw`,\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(${DOT_STRING}|[A-Za-z0-9_.]+)`, "g");

function dotAttributes(text, line) {
  const attributes = new Map();
  for (const [, key, value] of text.matchAll(DOT_ATTRIBUTE)) {
    if (key === "label" || attributes.has(key)) throw new Error(`the dump line repeats the attribute ${key}: ${line}`);
    attributes.set(key, value);
  }
  return attributes;
}
const DOT_LAYOUT = [
  /^strict digraph DiskGraph \{$/,
  /^nodesep=[0-9.]+;$/,
  /^subgraph cluster_graph \{$/,
  /^color="white";$/,
  /^\{rank = same;(?:\s*-?\d+;)*\s*\}$/,
  /^\}$/,
];

/**
 * Parses a TLC `-dump dot,actionlabels` file. Each node is `{state}`, or `{error}` when its label is not a KI-69 state.
 * Throws on a line that is neither a node, an edge nor TLC's layout.
 */
export function parseDot(text) {
  const nodes = new Map();
  const labels = new Map();
  const rawEdges = [];
  let initNode = null;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const edge = DOT_EDGE.exec(line);
    if (edge) {
      dotAttributes(edge[4], line);
      rawEdges.push({ from: edge[1], to: edge[2], action: unescapeDot(edge[3]) });
      continue;
    }
    const node = DOT_NODE.exec(line);
    if (node) {
      const label = unescapeDot(node[2]);
      if (labels.has(node[1])) {
        if (labels.get(node[1]) !== label) throw new Error(`the dump gives node ${node[1]} two labels`);
      } else {
        labels.set(node[1], label);
        try {
          nodes.set(node[1], { state: stateFromTla(varsFromLabel(label)) });
        } catch (err) {
          nodes.set(node[1], { error: err.message });
        }
      }
      if (dotAttributes(node[3], line).get("style") === "filled") {
        if (initNode !== null && initNode !== node[1]) throw new Error("the dump marks more than one initial state");
        initNode = node[1];
      }
      continue;
    }
    if (!DOT_LAYOUT.some((re) => re.test(line))) throw new Error(`unexpected dump line: ${line}`);
  }
  if (initNode === null) throw new Error("the dump marks no initial state");
  for (const e of rawEdges) {
    if (!nodes.has(e.from) || !nodes.has(e.to)) throw new Error(`edge ${e.from} -> ${e.to} names a node the dump does not define`);
  }
  return { nodes, initNode, rawEdges };
}

const isTerminal = (state) => RECORDERS.every((r) => TERMINAL_PHASES.has(state.phase[r]));

const CRASHED_PHASES = new Set(["crashed", "crashedPersisted"]);
const CRASHABLE_PHASES = new Set(["locked", "demoted", "waSectioned", "created", "persisted", "sectioned", "published"]);

function lastPersistedOutcome(attempts) {
  for (let i = attempts.length - 1; i >= 0; i--) if (attempts[i].persisted) return attempts[i].outcome;
  return "none";
}

/**
 * Every step of Publication's Next from a KI-69 state, as {action, params, to}, under the config's WriteAhead (both values
 * when it is undefined). Each action's guard and effect follow Publication.tla.
 */
export function successors(state, writeAhead) {
  const steps = [];
  const step = (action, params, change) => steps.push({ action, params: canonicalize(params), to: canonicalize({ ...state, ...change }) });
  const withPhase = (r, p) => ({ ...state.phase, [r]: p });
  const writeAheads = writeAhead === undefined ? [true, false] : [writeAhead];
  const lpo = lastPersistedOutcome(state.attempts);
  const noCrashYet = RECORDERS.every((r) => !CRASHED_PHASES.has(state.phase[r]));
  for (const r of RECORDERS) {
    const p = state.phase[r];
    if (state.lock === "none" && p === "idle") step("TakeLock", { r }, { lock: r, phase: withPhase(r, "locked") });
    if (p === "locked" && writeAheads.includes(true)) {
      step("DemoteStatus", { r }, { status: state.status === "guarded" ? "guard blocked" : state.status, phase: withPhase(r, "demoted") });
    }
    if (p === "demoted" && writeAheads.includes(true)) step("WriteAheadSection", { r }, { section: "blocked", phase: withPhase(r, "waSectioned") });
    if (writeAheads.some((wa) => p === (wa ? "waSectioned" : "locked"))) {
      for (const o of OUTCOMES) {
        step("CreateAttempt", { r, o }, { attempts: [...state.attempts, { outcome: o, persisted: false }], phase: withPhase(r, "created") });
      }
    }
    if (p === "created" && state.attempts.length) {
      const attempts = state.attempts.map((a, i) => (i === state.attempts.length - 1 ? { ...a, persisted: true } : a));
      step("PersistResult", { r }, { attempts, phase: withPhase(r, "persisted") });
    }
    if (p === "persisted") step("PublishSection", { r }, { section: lpo, phase: withPhase(r, "sectioned") });
    if (p === "sectioned") {
      const otherCrashedPersisted = RECORDERS.some((o) => o !== r && state.phase[o] === "crashedPersisted");
      step("PublishStatus", { r }, {
        status: lpo === "pass" ? "guarded" : "guard blocked",
        witnessed: otherCrashedPersisted ? true : state.witnessed,
        phase: withPhase(r, "published"),
      });
    }
    if (state.lock === r && p === "published") step("ReleaseLock", { r }, { lock: "none", phase: withPhase(r, "finished") });
    if (CRASHABLE_PHASES.has(p) && noCrashYet) step("Crash", { r }, { phase: withPhase(r, p === "persisted" ? "crashedPersisted" : "crashed") });
  }
  if (state.lock !== "none" && CRASHED_PHASES.has(state.phase[state.lock])) step("Reclaim", {}, { lock: "none" });
  if (isTerminal(state)) step(STUTTER_ACTION, {}, {});
  return steps;
}

/**
 * The parameters of a step between two KI-69 states, from the state diff: r is the recorder whose phase changed (none for
 * Reclaim); o of CreateAttempt is the appended attempt's outcome. `error` says why the step is not one of the action's:
 * its diff does not give the parameters, or the action with those parameters, under the config's WriteAhead (both values
 * when it is undefined), does not lead from `from` to `to` in Publication.
 */
export function deriveParams(action, from, to, { writeAhead } = {}) {
  if (!ACTIONS.includes(action)) return { params: {}, error: `${action} is not an action of Publication` };
  const changed = RECORDERS.filter((r) => from.phase[r] !== to.phase[r]);
  const params = {};
  let error = null;
  if (action === STUTTER_ACTION) {
    if (canonicalJson(from) !== canonicalJson(to)) error = `${STUTTER_ACTION} changes the state`;
  } else if (action === "Reclaim") {
    if (changed.length) error = "Reclaim changes a recorder's phase";
  } else if (changed.length === 1) {
    params.r = changed[0];
  } else if (changed.length > 1) {
    params.r = changed.join("+");
    error = `${action} changes the phase of ${changed.join(" and ")}`;
  } else {
    error = `${action} changes no recorder's phase`;
  }
  if (action === "CreateAttempt") {
    if (to.attempts.length === from.attempts.length + 1) params.o = to.attempts[to.attempts.length - 1].outcome;
    else error = "CreateAttempt does not append one attempt";
  }
  if (!error) {
    const key = JSON.stringify([action, canonicalJson(params), canonicalJson(to)]);
    const isStep = successors(from, writeAhead).some((s) => JSON.stringify([s.action, canonicalJson(s.params), canonicalJson(s.to)]) === key);
    if (!isStep) error = `${action}(${formatParams(params)}) does not lead from ${stateId(from)} to ${stateId(to)} in Publication`;
  }
  return { params: canonicalize(params), error };
}

export const isStutter = (e) => e.action === STUTTER_ACTION && e.from === e.to;

export const formatParams = (params) =>
  (isPlainObject(params) ? ["r", "o"].filter((k) => Object.hasOwn(params, k)).map((k) => show(params[k])).join(", ") : show(params));

export const formatEdge = (e) => `${show(e.from)} -${show(e.action)}(${formatParams(e.params)})-> ${show(e.to)}`;

function compareEdges(a, b) {
  for (const k of ["from", "to", "action"]) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  const ra = a.params.r ?? "";
  const rb = b.params.r ?? "";
  if (ra !== rb) return ra < rb ? -1 : 1;
  const oa = a.params.o ?? "";
  const ob = b.params.o ?? "";
  return oa === ob ? 0 : oa < ob ? -1 : 1;
}

/**
 * The content graph of a TLC dump: the KI-69 states by id, the labels that are not KI-69 states (`malformed`), the initial
 * state id, the set of non-stutter edges in (from, to, action, r) order, the state id of each Done self-loop line
 * (`stutters`), the raw edge count, the step errors, and what the dump repeats: two TLC nodes with one state
 * (`repeatedStates`) and non-stutter edge lines with one identity (`repeatedEdges`). Ids do not depend on TLC's node ids.
 */
export function graphFromDot(text, { writeAhead } = {}) {
  const { nodes, initNode, rawEdges } = parseDot(text);
  const states = {};
  const malformed = [];
  const repeatedStates = [];
  const idOfNode = new Map();
  for (const [node, parsed] of nodes) {
    if (parsed.error) {
      malformed.push({ node, error: parsed.error });
      continue;
    }
    const id = stateId(parsed.state);
    if (Object.hasOwn(states, id)) repeatedStates.push(id);
    idOfNode.set(node, id);
    states[id] = parsed.state;
  }
  const errors = [];
  const seen = new Map();
  const stutters = [];
  const repeatedEdges = [];
  for (const raw of rawEdges) {
    const from = idOfNode.get(raw.from);
    const to = idOfNode.get(raw.to);
    if (from === undefined || to === undefined) continue;
    if (raw.action === STUTTER_ACTION && from === to) {
      stutters.push(from);
      continue;
    }
    const { params, error } = deriveParams(raw.action, states[from], states[to], { writeAhead });
    const edge = { from, to, action: raw.action, params };
    if (error) errors.push(`${formatEdge(edge)}: ${error}`);
    const key = JSON.stringify([from, to, raw.action, params]);
    if (seen.has(key)) repeatedEdges.push(edge);
    seen.set(key, edge);
  }
  const edges = [...seen.values()].sort(compareEdges);
  const sortedStates = Object.fromEntries(Object.keys(states).sort().map((id) => [id, states[id]]));
  return {
    states: sortedStates, malformed, init: idOfNode.get(initNode), edges, stutters, rawEdgeCount: rawEdges.length, errors,
    repeatedStates, repeatedEdges,
  };
}

export const traceId = (prefix, n) => `${prefix}-${String(n).padStart(3, "0")}`;

/**
 * Traces covering every edge: for each edge not yet covered, in edge order, the BFS-shortest path from the initial state to
 * the edge's source (ties broken by edge order), the edge, then a greedy extension to a sink preferring uncovered edges.
 */
export function coverEdges({ init, edges, prefix }) {
  const out = new Map();
  edges.forEach((e, i) => {
    if (!out.has(e.from)) out.set(e.from, []);
    out.get(e.from).push(i);
  });
  const parent = new Map([[init, -1]]);
  const queue = [init];
  for (let q = 0; q < queue.length; q++) {
    for (const i of out.get(queue[q]) ?? []) {
      const to = edges[i].to;
      if (parent.has(to)) continue;
      parent.set(to, i);
      queue.push(to);
    }
  }
  const pathTo = (state) => {
    if (!parent.has(state)) throw new Error(`state ${state} is not reachable from the initial state`);
    const steps = [];
    for (let s = state; parent.get(s) !== -1; s = edges[parent.get(s)].from) steps.push(parent.get(s));
    return steps.reverse();
  };
  const covered = new Uint8Array(edges.length);
  const traces = [];
  edges.forEach((edge, i) => {
    if (covered[i]) return;
    const steps = [...pathTo(edge.from), i];
    let cur = edge.to;
    for (;;) {
      const next = out.get(cur);
      if (!next) break;
      const pick = next.find((j) => !covered[j]) ?? next[0];
      steps.push(pick);
      cur = edges[pick].to;
      if (steps.length > edges.length) throw new Error(`the extension from edge ${i} does not reach a sink`);
    }
    for (const s of steps) covered[s] = 1;
    traces.push({ id: traceId(prefix, traces.length + 1), edges: steps });
  });
  return traces;
}

const stutterCount = (states) => Object.values(states).filter((s) => stateProblem(s) === null && isTerminal(s)).length;

function edgeAccountingProblems(graph) {
  const problems = [];
  for (const id of graph.repeatedStates) problems.push(`state ${id} is given by more than one TLC node`);
  for (const e of graph.repeatedEdges) problems.push(`edge ${formatEdge(e)} is given by more than one line`);
  const loops = new Set();
  for (const id of graph.stutters) {
    if (loops.has(id)) problems.push(`edge ${id} -${STUTTER_ACTION}()-> ${id} is given by more than one line`);
    loops.add(id);
    if (!isTerminal(graph.states[id])) problems.push(`edge ${id} -${STUTTER_ACTION}()-> ${id} is at a state where ${STUTTER_ACTION} is not enabled`);
  }
  for (const [id, state] of Object.entries(graph.states)) {
    if (isTerminal(state) && !loops.has(id)) problems.push(`terminal state ${id} has no ${STUTTER_ACTION} self-loop`);
  }
  return problems;
}

/** Builds the fixture of one config from its TLC dump text. Throws when the dump cannot be read as the KI-69 graph. */
export function buildFixture({ dot, config, modelDigest, jarSha256 }) {
  const prefix = TRACE_PREFIX[config];
  if (!prefix) throw new Error(`no trace prefix for config ${config}`);
  const graph = graphFromDot(dot, { writeAhead: WRITE_AHEAD[config] });
  if (graph.malformed.length) {
    throw new Error(`the dump has labels that are not KI-69 states:\n${graph.malformed.map((m) => `node ${m.node}: ${m.error}`).join("\n")}`);
  }
  if (graph.errors.length) throw new Error(`cannot derive step parameters:\n${graph.errors.join("\n")}`);
  const accounting = edgeAccountingProblems(graph);
  if (accounting.length) throw new Error(`the dump's edge lines are not the KI-69 graph's:\n${accounting.join("\n")}`);
  return {
    schema_version: SCHEMA_VERSION,
    config,
    module: MODULE,
    model_dir_digest: modelDigest,
    jar_sha256: jarSha256,
    tla2tools: TLA2TOOLS_VERSION,
    counts: { states: Object.keys(graph.states).length, edges: graph.rawEdgeCount, non_stutter_edges: graph.edges.length },
    init: graph.init,
    states: graph.states,
    edges: graph.edges.map((e) => ({ from: e.from, to: e.to, action: e.action, params: e.params })),
    traces: coverEdges({ init: graph.init, edges: graph.edges, prefix }),
  };
}

/** The fixture's file text: one state, edge or trace per line, so the output is deterministic and diffable. */
export function serializeFixture(fixture) {
  const head = ["schema_version", "config", "module", "model_dir_digest", "jar_sha256", "tla2tools", "counts", "init"]
    .map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(canonicalize(fixture[k]))}`);
  const block = (items) => (items.length ? `\n${items.join(",\n")}\n  ` : "");
  const states = Object.keys(fixture.states).sort().map((id) => `    ${JSON.stringify(id)}: ${canonicalJson(fixture.states[id])}`);
  const edges = fixture.edges.map((e) => `    ${JSON.stringify({ from: e.from, to: e.to, action: e.action, params: canonicalize(e.params) })}`);
  const traces = fixture.traces.map((t) => `    ${JSON.stringify({ id: t.id, edges: t.edges })}`);
  return `{\n${head.join(",\n")},\n  "states": {${block(states)}},\n  "edges": [${block(edges)}],\n  "traces": [${block(traces)}]\n}\n`;
}

const writeAheadOf = (config) => (typeof config === "string" && Object.hasOwn(WRITE_AHEAD, config) ? WRITE_AHEAD[config] : undefined);

function checkGraph(fixture, problems) {
  const states = isPlainObject(fixture.states) ? fixture.states : {};
  const edges = Array.isArray(fixture.edges) ? fixture.edges : [];
  const traces = Array.isArray(fixture.traces) ? fixture.traces : [];
  if (!isPlainObject(fixture.states)) problems.push("states is not an object");
  if (!Array.isArray(fixture.edges)) problems.push("edges is not a list");
  if (!Array.isArray(fixture.traces)) problems.push("traces is not a list");

  const valid = new Set();
  for (const [id, state] of Object.entries(states)) {
    const why = stateProblem(state);
    if (why) problems.push(`state ${id} is not a KI-69 state: ${why}`);
    else if (stateId(state) !== id) problems.push(`state ${id} does not hash to its id (${stateId(state)})`);
    else valid.add(id);
  }
  const hasState = (id) => typeof id === "string" && Object.hasOwn(states, id);
  if (!hasState(fixture.init) || canonicalJson(states[fixture.init]) !== canonicalJson(INIT_STATE)) {
    problems.push(`initial state ${show(fixture.init)} is not Init`);
  }

  const usable = edges.map((e, i) => {
    if (!isPlainObject(e) || typeof e.from !== "string" || typeof e.to !== "string" || typeof e.action !== "string"
      || !isPlainObject(e.params)) {
      problems.push(`edge ${i} is not a {from, to, action, params} record`);
      return false;
    }
    if (!hasState(e.from) || !hasState(e.to)) {
      problems.push(`edge ${i} names a state that is not in the graph`);
      return false;
    }
    if (isStutter(e)) problems.push(`edge ${i} is a ${STUTTER_ACTION} self-loop, which the fixture drops`);
    if (valid.has(e.from) && valid.has(e.to)) {
      const { params, error } = deriveParams(e.action, states[e.from], states[e.to], { writeAhead: writeAheadOf(fixture.config) });
      if (error) problems.push(`edge ${i} ${formatEdge(e)} is not a step of ${e.action}: ${error}`);
      else if (canonicalJson(params) !== canonicalJson(e.params)) {
        problems.push(`edge ${i} ${formatEdge(e)} has parameters other than its state diff gives (${formatParams(params)})`);
      }
    }
    return true;
  });
  const keys = new Map();
  edges.forEach((e, i) => {
    if (!usable[i]) return;
    const key = JSON.stringify([e.from, e.to, e.action, canonicalize(e.params)]);
    if (keys.has(key)) problems.push(`edge ${i} repeats edge ${keys.get(key)}`);
    else keys.set(key, i);
  });

  const outgoing = new Map();
  edges.forEach((e, i) => {
    if (!usable[i] || isStutter(e)) return;
    if (!outgoing.has(e.from)) outgoing.set(e.from, []);
    outgoing.get(e.from).push(e.to);
  });
  const reached = new Set(hasState(fixture.init) ? [fixture.init] : []);
  const queue = [...reached];
  for (let q = 0; q < queue.length; q++) {
    for (const to of outgoing.get(queue[q]) ?? []) {
      if (!reached.has(to)) {
        reached.add(to);
        queue.push(to);
      }
    }
  }
  for (const id of Object.keys(states)) {
    if (!reached.has(id)) problems.push(`state ${id} is not reachable from the initial state`);
    if (valid.has(id) && !outgoing.has(id) && !isTerminal(states[id])) {
      problems.push(`state ${id} has no transition but not every recorder is in a terminal phase`);
    }
  }

  const prefix = typeof fixture.config === "string" && Object.hasOwn(TRACE_PREFIX, fixture.config) ? TRACE_PREFIX[fixture.config] : undefined;
  if (!traces.length) problems.push("no traces");
  const ids = new Set();
  const covered = new Uint8Array(edges.length);
  traces.forEach((trace, t) => {
    const id = isPlainObject(trace) ? show(trace.id) : `${t + 1}`;
    if (!isPlainObject(trace) || typeof trace.id !== "string" || (prefix && !new RegExp(`^${prefix}-\\d{3,}$`).test(trace.id))) {
      problems.push(`trace ${t + 1} has id ${show(isPlainObject(trace) ? trace.id : trace)}, not ${prefix ?? "<prefix>"}-<3 digits>`);
    } else if (ids.has(id)) problems.push(`trace id ${id} repeats`);
    ids.add(id);
    const steps = Array.isArray(trace?.edges) ? trace.edges : [];
    if (!steps.length) {
      problems.push(`trace ${id} has no steps`);
      return;
    }
    let cur = fixture.init;
    let curKnown = true;
    let onPathFromInit = true;
    for (let k = 1; k <= steps.length; k++) {
      const i = steps[k - 1];
      if (!Number.isInteger(i) || i < 0 || i >= edges.length || !usable[i] || isStutter(edges[i])) {
        problems.push(`trace ${id} step ${k}: edge ${show(i)} is not an edge of the graph`);
        curKnown = false;
        onPathFromInit = false;
        continue;
      }
      if (curKnown && edges[i].from !== cur) {
        problems.push(`trace ${id} step ${k}: edge ${i} does not start at ${show(cur)}`);
        onPathFromInit = false;
      }
      if (onPathFromInit) covered[i] = 1;
      cur = edges[i].to;
      curKnown = true;
    }
    if (curKnown && outgoing.has(cur)) problems.push(`trace ${id} ends at ${show(cur)} after step ${steps.length}, which is not a sink`);
  });
  edges.forEach((e, i) => {
    if (!covered[i] && usable[i] && !isStutter(e)) problems.push(`edge ${formatEdge(e)} is covered by no trace`);
  });

  const counts = isPlainObject(fixture.counts) ? fixture.counts : {};
  const nonStutterEdges = edges.filter((e) => !(isPlainObject(e) && isStutter(e))).length;
  const actual = {
    states: Object.keys(states).length,
    edges: nonStutterEdges + stutterCount(states),
    non_stutter_edges: nonStutterEdges,
  };
  for (const field of ["states", "edges", "non_stutter_edges"]) {
    if (counts[field] !== actual[field]) problems.push(`counts disagree: ${field} (fixture ${show(counts[field])}, graph ${actual[field]})`);
  }
}

/**
 * Every problem of a parsed fixture against the model dir digest and the jar pin; an empty list means it is accepted. A
 * digest or pin given as null could not be read, and loadFixture reports that instead.
 */
export function checkFixture(fixture, { modelDigest, jarPin }) {
  if (!isPlainObject(fixture)) return ["fixture is not a JSON object"];
  const problems = [];
  if (fixture.schema_version !== SCHEMA_VERSION) problems.push(`schema_version ${show(fixture.schema_version)} is not ${SCHEMA_VERSION}`);
  if (typeof fixture.config !== "string" || !Object.hasOwn(TRACE_PREFIX, fixture.config)) {
    problems.push(`config ${show(fixture.config)} is not one of ${Object.keys(TRACE_PREFIX).join(", ")}`);
  }
  if (fixture.module !== MODULE) problems.push(`module ${show(fixture.module)} is not ${MODULE}`);
  if (fixture.tla2tools !== TLA2TOOLS_VERSION) problems.push(`tla2tools ${show(fixture.tla2tools)} is not ${TLA2TOOLS_VERSION}`);
  if (modelDigest != null && fixture.model_dir_digest !== modelDigest) {
    problems.push(`model digest ${show(fixture.model_dir_digest)} differs from ${modelDigest}`);
  }
  if (jarPin != null && fixture.jar_sha256 !== jarPin) problems.push(`jar sha256 ${show(fixture.jar_sha256)} differs from ${jarPin}`);
  try {
    checkGraph(fixture, problems);
  } catch (err) {
    problems.push(`cannot check the graph: ${err.message}`);
  }
  return problems;
}

/** Reads a fixture and checks it against the model dir and the tlc-check.sh jar pin. No Java. */
export function loadFixture(file, { modelDir = MODEL_DIR, tlcCheck = TLC_CHECK } = {}) {
  let fixture;
  try {
    fixture = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return { fixture: null, problems: [`cannot read fixture ${file}: ${err.message}`] };
  }
  const problems = [];
  let modelDigest = null;
  let jarPin = null;
  try {
    modelDigest = modelDirDigest(modelDir);
  } catch (err) {
    problems.push(`cannot read the model dir ${modelDir}: ${err.message}`);
  }
  try {
    jarPin = readPinnedJarSha(tlcCheck);
  } catch (err) {
    problems.push(`cannot read the jar pin: ${err.message}`);
  }
  problems.push(...checkFixture(fixture, { modelDigest, jarPin }));
  return { fixture, problems };
}

/**
 * Compares a raw TLC dump with a fixture by content, as two sets: the states (canonical JSON of the decoded labels) and the
 * non-stutter edges (from state, to state, action, params). Done self-loops are the stutter and are in neither set. Returns
 * the first state or edge present on one side only, or null when both sets are equal. A dump label that is not a KI-69
 * state is a state only in the dump.
 */
export function compareDumpWithFixture(dotText, fixture) {
  const graph = graphFromDot(dotText);
  if (graph.malformed.length) {
    const [{ node, error }] = graph.malformed;
    return `state only in the dump: TLC node ${node}, which is not a KI-69 state (${error})`;
  }
  const fixtureStates = isPlainObject(fixture) && isPlainObject(fixture.states) ? fixture.states : {};
  const fixtureEdges = isPlainObject(fixture) && Array.isArray(fixture.edges) ? fixture.edges : [];

  const fixtureSet = new Set(Object.values(fixtureStates).map(canonicalJson));
  const dumpSet = new Set(Object.values(graph.states).map(canonicalJson));
  for (const s of [...dumpSet].sort()) {
    if (!fixtureSet.has(s)) return `state only in the dump: ${stateId(JSON.parse(s))} ${s}`;
  }
  for (const s of [...fixtureSet].sort()) {
    if (!dumpSet.has(s)) return `state only in the fixture: ${stateId(JSON.parse(s))} ${s}`;
  }

  const stateOf = (states, id) => (typeof id === "string" && Object.hasOwn(states, id) ? states[id] : null);
  const edgeKey = (e, states) => JSON.stringify([canonicalJson(stateOf(states, e.from)), canonicalJson(stateOf(states, e.to)),
    e.action, canonicalize(e.params)]);
  const fixtureKeys = new Map();
  for (const e of fixtureEdges) {
    if (isPlainObject(e) && isStutter(e)) continue;
    fixtureKeys.set(edgeKey(isPlainObject(e) ? e : {}, fixtureStates), isPlainObject(e) ? formatEdge(e) : show(e));
  }
  const dumpKeys = new Map(graph.edges.map((e) => [edgeKey(e, graph.states), formatEdge(e)]));
  for (const [key, text] of [...dumpKeys].sort()) {
    if (!fixtureKeys.has(key)) return `edge only in the dump: ${text}`;
  }
  for (const [key, text] of [...fixtureKeys].sort()) {
    if (!dumpKeys.has(key)) return `edge only in the fixture: ${text}`;
  }
  return null;
}
