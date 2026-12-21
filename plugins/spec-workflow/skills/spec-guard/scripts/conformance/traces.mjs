import crypto from "node:crypto";
import fs from "node:fs";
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

export const RECORDERS = ["r1", "r2"];
export const TERMINAL_PHASES = new Set(["finished", "crashed", "crashedPersisted"]);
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
const TRACE_PREFIX = { "Normal.cfg": "N", "Broken.cfg": "B" };

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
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
    if (eat("<<")) return list(">>", value);
    if (eat("{")) return list("}", value);
    if (eat("[")) {
      return Object.fromEntries(list("]", () => {
        const key = ident();
        expect("|->");
        return [key, value()];
      }));
    }
    if (eat("(")) {
      const fn = {};
      do {
        const key = value();
        expect(":>");
        fn[String(key)] = value();
      } while (eat("@@"));
      expect(")");
      return fn;
    }
    if (text[pos] === '"') {
      let out = "";
      pos++;
      while (pos < text.length && text[pos] !== '"') {
        if (text[pos] === "\\") pos++;
        out += text[pos++];
      }
      if (text[pos] !== '"') fail("unterminated string");
      pos++;
      return out;
    }
    const m = /^-?[0-9]+/.exec(text.slice(pos));
    if (m) {
      pos += m[0].length;
      return Number(m[0]);
    }
    const id = ident();
    if (id === "TRUE") return true;
    if (id === "FALSE") return false;
    return id;
  };
  const result = value();
  ws();
  if (pos !== text.length) fail("trailing text");
  return result;
}

function stateFromLabel(label) {
  const conjuncts = [];
  for (const line of label.split("\n")) {
    if (line.startsWith("/\\ ")) conjuncts.push(line);
    else if (line.trim() && conjuncts.length) conjuncts[conjuncts.length - 1] += `\n${line}`;
    else if (line.trim()) throw new Error(`unexpected state label line: ${line}`);
  }
  const vars = {};
  for (const conjunct of conjuncts) {
    const m = /^\/\\ ([A-Za-z_][A-Za-z0-9_]*) = ([\s\S]*)$/.exec(conjunct);
    if (!m) throw new Error(`unexpected state label conjunct: ${conjunct}`);
    if (m[1] in vars) throw new Error(`state label repeats variable ${m[1]}`);
    vars[m[1]] = parseTlaValue(m[2]);
  }
  const names = Object.keys(vars).sort();
  if (names.join() !== VARIABLES.join()) throw new Error(`state label has variables ${names.join(", ")}, expected ${VARIABLES.join(", ")}`);
  if (!Array.isArray(vars.attempts)) throw new Error(`attempts is not a sequence: ${label}`);
  return canonicalize({
    attempts: vars.attempts.map((a) => ({ outcome: String(a.outcome), persisted: a.persisted === true })),
    section: String(vars.section),
    status: String(vars.status),
    lock: String(vars.lock),
    phase: Object.fromEntries(Object.entries(vars.phase).map(([r, p]) => [r, String(p)])),
    witnessed: vars.witnessed === true,
  });
}

const unescapeDot = (s) => s.replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c));

/** Parses a TLC `-dump dot,actionlabels` file into its states (by TLC node id), initial node and raw edges. */
export function parseDot(text) {
  const nodes = new Map();
  const rawEdges = [];
  let initNode = null;
  for (const line of text.split("\n")) {
    const edge = /^(-?\d+) -> (-?\d+) \[label="((?:[^"\\]|\\.)*)"/.exec(line);
    if (edge) {
      rawEdges.push({ from: edge[1], to: edge[2], action: unescapeDot(edge[3]) });
      continue;
    }
    const node = /^(-?\d+) \[label="((?:[^"\\]|\\.)*)"(.*)$/.exec(line);
    if (node) {
      nodes.set(node[1], stateFromLabel(unescapeDot(node[2])));
      if (/style\s*=\s*filled/.test(node[3])) {
        if (initNode !== null && initNode !== node[1]) throw new Error("the dump marks more than one initial state");
        initNode = node[1];
      }
    }
  }
  if (initNode === null) throw new Error("the dump marks no initial state");
  for (const e of rawEdges) {
    if (!nodes.has(e.from) || !nodes.has(e.to)) throw new Error(`edge ${e.from} -> ${e.to} names a node the dump does not define`);
  }
  return { nodes, initNode, rawEdges };
}

/** The parameters of a step, from the state diff: r is the recorder whose phase changed; o of CreateAttempt is the appended outcome. */
export function deriveParams(action, from, to) {
  const changed = Object.keys({ ...from.phase, ...to.phase }).sort().filter((r) => from.phase[r] !== to.phase[r]);
  const params = {};
  let error = null;
  if (changed.length === 1) params.r = changed[0];
  else if (changed.length > 1) {
    params.r = changed.join("+");
    error = `${action} changes the phase of ${changed.join(" and ")}`;
  } else if (action !== "Reclaim" && action !== STUTTER_ACTION) error = `${action} changes no recorder's phase`;
  if (action === "Reclaim" && changed.length) error = "Reclaim changes a recorder's phase";
  if (action === "CreateAttempt") {
    if (to.attempts.length === from.attempts.length + 1) params.o = to.attempts[to.attempts.length - 1].outcome;
    else error = "CreateAttempt does not append one attempt";
  }
  return { params: canonicalize(params), error };
}

export const isStutter = (e) => e.action === STUTTER_ACTION && e.from === e.to;

export const formatParams = (params) => ["r", "o"].filter((k) => k in params).map((k) => params[k]).join(", ");

export const formatEdge = (e) => `${e.from} -${e.action}(${formatParams(e.params)})-> ${e.to}`;

const edgeKeyOf = (e) => JSON.stringify([e.from, e.to, e.action, e.params.r ?? ""]);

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
 * The content graph of a TLC dump: states by id, the initial state id, the non-stutter edges in (from, to, action, r) order,
 * the raw edge count and the param derivation errors. Ids do not depend on TLC's node ids.
 */
export function graphFromDot(text) {
  const { nodes, initNode, rawEdges } = parseDot(text);
  const states = {};
  const idOfNode = new Map();
  for (const [node, state] of nodes) {
    const id = stateId(state);
    idOfNode.set(node, id);
    states[id] = state;
  }
  const errors = [];
  const seen = new Map();
  for (const raw of rawEdges) {
    const from = idOfNode.get(raw.from);
    const to = idOfNode.get(raw.to);
    if (raw.action === STUTTER_ACTION && from === to) continue;
    const { params, error } = deriveParams(raw.action, states[from], states[to]);
    const edge = { from, to, action: raw.action, params };
    if (error) errors.push(`${formatEdge(edge)}: ${error}`);
    seen.set(JSON.stringify([from, to, raw.action, params]), edge);
  }
  const edges = [...seen.values()].sort(compareEdges);
  const sortedStates = Object.fromEntries(Object.keys(states).sort().map((id) => [id, states[id]]));
  return { states: sortedStates, init: idOfNode.get(initNode), edges, rawEdgeCount: rawEdges.length, errors };
}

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
  const width = Math.max(3, String(edges.length).length);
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
    traces.push({ id: `${prefix}-${String(traces.length + 1).padStart(width, "0")}`, edges: steps });
  });
  return traces;
}

const stutterCount = (states) =>
  Object.values(states).filter((s) => Object.values(s.phase).every((p) => TERMINAL_PHASES.has(p))).length;

/** Builds the fixture of one config from its TLC dump text. Throws when the dump cannot be read as the KI-69 graph. */
export function buildFixture({ dot, config, modelDigest, jarSha256 }) {
  const graph = graphFromDot(dot);
  if (graph.errors.length) throw new Error(`cannot derive step parameters:\n${graph.errors.join("\n")}`);
  const stutters = graph.rawEdgeCount - graph.edges.length;
  if (stutters !== stutterCount(graph.states)) {
    throw new Error(`the dump has ${stutters} stutter or duplicate edges, expected ${stutterCount(graph.states)} Done self-loops`);
  }
  const prefix = TRACE_PREFIX[config] ?? config.replace(/\.cfg$/, "").slice(0, 1).toUpperCase();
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

/** Every problem of a parsed fixture against the model dir digest and the jar pin; an empty list means it is accepted. */
export function checkFixture(fixture, { modelDigest, jarPin }) {
  const problems = [];
  if (!fixture || typeof fixture !== "object") return ["fixture is not a JSON object"];
  if (fixture.schema_version !== SCHEMA_VERSION) problems.push(`schema_version ${fixture.schema_version} is not ${SCHEMA_VERSION}`);
  if (fixture.module !== MODULE) problems.push(`module ${fixture.module} is not ${MODULE}`);
  if (fixture.model_dir_digest !== modelDigest) problems.push(`model digest ${fixture.model_dir_digest} differs from ${modelDigest}`);
  if (fixture.jar_sha256 !== jarPin) problems.push(`jar sha256 ${fixture.jar_sha256} differs from ${jarPin}`);
  const states = fixture.states && typeof fixture.states === "object" ? fixture.states : {};
  const edges = Array.isArray(fixture.edges) ? fixture.edges : [];
  const traces = Array.isArray(fixture.traces) ? fixture.traces : [];
  if (!fixture.states || typeof fixture.states !== "object") problems.push("states is not an object");
  if (!Array.isArray(fixture.edges)) problems.push("edges is not a list");
  if (!Array.isArray(fixture.traces)) problems.push("traces is not a list");

  for (const [id, state] of Object.entries(states)) {
    if (stateId(state) !== id) problems.push(`state ${id} does not hash to its id (${stateId(state)})`);
  }
  if (!(fixture.init in states) || canonicalJson(states[fixture.init]) !== canonicalJson(INIT_STATE)) {
    problems.push(`initial state ${fixture.init} is not Init`);
  }

  const keys = new Map();
  edges.forEach((e, i) => {
    if (!e || !(e.from in states) || !(e.to in states) || !e.params || typeof e.params !== "object") {
      problems.push(`edge ${i} names a state that is not in the graph`);
      return;
    }
    if (isStutter(e)) problems.push(`edge ${i} is a ${STUTTER_ACTION} self-loop, which the fixture drops`);
    const { params, error } = deriveParams(e.action, states[e.from], states[e.to]);
    if (error || canonicalJson(params) !== canonicalJson(e.params)) {
      problems.push(`edge ${i} ${formatEdge(e)} has parameters other than its state diff gives (${formatParams(params)})`);
    }
    const key = edgeKeyOf(e) + JSON.stringify(e.params.o ?? "");
    if (keys.has(key)) problems.push(`edge ${i} repeats edge ${keys.get(key)}`);
    else keys.set(key, i);
  });

  const covered = new Uint8Array(edges.length);
  for (const trace of traces) {
    const steps = Array.isArray(trace?.edges) ? trace.edges : [];
    if (!steps.length) problems.push(`trace ${trace?.id} has no steps`);
    let cur = fixture.init;
    for (let k = 1; k <= steps.length; k++) {
      const i = steps[k - 1];
      if (!Number.isInteger(i) || i < 0 || i >= edges.length || !edges[i]) {
        problems.push(`trace ${trace.id} step ${k}: edge ${i} is not an edge of the graph`);
        break;
      }
      if (edges[i].from !== cur) {
        problems.push(`trace ${trace.id} step ${k}: edge ${i} does not start at ${cur}`);
        break;
      }
      covered[i] = 1;
      cur = edges[i].to;
    }
  }
  edges.forEach((e, i) => {
    if (!covered[i] && e && e.params && !isStutter(e)) problems.push(`edge ${formatEdge(e)} is covered by no trace`);
  });

  const counts = fixture.counts ?? {};
  const actual = {
    states: Object.keys(states).length,
    edges: edges.length + stutterCount(states),
    non_stutter_edges: edges.length,
  };
  for (const field of ["states", "edges", "non_stutter_edges"]) {
    if (counts[field] !== actual[field]) problems.push(`counts disagree: ${field} (fixture ${counts[field]}, graph ${actual[field]})`);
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
  const problems = checkFixture(fixture, { modelDigest: modelDirDigest(modelDir), jarPin: readPinnedJarSha(tlcCheck) });
  return { fixture, problems };
}

/**
 * Compares a raw TLC dump with a fixture by content: the set of states (canonical JSON) and the set of non-stutter edges
 * (from state, to state, action, params). Returns the first state or edge present on one side only, or null when equal.
 */
export function compareDumpWithFixture(dotText, fixture) {
  const graph = graphFromDot(dotText);
  const fixtureStates = new Set(Object.values(fixture.states).map(canonicalJson));
  const dumpStates = new Set(Object.values(graph.states).map(canonicalJson));
  for (const s of [...dumpStates].sort()) {
    if (!fixtureStates.has(s)) return `state only in the dump: ${stateId(JSON.parse(s))} ${s}`;
  }
  for (const s of [...fixtureStates].sort()) {
    if (!dumpStates.has(s)) return `state only in the fixture: ${stateId(JSON.parse(s))} ${s}`;
  }
  const edgeSet = (edges, states) => new Map(edges.filter((e) => !isStutter(e)).map((e) => [
    JSON.stringify([canonicalJson(states[e.from] ?? null), canonicalJson(states[e.to] ?? null), e.action, canonicalize(e.params)]),
    formatEdge(e),
  ]));
  const fixtureEdges = edgeSet(fixture.edges, fixture.states);
  const dumpEdges = edgeSet(graph.edges, graph.states);
  for (const [key, text] of [...dumpEdges].sort()) {
    if (!fixtureEdges.has(key)) return `edge only in the dump: ${text}`;
  }
  for (const [key, text] of [...fixtureEdges].sort()) {
    if (!dumpEdges.has(key)) return `edge only in the fixture: ${text}`;
  }
  return null;
}
