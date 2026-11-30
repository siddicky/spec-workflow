// AC-7: refused calls and the diagnostic allowlist. A refused tool call leaves a run's authoritative state byte-equal; authoritative
// state is the tracker JSON minus DIAGNOSTIC_FIELDS (test/diagnostic-fields.mjs), and both impl-seq backends' raw() remove exactly those.
//
// Pins covered: P-7.1 to P-7.5 (each test title starts with its pin).
// The expected field list, the cited source lines, the mutants' expectations and the messages come from the plan (P-7.1 to P-7.5) and
// from the server's own source, never from the constant under test: the field list below is written out here, and each citation is
// checked against the server file it names (the line must hold the field's name).
// R-out: the child logs, the state differences, the mutant results and the tapes are kept in one s01Out("AC-7") directory, listed in its bundle.json.
// R-child: every child starts from childEnv(); scratch folders live under os.tmpdir() (never in test/, which the mutant runner copies).
// The real-server tests start a server process (legacy-server.mjs on a copy's review-tracker.mjs, over MCP stdio) and read what the
// child itself printed: its answer to `initialize`, the state file path it returned and its pid. No test infers "real" from a file name.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv, execGuard } from "./helpers/node-report.mjs";
import { s01Out } from "./helpers/s01-out.mjs";
import { DIAGNOSTIC_FIELDS, authoritative } from "./diagnostic-fields.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..");
const REPO = path.resolve(RT, "..", "..", "..");
const IMPL_SEQ = path.join(HERE, "impl-seq.mjs");
const RUNNER = path.join(HERE, "mutants-run.mjs");
const MUTANTS = path.join(HERE, "mutants");
const PATHENV = process.env.SEQ_PATHENV ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

// R-exec: a test counts as run only when its body reaches its last statement, which calls end()
const guard = execGuard();
const t = (name, fn) => test(name, { timeout: 900000 }, guard.wrap(name, fn));

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "refused-state-")));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
let counter = 0;
const fresh = (name) => { const dir = path.join(scratch, `${name}-${counter++}`); fs.mkdirSync(dir, { recursive: true }); return dir; };

// ---------- R-out: artifacts ----------
let outDir;
const kept = new Set();
function writeBundle() {
  fs.writeFileSync(path.join(outDir, "bundle.json"), `${JSON.stringify({ files: [...kept, "bundle.json"] }, null, 1)}\n`);
}
function keep(ctx, name, content) {
  outDir ??= s01Out("AC-7", { t: ctx });
  fs.writeFileSync(path.join(outDir, name), typeof content === "string" ? content : `${JSON.stringify(content, null, 1)}\n`);
  kept.add(name);
  writeBundle();
}
const keepFile = (ctx, name, file) => keep(ctx, name, fs.readFileSync(file, "utf8"));
// every file the bundle lists exists and is not empty
function bundleHolds() {
  const listed = JSON.parse(fs.readFileSync(path.join(outDir, "bundle.json"), "utf8")).files;
  assert.ok(listed.length > 1, "the bundle lists the artifacts");
  for (const f of listed) assert.ok(fs.statSync(path.join(outDir, f)).size > 0, `${f} is missing or empty in ${outDir}`);
  return listed;
}

// the plan's list (P-7.1), written out here
const EXPECTED_FIELDS = ["events", "ready_ctx", "ready_log", "ready_log_dropped", "revision"];
const readSource = (rel) => fs.readFileSync(path.join(RT, rel), "utf8");
const lineRange = (cite) => {
  const m = /^(server\/[\w.-]+\.mjs):(\d+)(?:-(\d+))?$/.exec(cite);
  assert.ok(m, `${cite} is a server file, a line or a line range`);
  const [from, to] = [Number(m[2]), Number(m[3] ?? m[2])];
  return { file: m[1], from, to, text: readSource(m[1]).split("\n").slice(from - 1, to).join("\n") };
};
const sorted = (xs) => [...xs].sort();

// What a citation must show (P-7.1): the cited lines hold a statement that writes the named field, inside the function that does so
// on a refused call's path. Written here from the server source, not taken from the constant under test.
const WRITES = {
  events: { re: /state\.events\.push\(/, fn: "pushEvent" },
  revision: { re: /state\.revision \+= 1/, fn: "saveRunLocked" },
  ready_log: { re: /state\.ready_log\.push\(/, fn: "explicitStore" },
  ready_ctx: { re: /state\.ready_ctx = /, fn: "recordEvent" },
  ready_log_dropped: { re: /state\.ready_log_dropped = /, fn: "capLog" },
};
// null when `cite` resolves to a line (range) in the pinned server source that writes `field`, else the reason it does not
function citationProblem(field, cite) {
  const w = WRITES[field];
  if (!w) return `no write rule for ${field}`;
  const m = /^(server\/[\w.-]+\.mjs):(\d+)(?:-(\d+))?$/.exec(cite);
  if (!m) return `${cite} is not a server file and line`;
  const lines = readSource(m[1]).split("\n");
  const [from, to] = [Number(m[2]), Number(m[3] ?? m[2])];
  if (!(from >= 1 && to >= from && to <= lines.length)) return `${cite} is outside the file`;
  const text = lines.slice(from - 1, to).join("\n");
  if (!w.re.test(text)) return `${cite} does not write ${field}: ${text.slice(0, 120)}`;
  let fn = null;
  for (let i = from - 1; i >= 0 && !fn; i--) fn = /^(?:export )?(?:async )?function (\w+)/.exec(lines[i])?.[1] ?? null;
  if (fn !== w.fn) return `${cite} writes ${field} in ${fn}, not in ${w.fn}, the function a refused call reaches`;
  return null;
}

// ---------- children ----------
function seqEnv(state) {
  return childEnv({ REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_STATE_DIR: state, REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"), SPEC_RALPH_SERVER_ROOT: RT });
}
// impl-seq.mjs as a child on `server` (a server directory); returns {status, out}
function implSeq(args, { server = path.join(RT, "server"), label = "seq", ctx = null, tapes = false } = {}) {
  const state = fresh(`${label}-state`);
  const tapeDir = tapes ? fresh(`${label}-tapes`) : null;
  const r = spawnSync(process.execPath, [IMPL_SEQ, "--server", server, "--work", path.join(fresh(`${label}-work`), "w"), ...args, ...(tapeDir ? ["--record-tapes", tapeDir] : [])], { env: seqEnv(state), encoding: "utf8", timeout: 600000 });
  assert.ifError(r.error);
  const out = `${r.stdout}\n${r.stderr}`;
  if (ctx) {
    keep(ctx, `${label}.log`, `${args.join(" ")}\nexit ${r.status}\n${out}`);
    if (tapeDir) for (const f of fs.readdirSync(tapeDir).sort()) keepFile(ctx, `${label}-tape-${f}`, path.join(tapeDir, f));
  }
  return { status: r.status, out };
}
const summaryOf = (out) => JSON.parse(out.match(/^SUMMARY (.*)$/m)?.[1] ?? "null");

// A private copy of the tracker's bin/, server/ and companions/ (server/node_modules linked), with a mutant applied to it when given.
function trackerCopy(label, mutantId = null) {
  const dir = fresh(label);
  for (const d of ["bin", "server", "companions"]) {
    fs.cpSync(path.join(RT, d), path.join(dir, d), { recursive: true, filter: (f) => path.basename(f) !== "node_modules" });
  }
  fs.symlinkSync(path.join(RT, "server", "node_modules"), path.join(dir, "server", "node_modules"));
  if (mutantId) {
    const m = JSON.parse(fs.readFileSync(path.join(MUTANTS, `${mutantId}.json`), "utf8"));
    const file = path.join(dir, m.file);
    const text = fs.readFileSync(file, "utf8");
    assert.equal(text.split(m.find).length - 1, 1, `${mutantId}: find occurs exactly once`);
    fs.writeFileSync(file, text.replace(m.find, () => m.replace));
  }
  return dir;
}

// A review-tracker server process spoken to over MCP stdio, from a tracker copy.
class Server {
  constructor(copy) {
    this.state = fresh("server-state");
    this.child = spawn(process.execPath, [path.join(HERE, "legacy-server.mjs"), path.join(copy, "server", "review-tracker.mjs")], { stdio: ["pipe", "pipe", "pipe"], env: seqEnv(this.state) });
    this.stderr = "";
    this.child.stderr.on("data", (d) => (this.stderr += d));
    this.pending = new Map();
    this.id = 0;
    this.exited = new Promise((resolve) => this.child.on("close", resolve));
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
  }
  rpc(method, params) {
    const id = ++this.id;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }
  async init() {
    const msg = await this.rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "refused-state", version: "0" } });
    return msg.result;
  }
  // { refused: bool, text, json } of one tool call
  async call(name, args) {
    const msg = await this.rpc("tools/call", { name, arguments: args });
    assert.ok(!msg.error, `${name}: JSON-RPC error ${JSON.stringify(msg.error)}`);
    const text = msg.result.content[0].text;
    assert.ok(!text.startsWith("internal error"), `${name}: ${text}`);
    return msg.result.isError ? { refused: true, text } : { refused: false, text, json: JSON.parse(text) };
  }
  async close() {
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill("SIGKILL"), 10000);
    await this.exited;
    clearTimeout(timer);
  }
}

const PLAN = [
  "# refused-state plan", "> Status: APPROVED by user on 2026-11-09", "", "## Steps", "",
  "1. **Step 1.** Do part 1.", "   Depends on: none", "   Files: `src/s1.py`",
  "2. **Step 2.** Do part 2.", "   Depends on: step 1", "   Files: `src/s2.py`",
  "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
  "| AC-1 | 1 | `/bin/test -f s1.txt` |", "| AC-2 | 2 | `/bin/test -f s2.txt` |", "", "## Verification", "", "- `/bin/test -f README.md` exists.", "",
].join("\n");

// One refused call on a real server running `copy`: create a run (git repo, plan), read the tracker, ask close_impl_run outcome=complete
// before any wave ran (refused), read the tracker again. Everything reported is what the server process printed or wrote.
async function refusedCallOnRealServer(label, copy, ctx = null) {
  const dir = fresh(label);
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => { const r = spawnSync("git", ["-C", repo, ...a], { encoding: "utf8", env: childEnv() }); assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`); };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "README.md"), "x\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  const planPath = path.join(dir, "refused.plan.md");
  fs.writeFileSync(planPath, PLAN);
  const server = new Server(copy);
  try {
    const hello = await server.init();
    assert.ok(hello?.serverInfo?.name, "the server process answered initialize with its own serverInfo");
    const created = await server.call("create_impl_run", { review_contract_version: 0, plan_path: planPath, repo, path_env: PATHENV, setup_cmds: [], wave_cap: 40, lane_iter_cap: 2, max_lanes: 1 });
    assert.ok(!created.refused, created.text);
    const file = created.json.state_file;
    assert.ok(path.isAbsolute(file) && fs.existsSync(file), "the server returned the tracker file it wrote");
    const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
    const before = read();
    const res = await server.call("close_impl_run", { run_id: created.json.run_id, outcome: "complete" });
    const after = read();
    if (ctx) { // the state differences: the tracker before and after the refused call, the fields that changed, what the server printed
      keep(ctx, `${label}-state-before.json`, before);
      keep(ctx, `${label}-state-after.json`, after);
      keep(ctx, `${label}-state-diff.json`, { refused: res.refused, answer: res.text, changed: changedFields(before, after), authoritative_equal: authoritative(after) === authoritative(before) });
      keep(ctx, `${label}-server.log`, `pid ${server.child.pid}\nstderr:\n${server.stderr || "(empty)"}\nanswer:\n${res.text}\n`);
    }
    return { pid: server.child.pid, hello, res, before, after, stderr: server.stderr };
  } finally {
    await server.close();
  }
}
// the top-level fields whose JSON differs between two trackers
const changedFields = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort();

// ---------- the mutant runner ----------
// mutants-run.mjs --only <id> on the mutant file as it is (its own mode), or on a copy of it in a temp --dir with `mode` and `count` changed
function mutantRun(id, { mode = null, count = null, ctx = null } = {}) {
  const art = fresh(`mutants-artifacts-${id}`);
  const args = [RUNNER, "--set", "tuning", "--only", id, "--artifacts", art];
  if (mode) {
    const m = JSON.parse(fs.readFileSync(path.join(MUTANTS, `${id}.json`), "utf8"));
    const suite = m.expect.by ?? m.expect.under;
    suite.mode = mode;
    if (count) suite.count = count;
    const dir = fresh(`mutants-${mode}`);
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(m, null, 1));
    args.push("--dir", dir);
  }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: RT, env: childEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => {
      if (ctx) { // the mutant runner's own log, its result JSON and the counterexample tape it kept
        const label = `mutant-${id}-${mode ?? "default"}`;
        keep(ctx, `${label}.log`, `exit ${status}\n${out}`);
        for (const f of fs.readdirSync(art).sort()) keepFile(ctx, `${label}-${f}`, path.join(art, f));
      }
      const line = out.match(/^MUTANT (\S+) \[(\S+)\] (killed|survived|error): ?(.*)$/m);
      resolve({ status, out, id: line?.[1], set: line?.[2], outcome: line?.[3], detail: line?.[4] ?? "" });
    });
  });
}
const mutantFile = (id) => JSON.parse(fs.readFileSync(path.join(MUTANTS, `${id}.json`), "utf8"));

// ---------- tests ----------
t("P-7.1 DIAGNOSTIC_FIELDS is exactly events, revision, ready_log, ready_ctx and ready_log_dropped, each citing the line that writes it", (ctx, end) => {
  assert.ok(Object.isFrozen(DIAGNOSTIC_FIELDS), "the constant is frozen");
  assert.deepEqual(sorted(Object.keys(DIAGNOSTIC_FIELDS)), EXPECTED_FIELDS);
  for (const [field, cite] of Object.entries(DIAGNOSTIC_FIELDS)) {
    assert.equal(typeof cite, "string", `${field} carries a citation`);
    assert.equal(citationProblem(field, cite), null, `${field}: ${cite}`);
  }
  // the citations the plan names for the two review-tracker.mjs fields, and ready-time.mjs for the three others
  assert.equal(DIAGNOSTIC_FIELDS.events, "server/review-tracker.mjs:494-505");
  assert.equal(DIAGNOSTIC_FIELDS.revision, "server/review-tracker.mjs:463");
  for (const f of ["ready_log", "ready_ctx", "ready_log_dropped"]) assert.match(DIAGNOSTIC_FIELDS[f], /^server\/ready-time\.mjs:\d+$/, f);
  // pushEvent's range holds the event push and the call that reaches ready-time
  assert.match(lineRange("server/review-tracker.mjs:494-505").text, /function pushEvent[\s\S]*state\.events\.push\(ev\)[\s\S]*RT\.recordEvent\(state, what, ev\.ts\)/);
  // control: a citation of a line that does not write its field is refused. markReady's ready_log push (:799) is a write, but not
  // the one a refused call reaches; a comment line and a wrong file name no write at all
  const markReadyLine = readSource("server/ready-time.mjs").split("\n").findIndex((l, i, a) => /state\.ready_log\.push\(row\)/.test(l) && /markReady/.test(a.slice(0, i).reverse().find((x) => /^(?:export )?function /.test(x)) ?? "")) + 1;
  assert.ok(markReadyLine > 0, "markReady's ready_log push was found");
  assert.match(citationProblem("ready_log", `server/ready-time.mjs:${markReadyLine}`) ?? "", /markReady/, "the markReady write is refused for ready_log");
  assert.notEqual(citationProblem("ready_log", "server/ready-time.mjs:21"), null, "a comment line is refused");
  assert.notEqual(citationProblem("ready_ctx", DIAGNOSTIC_FIELDS.ready_log), null, "another field's write line is refused");
  assert.notEqual(citationProblem("revision", "server/review-tracker.mjs:464"), null, "the line after the revision bump is refused");
  // authoritative() removes these and nothing else
  const probe = { a: 1, b: { c: 2 }, ...Object.fromEntries(EXPECTED_FIELDS.map((f) => [f, f])) };
  assert.deepEqual(JSON.parse(authoritative(probe)), { a: 1, b: { c: 2 } });
  end();
});

t("P-7.1 docs/development.md lists every field of DIAGNOSTIC_FIELDS, one line each, with its source line", (ctx, end) => {
  const docs = fs.readFileSync(path.join(REPO, "docs", "development.md"), "utf8").split("\n");
  for (const field of EXPECTED_FIELDS) {
    const lines = docs.filter((l) => l.startsWith(`- \`${field}\`:`));
    assert.equal(lines.length, 1, `docs/development.md has exactly one line for ${field}`);
    assert.ok(lines[0].includes(`\`${DIAGNOSTIC_FIELDS[field]}\``), `the ${field} line names its source ${DIAGNOSTIC_FIELDS[field]}: ${lines[0]}`);
    // the line the docs cite is resolved in the server source and must write the field
    const cited = /`(server\/[\w.-]+\.mjs:\d+(?:-\d+)?)`/.exec(lines[0])?.[1];
    assert.ok(cited, `the ${field} line cites a server line: ${lines[0]}`);
    assert.equal(citationProblem(field, cited), null, `docs ${field}: ${cited}`);
  }
  const text = docs.join("\n");
  assert.match(text, /KI-1/, "the docs name known issue KI-1");
  assert.match(text, /server\/impl\.mjs:3825/, "the docs classify the route_wave proposal save");
  // the module's own comment classifies it with its lines (the plan's three ranges)
  const mod = fs.readFileSync(path.join(HERE, "diagnostic-fields.mjs"), "utf8");
  for (const needle of ["server/impl.mjs:3825", ":3869", ":3889-3918", "KI-1", "post-save refusal window", "authoritative, not diagnostic"]) assert.ok(mod.includes(needle), `diagnostic-fields.mjs says "${needle}"`);
  // and those lines are what the comment says: the proposal save, and the two later saves
  const impl = readSource("server/impl.mjs").split("\n");
  assert.match(impl[3825 - 1], /H\.saveRun\(s\); \/\/ proposals survive a refused or blocked routing/);
  assert.match(impl[3869 - 1], /H\.saveRun\(s\)/);
  end();
});

t("P-7.2 both backends' raw() remove exactly DIAGNOSTIC_FIELDS (measured in-process and on a real server)", (ctx, end) => {
  // static: no inline delete of a tracker field is left in impl-seq.mjs, and it imports the constant's module
  const src = fs.readFileSync(IMPL_SEQ, "utf8");
  assert.doesNotMatch(src, /delete s\.(?:events|revision)\b/, "impl-seq.mjs holds no inline delete");
  assert.match(src, /from "\.\/diagnostic-fields\.mjs"/);
  assert.equal([...src.matchAll(/^  raw\(\) \{\n\s+return authoritative\(/gm)].length, 2, "both backends' raw() go through authoritative()");
  const probes = {};
  for (const mode of ["inproc", "real"]) {
    const r = implSeq(["--mode", mode, "--raw-probe"], { label: `raw-${mode}`, ctx });
    assert.equal(r.status, 0, r.out);
    const line = JSON.parse(r.out.match(/^RAW (.*)$/m)?.[1] ?? "null");
    assert.ok(line, `${mode}: the probe printed a RAW line: ${r.out.slice(-300)}`);
    assert.equal(line.mode, mode);
    assert.deepEqual(line.removed, EXPECTED_FIELDS, `${mode}: raw() removes exactly the five fields`);
    assert.deepEqual(line.changed, [], `${mode}: raw() changes no other field`);
    assert.deepEqual(line.added, [], `${mode}: raw() adds no field`);
    assert.equal(line.kept, true, `${mode}: a field that is not diagnostic is kept`);
    probes[mode] = line;
  }
  assert.equal(probes.inproc.server_pid, null, "no server process in-process");
  // the real backend's answer comes from a server process the probe started: its pid is the child's, not this test's
  assert.ok(Number.isInteger(probes.real.server_pid) && probes.real.server_pid > 0 && probes.real.server_pid !== process.pid, "the real probe names its server process");
  end();
});

t("P-7.3 a refused call leaves authoritative state byte-equal in a short in-process sequence", (ctx, end) => {
  const r = implSeq(["--mode", "inproc", "--gen", "1", "--seeds", "1,2,3", "--no-shrink"], { label: "inproc-clean", ctx, tapes: true });
  assert.equal(r.status, 0, r.out);
  const s = summaryOf(r.out);
  assert.equal(s.mode, "inproc");
  assert.equal(s.sequences, 3);
  assert.equal(s.failed, 0);
  assert.ok(s.refused > 0, `the sequences made refused calls (${s.refused}): the byte-equal check ran on them`);
  assert.doesNotMatch(r.out, /changed the state/);
  end();
});

t("P-7.3 a refused call leaves authoritative state byte-equal on a real server", async (ctx, end) => {
  const r = await refusedCallOnRealServer("real-clean", trackerCopy("copy-clean"), ctx);
  assert.notEqual(r.pid, process.pid);
  assert.equal(r.stderr, "", "the server wrote nothing to stderr");
  assert.ok(r.res.refused, `close_impl_run outcome=complete is refused before any wave ran: ${r.res.text}`);
  assert.match(r.res.text, /complete refused/);
  assert.equal(authoritative(r.after), authoritative(r.before), "authoritative state is byte-equal");
  assert.deepEqual(changedFields(r.before, r.after), [], "an unmodified server's refusal writes nothing at all");
  assert.equal(r.before.status, "open");
  // and the same through the driver on a real server: a real-mode sequence passes with refused calls
  const s = implSeq(["--mode", "real", "--gen", "1", "--seeds", "1", "--no-shrink"], { label: "real-clean", ctx });
  assert.equal(s.status, 0, s.out);
  const sum = summaryOf(s.out);
  assert.equal(sum.mode, "real");
  assert.equal(sum.failed, 0);
  assert.ok(sum.refused > 0, "the real-mode sequence made refused calls");
  end();
});

t("P-7.4 refusal-writes-authoritative is killed by impl-seq in inproc and in real mode", async (ctx, end) => {
  const m = mutantFile("refusal-writes-authoritative");
  assert.equal(m.set, "tuning");
  assert.equal(m.file, "server/impl.mjs");
  assert.equal(m.expect.outcome, "killed");
  assert.equal(m.expect.by.kind, "impl-seq");
  assert.equal(m.expect.by.match, "refused .* changed the state");
  assert.match(m.replace, /outcome|saveRun/);
  const [inproc, real] = await Promise.all([mutantRun("refusal-writes-authoritative", { ctx }), mutantRun("refusal-writes-authoritative", { mode: "real", count: 3, ctx })]);
  for (const [mode, r] of [["inproc", inproc], ["real", real]]) {
    assert.equal(r.status, 0, `${mode}: ${r.out.slice(-600)}`);
    assert.equal(r.outcome, "killed", `${mode}: ${r.out.slice(-600)}`);
    assert.match(r.detail, new RegExp(`impl-seq ${mode} `), `${mode}: the kill came from the ${mode} backend`);
    assert.match(r.detail, /refused .* changed the state/);
    assert.match(r.out, new RegExp(`^CLEAN ok impl-seq ${mode} `, "m"), `${mode}: the clean copy passed the same suite`);
    assert.match(r.out, /^REPLAY refusal-writes-authoritative ok:/m, `${mode}: the kill replays`);
  }
  end();
});

t("P-7.4 on the real backend the authoritative refusal changes a field outside DIAGNOSTIC_FIELDS", async (ctx, end) => {
  const r = await refusedCallOnRealServer("real-authoritative", trackerCopy("copy-authoritative", "refusal-writes-authoritative"), ctx);
  assert.ok(r.res.refused, r.res.text);
  assert.match(r.res.text, /complete refused/);
  assert.notEqual(authoritative(r.after), authoritative(r.before), "authoritative state changed");
  const outside = changedFields(r.before, r.after).filter((f) => !EXPECTED_FIELDS.includes(f));
  assert.ok(outside.includes("tasks"), `a task field changed (changed outside the allowlist: ${outside})`);
  end();
});

t("P-7.5 refusal-writes-diagnostic-only survives in inproc and in real mode", async (ctx, end) => {
  const m = mutantFile("refusal-writes-diagnostic-only");
  assert.equal(m.set, "tuning");
  assert.equal(m.file, "server/impl.mjs");
  assert.equal(m.expect.outcome, "survived");
  assert.equal(m.expect.under.kind, "impl-seq");
  assert.equal(m.expect.reason, "allowlisted diagnostic effect");
  const [inproc, real] = await Promise.all([mutantRun("refusal-writes-diagnostic-only", { ctx }), mutantRun("refusal-writes-diagnostic-only", { mode: "real", count: 3, ctx })]);
  for (const [mode, r] of [["inproc", inproc], ["real", real]]) {
    assert.equal(r.status, 0, `${mode}: ${r.out.slice(-600)}`);
    assert.equal(r.outcome, "survived", `${mode}: ${r.out.slice(-600)}`);
    assert.match(r.detail, new RegExp(`impl-seq ${mode} `), `${mode}: the survival is under the ${mode} backend`);
    assert.match(r.detail, /passed/);
    assert.doesNotMatch(r.out, /changed the state/, `${mode}: no sequence reported a changed state`);
  }
  end();
});

t("P-7.5 on the real backend the diagnostic-only refusal changed events, revision and ready_log or ready_ctx, and no field outside DIAGNOSTIC_FIELDS", async (ctx, end) => {
  const r = await refusedCallOnRealServer("real-diagnostic", trackerCopy("copy-diagnostic", "refusal-writes-diagnostic-only"), ctx);
  assert.notEqual(r.pid, process.pid);
  assert.ok(r.res.refused, r.res.text);
  assert.match(r.res.text, /complete refused/);
  const changed = changedFields(r.before, r.after);
  assert.ok(changed.includes("events"), `events changed (${changed})`);
  assert.equal(r.after.events.length, r.before.events.length + 1, "one event was pushed");
  assert.ok(changed.includes("revision"), `revision changed (${changed})`);
  assert.equal(r.after.revision, r.before.revision + 1);
  assert.ok(changed.includes("ready_log") || changed.includes("ready_ctx"), `the ready-time path ran: ready_log or ready_ctx changed (${changed})`);
  // two-sided: the survival is not vacuous (the call wrote), and it wrote only allowlisted fields
  const outside = changed.filter((f) => !Object.hasOwn(DIAGNOSTIC_FIELDS, f));
  assert.deepEqual(outside, [], `no field outside DIAGNOSTIC_FIELDS changed: ${outside}`);
  assert.equal(authoritative(r.after), authoritative(r.before), "authoritative state is byte-equal");
  end();
});

const EXPECTED = [
  "P-7.1 DIAGNOSTIC_FIELDS is exactly events, revision, ready_log, ready_ctx and ready_log_dropped, each citing the line that writes it",
  "P-7.1 docs/development.md lists every field of DIAGNOSTIC_FIELDS, one line each, with its source line",
  "P-7.2 both backends' raw() remove exactly DIAGNOSTIC_FIELDS (measured in-process and on a real server)",
  "P-7.3 a refused call leaves authoritative state byte-equal in a short in-process sequence",
  "P-7.3 a refused call leaves authoritative state byte-equal on a real server",
  "P-7.4 refusal-writes-authoritative is killed by impl-seq in inproc and in real mode",
  "P-7.4 on the real backend the authoritative refusal changes a field outside DIAGNOSTIC_FIELDS",
  "P-7.5 refusal-writes-diagnostic-only survives in inproc and in real mode",
  "P-7.5 on the real backend the diagnostic-only refusal changed events, revision and ready_log or ready_ctx, and no field outside DIAGNOSTIC_FIELDS",
];
test("guard: executed-count", () => {
  assert.deepEqual(guard.declared.map((d) => d.name), EXPECTED, "the declared tests are exactly the hand-written list");
  assert.deepEqual(guard.problems(), [], "declared tests that did not run to their last assertion");
  assert.ok(guard.declared.every((d) => !d.skip));
  // R-out: the artifact directory holds every file bundle.json lists (child logs, state differences, mutant results, tapes)
  assert.ok(outDir, "the tests wrote their artifacts to an AC-7 directory");
  const listed = bundleHolds();
  for (const re of [/^raw-inproc\.log$/, /^real-clean-state-diff\.json$/, /^real-authoritative-state-before\.json$/, /^mutant-refusal-writes-authoritative-default-mutants\.json$/, /^inproc-clean-tape-inproc-\d+\.json$/]) assert.ok(listed.some((f) => re.test(f)), `${re} is listed in bundle.json`);
  for (const pin of ["P-7.1", "P-7.2", "P-7.3", "P-7.4", "P-7.5"]) assert.ok(EXPECTED.some((e) => e.startsWith(`${pin} `)), `a test for ${pin}`);
  // negative controls: a removed registration and an extra one differ from the list
  assert.notDeepEqual(guard.declared.map((d) => d.name).slice(1), EXPECTED);
  assert.notDeepEqual([...guard.declared.map((d) => d.name), "P-7.9 an extra test"], EXPECTED);
});
