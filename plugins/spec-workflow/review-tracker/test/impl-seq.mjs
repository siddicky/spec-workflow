#!/usr/bin/env node
// Generated operation sequences for spec-ralph build runs (driven by test-impl-seq.sh).
//
// Each sequence builds a random plan, then mixes what an orchestrator and an operator can do: routing, lane
// iterations and attestations with every outcome, wave merges with conflicts, errors and failing checks, gate
// cycles with findings, bundles, proposals with covers_findings and depends_on, every resolve_task kind (chains
// and attempts to close a cycle included), reset_lane, early `complete` attempts. Deterministic: one seed, one
// sequence. After EVERY tool call, accepted or refused:
//   - the state invariants hold (impl-invariants.mjs), a refused call changed nothing, and `complete` is offered
//     by impl_status.next only on a state that may complete; a merge manifest runs exactly what must hold;
//   - impl_status.next is not empty and next[0] is a form this driver knows how to issue.
// next[0] is then issued (the call it names, or the work it describes followed by that call) and must not be
// refused. Every step issues next[0]; an operator call, when the sequence injects one, comes before it, and the
// state it replaces has its next[0] issued too, on a copy that is then taken back (in-process backend). From a
// random point on a sequence follows next[0] alone until the run is closed, and must end complete or wave_cap.
//
// Two backends run the same driver: "inproc" calls the tool handlers of impl.mjs directly (run state in memory, a
// stand-in gate run and git: fast, the bulk), "real" talks MCP to a review-tracker server process (the real gate
// run, tracker files and git: a sample).
//
// Every draw of the random stream is recorded on a tape. A failing sequence prints the command that replays its tape and,
// in-process, is shrunk first: chunks of the tape are set to the calm value and the tape is cut short while the sequence
// still fails the same way (shrinkFailure), so the trace printed is the smallest one found within the budget. A tape is stored
// inverted (0xffffffff - draw), so 0 is the calm draw (no chance() succeeds) and a tape that runs out continues calm.
// A confirmed counterexample is kept in test/corpus/impl-seq/ as {gen, seed, tape, trace, note}; --corpus replays them. The file a
// failing run writes also holds `class` (the failure class of `tape`), `original` ({tape, class, calls, message}: the unshrunk
// failure) and `shrunk` ({tape, class, calls, message}, or null when nothing smaller failed the same way).
//
// usage: node impl-seq.mjs --server <dir holding the server copies> --work <scratch dir> --mode inproc|real
//                          (--from <seed> --count <n> | --seeds <a,b,c> | --tape <file> | --corpus <dir>)
//                          [--gen 1|2] [--no-shrink] [--shrink-candidates <n>] [--shrink-seconds <s>]
//                          [--record-tapes <dir>] [--trans] [--verbose]
//                          | --self-test <spec.json>   (--server and --work are still required, and unused)
//                          | --raw-probe               (prints one RAW line: what raw() removes from a tracker on this backend; no sequence runs)
//   --gen          the generator version: 1 is the draw order the pinned seeds were found with, 2 adds pause,
//                  unpause, set_unattended and retry_wave_verification (a tape or corpus file names its own)
//   --record-tapes write the tape of every sequence that passes to <dir>/<mode>-<seed>.json (to make a corpus entry)
//   --self-test    runs the shrinker (not the server) against a stub: <spec.json> is {tape, calls, message, offers: [{tape, calls, message}]},
//                  the original failure and the candidates a stub run reports as failing (every other candidate passes). The offers are
//                  evaluated first, in order. It prints one `SELFTEST {...}` line: the original's class, every candidate evaluated with
//                  its class and whether the shrinker accepted it, and the accepted result. The predicate it tests is shrinkAccepts.
//   --trans        also print the TRANS lines (the phase-to-phase transitions seen); off by default so a run's output holds the
//                  FAIL, COVER and SUMMARY lines alone
//   COMPLETED      the last line before SUMMARY: {"seeds": [...], "entries": [...]} (entries only for --corpus), the seeds (corpus entry
//                  ids) of the sequences this process ran in order, from its own jobs and not from its arguments
//   --corpus       prints one `CORPUS <entry id> pass|fail` line per file of the directory (the id is the file name without
//                  .json), so a reader can tell which entries ran; a directory with no entry, or a tape file that is not
//                  one, is an error (exit 2), never a silent pass of zero sequences
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkInvariants, checkManifest, record } from "./impl-invariants.mjs";
import { authoritative } from "./diagnostic-fields.mjs";

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? def : process.argv[i + 1];
};
const SERVER = path.resolve(arg("server"));
const WORK = path.resolve(arg("work"));
const MODE = arg("mode", "inproc");
const FROM = Number(arg("from", "1"));
const COUNT = Number(arg("count", "10"));
const SEEDS = arg("seeds") ? arg("seeds").split(",").map(Number) : Array.from({ length: COUNT }, (_, i) => FROM + i);
const VERBOSE = process.argv.includes("--verbose");
const GEN_ARG = Number(arg("gen", "1"));
let GEN = GEN_ARG; // the generator version of the sequence being run (a tape names its own)
const SHRINK = !process.argv.includes("--no-shrink");
const SHRINK_CANDIDATES = Number(arg("shrink-candidates", "300"));
const SHRINK_SECONDS = Number(arg("shrink-seconds", "60"));
const RECORD_TAPES = arg("record-tapes") ? path.resolve(arg("record-tapes")) : null;
const PATHENV = process.env.SEQ_PATHENV ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

// mulberry32 from the seed, every draw recorded on the tape; or, given a tape, its draws and then calm ones
const MAX = 0xffffffff;
const rng = (seed, replay = null) => {
  let a = seed >>> 0;
  let i = 0;
  const tape = replay ? null : [];
  const draw = () => {
    if (replay) return (MAX - (i < replay.length ? replay[i++] >>> 0 : (i++, 0))) >>> 0;
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const v = (t ^ (t >>> 14)) >>> 0;
    tape.push(MAX - v);
    i++;
    return v;
  };
  const f = () => draw() / 4294967296;
  f.int = (n) => Math.floor(f() * n);
  f.pick = (arr) => arr[f.int(arr.length)];
  f.chance = (p) => f() < p;
  // the stream's position: probe() takes back the draws it made
  f.pos = () => i;
  f.state = () => ({ a, i });
  f.set = (x) => {
    a = x.a;
    i = x.i;
    if (tape) tape.length = i;
  };
  // the draws made, trailing calm ones dropped (they are what a tape that ran out gives). Never empty: a saved tape the driver
  // reads back must have a draw, and one calm draw replays exactly what no draws do (a sequence that made none, or only calm
  // ones, as a calm-shrunk failure does), so every reported failure and every recorded pass keeps a tape readTape accepts.
  f.tape = () => {
    const t = (tape ?? replay.slice(0, i)).slice();
    while (t.length && t.at(-1) === 0) t.pop();
    return t.length ? t : [0];
  };
  return f;
};

function makePlan(r) {
  const n = 3 + r.int(4);
  const steps = [];
  const acs = [];
  for (let i = 1; i <= n; i++) {
    const deps = [];
    for (let j = 1; j < i; j++) if (r.chance(0.3)) deps.push(j);
    steps.push({ i, deps, file: i > 1 && r.chance(0.25) ? `src/s${1 + r.int(i - 1)}.py` : `src/s${i}.py` });
    if (r.chance(0.8)) acs.push({ ac: `AC-${acs.length + 1}`, steps: [i], cmd: `/bin/test -f s${i}.txt` });
  }
  if (r.chance(0.7)) {
    const a = 1 + r.int(n);
    const b = a === n ? 1 : a + 1;
    acs.push({ ac: `AC-${acs.length + 1}`, steps: [a, b].sort((x, y) => x - y), cmd: `/bin/test -f m${a}${b}.txt` });
  }
  if (!acs.length) acs.push({ ac: "AC-1", steps: [1], cmd: "/bin/test -f s1.txt" });
  return [
    "# generated plan",
    "> Status: APPROVED by user on 2026-11-09",
    "",
    "## Steps",
    "",
    ...steps.flatMap((s) => [`${s.i}. **Step ${s.i}.** Do part ${s.i}.`, `   Depends on: ${s.deps.length ? s.deps.map((d) => `step ${d}`).join(", ") : "none"}`, `   Files: \`${s.file}\``]),
    "",
    "## AC trace table",
    "",
    "| AC | Delivering step | Verified by |",
    "|---|---|---|",
    ...acs.map((a) => `| ${a.ac} | ${a.steps.join(", ")} | \`${a.cmd}\` |`),
    "",
    "## Verification",
    "",
    "- `/bin/test -f README.md` exists.",
    "",
  ].join("\n");
}

// ---------- backends ----------

class Refused extends Error {}

// The tool handlers of impl.mjs, called directly. Run state lives in memory; the gate run, git and the helper set
// of review-tracker.mjs are small stand-ins (the real ones run in the "real" backend).
class InProc {
  // File operations under WORK stay in memory (lane prompts, manifests, results, the report: thousands of small
  // files per run of this script, and a loaded machine takes tens of milliseconds for each); everything else goes
  // to the real file system, looked up once. impl.mjs and this driver share the one `fs` object patched here.
  patchFs() {
    const mem = (this.mem = new Map());
    const dirs = (this.dirs = new Set());
    const real = { ...fs };
    const seen = new Map();
    const under = (p) => typeof p === "string" && (p === WORK || p.startsWith(WORK + path.sep));
    const enoent = (p) => Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { code: "ENOENT" });
    const once = (name, p, ...rest) => {
      const k = `${name} ${p}`;
      if (!seen.has(k)) {
        try {
          seen.set(k, { v: real[name](p, ...rest) });
        } catch (err) {
          seen.set(k, { err });
        }
      }
      const r = seen.get(k);
      if (r.err) throw r.err;
      return r.v;
    };
    const mkdir = (p) => {
      for (let d = p; under(d) && !dirs.has(d); d = path.dirname(d)) dirs.add(d);
    };
    mkdir(WORK);
    fs.mkdirSync = (p, o) => (under(p) ? mkdir(p) : real.mkdirSync(p, o));
    fs.writeFileSync = (p, data, o) => {
      if (p && typeof p === "object" && p.memPath) mem.set(p.memPath, String(data));
      else if (under(p)) mem.set(p, String(data));
      else real.writeFileSync(p, data, o);
    };
    fs.appendFileSync = (p, data, o) => (under(p) ? mem.set(p, (mem.get(p) ?? "") + String(data)) : real.appendFileSync(p, data, o));
    fs.readFileSync = (p, o) => {
      if (!under(p)) return real.readFileSync(p, o);
      if (!mem.has(p)) throw enoent(p);
      return mem.get(p);
    };
    fs.existsSync = (p) => (under(p) ? mem.has(p) || dirs.has(p) : once("existsSync", p));
    fs.statSync = (p, o) => {
      if (!under(p)) return once("statSync", p, o);
      if (!mem.has(p) && !dirs.has(p)) throw enoent(p);
      return { isFile: () => mem.has(p), isDirectory: () => dirs.has(p), mtimeMs: 0 };
    };
    fs.accessSync = (p, m) => (under(p) ? (mem.has(p) || dirs.has(p) ? undefined : (() => { throw enoent(p); })()) : once("accessSync", p, m));
    fs.realpathSync = (p, o) => (under(p) ? p : once("realpathSync", p, o));
    fs.rmSync = (p, o = {}) => {
      if (!under(p)) return real.rmSync(p, o);
      if (!mem.has(p) && !dirs.has(p)) {
        if (o.force) return;
        throw enoent(p);
      }
      mem.delete(p);
      if (o.recursive) {
        for (const k of [...mem.keys()]) if (k.startsWith(p + path.sep)) mem.delete(k);
        for (const k of [...dirs]) if (k === p || k.startsWith(p + path.sep)) dirs.delete(k);
      }
    };
    fs.renameSync = (a, b) => {
      if (!under(a)) return real.renameSync(a, b);
      if (!mem.has(a)) throw enoent(a);
      mem.set(b, mem.get(a));
      mem.delete(a);
    };
    fs.readdirSync = (p, o) => {
      if (!under(p)) return real.readdirSync(p, o);
      if (!dirs.has(p)) throw enoent(p);
      return [...new Set([...mem.keys(), ...dirs].filter((k) => k.startsWith(p + path.sep)).map((k) => k.slice(p.length + 1).split(path.sep)[0]))];
    };
    fs.openSync = (p, flags, m) => {
      if (!under(p)) return real.openSync(p, flags, m);
      if (String(flags).includes("x") && mem.has(p)) throw Object.assign(new Error(`EEXIST: '${p}'`), { code: "EEXIST" });
      mkdir(path.dirname(p));
      return { memPath: p };
    };
    fs.fsyncSync = (fd) => (fd && typeof fd === "object" ? undefined : real.fsyncSync(fd));
    fs.closeSync = (fd) => (fd && typeof fd === "object" ? undefined : real.closeSync(fd));
  }
  async init() {
    this.patchFs();
    const impl = await import(pathToFileURL(path.join(SERVER, "impl.mjs")).href);
    this.runs = new Map();
    this.index = {};
    this.clock = Date.now(); // impl_status reads a lane's age against the real clock
    this.gateSeq = 0;
    this.diff = new Map();
    const tools = (this.tools = {});
    class ToolError extends Error {}
    this.ToolError = ToolError;
    const load = (id) => {
      const j = this.runs.get(id);
      if (!j) throw new ToolError(`unknown run_id "${id}"`);
      return JSON.parse(j);
    };
    const save = (st) => this.runs.set(st.run_id, JSON.stringify(st));
    const H = {
      ToolError,
      legacyRules: () => true, // old rules (PD-1): these builds have no runtime and no recipe
      loadRun: (id, { kind = "review" } = {}) => {
        const st = load(id);
        if ((st.kind ?? "review") !== kind) throw new ToolError(`run ${id} is not a ${kind} run`);
        st.events ??= [];
        st.revision ??= 0;
        return st;
      },
      saveRun: (st) => {
        st.revision = (st.revision ?? 0) + 1;
        if (st.events.length > 60) st.events.splice(0, st.events.length - 60);
        save(st);
      },
      pushEvent: (st, what) => st.events.push({ ts: H.nowIso(), cycle: st.cycle, what }),
      loadIndex: () => ({ ...this.index }),
      writeIndex: (i) => (this.index = i),
      withIndexLock: (fn) => fn(),
      atomicWrite: (f, t) => fs.writeFileSync(f, t),
      nowIso: () => new Date((this.clock += 1)).toISOString(),
      shq: (x) => `'${String(x).replace(/'/g, `'\\''`)}'`,
      logErr: () => {},
      laneBase: (n) => String(n).split("-")[0],
      resolveCompanion: (n) => `/nonexistent/companions/${n}.mjs`,
      computeGate: (gs) => this.computeGate(gs),
      sitOutLane: (gs, name, why) => ((gs.sat_out ??= {})[name] = why),
      companionCommand: () => "true",
      requireString: (v, what, { max = 4000 } = {}) => {
        if (typeof v !== "string" || !v.trim()) throw new ToolError(`${what} must be a non-empty string`);
        if (v.length > max) throw new ToolError(`${what} exceeds ${max} chars`);
        return v;
      },
      requireInt: (v, what, { min = -Infinity } = {}) => {
        if (!Number.isInteger(v) || v < min) throw new ToolError(`${what} must be an integer`);
        return v;
      },
      requireOpen: (st) => {
        if (st.status !== "open") throw new ToolError(`run ${st.run_id} is closed`);
      },
      SERVER_VERSION: "inproc",
      requireMinServerVersion: () => {}, // the version guard is tested against the real server (test-v19.sh)
      git: (repo, args) => {
        const a = args.join(" ");
        if (a.startsWith("rev-parse --show-toplevel")) return repo;
        if (a.startsWith("rev-parse --git-path")) return ".git/info/exclude";
        if (a.startsWith("rev-parse")) return "base0";
        if (a.startsWith("diff --numstat")) return args[2] === args[3] ? "" : (this.diff.get(args[3]) ?? "12\t3\tsrc/x.py");
        return "";
      },
    };
    // the gate run: one persistent review run, a cycle per reviewed wave
    tools.create_run = {
      run: async (p) => {
        const id = `g-${++this.gateSeq}`;
        save({ kind: "review", run_id: id, name: p.name, status: "open", cycle: 1, snapshots: { 1: p.snapshot }, lanes: Object.fromEntries(p.lanes.map((lane) => [lane.lane, { ...lane }])), findings: [], finding_seq: 0, voted: {}, events: [], revision: 0 });
        return { run_id: id };
      },
    };
    tools.next_cycle = {
      run: async ({ run_id, snapshot }) => {
        const gs = load(run_id);
        gs.cycle += 1;
        gs.snapshots[gs.cycle] = snapshot;
        save(gs);
      },
    };
    tools.close_run = {
      run: async ({ run_id }) => {
        const gs = load(run_id);
        gs.status = "closed";
        save(gs);
      },
    };
    impl.registerImplTools(tools, H);
    this.load = load;
    this.save = save;
  }
  // the consensus rule as far as build runs read it: a must-fix finding is unresolved until its fix landed
  // (cycle_fixed) and the latest attestation since then says FIXED; the cycle's review must have finished
  computeGate(gs) {
    const must = gs.findings.filter((f) => !f.merged_into && (f.severity === "CRITICAL" || f.severity === "MAJOR"));
    const unadj = must.filter((f) => !f.disposition);
    const unresolved = must
      .filter((f) => f.disposition === "ADOPTED")
      .filter((f) => {
        const att = [...f.attestations].reverse().find((a) => !a.superseded && a.cycle >= (f.cycle_fixed ?? 0));
        return !f.cycle_fixed || !att || att.stance !== "FIXED";
      });
    const reasons = [
      ...(gs.voted[gs.cycle] ? [] : ["voting lanes not final this cycle"]),
      ...(unadj.length ? [`${unadj.length} unadjudicated CRITICAL/MAJOR finding(s)`] : []),
      ...(unresolved.length ? [`${unresolved.length} ADOPTED finding(s) unresolved`] : []),
    ];
    return { gate: reasons.length ? "HELD" : "OPEN", unresolved_must_fix: unresolved.map((f) => `${f.id}(adopted)`), reasons, warnings: [] };
  }
  async newRun(dir, planText, caps) {
    fs.mkdirSync(dir, { recursive: true });
    const planPath = path.join(dir, "seq.plan.md");
    fs.writeFileSync(planPath, planText);
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo, { recursive: true });
    // no QA server and absolute check programs: nothing here asks a shell whether a command resolves
    const out = await this.tools.create_impl_run.run({ review_contract_version: 0, plan_path: planPath, repo, path_env: PATHENV, jev: false, setup_cmds: [], qa_mcp_servers: { playwright: null }, ...caps });
    this.runs.set(out.run_id, fs.readFileSync(out.state_file, "utf8"));
    this.rid = out.run_id;
    return out.run_id;
  }
  async call(tool, args) {
    try {
      return await this.tools[tool].run(tool === "record_lane_iteration" ? { ...args, jev: false, jev_skip_reason: "generated sequence" } : args);
    } catch (err) {
      if (err instanceof this.ToolError) throw new Refused(err.message);
      throw err;
    }
  }
  state() {
    return this.load(this.rid);
  }
  // the run's authoritative state: the stored tracker JSON minus DIAGNOSTIC_FIELDS (diagnostic-fields.mjs)
  raw() {
    return authoritative(JSON.parse(this.runs.get(this.rid)));
  }
  // --raw-probe: the stored tracker JSON, and a way to replace it
  stored() {
    return JSON.parse(this.runs.get(this.rid));
  }
  plant(s) {
    this.runs.set(this.rid, JSON.stringify(s));
  }
  gate() {
    const id = this.state().gate_run_id;
    return id ? this.load(id) : null;
  }
  setDiff(head, numstat) {
    this.diff.set(head, numstat);
  }
  // everything a call can change, to try a call and take it back (see probe() in runSequence)
  snapshot() {
    return { runs: new Map(this.runs), mem: new Map(this.mem), dirs: new Set(this.dirs), diff: new Map(this.diff), index: { ...this.index }, gateSeq: this.gateSeq };
  }
  restore(x) {
    for (const [k, live] of [["runs", this.runs], ["mem", this.mem], ["diff", this.diff]]) {
      live.clear();
      for (const [a, b] of x[k]) live.set(a, b);
    }
    this.dirs.clear();
    for (const d of x.dirs) this.dirs.add(d);
    this.index = x.index;
    this.gateSeq = x.gateSeq;
  }
  // gate work the skill does on the gate run
  async addFinding(desc) {
    const gs = this.gate();
    const id = `F-${String(++gs.finding_seq).padStart(3, "0")}`;
    gs.findings.push({ id, severity: "MAJOR", description: desc, ref: "src/x.py:1", fix: "fix it", lane: "codex", disposition: "ADOPTED", cycle_added: gs.cycle, attestations: [] });
    this.save(gs);
    return id;
  }
  async landed(id, note) {
    const gs = this.gate();
    const f = gs.findings.find((x) => x.id === id);
    f.cycle_fixed = gs.cycle;
    f.disposition_note = note;
    this.save(gs);
  }
  async attest(id, stance) {
    const gs = this.gate();
    const f = gs.findings.find((x) => x.id === id);
    for (const a of f.attestations) if (a.lane === "claude-blind") a.superseded = true;
    f.attestations.push({ lane: "claude-blind", stance, evidence: "seen in the merged head", snapshot: gs.snapshots[gs.cycle], cycle: gs.cycle });
    this.save(gs);
  }
  async review() {
    const gs = this.gate();
    gs.voted[gs.cycle] = true;
    this.save(gs);
  }
  async close() { return []; }
  takeStderr() { return ""; }
}

// A review-tracker server process, spoken to over MCP stdio: the real gate run, tracker files and git.
class Real {
  async init() {
    // through the wrapper that switches old-rules creation on (PD-1): these builds have no runtime and no recipe
    this.child = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "legacy-server.mjs"), path.join(SERVER, "review-tracker.mjs")], { stdio: ["pipe", "pipe", "pipe"], env: process.env });
    this.stderr = "";
    this.child.stderr.on("data", (d) => (this.stderr += d));
    this.pending = new Map();
    this.exit = null; // {code, signal} once the process is gone
    this.exitSeen = false; // a call has already failed because of it
    this.child.stdin.on("error", () => {});
    this.child.on("close", (code, signal) => {
      this.exit = { code, signal };
      // a server that dies mid-call must fail that call, not leave the driver waiting for an answer that never comes
      for (const [id, resolve] of this.pending) resolve({ id, error: { message: this.exitMessage() } });
      this.pending.clear();
    });
    this.id = 0;
    let buf = "";
    this.child.stdout.on("data", (d) => {
      buf += d;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        this.pending.get(msg.id)?.(msg);
        this.pending.delete(msg.id);
      }
    });
    await this.rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "impl-seq", version: "0" } });
  }
  exitMessage() {
    this.exitSeen = true;
    return `${SERVER_EXIT} (code ${this.exit.code}, signal ${this.exit.signal})`;
  }
  rpc(method, params) {
    const id = ++this.id;
    return new Promise((resolve) => {
      if (this.exit) return resolve({ id, error: { message: this.exitMessage() } });
      this.pending.set(id, resolve);
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  async call(tool, args) {
    const msg = await this.rpc("tools/call", { name: tool, arguments: args });
    if (msg.error) throw new Error(`JSON-RPC error from ${tool}: ${msg.error.message}`);
    const text = msg.result.content[0].text;
    if (msg.result.isError) {
      if (text.startsWith("internal error")) throw new Error(`${tool}: ${text}`);
      throw new Refused(text);
    }
    return JSON.parse(text);
  }
  async newRun(dir, planText, caps) {
    fs.mkdirSync(dir, { recursive: true });
    const planPath = path.join(dir, "seq.plan.md");
    fs.writeFileSync(planPath, planText);
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo, { recursive: true });
    const g = (...a) => spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
    g("init", "-q", "-b", "main");
    g("config", "user.email", "t@t");
    g("config", "user.name", "t");
    fs.writeFileSync(path.join(repo, "README.md"), "x\n");
    g("add", "-A");
    g("commit", "-qm", "init");
    const out = await this.call("create_impl_run", { review_contract_version: 0, plan_path: planPath, repo, path_env: PATHENV, setup_cmds: [], ...caps });
    this.rid = out.run_id;
    this.tracker = out.state_file;
    this.dir = dir;
    return out.run_id;
  }
  state() {
    return JSON.parse(fs.readFileSync(this.tracker, "utf8"));
  }
  // the run's authoritative state: the tracker file minus DIAGNOSTIC_FIELDS (diagnostic-fields.mjs)
  raw() {
    return authoritative(this.state());
  }
  // --raw-probe: the tracker file as stored, and a way to replace it
  stored() {
    return this.state();
  }
  plant(s) {
    fs.writeFileSync(this.tracker, `${JSON.stringify(s, null, 2)}\n`);
  }
  gate() {
    const s = this.state();
    if (!s.gate_run_id) return null;
    return JSON.parse(fs.readFileSync(path.join(s.repo, ".spec-ralph", s.run8, "gate", "review-run", "tracker.json"), "utf8"));
  }
  setDiff() {}
  async addFinding(desc) {
    const gid = this.state().gate_run_id;
    const out = await this.call("ledger_add", { run_id: gid, severity: "MAJOR", description: desc, ref: "src/x.py:1", fix: "fix it", lane: "codex" });
    const id = out.finding_id ?? out.id ?? this.gate().findings.at(-1).id;
    await this.call("adjudicate", { run_id: gid, finding_id: id, disposition: "ADOPTED", evidence: "src/x.py:1 shows it" });
    return id;
  }
  async landed(id, note) {
    const gs = this.gate();
    await this.call("adjudicate", { run_id: gs.run_id, finding_id: id, disposition: "ADOPTED", cycle_fixed: gs.cycle, force: true, note });
  }
  async attest(id, stance) {
    await this.call("attest", { run_id: this.state().gate_run_id, lane: "claude-blind", force: true, attestations: [{ finding_id: id, stance, evidence: "ran the check on the merged head: src/x.py:1" }] });
  }
  // the cycle's review: the verify lane returns SHIP, the others retire (as the contract tests do)
  async review() {
    const gs = this.gate();
    const prompt = path.join(this.dir, "gate-prompt.md");
    fs.writeFileSync(prompt, "<!-- spec-workflow:skeleton v1 role=verify -->\nverify the merged head\n");
    const outFile = path.join(this.dir, `ship-${gs.cycle}.md`);
    await this.call("assign_task", { run_id: gs.run_id, lane: "codex", prompt_file: prompt, command: "true", output_file: outFile });
    fs.writeFileSync(outFile, "VERDICT: SHIP\n");
    const later = new Date(Date.now() + 5000); // record_result wants output newer than the assignment
    fs.utimesSync(outFile, later, later);
    await this.call("record_result", { run_id: gs.run_id, lane: "codex", exit_code: 0 });
    for (const lane of ["claude-blind"]) {
      try {
        await this.call("abandon_lane", { run_id: gs.run_id, lane });
      } catch (err) {
        if (!(err instanceof Refused)) throw err;
      }
    }
  }
  // what the server has written to stderr since the last call: read by the sequence that was running, so a stderr failure
  // is a failure of that sequence and reaches the same counterexample writer as every other
  takeStderr() {
    const text = this.stderr.trim();
    this.stderr = "";
    return text;
  }
  // Everything the server did that no single sequence saw: stderr written while it shuts down, and an exit that was not a clean
  // one (nonzero code or a signal), or that happened with no call in flight. Each is a failure of the process, not of a sequence.
  async close() {
    const early = this.exit && !this.exitSeen;
    if (!this.exit) {
      this.child.stdin.end();
      await new Promise((r) => this.child.on("close", r));
    }
    const fails = [];
    const text = this.takeStderr();
    if (text) fails.push(`${STDERR_FAIL}\n${text.slice(0, 600)}`);
    if ((early || this.exit.code !== 0 || this.exit.signal) && !this.exitSeen) fails.push(`${SERVER_EXIT} (code ${this.exit.code}, signal ${this.exit.signal})`);
    return fails;
  }
}

// ---------- one sequence ----------

const KNOWN = [
  /^route_wave \{/,
  /^assign_lane_iteration T-\d+$/,
  /^wait for L-\d+/,
  /^record_lane_iteration L-\d+$/,
  /^assign_lane_attest L-\d+/,
  /^record_lane_attest L-\d+/,
  /^reset_lane L-\d+ then assign_lane_iteration T-\d+/,
  /^assign_wave_merge/,
  /^run the wave-merge command/,
  /^open_wave_gate$/,
  /^land carried_findings/,
  /^record_wave_gate \(/,
  /^record_wave_gate \{/,
  /^close_impl_run outcome=(complete|wave_cap|aborted)/,
  /^route_wave with a \{new:/,
  /^unpause_impl_run /,
];

// ---- transition coverage: a coarse phase of the run, read off the state in test code (not the server's own words)
const phaseOf = (s) => {
  if (s.status !== "open") return `closed:${s.outcome ?? "?"}`;
  const w = s.waves.at(-1);
  const p = s.pause ? "paused " : "";
  if (!w || (w.merge && w.gate)) return `${p}between-waves`;
  if (w.merge) return `${p}gate`;
  if (w.merge_assigned) return `${p}merging`;
  return `${p}${s.lanes.some((l) => ["running", "checking", "attesting"].includes(l.status)) ? "lanes" : "lanes-done"}`;
};

// A reported failure always leaves the draws that led to it: an exception from anywhere in the sequence (run creation included)
// is a failure of it, returned with the tape made up to the throw, so the saved tape replays the same exception.
// Any thrown value, formatted without throwing: `throw null` and `throw undefined` have no .stack or .message to read, and a formatter
// that itself throws would end the sequence's own handler and lose the draws (the tape would fall back to [0], which replays clean).
const thrown = (err) => {
  try {
    if (err !== null && typeof err === "object") return String(err.stack ?? err.message ?? err);
    return String(err);
  } catch {
    return "<unformattable thrown value>"; // a fixed string: nothing here touches the value again, so this cannot throw
  }
};
// Secondary steps of a failure (a log line, the stderr read, the trace print) must never replace the draws of the sequence that failed:
// each is guarded the same way, and a step that throws gives its fixed fallback.
const guarded = (fn, fallback) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};
const STDERR_FAIL = "server wrote to stderr:";
const SERVER_EXIT = "server exited";
// failures of the server process, not of one sequence: what they depend on is every sequence it served, so they carry them all
const serverLevel = (fails) => fails.some((f) => f.startsWith(STDERR_FAIL) || f.includes(SERVER_EXIT));
async function runSequence(B, seed, replay = null, opts = {}) {
  const r = rng(seed, replay);
  guarded(() => B.takeStderr(), ""); // anything older belongs to an earlier sequence, which has already taken it
  let res;
  try {
    res = await runSequenceWith(r, B, seed, opts);
  } catch (err) {
    res = { fails: [`driver error: ${thrown(err)}`], stats: { calls: 0, refused: 0, steps: 0, ops: 0, followed: 0, kinds: {}, cover: {}, trans: {} }, tape: r.tape(), log: [], spans: [] };
  }
  // a server that wrote to stderr during this sequence has failed it, whatever else happened
  const text = guarded(() => B.takeStderr(), "");
  if (text) res.fails.push(`${STDERR_FAIL}\n${text.slice(0, 600)}`);
  return res;
}

async function runSequenceWith(r, B, seed, { quiet = false } = {}) {
  const fails = [];
  const log = [];
  const stats = { calls: 0, refused: 0, steps: 0, followed: 0, ops: 0, outcome: null, kinds: {}, cover: {}, trans: {} };
  let probing = false; // inside probe(): calls are tried and taken back, and do not count
  const hit = (k, n = 1) => !probing && n && (stats.cover[k] = (stats.cover[k] ?? 0) + (n === true ? 1 : n));
  // what the sequence exercised, read off the results and refusals (the summary adds these up; the test file
  // requires each kind to have occurred)
  const coverage = (tool, args, out, refused, was, openBefore = false) => {
    if (refused) {
      // close_impl_run names only its first blocker ("complete refused: <first reason>"), so a refused complete is
      // classed by what was open when it was asked, not by wording: a task open at the time counts as "while a task is
      // open" next to the reason it was refused for
      if (tool === "close_impl_run" && args.outcome === "complete" && openBefore) hit("refused: complete while a task is open");
      hit(
        /waiting on itself/.test(refused) ? "refused: a cycle through other tasks"
        : /this would be a cycle/.test(refused) ? "refused: by_task is closed and its work is with the task itself"
        : /is closed itself/.test(refused) ? "refused: by_task is closed"
        : /its own repair/.test(refused) ? "refused: the original cannot stand for its repair"
        : /cannot be waited on/.test(refused) ? "refused: a proposal depends on a closed task"
        : /covered by two proposals|already covers|open task T-\d+ covers/.test(refused) ? "refused: covers_findings would split or double an owner"
        : /has not been verified/.test(refused) ? "refused: complete while a change is newer than the latest merge"
        : /complete refused/.test(refused) ? "refused: complete (merge, gate or wave not ready)"
        : /landed_by needs a done task/.test(refused) ? "refused: landed_by an unfinished task"
        : /nothing to do|no done branch is waiting/.test(refused) ? "refused: an empty wave with nothing to do"
        : `refused: other ${tool}`,
      );
      return;
    }
    if (tool === "resolve_task") {
      const h = out.handed;
      hit(`resolve_task ${args.resolution}`);
      hit("hand-over: checks moved", h.checks.length > 0);
      hit("hand-over: findings moved", h.findings.length > 0);
      hit("hand-over: dependents re-pointed or released", h.dependents.length > 0);
      hit("hand-over: a dependency of by_task on the closed task dropped", Boolean(h.dropped_dependencies));
      hit("hand-over: the original closed with its repair", Boolean(h.closed_with_it));
      hit("hand-over: a chain (the closed task held what another had handed it)", was && ((was.local_checks ?? []).some((c) => c.from) || Boolean(was.inherited_findings) || Boolean(was.delivers_acs)));
      hit("resolve_task of a task whose lane was interrupted", Boolean(out.retired_lane));
    } else if (tool === "route_wave") {
      hit(out.merge_only ? (out.verify ? "wave: verification (no lanes)" : "wave: merge-only retry") : out.routed ? "wave: routed" : "route_wave: nothing ready, no wave");
      hit("proposal accepted", args.candidates.some((c) => c.new));
      hit("proposal with covers_findings accepted", args.candidates.some((c) => c.new?.covers_findings));
      hit("proposal with depends_on accepted", args.candidates.some((c) => c.new?.depends_on));
    } else if (tool === "record_lane_iteration") {
      hit("lane: empty diff", Boolean(out.empty_diff));
      hit("lane: failing check", out.failing.length > 0);
      hit("lane: returned to routing", out.lane_status === "returned");
    } else if (tool === "record_lane_attest") hit(`attest: ${out.stance}`);
    else if (tool === "reset_lane") hit(`reset_lane -> ${out.status}`);
    else if (tool === "record_wave_merge") {
      hit("merge: conflict", out.conflicts.length > 0);
      hit("merge: branch error", out.errors.length > 0);
      hit("merge: failing check", out.failing.length > 0);
      hit("merge: deferred AC check", out.deferred_merge_checks.length > 0);
      hit("merge: clean", !out.conflicts.length && !out.errors.length && out.all_checks_passed);
    } else if (tool === "record_wave_gate") {
      hit(`gate: ${out.gate}${out.no_review ? " (no review)" : ""}`);
      hit("gate: new finding task", out.new_tasks.length > 0);
      hit("gate: bundle task", Boolean(args.bundles) && out.new_tasks.length > 0);
      hit("gate: done owner reopened", out.reopened.length > 0);
      hit("gate: finding task closed by the gate", out.auto_closed.length > 0);
      hit("gate: unowned finding (on_base / waived) gets work again", Boolean(out.replaced_skipped));
      hit("gate: finding followed to the task that took it over", Boolean(out.followed_by_task));
    } else if (tool === "close_impl_run") hit(`closed ${args.outcome}`);
    else if (tool === "pause_impl_run") hit(out.already ? "pause: already paused" : "pause: paused");
    else if (tool === "unpause_impl_run") hit(out.already ? "unpause: not paused" : "unpause: unpaused");
    else if (tool === "set_unattended") hit(`set_unattended ${args.unattended}`);
    else if (tool === "retry_wave_verification") hit("retry_wave_verification accepted");
  };
  const fail = (m) => fails.push(m);
  const dir = path.join(WORK, `${MODE}-${seed}`);
  fs.rmSync(dir, { recursive: true, force: true });
  // some sequences get a small wave cap so wave_cap is reached; the rest have room to complete
  const caps = { wave_cap: r.chance(0.12) ? 2 + r.int(3) : 40, lane_iter_cap: 2 + r.int(3), max_lanes: 1 + r.int(3) };
  const rid = await B.newRun(dir, makePlan(r), caps);
  const ledger = new Map();
  // probe() takes its calls back, and the ledger with them
  const copyLedger = (l) => ({ entries: [...l], lanes: new Map([...(l.lanes ?? [])].map(([k, v]) => [k, { ...v, attempts: new Set(v.attempts) }])) });
  const restoreLedger = (l, c) => { l.clear(); for (const [k, v] of c.entries) l.set(k, v); l.lanes = c.lanes; };
  let headN = 0;
  let status = null; // the latest impl_status

  // every call goes through here: invariants after it, refused calls must change nothing
  const call = async (tool, args, { mayRefuse = false } = {}) => {
    const before = B.raw();
    const was = args.task_id ? JSON.parse(before).tasks.find((t) => t.id === args.task_id) : null;
    const openBefore = tool === "close_impl_run" && args.outcome === "complete" && JSON.parse(before).tasks.some((t) => ["pending", "returned", "active"].includes(t.status));
    let out = null;
    let refused = null;
    if (!probing) {
      stats.calls += 1;
      stats.kinds[tool] = (stats.kinds[tool] ?? 0) + 1;
    }
    try {
      out = await B.call(tool, { run_id: rid, ...args });
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      refused = err.message;
      if (!probing) stats.refused += 1;
    }
    log.push(`${probing ? "(probe) " : ""}${tool} ${guarded(() => JSON.stringify(args).slice(0, 160), "<unprintable args>")}${refused ? ` -> REFUSED: ${refused.slice(0, 200)}` : ""}`);
    if (process.env.SEQ_TRACE) console.log(`  [${seed}] ${log.at(-1)}`);
    coverage(tool, args, out, refused, was, openBefore);
    if (!probing && tool !== "impl_status") {
      const key = `${phaseOf(JSON.parse(before))} | ${tool} ${refused ? "refused" : "accepted"} | ${phaseOf(B.state())}`;
      stats.trans[key] = (stats.trans[key] ?? 0) + 1;
    }
    if (!probing && !refused && pausedFrom && !["impl_status", "unpause_impl_run", "pause_impl_run"].includes(tool)) pausedQuiet = false;
    if (refused && !mayRefuse) fail(`${tool} was refused: ${refused.slice(0, 300)}`);
    if (refused && B.raw() !== before) fail(`refused ${tool} changed the state`);
    const s = B.state();
    record(ledger, s, { checksOnly: true });
    status = s.status === "open" ? await B.call("impl_status", { run_id: rid }) : null;
    const offered = Boolean(status?.next.some((h) => h.startsWith("close_impl_run outcome=complete")));
    for (const v of checkInvariants(s, ledger, { completeOffered: offered || (tool === "close_impl_run" && args.outcome === "complete" && !refused) })) fail(`after ${tool}: ${v}`);
    record(ledger, s);
    if (tool === "assign_wave_merge" && out) for (const v of checkManifest(s, JSON.parse(fs.readFileSync(out.manifest_file, "utf8")))) fail(`after ${tool}: ${v}`);
    if (status) {
      if (!status.next.length) fail(`after ${tool}: impl_status.next is empty on an open run`);
      else if (!KNOWN.some((re) => re.test(status.next[0]))) fail(`after ${tool}: next[0] names no call this driver can issue: ${status.next[0].slice(0, 200)}`);
    }
    return { out, refused, s };
  };
  const st = () => B.state();
  const open = (s) => s.tasks.filter((t) => ["pending", "returned", "active"].includes(t.status));
  const between = (s) => {
    const w = s.waves.at(-1);
    return !w || (w.merge && w.gate);
  };
  // how often things go wrong: often early on, rarely once the sequence only follows next[0]
  let trouble = 0.3;
  // the state just before an accepted pause, and whether anything was accepted since (for the pause invariant)
  let pausedFrom = null;
  let pausedQuiet = false;

  // ---- the work around a call: what a lane, a merge, an attester and the gate lanes leave behind ----
  const laneResult = (s, laneId) => {
    const lane = s.lanes.find((l) => l.id === laneId);
    const task = s.tasks.find((t) => t.id === lane.task_id);
    const file = path.join(lane.out_dir, "result.json");
    if (r.chance(trouble * 0.15)) {
      hit("lane: the runner failed");
      return fs.writeFileSync(file, JSON.stringify({ iter: lane.current_iter, error: "executor could not start", checks: [] }));
    }
    const emptyDiff = !lane.conflict_branch && r.chance(trouble * 0.2);
    const failCheck = task.local_checks.length > 0 && r.chance(trouble * 0.5);
    const checks = task.local_checks.map((c, i) => ({ ac: c.ac ?? null, cmd: c.cmd, exit: failCheck && i === 0 ? 1 : 0, timed_out: false, log: "/dev/null" }));
    fs.writeFileSync(
      file,
      JSON.stringify({
        iter: lane.current_iter,
        executor_exit: 0,
        committed: !emptyDiff,
        base_sha: "b",
        head_sha: `${lane.id}-i${lane.current_iter}`,
        setup: [],
        checks,
        all_passed: checks.every((c) => c.exit === 0),
        changed_files: emptyDiff ? [] : ["src/x.py"],
        check_inputs_modified: [],
        test_files_changed: { modified: [], deleted: [], added: [] },
      }),
    );
  };
  const attestOutput = (s, laneId) => {
    const lane = s.lanes.find((l) => l.id === laneId);
    if (!lane.attest?.output_file) return;
    const stance = r.chance(trouble * 0.5) ? r.pick(["PARTIAL", "NOT-FIXED"]) : "FIXED";
    fs.writeFileSync(lane.attest.output_file, `ATTEST ${lane.task_id}: ${stance} — read the diff and ran the checks\n`);
  };
  const mergeResult = (s) => {
    const w = s.waves.at(-1);
    const man = JSON.parse(fs.readFileSync(w.merge_assigned.manifest_file, "utf8"));
    const file = w.merge_assigned.result_path;
    if (r.chance(trouble * 0.1)) {
      fs.writeFileSync(file, JSON.stringify({ wave: w.n, error: "merge worktree is locked" }));
      hit("merge: the runner failed");
      return false;
    }
    const merged = [];
    const conflicts = [];
    const errors = [];
    for (const l of man.lanes) {
      const x = r();
      if (x < trouble * 0.3) conflicts.push({ lane: l.id, branch: l.branch, files: ["src/x.py"] });
      else if (x < trouble * 0.5) errors.push({ lane: l.id, branch: l.branch, error: "branch does not exist" });
      else merged.push({ lane: l.id, branch: l.branch, sha: `m${w.n}-${l.id}` });
    }
    const out = new Set([...conflicts, ...errors].map((x) => s.lanes.find((l) => l.branch === x.branch)?.task_id));
    const head = merged.length ? `h${++headN}` : w.base_sha;
    const diff = merged.length ? (r.chance(0.2) ? "400\t20\tsrc/big.py" : "12\t3\tsrc/x.py") : null;
    if (diff) B.setDiff(head, diff);
    // a check of a task whose branch stayed out fails (its code is not there); otherwise a check fails now and then
    const row = (c) => ({ ...c, exit: out.has(c.held_by ?? c.task_id) || r.chance(trouble * 0.08) ? 1 : 0, log: "/dev/null" });
    const verification = man.checks.verification.map((c) => ({ cmd: c.cmd, exit: 0, log: "/dev/null" }));
    const merge_checks = man.checks.merge.map((c) => ({ ac: c.ac, cmd: c.cmd, exit: r.chance(trouble * 0.08) ? 1 : 0, log: "/dev/null" }));
    const local_checks = man.checks.local.map(row);
    fs.writeFileSync(
      file,
      JSON.stringify({
        wave: w.n,
        base_sha: w.base_sha,
        head_sha: head,
        merged,
        changed_paths: diff ? [diff.split("\t")[2]] : [],
        already: [],
        conflicts,
        errors,
        ...(man.baseline ? { baseline: man.checks.verification.map((c) => ({ cmd: c.cmd, exit: 0, sigs: [] })) } : {}),
        verification,
        merge_checks,
        local_checks,
        all_checks_passed: [...verification, ...merge_checks, ...local_checks].every((c) => c.exit === 0),
      }),
    );
    return true;
  };
  // the gate lanes' work for the wave's cycle, then the arguments for record_wave_gate
  const gateWork = async (s, { settle = false } = {}) => {
    const gs = B.gate();
    const args = {};
    if (!gs) return args;
    const carried = (await B.call("open_wave_gate", { run_id: rid })).carried_findings ?? [];
    for (const c of carried) {
      await B.landed(c.finding_id, `landed by ${c.task_id}`);
      await B.attest(c.finding_id, settle || !r.chance(trouble * 0.6) ? "FIXED" : r.pick(["NOT-FIXED", "PARTIAL"]));
    }
    // a finding whose task has not run yet may have landed inside other work: attested FIXED, the gate closes the task
    for (const t of s.tasks.filter((x) => x.source === "gate-finding" && (x.status === "pending" || x.status === "returned")))
      if (!settle && r.chance(0.15))
        for (const id of t.finding_ids ?? []) {
          await B.landed(id, "landed with a neighbouring change");
          await B.attest(id, "FIXED");
        }
    if (settle) {
      // everything still unresolved whose owner is done or that the run claims: attest it fixed
      const g2 = B.gate();
      for (const f of g2.findings.filter((x) => x.disposition === "ADOPTED")) {
        const owner = s.tasks.find((t) => t.status !== "skipped" && (t.finding_ids ?? []).includes(f.id));
        if (owner && owner.status !== "done") continue;
        await B.landed(f.id, "settled");
        await B.attest(f.id, "FIXED");
      }
    } else if (r.chance(trouble * 0.9)) {
      const made = [];
      for (let i = 0, n = 1 + r.int(3); i < n; i++) made.push(await B.addFinding(`generated finding ${seed}-${stats.calls}-${i}`));
      if (made.length > 1 && r.chance(0.5)) args.bundles = [{ title: "generated bundle", finding_ids: made.slice(0, 2) }];
      if (r.chance(0.5)) args.finding_checks = { [made[0]]: `/bin/test -f fix-${made[0]}.txt` };
    }
    await B.review();
    return args;
  };

  // ---- issue next[0] ----
  const follow = async (hint = status.next[0]) => {
    const s = st();
    if (!probing) stats.followed += 1;
    let m;
    if (hint.startsWith("route_wave {")) {
      // the JSON runs to its matching brace
      let depth = 0;
      let end = -1;
      for (let i = hint.indexOf("{"); i < hint.length; i++) {
        if (hint[i] === "{") depth += 1;
        else if (hint[i] === "}" && --depth === 0) {
          end = i;
          break;
        }
      }
      const args = JSON.parse(hint.slice(hint.indexOf("{"), end + 1));
      const { out } = await call("route_wave", { candidates: args.candidates });
      if (out && out.routed !== true) fail(`next[0] named a route_wave call that opened no wave: ${hint.slice(0, 160)}`);
    } else if ((m = hint.match(/^assign_lane_iteration (T-\d+)$/))) await call("assign_lane_iteration", { task_id: m[1] });
    else if ((m = hint.match(/^wait for (L-\d+)/))) {
      // the lane's runner finishes; now and then the operator interrupts it instead
      if (r.chance(trouble * 0.15)) await call("reset_lane", { lane_id: m[1] });
      else {
        laneResult(s, m[1]);
        await call("impl_status", {});
      }
    } else if ((m = hint.match(/^record_lane_iteration (L-\d+)$/))) await call("record_lane_iteration", { lane_id: m[1] });
    else if ((m = hint.match(/^assign_lane_attest (L-\d+)/))) {
      await call("assign_lane_attest", { lane_id: m[1] });
      attestOutput(st(), m[1]);
    } else if ((m = hint.match(/^record_lane_attest (L-\d+)/))) {
      const lane = s.lanes.find((l) => l.id === m[1]);
      if (!fs.existsSync(lane.attest.output_file)) attestOutput(s, m[1]);
      await call("record_lane_attest", { lane_id: m[1] });
    } else if ((m = hint.match(/^reset_lane (L-\d+) then assign_lane_iteration (T-\d+)/))) {
      await call("reset_lane", { lane_id: m[1] });
      if (st().pause) {
        // The contract: a call impl_status.next[] advertises is accepted as written, so a refused advertised call is a failure.
        // The one exception is known issue KI-6 (.claude/specs/s01-property-reliability.known-issues.md; server/ is unchanged):
        // on a paused run nextWithPause filters hints by their first word, so it still offers this compound hint, and its
        // assign_lane_iteration half is refused until unpause_impl_run. The exception credits only that exact case: the run is
        // paused, the hint is the compound `reset_lane L-n then assign_lane_iteration T-n`, the refused call is that hint's own
        // assign_lane_iteration for that T-n, and the refusal is the documented pause refusal for this run
        // (`run <run_id> is paused[ (<reason>)] since <since>: call unpause_impl_run first`). Anything else fails, same text or not.
        const pause = st().pause;
        const compound = /^reset_lane L-\d+ then assign_lane_iteration T-\d+(?: \(the iteration failed in the runner: .*\))?$/.test(hint);
        const pauseRefusal = `run ${rid} is paused${pause.reason ? ` (${pause.reason})` : ""} since ${pause.since}: call unpause_impl_run first`;
        const tried = await call("assign_lane_iteration", { task_id: m[2] }, { mayRefuse: true });
        if (!tried.refused) fail("a paused run accepted assign_lane_iteration");
        else if (!compound || tried.refused !== pauseRefusal) fail(`an advertised call was refused: reset_lane then assign_lane_iteration (assign half) on a paused run, other than the KI-6 pause refusal: ${tried.refused.slice(0, 160)}`);
        else if (!probing) {
          hit("known issue KI-6: a paused run's reset_lane then assign_lane_iteration hint is refused (see .claude/specs/s01-property-reliability.known-issues.md)");
          stats.ki6 = true;
        }
        if (!status.next[0].startsWith("unpause_impl_run ")) fail(`a paused run's next[0] after reset_lane is not the unpause call: ${status.next[0].slice(0, 160)}`);
        await call("unpause_impl_run", {});
        pausedFrom = null;
      }
      await call("assign_lane_iteration", { task_id: m[2] });
    } else if (hint.startsWith("assign_wave_merge")) await call("assign_wave_merge", {});
    else if (hint.startsWith("run the wave-merge command")) {
      // a runner that failed as a whole leaves a result record_wave_merge refuses: the hint must then change
      if (mergeResult(s)) await call("record_wave_merge", {});
      else {
        await call("impl_status", {});
        if (st().pause) {
          // README: while paused next[] leads with the unpause call and leaves the assign_* calls out until then
          if (!status.next[0].startsWith("unpause_impl_run ")) fail(`a paused run's next[0] after a failed wave-merge run is not the unpause call: ${status.next[0].slice(0, 160)}`);
          if (status.next.some((h) => /^assign_wave_merge/.test(h))) fail("a paused run names assign_wave_merge, which it refuses");
          await call("unpause_impl_run", {});
          pausedFrom = null;
        }
        if (!status.next[0].startsWith("assign_wave_merge again")) fail(`after a failed wave-merge run next[0] is not the re-assignment: ${status.next[0].slice(0, 160)}`);
      }
    } else if (hint === "open_wave_gate") await call("open_wave_gate", {});
    else if (hint.startsWith("land carried_findings")) await call("record_wave_gate", await gateWork(s));
    else if (hint.startsWith("record_wave_gate (")) await call("record_wave_gate", {});
    else if (hint.startsWith("record_wave_gate {")) await call("record_wave_gate", await gateWork(s, { settle: true }));
    else if ((m = hint.match(/^close_impl_run outcome=(complete|wave_cap|aborted)/))) {
      await call("close_impl_run", { outcome: m[1] });
      if (!probing) stats.outcome = m[1];
    } else if (hint.startsWith("route_wave with a {new:")) await call("route_wave", { candidates: [{ new: { title: "generated fix", ac_refs: [], rationale: "fix what the last merge left: `src/fix.py`" } }] });
    else if (hint.startsWith("unpause_impl_run ")) {
      // a paused run still takes what next[1..] names (a record, a wait, the close): now and then do that first
      // (not the gate work: gateWork reads the carried findings by calling open_wave_gate again, which a paused run refuses;
      // an orchestrator holds them from its first open_wave_gate call)
      const rest = status.next.slice(1).filter((h) => KNOWN.some((re) => re.test(h)) && !/^(?:unpause_impl_run |land carried_findings|record_wave_gate \{)/.test(h));
      if (rest.length && r.chance(0.5)) {
        hit("paused: followed a later hint first");
        await follow(rest[0]);
      } else {
        const before = pausedFrom;
        await call("unpause_impl_run", {});
        // pausing and unpausing with nothing between changes nothing but the pause record (and the events)
        if (before && pausedQuiet) {
          hit("pause then unpause with nothing between");
          const strip = (x) => { const o = JSON.parse(x); delete o.pause; delete o.pauses; delete o.pauses_dropped; return JSON.stringify(o); };
          if (strip(B.raw()) !== strip(before)) fail("pause then unpause changed the state beyond the pause record");
        }
        pausedFrom = null;
      }
    }
    else fail(`next[0] names no call this driver can issue: ${hint.slice(0, 200)}`);
  };

  // Before an operator call is injected, the state it would replace still has to show that its next[0] is
  // accepted: issue it on a copy of everything (run state, files, the random stream) and take it back. Only the
  // in-process backend can do that; through a real server such a state has its next[0] parsed, not issued.
  // A probe that fails or throws keeps the random draws that decided it: the saved tape must hold them for the failure to
  // reproduce from it (the sequence ends there, so nothing later needs the stream taken back).
  const probe = async () => {
    if (!B.snapshot) return;
    const keep = { b: B.snapshot(), rng: r.state(), headN, status, logLen: log.length, pausedFrom, pausedQuiet, ledger: copyLedger(ledger) };
    probing = true;
    let clean = false;
    try {
      await follow();
      stats.probed = (stats.probed ?? 0) + 1;
      clean = !fails.length;
    } finally {
      probing = false;
      B.restore(keep.b);
      if (clean) r.set(keep.rng);
      else stats.probeFailed = r.pos() - keep.rng.i; // the draws the failed probe made, which the tape keeps
      headN = keep.headN;
      status = keep.status;
      restoreLedger(ledger, keep.ledger);
      pausedFrom = keep.pausedFrom;
      pausedQuiet = keep.pausedQuiet;
      if (clean) log.length = keep.logLen;
    }
  };

  // ---- what an operator may throw in ----
  const operator = async () => {
    const s = st();
    stats.ops += 1;
    const tasks = s.tasks;
    // generator 2: pause, unpause, set_unattended and retry_wave_verification, chosen by a draw generator 1 does not make
    if (GEN >= 2 && r.chance(0.2)) {
      const y = r();
      if (y < 0.45) {
        const was = B.raw();
        const held = status?.next[0] ?? "";
        const { out, refused } = await call("pause_impl_run", { reason: "generated pause" }, { mayRefuse: true });
        if (!refused && !out.already) {
          // the call next[0] named before the pause, when it is one a paused run must refuse, is refused now
          let m;
          const blocked = (m = held.match(/^assign_lane_iteration (T-\d+)$/)) ? ["assign_lane_iteration", { task_id: m[1] }]
            : (m = held.match(/^assign_lane_attest (L-\d+)/)) ? ["assign_lane_attest", { lane_id: m[1] }]
            : held.startsWith("assign_wave_merge") ? ["assign_wave_merge", {}]
            : held === "open_wave_gate" ? ["open_wave_gate", {}] : null;
          if (blocked) {
            const tried = await call(blocked[0], blocked[1], { mayRefuse: true });
            if (!tried.refused) fail(`a paused run accepted ${blocked[0]}`);
            else if (/is paused/.test(tried.refused)) hit("pause: refused the call next[0] named");
          }
          pausedFrom = was;
          pausedQuiet = true;
        }
      } else if (y < 0.6) {
        await call("unpause_impl_run", {}, { mayRefuse: true });
        pausedFrom = null;
      } else if (y < 0.75) await call("set_unattended", { unattended: r.chance(0.5), reason: "generated" }, { mayRefuse: true });
      else if (y < 0.87) await call("retry_wave_verification", {}, { mayRefuse: true });
      else {
        // a late record for a lane already retired (returned to routing, or superseded): the server must refuse it
        const retired = s.lanes.filter((l) => ["returned", "superseded"].includes(l.status));
        if (!retired.length) return;
        const { refused } = await call("record_lane_iteration", { lane_id: r.pick(retired).id }, { mayRefuse: true });
        if (refused) hit("refused: a record for a retired lane");
      }
      return;
    }
    const x = r();
    const resolvable = tasks.filter((t) => t.status === "pending" || t.status === "returned");
    if (x < 0.45 && resolvable.length) {
      // a repair task is resolved more often than its share: closing it retires a branch and closes its original
      const repairs = resolvable.filter((t) => t.conflict_branch);
      const t = repairs.length && r.chance(0.5) ? r.pick(repairs) : r.pick(resolvable);
      const kind = r.pick(["on_base", "waived", "superseded_by", "superseded_by", "landed_by"]);
      const args = { task_id: t.id, resolution: kind, reason: "generated" };
      if (kind === "superseded_by" || kind === "landed_by") {
        // any task at all: open, done, closed, itself; one that depends on it, directly or through others (a cycle
        // attempt); for a repair, the task whose branch it repairs
        const dependsOn = (d, seen = new Set()) => (d.depends_on ?? []).some((id) => id === t.id || (!seen.has(id) && seen.add(id) && dependsOn(tasks.find((y) => y.id === id) ?? {}, seen)));
        const dependents = tasks.filter((d) => d.id !== t.id && dependsOn(d));
        const original = t.conflict_branch ? tasks.filter((d) => s.lanes.some((l) => l.branch === t.conflict_branch && l.task_id === d.id)) : [];
        const pool = original.length && r.chance(0.3) ? original : kind === "landed_by" && r.chance(0.7) ? tasks.filter((d) => d.status === "done") : r.chance(0.4) && dependents.length ? dependents : tasks;
        if (!pool.length) return;
        args.by_task = r.pick(pool).id;
      }
      await call("resolve_task", args, { mayRefuse: true });
    } else if (x < 0.55) {
      const lanes = s.lanes.filter((l) => ["running", "checking", "attesting", "interrupted"].includes(l.status));
      if (!lanes.length) return;
      const l = r.pick(lanes);
      await call("reset_lane", { lane_id: l.id }, { mayRefuse: true });
      // then, sometimes, resolve the task whose lane was just stepped out of
      if (r.chance(0.5)) await call("resolve_task", { task_id: l.task_id, resolution: r.pick(["on_base", "waived"]), reason: "generated" }, { mayRefuse: true });
    } else if (x < 0.8) {
      // a proposal, between waves or not (the server refuses it while a wave is open)
      const gs = B.gate();
      const ids = (gs?.findings ?? []).map((f) => f.id);
      const cover = ids.length && r.chance(0.7) ? [...new Set([r.pick(ids), r.pick(ids)])] : null;
      const dep = tasks.length && r.chance(0.5) ? [r.pick(tasks).id] : null;
      const acs = s.acs.length && r.chance(0.3) ? [r.pick(s.acs).ac] : [];
      const cands = [{ new: { title: `generated proposal ${stats.calls}`, ac_refs: acs, rationale: `work on \`src/p${stats.calls}.py\``, ...(cover ? { covers_findings: cover } : {}), ...(dep ? { depends_on: dep } : {}) } }];
      if (r.chance(0.3) && resolvable.length) cands.push({ task_id: r.pick(resolvable).id });
      await call("route_wave", { candidates: cands }, { mayRefuse: true });
    } else if (x < 0.86) await call("route_wave", { candidates: [] }, { mayRefuse: true });
    else {
      // an early close; between waves it often comes right after a resolution no merge has run with
      if (between(s) && resolvable.length && r.chance(0.6)) await call("resolve_task", { task_id: r.pick(resolvable).id, resolution: r.pick(["on_base", "waived"]), reason: "generated" }, { mayRefuse: true });
      const { refused } = await call("close_impl_run", { outcome: "complete" }, { mayRefuse: true });
      if (!refused) stats.outcome = "complete";
    }
  };

  // An exception anywhere in the sequence is a failure of it, reported with the draws made up to the throw: the tape saved for it
  // then replays the same exception, and is never an empty one the driver would refuse.
  const spans = [];
  try {
    await call("impl_status", {});
    const chaos = r.chance(0.15) ? 0 : 5 + r.int(60); // steps during which the operator interferes
    // where each operator call sits on the tape, from the draw that chose to make it to its last draw: the shrinker replaces
    // a span with one calm draw, which drops the call and keeps every later draw on the decision it was made for
    for (let step = 0; step < 900 && st().status === "open"; step++) {
      stats.steps += 1;
      if (step >= chaos) trouble = Math.max(0.02, trouble * 0.85);
      else if (r.chance(0.3)) {
        const at = r.pos() - 1;
        await probe();
        if (fails.length) break;
        await operator();
        spans.push([at, r.pos()]);
      }
      if (st().status !== "open") break;
      await follow();
      if (fails.length) break;
    }
  } catch (err) {
    fails.push(`driver error: ${thrown(err)}`);
  }
  // reading the final state is secondary once the sequence has already failed: the failure and its draws stay as recorded
  const end = fails.length ? guarded(() => st(), null) : st();
  if (!end) return { fails, stats, tape: r.tape(), log, spans };
  if (!fails.length && end.status === "open") fail(`the run is still open after ${stats.steps} steps (wave ${end.wave} of cap ${end.wave_cap}; next[0]: ${status?.next[0]?.slice(0, 160)})`);
  if (!fails.length && !["complete", "wave_cap"].includes(end.outcome)) fail(`the run closed ${end.outcome}`);
  stats.outcome = end.outcome ?? stats.outcome;
  stats.waves = end.wave;
  stats.resolved = end.tasks.filter((t) => t.status === "skipped").length;
  stats.tasks = end.tasks.length;
  if (!quiet && (fails.length || VERBOSE)) guarded(() => { for (const l of log.slice(fails.length ? -25 : 0)) console.log(`    ${l}`); }, null);
  if (!fails.length) fs.rmSync(dir, { recursive: true, force: true });
  return { fails, stats, tape: r.tape(), log, spans };
}

// ---------- shrinking ----------

// The check or invariant a failure names: what comes before its first colon on the first line (`after assign_wave_merge`,
// `driver error`, ...), and `(unnamed)` for a failure that names none.
const failCheck = (m) => String(m).match(/^([^:\n]{1,60}):/)?.[1].trim() || "(unnamed)";
// a failure's class: the check or invariant it names plus its message with the numbers and ids taken out, so a shrunk tape must
// fail the same way, not just fail
const failClass = (m) => `${failCheck(m)} | ${String(m).replace(/^[^:\n]{1,60}:/, "").replace(/[0-9a-f]{8,}/g, "X").replace(/\b(?:[TLFW]-)?\d+\b/g, "N").replace(/\s+/g, " ").trim()}`;
// The shrinker's predicate: a candidate run `res` ({fails, tape, log}) is accepted only when it fails with the class `cls` of the original
// failure, has a tape the driver can replay (never empty) and makes no more calls than the best so far (`calls`).
const shrinkAccepts = (cls, res, calls) => res.fails.length > 0 && failClass(res.fails[0]) === cls && Array.isArray(res.tape) && res.tape.length > 0 && res.log.length <= calls;
// Shrinking works on the tape, under a budget of candidates and seconds; every candidate is one in-process sequence and
// counts only if it fails the same way with no more calls than the best so far. Draws are set to 0 (the calm value) rather
// than removed: removing one shifts every later draw onto another decision, so almost no candidate would fail the same way.
//   1. drop operator calls: each span (see runSequence) becomes one calm draw, the latest first
//   2. calm chunks of the tape: halves, then quarters, ... down to single draws (delta debugging)
//   3. cut the tape short: the shortest prefix that still fails (the rest runs calm)
// `run(candidate tape)` evaluates one candidate (default: one in-process sequence on B); `offers` are candidate tapes evaluated first, in
// order (the self-test's way to put a chosen candidate in front of the shrinker; a real run has none). `evaluated` lists every
// candidate with its class (null when it passed) and whether it was accepted.
async function shrinkFailure(B, seed, tape, log, spans, cls, { run = (cand) => runSequence(B, seed, cand, { quiet: true }), offers = [] } = {}) {
  const t0 = Date.now();
  let tried = 0;
  let best = null;
  let cur = { tape, log, spans };
  const evaluated = [];
  const over = () => tried >= SHRINK_CANDIDATES || Date.now() - t0 > SHRINK_SECONDS * 1000;
  const attempt = async (cand) => {
    tried += 1;
    let res;
    try {
      res = await run(cand);
    } catch (err) {
      return false;
    }
    if (process.env.SEQ_SHRINK_DEBUG) console.log(`  [shrink] ${cand.length} draws: ${res.fails.length ? failClass(res.fails[0]) : "passes"} (${res.log.length} calls)`);
    const accepted = shrinkAccepts(cls, res, cur.log.length);
    evaluated.push({ tape: cand, class: res.fails.length ? failClass(res.fails[0]) : null, calls: res.log.length, accepted });
    if (!accepted) return false;
    best = cur = { tape: res.tape, log: res.log, fails: res.fails, spans: res.spans };
    return true;
  };
  for (const cand of offers) await attempt(cand);
  for (let k = cur.spans.length - 1; k >= 0 && !over(); k--) {
    const [at, end] = cur.spans[k];
    await attempt([...cur.tape.slice(0, at), 0, ...cur.tape.slice(end)]);
    k = Math.min(k, cur.spans.length);
  }
  for (let size = Math.max(1, Math.ceil(cur.tape.length / 2)); !over(); size = Math.floor(size / 2)) {
    for (let at = 0; at < cur.tape.length && !over(); at += size) {
      if (cur.tape.slice(at, at + size).every((d) => d === 0)) continue;
      const cand = cur.tape.slice();
      cand.fill(0, at, at + size);
      await attempt(cand);
    }
    if (size === 1) break;
  }
  let lo = 0, hi = cur.tape.length;
  while (lo < hi && !over()) {
    const mid = Math.floor((lo + hi) / 2);
    if (await attempt(cur.tape.slice(0, mid))) hi = Math.min(mid, cur.tape.length);
    else lo = mid + 1;
  }
  return { best, tried, evaluated, seconds: Math.round((Date.now() - t0) / 100) / 10 };
}

// ---------- main ----------

const t0 = Date.now();
// --self-test: the shrinker against a stub (see the usage above); no server runs
if (process.argv.includes("--self-test")) {
  const spec = JSON.parse(fs.readFileSync(path.resolve(arg("self-test")), "utf8"));
  const offered = new Map(spec.offers.map((o) => [JSON.stringify(o.tape), o]));
  const stub = async (cand) => {
    const o = offered.get(JSON.stringify(cand));
    return { fails: o ? [o.message] : [], tape: cand, log: Array.from({ length: o ? o.calls : 0 }, () => "call"), spans: [] };
  };
  const cls = failClass(spec.message);
  const { best, evaluated } = await shrinkFailure(null, 0, spec.tape, Array.from({ length: spec.calls }, () => "call"), [], cls, { run: stub, offers: spec.offers.map((o) => o.tape) });
  // written to completion before exiting: the line is long, and a pipe would cut it short at process.exit
  await new Promise((done) => process.stdout.write(`SELFTEST ${JSON.stringify({ class: cls, evaluated, result: best ? { tape: best.tape, calls: best.log.length, class: failClass(best.fails[0]) } : null })}\n`, done));
  process.exit(0);
}
// read before the backend starts: the in-process backend keeps every file under WORK in memory from then on
// the entry id is the filename: set after the spread so a tape's own `file` field cannot rename it
// A saved counterexample is one {gen, seed, tape} (a failure of one sequence) or {sequences: [{gen, seed, tape}, ...]} (with the last sequence also at the top level; a failure of
// the server process, which depends on every sequence it served: replayed in order against one fresh server). readTape returns the
// sequences to run, each carrying the file it came from.
const readTape = (file) => {
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  if (saved.sequences === undefined) return [{ ...saved, file }];
  if (!Array.isArray(saved.sequences) || !saved.sequences.length) return [{ ...saved, file, tape: null }];
  return saved.sequences.map((q) => ({ ...q, file, multi: saved.sequences.length }));
};
const JOBS = arg("tape") ? readTape(path.resolve(arg("tape")))
  : arg("corpus") ? fs.readdirSync(path.resolve(arg("corpus"))).filter((f) => f.endsWith(".json")).sort().flatMap((f) => readTape(path.join(path.resolve(arg("corpus")), f)))
  : SEEDS.map((seed) => ({ seed, gen: GEN_ARG, tape: null }));
if (arg("corpus") && JOBS.some((j) => j.multi)) {
  console.log("FAIL: a corpus entry is one sequence; a multi-sequence counterexample is replayed with --tape");
  process.exit(2);
}
// a saved tape is a file of {gen, seed, tape} (or of such sequences): one without a tape would run as a fresh random sequence and pass for the wrong reason
const replayable = (j) => Array.isArray(j.tape) && j.tape.length > 0 && Number.isInteger(j.seed) && [1, 2].includes(j.gen);
for (const j of JOBS) if (j.file && !replayable(j)) {
  console.log(`FAIL: ${j.file} is not a saved counterexample: it needs a numeric seed, a generator version (1 or 2) and a non-empty tape (or a non-empty list of such sequences)`);
  process.exit(2);
}
if (!JOBS.length) {
  console.log(`FAIL: nothing to run: ${arg("corpus") ? `no .json entry in ${arg("corpus")}` : "no seed"}`);
  process.exit(2);
}
const entryId = (job) => path.basename(job.file, ".json");
// counterexamples go beside WORK, not under it, so they are real files
const CE_DIR = `${WORK}.counterexamples`;
const B = MODE === "real" ? new Real() : new InProc();
await B.init();
// What the server wrote while starting belongs to no sequence, and runSequence clears anything older than itself. It fails the run
// here, before any sequence: starting the server again reproduces it with no tape, so there is nothing to replay and none is offered.
const startupStderr = B.takeStderr();
if (startupStderr) {
  console.log(`FAIL: ${MODE} server wrote to stderr during startup, before any sequence:`);
  console.log(startupStderr.slice(0, 600));
  console.log(`  startup error: no sequence ran, so there is no counterexample to replay; it reproduces by starting the server (--server ${SERVER})`);
  await B.close();
  process.exit(1);
}
// --raw-probe: what raw() removes from a tracker, measured on this backend (no sequence runs). A run is created, its stored tracker is
// given every DIAGNOSTIC_FIELDS field a value (and one field that is not diagnostic, "zz_probe"), and raw() is read back against it.
// One line: RAW {mode, server_pid, removed: [fields the stored JSON has and raw() lacks], changed: [fields raw() holds with another
// value], added: [fields raw() holds that the stored JSON lacks], kept: [zz_probe held unchanged]}. server_pid is the pid of the
// server process (real mode) the stored tracker was written by and read through, null in-process.
if (process.argv.includes("--raw-probe")) {
  GEN = GEN_ARG;
  const rid = await B.newRun(path.join(WORK, `${MODE}-raw-probe`), makePlan(rng(1)), { wave_cap: 40, lane_iter_cap: 2, max_lanes: 1 });
  const planted = { ...B.stored(), events: [{ ts: "2026-01-01T00:00:00.000Z", cycle: 0, what: "probe" }], revision: 7, ready_log: [{ action: "probe" }], ready_ctx: { wave: null }, ready_log_dropped: 3, zz_probe: "kept" };
  B.plant(planted);
  const raw = JSON.parse(B.raw());
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const line = {
    mode: MODE,
    run_id: rid,
    server_pid: B.child?.pid ?? null,
    removed: Object.keys(planted).filter((k) => !has(raw, k)).sort(),
    changed: Object.keys(raw).filter((k) => has(planted, k) && JSON.stringify(raw[k]) !== JSON.stringify(planted[k])).sort(),
    added: Object.keys(raw).filter((k) => !has(planted, k)).sort(),
    kept: raw.zz_probe === "kept",
  };
  await B.close();
  console.log(`RAW ${JSON.stringify(line)}`);
  process.exit(0);
}
const total = { sequences: 0, failed: 0, steps: 0, calls: 0, refused: 0, complete: 0, wave_cap: 0, ops: 0, followed: 0, probed: 0, resolved: 0, kinds: {}, cover: {}, trans: {} };
const self = path.relative(process.cwd(), fileURLToPath(import.meta.url)) || fileURLToPath(import.meta.url);
let shrunk = false; // only the first failing sequence of a run is shrunk (a mutant can fail hundreds)
// The one place a failure is reported: it counts the failure, prints FAIL and saves (or names) a non-empty tape that readTape
// accepts. Every failure of a sequence, whatever its cause, comes through here.
// `history` is every sequence this server served, in run order, the failing one last when it failed during a sequence. A failure of
// the server process (serverLevel) after more than one sequence is saved as all of them; any other failure keeps the single format.
async function reportFailure(job, res, { corpus = false, history = [] } = {}) {
  const seed = job.seed;
  const whole = history.length > 1 && serverLevel(res.fails);
  total.failed += 1;
  console.log(`FAIL: ${MODE} sequence seed ${seed}${job.file ? ` (tape ${path.basename(job.file)})` : ""} (${res.stats.steps} steps, ${res.stats.calls} calls)`);
  for (const f of res.fails.slice(0, 6)) console.log(f.startsWith(STDERR_FAIL) ? `FAIL: ${MODE} ${f}` : `  ${f}`);
  let tape = res.tape, trace = res.log;
  const original = { tape: res.tape, class: failClass(res.fails[0]), calls: res.log.length, message: res.fails[0] };
  let shrunkTo = null;
  if (MODE === "inproc" && SHRINK && !shrunk && !job.file && !res.fails[0].startsWith("driver error")) {
    shrunk = true;
    const { best, tried, seconds } = await shrinkFailure(B, seed, res.tape, res.log, res.spans ?? [], failClass(res.fails[0]));
    if (best) {
      ({ tape, log: trace } = best);
      shrunkTo = { tape, class: failClass(best.fails[0]), calls: trace.length, message: best.fails[0] };
      console.log(`  shrunk: ${res.tape.length} draws -> ${tape.length}, ${res.log.length} calls -> ${trace.length} (${tried} candidates, ${seconds} s); first failure: ${best.fails[0].slice(0, 200)}`);
      for (const l of trace.slice(-40)) console.log(`    ${l}`);
    } else console.log(`  shrink: no smaller tape failed the same way (${tried} candidates, ${seconds} s)`);
  }
  // The counterexample is the file the job came from only when that file alone reproduces the failure: a --tape file always (it is the
  // whole input of its run); a corpus entry only for a failure of that one sequence. A server-level failure after several corpus
  // entries depends on all of them, so it gets its own multi-sequence file carrying the entries (with their corpus ids) in run order.
  const own = job.file && !(whole && arg("corpus"));
  const name = whole ? `${MODE}-multi-${history.length}seq-${createHash("sha1").update(JSON.stringify(history)).digest("hex").slice(0, 8)}` : `${MODE}-${seed}`;
  const ce = own ? job.file : path.join(CE_DIR, `${name}.json`); // a replayed tape is its own counterexample
  // a replay command is printed only for a tape the driver itself would accept back (readTape + the check above); every tape
  // the driver produces is non-empty (see rng.tape), so this holds for every failure, shrunk or not
  const traceText = trace.map((l) => l.replace(/\/[^\s"']*\//g, "…/"));
  const saved = whole
    ? { gen: GEN, seed, tape, sequences: history.map((q) => ({ gen: q.gen, seed: q.seed, tape: q.tape, ...(q.corpus ? { corpus: q.corpus } : {}) })), trace: traceText, note: res.fails[0], class: (shrunkTo ?? original).class, original, shrunk: shrunkTo }
    : { gen: GEN, seed, tape, trace: traceText, note: res.fails[0], class: (shrunkTo ?? original).class, original, shrunk: shrunkTo };
  if (whole) console.log(`  the failure belongs to the server process: the counterexample keeps all ${history.length} sequences in run order (${arg("corpus") ? `corpus entries ${history.map((q) => q.corpus).join(", ")}` : `seeds ${history.map((q) => q.seed).join(", ")}`})`);
  if (res.stats.probeFailed !== undefined) console.log(`  the failing call was made inside an operator-call probe: the tape keeps the draws it made (${res.stats.probeFailed})`);
  if (own) {
    console.log(`  counterexample: ${ce}`);
    console.log(`  replay: node ${self} --server ${SERVER} --work ${WORK} --mode ${MODE} --tape ${ce}`);
  } else if (whole ? saved.sequences.every(replayable) : replayable(saved)) {
    fs.mkdirSync(CE_DIR, { recursive: true });
    fs.writeFileSync(ce, JSON.stringify(saved, null, 1));
    console.log(`  counterexample: ${ce}`);
    console.log(`  replay: node ${self} --server ${SERVER} --work ${WORK} --mode ${MODE} --tape ${ce}`);
  } else console.log(`  no counterexample saved: the tape is not replayable (it needs a non-empty tape, a numeric seed and generator 1 or 2); this is a driver defect`);
  if (corpus && arg("corpus")) console.log(`CORPUS ${entryId(job)} fail`);
}

let lastRun = null;
const history = []; // every sequence run on this server, for a failure that depends on all of them
// the sequences this process completed (passed or failed), in run order: the COMPLETED line below is what a harness credits a run for
const completedSeeds = [];
const completedEntries = [];
for (const job of JOBS) {
  const seed = job.seed;
  GEN = job.gen ?? GEN_ARG;
  let res;
  try {
    res = await runSequence(B, seed, job.tape);
  } catch (err) {
    res = { fails: [`driver error: ${thrown(err)}`], stats: { calls: 0, refused: 0, steps: 0, ops: 0, followed: 0, kinds: {}, cover: {}, trans: {} }, tape: job.tape?.length ? job.tape : [0], log: [] };
  }
  if (!res.fails.length && RECORD_TAPES) {
    fs.mkdirSync(RECORD_TAPES, { recursive: true });
    fs.writeFileSync(path.join(RECORD_TAPES, `${MODE}-${seed}.json`), JSON.stringify({ gen: GEN, seed, tape: res.tape }));
  }
  lastRun = { job, res };
  history.push({ gen: GEN, seed, tape: res.tape, ...(arg("corpus") ? { corpus: entryId(job) } : {}) });
  completedSeeds.push(seed);
  if (arg("corpus")) completedEntries.push(entryId(job));
  total.sequences += 1;
  for (const k of ["steps", "calls", "refused", "ops", "followed", "probed"]) total[k] += res.stats[k] ?? 0;
  total.resolved += res.stats.resolved ?? 0;
  for (const [k, v] of Object.entries(res.stats.kinds)) total.kinds[k] = (total.kinds[k] ?? 0) + v;
  for (const [k, v] of Object.entries(res.stats.cover)) total.cover[k] = (total.cover[k] ?? 0) + v;
  for (const [k, v] of Object.entries(res.stats.trans ?? {})) total.trans[k] = (total.trans[k] ?? 0) + v;
  if (res.stats.outcome === "complete") total.complete += 1;
  if (res.stats.outcome === "wave_cap") total.wave_cap += 1;
  if (res.stats.ki6) console.log(`KNOWN ISSUE KI-6 (.claude/specs/s01-property-reliability.known-issues.md): seed ${seed} tape ${JSON.stringify(res.tape)}`);
  if (res.fails.length) await reportFailure(job, res, { corpus: true, history });
  else if (arg("corpus")) console.log(`CORPUS ${entryId(job)} pass`);
  else if (VERBOSE) console.log(`ok: seed ${seed} ${JSON.stringify({ ...res.stats, kinds: undefined })}`);
  if (B.exitSeen) break; // the server is gone: every later sequence would only fail on that
}
// What the server did outside any sequence (stderr while shutting down, an exit that was not clean) fails the process: it is
// reported through the same reporter with every sequence it served, so a fresh server replaying them reaches the same failure.
const lateFails = await B.close();
if (lateFails.length && lastRun) await reportFailure(lastRun.job, { ...lastRun.res, fails: lateFails }, { history });
for (const k of Object.keys(total.cover).sort()) console.log(`COVER ${String(total.cover[k]).padStart(6)}  ${k}`);
// TRANS <count>  <phase before> | <tool> accepted|refused | <phase after>: the map a generator-improvement pass reads
if (process.argv.includes("--trans")) for (const k of Object.keys(total.trans).sort()) console.log(`TRANS ${String(total.trans[k]).padStart(6)}  ${k}`);
// F-018: the ids of the sequences the driver itself ran, printed whether or not --verbose is on (a corpus run also names its entries)
console.log(`COMPLETED ${JSON.stringify({ seeds: completedSeeds, ...(arg("corpus") ? { entries: completedEntries } : {}) })}`);
console.log(`SUMMARY ${JSON.stringify({ mode: MODE, ...total, kinds: undefined, cover: undefined, trans: undefined, transitions: Object.keys(total.trans).length, seconds: Math.round((Date.now() - t0) / 100) / 10 })}`);
process.exit(total.failed ? 1 : 0);
