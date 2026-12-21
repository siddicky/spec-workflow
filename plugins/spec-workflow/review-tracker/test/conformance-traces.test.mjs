import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  checkFixture, compareDumpWithFixture, isWithinDir, loadFixture, makeScratchDir,
} from "../../skills/spec-guard/scripts/conformance/traces.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TD, "../../../..");
const SCRIPTS = path.join(ROOT, "plugins/spec-workflow/skills/spec-guard/scripts");
const VERIFY = path.join(SCRIPTS, "conformance/verify-traces.mjs");
const MODEL_DIR = path.join(ROOT, ".claude/specs/guard-integrity.guards/KI-69");
const NORMAL = path.join(ROOT, ".claude/specs/guard-integrity.conformance/KI-69/traces.normal.json");
const BROKEN = path.join(ROOT, ".claude/specs/guard-integrity.conformance/KI-69/traces.broken.json");
const A2_DIGEST = "9512da72a716ba6d3c5e0e4eb199afaa7718312abe1ba438d8ebf55a697526be";

const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const a2Digest = (dir) => sha(JSON.stringify(fs.readdirSync(dir).sort().map((n) => [n, sha(fs.readFileSync(path.join(dir, n)))])));
const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
const idOf = (state) => sha(JSON.stringify(sortKeys(state))).slice(0, 16);
const pin = () => /^TLA_SHA256=([0-9a-f]{64})$/m.exec(fs.readFileSync(path.join(SCRIPTS, "tlc-check.sh"), "utf8"))[1];
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const edgeText = (e) => `${e.from} -${e.action}(${[e.params.r, e.params.o].filter(Boolean).join(", ")})-> ${e.to}`;
const verify = (...args) => spawnSync(process.execPath, [VERIFY, ...args], { encoding: "utf8" });

const DIGEST_BEFORE = a2Digest(MODEL_DIR);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-traces-"));
process.on("exit", () => fs.rmSync(scratch, { recursive: true, force: true }));

function tamperedCopy(name, mutate) {
  const fixture = read(NORMAL);
  mutate(fixture);
  const file = path.join(scratch, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(fixture));
  return file;
}

function walk(fixture, trace) {
  const states = [fixture.init];
  for (const i of trace.edges) {
    const edge = fixture.edges[i];
    assert.ok(edge, `trace ${trace.id}: edge ${i} exists`);
    assert.equal(edge.from, states.at(-1), `trace ${trace.id}: edge ${i} starts where the previous step ended`);
    assert.ok(edge.to in fixture.states, `trace ${trace.id}: edge ${i}'s target is a state`);
    states.push(edge.to);
  }
  return states;
}

test("P-1.1 the committed fixtures load with no problems, have the probe's counts, and cover every edge", () => {
  const normal = loadFixture(NORMAL, { modelDir: MODEL_DIR });
  assert.deepEqual(normal.problems, []);
  assert.equal(normal.fixture.config, "Normal.cfg");
  assert.equal(normal.fixture.counts.states, 1209);
  assert.equal(normal.fixture.counts.non_stutter_edges, 1332);
  assert.equal(Object.keys(normal.fixture.states).length, 1209);
  assert.equal(normal.fixture.edges.length, 1332);
  const covered = new Set(normal.fixture.traces.flatMap((t) => t.edges));
  for (let i = 0; i < 1332; i++) assert.ok(covered.has(i), `edge ${i} is in some trace`);
  for (const [id, state] of Object.entries(normal.fixture.states)) assert.equal(idOf(state), id);
  assert.ok(normal.fixture.edges.every((e) => !(e.action === "Done" && e.from === e.to)), "no Done self-loop is kept");

  const broken = loadFixture(BROKEN, { modelDir: MODEL_DIR });
  assert.deepEqual(broken.problems, []);
  assert.equal(broken.fixture.config, "Broken.cfg");
  assert.equal(broken.fixture.counts.states, 1105);
  assert.equal(broken.fixture.counts.non_stutter_edges, 1212);
  const brokenCovered = new Set(broken.fixture.traces.flatMap((t) => t.edges));
  assert.equal(brokenCovered.size, 1212);

  const run = verify();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, new RegExp(`^traces ok: Normal\\.cfg 1209 states, 1332 transitions, ${normal.fixture.traces.length} traces$`, "m"));
  assert.match(run.stdout, new RegExp(`^traces ok: Broken\\.cfg 1105 states, 1212 transitions, ${broken.fixture.traces.length} traces$`, "m"));
});

test("P-1.1 the committed traces are numbered N-001... for Normal and B-001... for Broken", () => {
  for (const [file, prefix] of [[NORMAL, "N"], [BROKEN, "B"]]) {
    const { traces } = read(file);
    assert.equal(traces[0].id, `${prefix}-001`);
    traces.forEach((t, i) => assert.equal(t.id, `${prefix}-${String(i + 1).padStart(3, "0")}`));
  }
});

test("P-1.4 a trace cut short before a sink is refused naming the trace, though every edge stays covered", () => {
  const fixture = read(NORMAL);
  const uses = new Map();
  for (const t of fixture.traces) for (const i of t.edges) uses.set(i, (uses.get(i) ?? 0) + 1);
  const trace = fixture.traces.find((t) => t.edges.length > 1 && uses.get(t.edges.at(-1)) > 1);
  const file = tamperedCopy("cut-short", (f) => {
    f.traces.find((t) => t.id === trace.id).edges.pop();
  });
  const { problems } = loadFixture(file, { modelDir: MODEL_DIR });
  assert.ok(problems.length > 0);
  assert.ok(problems.every((p) => p.startsWith(`trace ${trace.id} `)), problems.join("\n"));
  assert.equal(verify("--fixture", file).status, 1);
});

test("P-1.2 every step of every committed trace is an edge from the previous step's target, starting at init", () => {
  for (const file of [NORMAL, BROKEN]) {
    const fixture = read(file);
    assert.deepEqual(sortKeys(fixture.states[fixture.init]), sortKeys({
      attempts: [], section: "none", status: "open", lock: "none", phase: { r1: "idle", r2: "idle" }, witnessed: false,
    }));
    for (const trace of fixture.traces) walk(fixture, trace);
  }
});

test("P-1.2 a trace step swapped for an edge from another state is refused naming the trace, step, edge and state", () => {
  const fixture = read(NORMAL);
  const trace = fixture.traces.find((t) => t.edges.length >= 3);
  const before = walk(fixture, trace)[2];
  const foreign = fixture.edges.findIndex((e) => e.from !== before);
  const file = tamperedCopy("swapped-step", (f) => {
    f.traces.find((t) => t.id === trace.id).edges[2] = foreign;
  });
  const { problems } = loadFixture(file, { modelDir: MODEL_DIR });
  assert.ok(problems.includes(`trace ${trace.id} step 3: edge ${foreign} does not start at ${before}`), problems.join("\n"));
  assert.equal(verify("--fixture", file).status, 1);
});

test("P-1.2 a trace step naming no edge of the graph is refused", () => {
  const fixture = read(NORMAL);
  const trace = fixture.traces[0];
  const file = tamperedCopy("missing-edge", (f) => {
    f.traces[0].edges[1] = fixture.edges.length + 5;
  });
  const { problems } = loadFixture(file, { modelDir: MODEL_DIR });
  assert.ok(problems.includes(`trace ${trace.id} step 2: edge ${fixture.edges.length + 5} is not an edge of the graph`), problems.join("\n"));
});

test("P-1.2 a fixture whose initial state is not Init is refused", () => {
  const fixture = read(NORMAL);
  const other = Object.keys(fixture.states).find((id) => id !== fixture.init);
  const file = tamperedCopy("wrong-init", (f) => {
    f.init = other;
  });
  const { problems } = loadFixture(file, { modelDir: MODEL_DIR });
  assert.ok(problems.includes(`initial state ${other} is not Init`), problems.join("\n"));
});

test("P-1.2 a fixture whose counts disagree with its graph is refused naming the field", () => {
  const file = tamperedCopy("wrong-counts", (f) => {
    f.counts.non_stutter_edges = 1331;
  });
  const { problems } = loadFixture(file, { modelDir: MODEL_DIR });
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0], /^counts disagree: non_stutter_edges\b/);
});

test("P-1.3 an altered model digest is refused naming both digests", () => {
  const altered = sha("not the KI-69 dir");
  const file = tamperedCopy("model-digest", (f) => {
    f.model_dir_digest = altered;
  });
  const { problems } = loadFixture(file, { modelDir: MODEL_DIR });
  assert.deepEqual(problems, [`model digest ${altered} differs from ${A2_DIGEST}`]);
  assert.match(problems[0], /^model digest [0-9a-f]{64} differs from [0-9a-f]{64}$/);
  const run = verify("--fixture", file);
  assert.equal(run.status, 1);
  assert.ok(run.stdout.includes(`model digest ${altered} differs from ${A2_DIGEST}`), run.stdout);
});

test("P-1.3 a fixture whose only change is jar_sha256 is refused naming it and the tlc-check.sh pin", () => {
  const altered = sha("another jar");
  const file = tamperedCopy("jar-sha", (f) => {
    f.jar_sha256 = altered;
  });
  const { problems } = loadFixture(file, { modelDir: MODEL_DIR });
  assert.deepEqual(problems, [`jar sha256 ${altered} differs from ${pin()}`]);
});

test("P-1.4 removing the only trace that covers an edge is refused naming that edge", () => {
  const fixture = read(NORMAL);
  const coverers = new Map();
  for (const t of fixture.traces) for (const i of t.edges) coverers.set(i, (coverers.get(i) ?? new Set()).add(t.id));
  const [edgeIndex, ids] = [...coverers].find(([, set]) => set.size === 1);
  const [traceId] = ids;
  const file = tamperedCopy("removed-trace", (f) => {
    f.traces = f.traces.filter((t) => t.id !== traceId);
  });
  const sinks = new Set(Object.keys(fixture.states).filter((id) => !fixture.edges.some((e) => e.from === id)));
  const remaining = read(file);
  assert.ok(remaining.traces.every((t) => sinks.has(fixture.edges[t.edges.at(-1)].to)), "every remaining trace still ends at a sink");

  const { problems } = loadFixture(file, { modelDir: MODEL_DIR });
  const expected = `edge ${edgeText(fixture.edges[edgeIndex])} is covered by no trace`;
  assert.ok(problems.includes(expected), `${expected}\n${problems.join("\n")}`);
  assert.ok(problems.every((p) => p.endsWith(" is covered by no trace")), problems.join("\n"));
  const run = verify("--fixture", file);
  assert.equal(run.status, 1);
  assert.ok(run.stdout.includes(expected), run.stdout);
});

const DOT_STATES = {
  init: { attempts: [], section: "none", status: "open", lock: "none", phase: { r1: "idle", r2: "idle" }, witnessed: false },
  locked: { attempts: [], section: "none", status: "open", lock: "r1", phase: { r1: "locked", r2: "idle" }, witnessed: false },
  crashed: { attempts: [], section: "none", status: "open", lock: "r1", phase: { r1: "crashed", r2: "idle" }, witnessed: false },
  reclaimed: { attempts: [], section: "none", status: "open", lock: "none", phase: { r1: "crashed", r2: "idle" }, witnessed: false },
  created: {
    attempts: [{ persisted: false, outcome: "stale" }], section: "blocked", status: "open", lock: "r2",
    phase: { r1: "crashed", r2: "created" }, witnessed: false,
  },
};
const DOT_EDGES = [
  ["init", "locked", "TakeLock", { r: "r1" }],
  ["locked", "crashed", "Crash", { r: "r1" }],
  ["crashed", "reclaimed", "Reclaim", {}],
  ["reclaimed", "created", "CreateAttempt", { r: "r2", o: "stale" }],
];

function tlaLabel(s, { sectionOverride } = {}) {
  const attempts = s.attempts.map((a) => `[persisted |-> ${a.persisted ? "TRUE" : "FALSE"}, outcome |-> "${a.outcome}"]`);
  const lock = s.lock === "none" ? '"none"' : s.lock;
  const lines = [
    `/\\ section = "${sectionOverride ?? s.section}"`,
    `/\\ lock = ${lock}`,
    `/\\ witnessed = ${s.witnessed ? "TRUE" : "FALSE"}`,
    attempts.length ? `/\\ attempts = << ${attempts.join(",\n   ")} >>` : "/\\ attempts = <<>>",
    `/\\ status = "${s.status}"`,
    `/\\ phase = (r1 :> "${s.phase.r1}" @@ r2 :> "${s.phase.r2}")`,
  ];
  return lines.join("\n").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function smallDot({ alterSection, alterAction } = {}) {
  const node = { init: "11", locked: "-22", crashed: "33", reclaimed: "-44", created: "55" };
  const lines = ["strict digraph DiskGraph {", "nodesep=0.35;", "subgraph cluster_graph {", 'color="white";'];
  lines.push(`${node.init} [label="${tlaLabel(DOT_STATES.init)}",style = filled]`);
  for (const [from, to, action] of DOT_EDGES) {
    const label = alterAction && alterAction[0] === from ? alterAction[1] : action;
    lines.push(`${node[from]} -> ${node[to]} [label="${label}",color="black",fontcolor="black"];`);
    const sectionOverride = alterSection === to ? "failed" : undefined;
    lines.push(`${node[to]} [label="${tlaLabel(DOT_STATES[to], { sectionOverride })}"];`);
  }
  lines.push("}", "}", "");
  return lines.join("\n");
}

function smallFixture() {
  const ids = Object.fromEntries(Object.entries(DOT_STATES).map(([k, s]) => [k, idOf(s)]));
  return {
    ids,
    fixture: {
      schema_version: 1, config: "Small.cfg", module: "Rules", model_dir_digest: A2_DIGEST, jar_sha256: pin(), tla2tools: "1.7.4",
      counts: { states: 5, edges: 4, non_stutter_edges: 4 },
      init: ids.init,
      states: Object.fromEntries(Object.entries(DOT_STATES).map(([k, s]) => [ids[k], sortKeys(s)])),
      edges: DOT_EDGES.map(([from, to, action, params]) => ({ from: ids[from], to: ids[to], action, params })),
      traces: [{ id: "S-001", edges: [0, 1, 2, 3] }],
    },
  };
}

test("P-1.6 verify-traces --dump accepts a matching dump and names an altered state or edge", () => {
  const { ids, fixture } = smallFixture();
  const fixtureFile = path.join(scratch, "small.json");
  fs.writeFileSync(fixtureFile, JSON.stringify(fixture));
  const write = (name, text) => {
    const file = path.join(scratch, name);
    fs.writeFileSync(file, text);
    return file;
  };

  const ok = verify("--dump", write("small.dot", smallDot()), "--fixture", fixtureFile);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(ok.stdout, "dump ok: Small.cfg\n");

  const alteredState = idOf({ ...DOT_STATES.reclaimed, section: "failed" });
  const stateRun = verify("--dump", write("state.dot", smallDot({ alterSection: "reclaimed" })), "--fixture", fixtureFile);
  assert.equal(stateRun.status, 1, stateRun.stdout);
  assert.ok(stateRun.stdout.includes(alteredState) || stateRun.stdout.includes(ids.reclaimed), stateRun.stdout);
  assert.match(stateRun.stdout, /state only in the (dump|fixture)/);

  const edgeRun = verify("--dump", write("edge.dot", smallDot({ alterAction: ["locked", "PersistResult"] })), "--fixture", fixtureFile);
  assert.equal(edgeRun.status, 1, edgeRun.stdout);
  assert.ok(
    edgeRun.stdout.includes(`${ids.locked} -PersistResult(r1)-> ${ids.crashed}`)
      || edgeRun.stdout.includes(`${ids.locked} -Crash(r1)-> ${ids.crashed}`),
    edgeRun.stdout,
  );
});

test("P-1.6 a dump whose lock is the string \"r1\" instead of the model value r1 differs from the fixture", () => {
  const { fixture } = smallFixture();
  const quoted = smallDot().replace(/lock = r1/g, 'lock = \\"r1\\"');
  assert.notEqual(quoted, smallDot());
  assert.equal(compareDumpWithFixture(smallDot(), fixture), null);
  assert.match(compareDumpWithFixture(quoted, fixture) ?? "", /^state only in the dump/);
});

test("P-1.6 a dump label decodes TLC's DOT and TLA+ string escapes to the characters they stand for", () => {
  const { fixture } = smallFixture();
  const withSection = (text) => smallDot().replace('section = \\"none\\"', `section = \\"${text}\\"`);
  assert.equal(compareDumpWithFixture(withSection("none"), fixture), null);
  assert.match(compareDumpWithFixture(withSection(String.raw`no\\ne`), fixture) ?? "", /^state only in the dump: TLC node 11\b/);
  assert.match(compareDumpWithFixture(withSection(String.raw`non\\te`), fixture) ?? "", /^state only in the dump: TLC node 11\b/);
  assert.match(compareDumpWithFixture(withSection(String.raw`no\\\"ne`), fixture) ?? "", /^state only in the dump: TLC node 11\b/);
  assert.match(compareDumpWithFixture(withSection(String.raw`no\\qne`), fixture) ?? "", /unknown string escape \\q/);
  assert.throws(() => compareDumpWithFixture(withSection(String.raw`no\tne`), fixture), /unknown DOT label escape \\t/);
});

test("P-1.6 a dump compares as two sets, states and non-stutter edges, so repeated lines and Done self-loops leave it equal", () => {
  const { fixture } = smallFixture();
  const lines = smallDot().split("\n");
  const edgeLine = lines.find((l) => l.startsWith("11 -> "));
  const initLine = lines.find((l) => l.startsWith("11 [label="));
  const repeatedEdge = lines.flatMap((l) => (l === edgeLine ? [l, l] : [l])).join("\n");
  const repeatedState = lines.flatMap((l) => (l === initLine ? [l, l.replace(/^11 /, "66 ").replace(",style = filled", "")] : [l])).join("\n");
  const doneLoop = lines.flatMap((l) => (l === edgeLine ? [l, '11 -> 11 [label="Done",color="black",fontcolor="black"];'] : [l])).join("\n");
  assert.equal(compareDumpWithFixture(repeatedEdge, fixture), null);
  assert.equal(compareDumpWithFixture(repeatedState, fixture), null);
  assert.equal(compareDumpWithFixture(doneLoop, fixture), null);
});

test("P-1.6 a committed fixture equals its own graph written as a dump, with or without the terminal Done self-loops", () => {
  const fixture = read(NORMAL);
  const ids = Object.keys(fixture.states);
  const node = new Map(ids.map((id, i) => [id, i + 1]));
  const nodes = ids.map((id) => `${node.get(id)} [label="${tlaLabel(fixture.states[id])}"${id === fixture.init ? ",style = filled" : ""}];`);
  const edges = fixture.edges.map((e) => `${node.get(e.from)} -> ${node.get(e.to)} [label="${e.action}",color="black",fontcolor="black"];`);
  const terminal = ids.filter((id) => Object.values(fixture.states[id].phase).every((p) => ["finished", "crashed", "crashedPersisted"].includes(p)));
  const loops = terminal.map((id) => `${node.get(id)} -> ${node.get(id)} [label="Done",color="black",fontcolor="black"];`);
  const dump = (extra) => ["strict digraph DiskGraph {", ...nodes, ...edges, ...extra, "}"].join("\n");
  assert.ok(loops.length > 1);
  assert.equal(compareDumpWithFixture(dump(loops), fixture), null);
  assert.equal(compareDumpWithFixture(dump(loops.slice(1)), fixture), null);
  assert.equal(compareDumpWithFixture(dump([]), fixture), null);
  const dropped = fixture.edges[0];
  assert.equal(compareDumpWithFixture(dump(loops).replace(`${edges[0]}\n`, ""), fixture), `edge only in the fixture: ${edgeText(dropped)}`);
});

test("P-1.6 a dump line with a second label, or a label with a variable or field named __proto__, is not read as the fixture's", () => {
  const { fixture } = smallFixture();
  const lines = smallDot().split("\n");
  const initLine = lines.find((l) => l.startsWith("11 [label="));
  const edgeLine = lines.find((l) => l.startsWith("11 -> "));
  const swap = (from, to) => lines.map((l) => (l === from ? to : l)).join("\n");
  assert.throws(() => compareDumpWithFixture(swap(initLine, initLine.replace(",style = filled", ',label="x",style = filled')), fixture), /repeats the attribute label/);
  assert.throws(() => compareDumpWithFixture(swap(edgeLine, edgeLine.replace(',color="black"', ',label="Crash",color="black"')), fixture), /repeats the attribute label/);
  assert.match(compareDumpWithFixture(swap(initLine, initLine.replace('witnessed = FALSE', 'witnessed = FALSE\\n/\\\\ __proto__ = TRUE')), fixture) ?? "", /^state only in the dump: TLC node 11\b/);
  const withAttempt = smallDot().replace("attempts = <<>>", 'attempts = <<[outcome |-> \\"pass\\", persisted |-> FALSE, __proto__ |-> TRUE]>>');
  assert.notEqual(withAttempt, smallDot());
  assert.match(compareDumpWithFixture(withAttempt, fixture) ?? "", /^state only in the dump: TLC node \S+, which is not a KI-69 state/);
});

test("P-1.3 malformed field values are named without hiding the model digest or count problems", () => {
  const altered = sha("not the KI-69 dir");
  for (const field of ["schema_version", "config", "module", "tla2tools", "jar_sha256", "init"]) {
    const fixture = read(NORMAL);
    fixture.model_dir_digest = altered;
    fixture.counts.states -= 1;
    fixture[field] = { toString: null };
    const problems = checkFixture(fixture, { modelDigest: A2_DIGEST, jarPin: pin() });
    assert.ok(problems.includes(`model digest ${altered} differs from ${A2_DIGEST}`), `${field}:\n${problems.join("\n")}`);
    assert.ok(problems.some((p) => /^counts disagree: states\b/.test(p)), `${field}:\n${problems.join("\n")}`);
    assert.ok(problems.some((p) => p.includes('{"toString":null}')), `${field}:\n${problems.join("\n")}`);
  }
});

test("P-1.2 an edge with a parameter its state diff does not give, even one named __proto__, is refused", () => {
  const file = tamperedCopy("proto-param", (f) => {
    f.edges[0].params = { ...f.edges[0].params, ...JSON.parse('{"__proto__":"unexpected"}') };
  });
  const { problems } = loadFixture(file, { modelDir: MODEL_DIR });
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0], /^edge 0 .* has parameters other than its state diff gives/);
});

test("P-1.2 an edge whose action is swapped for another action of the same recorder is refused naming the edge", () => {
  const fixture = read(NORMAL);
  const index = fixture.edges.findIndex((e) => e.from === fixture.init && e.action === "TakeLock");
  assert.ok(index >= 0);
  const file = tamperedCopy("swapped-action", (f) => {
    f.edges[index].action = "ReleaseLock";
  });
  const { problems } = loadFixture(file, { modelDir: MODEL_DIR });
  assert.ok(problems.some((p) => p.startsWith(`edge ${index} ${fixture.init} -ReleaseLock(${fixture.edges[index].params.r})-> `)
    && p.includes("is not a step of ReleaseLock")), problems.join("\n"));
});

test("P-1.5 a hard link to a file in the model dir, and a dir that is the model dir under another name, are inside it", () => {
  const modelDir = fs.mkdtempSync(path.join(scratch, "fake-model-hardlink-"));
  fs.writeFileSync(path.join(modelDir, "Rules.tla"), "");
  const outDir = fs.mkdtempSync(path.join(scratch, "out-hardlink-"));
  const linked = path.join(outDir, "traces.normal.json");
  fs.linkSync(path.join(modelDir, "Rules.tla"), linked);
  assert.ok(isWithinDir(linked, modelDir));
  assert.ok(!isWithinDir(path.join(outDir, "traces.broken.json"), modelDir));
  const alternateCase = path.join(path.dirname(modelDir), path.basename(modelDir).toUpperCase());
  const sameDir = fs.existsSync(alternateCase) && fs.statSync(alternateCase).ino === fs.statSync(modelDir).ino;
  assert.equal(isWithinDir(path.join(alternateCase, "new.json"), modelDir), sameDir);
});

test("P-1.5 a dangling symlink whose target lies in the KI-69 dir is inside the model dir", () => {
  const into = path.join(scratch, "dangling-into-model");
  fs.symlinkSync(path.join(MODEL_DIR, "not-there", "traces.normal.json"), into);
  const chained = path.join(scratch, "dangling-chain");
  fs.symlinkSync(into, chained);
  const outside = path.join(scratch, "dangling-outside");
  fs.symlinkSync(path.join(scratch, "not-there.json"), outside);
  assert.ok(isWithinDir(into, MODEL_DIR));
  assert.ok(isWithinDir(chained, MODEL_DIR));
  assert.ok(isWithinDir(path.join(into, "deeper"), MODEL_DIR));
  assert.ok(!isWithinDir(outside, MODEL_DIR));
});

test("P-1.5 a scratch dir whose parent resolves inside the model dir is refused before anything is written", () => {
  const modelDir = fs.mkdtempSync(path.join(scratch, "fake-model-"));
  const link = path.join(scratch, "tmp-into-fake-model");
  fs.symlinkSync(modelDir, link);
  const dangling = path.join(scratch, "tmp-dangling-into-fake-model");
  fs.symlinkSync(path.join(modelDir, "tmp"), dangling);
  for (const parent of [modelDir, path.join(modelDir, "tmp"), link, dangling]) {
    assert.throws(() => makeScratchDir({ parent, modelDir }), /inside the model dir/, parent);
  }
  assert.deepEqual(fs.readdirSync(modelDir), []);
  const ok = makeScratchDir({ parent: scratch, modelDir });
  assert.ok(fs.statSync(ok).isDirectory());
  assert.ok(!isWithinDir(ok, modelDir));
});

test("P-1.5 an output dir inside the KI-69 dir, directly or through a symlink, is inside the model dir", () => {
  const link = path.join(scratch, "model-link");
  fs.symlinkSync(MODEL_DIR, link);
  assert.ok(isWithinDir(MODEL_DIR, MODEL_DIR));
  assert.ok(isWithinDir(path.join(MODEL_DIR, "out", "deeper"), MODEL_DIR));
  assert.ok(isWithinDir(link, MODEL_DIR));
  assert.ok(isWithinDir(path.join(link, "new-dir"), MODEL_DIR));
  assert.ok(!isWithinDir(path.dirname(NORMAL), MODEL_DIR));
  assert.ok(!isWithinDir(`${MODEL_DIR}-sibling`, MODEL_DIR));
});

test("P-1.5 a dangling link whose target passes through a symlink before .. is resolved as the filesystem resolves it", () => {
  const root = fs.mkdtempSync(path.join(scratch, "dangling-parent-"));
  const out = path.join(root, "out");
  fs.mkdirSync(out);
  fs.symlinkSync(MODEL_DIR, path.join(out, "alias"), "dir");
  const output = path.join(out, "traces.normal.json");
  fs.symlinkSync(`alias/../${path.basename(MODEL_DIR)}/new.json`, output);
  assert.equal(fs.existsSync(output), false);
  assert.ok(isWithinDir(output, MODEL_DIR));
  const away = path.join(out, "away.json");
  fs.symlinkSync("alias/../../new.json", away);
  assert.ok(!isWithinDir(away, MODEL_DIR));
});

test("P-1.5 gen-traces refuses every output and scratch path inside the KI-69 dir before it writes anything", () => {
  const root = fs.mkdtempSync(path.join(scratch, "gen-refusal-"));
  const out = path.join(root, "out");
  const tmp = path.join(root, "tmp");
  const brokenOutput = path.join(out, "traces.broken.json");
  fs.mkdirSync(out);
  fs.symlinkSync(path.join(MODEL_DIR, "not-there.json"), brokenOutput);
  fs.symlinkSync(path.join(MODEL_DIR, "not-there-tmp"), tmp);
  const run = spawnSync(process.execPath, [path.join(SCRIPTS, "conformance/gen-traces.mjs"), "--out", out],
    { encoding: "utf8", env: { ...process.env, TMPDIR: tmp, TLA2TOOLS_JAR: path.join(root, "no.jar") } });
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.ok(run.stderr.includes(`output ${brokenOutput} is inside the model dir`), run.stderr);
  assert.ok(run.stderr.includes(`the scratch parent (TMPDIR) ${tmp} is inside the model dir`), run.stderr);
  assert.doesNotMatch(run.stderr, /no jar/);
  assert.deepEqual(fs.readdirSync(out), ["traces.broken.json"]);
  assert.equal(a2Digest(MODEL_DIR), A2_DIGEST);
});

test("P-1.5 the KI-69 dir keeps the A-2 digest before and after, and both fixtures are bound to it", () => {
  assert.equal(DIGEST_BEFORE, A2_DIGEST);
  assert.equal(read(NORMAL).model_dir_digest, A2_DIGEST);
  assert.equal(read(BROKEN).model_dir_digest, A2_DIGEST);
  assert.equal(a2Digest(MODEL_DIR), A2_DIGEST);
});
