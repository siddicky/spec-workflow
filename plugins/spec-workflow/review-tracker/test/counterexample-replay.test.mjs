// AC-1: a failing generated sequence leaves a counterexample file (seed, generator version, tape) that replays the same failure
// in a fresh process, passes on the clean server, and depends on the saved tape rather than the seed; the corpus of tapes in
// corpus/impl-seq replays on the clean server; a failing receipt property replays from its PBT-REPLAY line; and test-impl-seq.sh was
// edited, not replaced (every base check, invocation line and PASS name is still there).
//
// The fault used throughout is the one seed 1199 found: closing a task no longer retires its unmerged branch (a copy of server/ with one
// source replacement). The receipt fault is check-delta's nodeZero rule switched off (a copy of bin/ and server/).
// R-child: every child starts from childEnv(); a private tracker copy reaches a fresh child only through handoffEnv(copy).
// R-out: the logs, counterexamples and replays are written to one s01Out("AC-1") directory, with a bundle.json that lists them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { handoffEnv, makeTrackerCopy } from "./helpers/pbt.mjs";
import { childEnv, execGuard } from "./helpers/node-report.mjs";
import { s01Out } from "./helpers/s01-out.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..");
const IMPL_SEQ = path.join(HERE, "impl-seq.mjs");
const SCRIPT = path.join(HERE, "test-impl-seq.sh");
const CORPUS = path.join(HERE, "corpus", "impl-seq");
const SUITE = path.join(HERE, "zero-test-property.test.mjs");
const BASE_SCRIPT = path.join(HERE, "fixtures", "base-test-impl-seq.sh.txt"); // R-golden: the base file, read only
const BASE_INVENTORY = path.join(HERE, "fixtures", "impl-seq-base-inventory.txt");
const PBT_URL = pathToFileURL(path.join(HERE, "helpers", "pbt.mjs")).href;

// R-exec: a test counts as run only when its body reaches its last statement, which calls end()
const guard = execGuard();
const t = (name, fn) => test(name, { timeout: 900000 }, guard.wrap(name, fn));

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cx-replay-")));
const copies = [];
after(() => { for (const dir of [scratch, ...copies]) fs.rmSync(dir, { recursive: true, force: true }); });
let counter = 0;
const fresh = (name) => { const dir = path.join(scratch, `${name}-${counter++}`); fs.mkdirSync(dir, { recursive: true }); return dir; };

// ---------- R-out: artifacts ----------
let outDir;
const files = new Set();
function keep(ctx, name, content) {
  outDir ??= s01Out("AC-1", { t: ctx });
  fs.writeFileSync(path.join(outDir, name), typeof content === "string" ? content : JSON.stringify(content, null, 1));
  files.add(name);
  fs.writeFileSync(path.join(outDir, "bundle.json"), `${JSON.stringify({ files: [...files, "bundle.json"] }, null, 1)}\n`);
}
// the sequences a saved counterexample file holds, as the driver's readTape reads them (a replayable one has a non-empty tape of draws, an
// integer seed and generator 1 or 2); throws for a file the driver would refuse
function readTapeLike(file) {
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const sequences = saved.sequences === undefined ? [saved] : saved.sequences;
  assert.ok(Array.isArray(sequences) && sequences.length > 0, `${file}: no sequence`);
  for (const q of sequences) assert.ok(Array.isArray(q.tape) && q.tape.length > 0 && q.tape.every((d) => Number.isInteger(d) && d >= 0) && Number.isInteger(q.seed) && [1, 2].includes(q.gen), `${file}: not a replayable tape`);
  return sequences;
}
// the counterexample tapes the bundle advertises (F-020): each is listed in bundle.json, exists in the AC-1 directory and reads back
const advertisedTapes = [];
function bundleHolds() {
  const listed = JSON.parse(fs.readFileSync(path.join(outDir, "bundle.json"), "utf8")).files;
  for (const f of listed) assert.ok(fs.statSync(path.join(outDir, f)).size > 0, `${f} is missing or empty in ${outDir}`);
  assert.ok(listed.length > 1);
  assert.deepEqual(advertisedTapes, ["probe-hollow-null-counterexample.json", "probe-hollow-undefined-counterexample.json"], "the null and undefined throw tapes are advertised");
  for (const f of ["counterexample.json", ...advertisedTapes]) {
    assert.ok(listed.includes(f), `${f} is listed in bundle.json`);
    assert.ok(readTapeLike(path.join(outDir, f)).length >= 1, `${f} reads back as a tape`);
  }
}

// ---------- children ----------
function seqEnv() {
  const source = { ...process.env };
  delete source.SPEC_RALPH_EXECUTOR_CMD;
  return childEnv({
    REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_STATE_DIR: fresh("state"),
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"), SPEC_RALPH_SERVER_ROOT: RT,
  }, source);
}
// Every run is credited only through requireSequences, on the child's own output: a positive count of sequences and, when ids is given,
// each of those corpus entries passing. A run that is expected to be refused before it runs anything says so with `unchecked`.
// script: the driver to start (the default is impl-seq.mjs; a control passes a stub that only prints a summary).
function runSeq(server, args, { ids = [], unchecked = false, script = IMPL_SEQ } = {}) {
  const work = fresh("work");
  // a run that names its sequences (--seeds, --from/--count, --tape, --corpus) is credited only when the child's own COMPLETED record
  // (F-012, F-018) lists exactly those sequences, in order, and the summary counts as many
  const wanted = unchecked ? null : requestedSeeds(args);
  const r = spawnSync(process.execPath, [script, "--server", server, "--work", work, "--mode", "inproc", ...args], { env: seqEnv(), encoding: "utf8", timeout: 300000, maxBuffer: 1 << 26 });
  assert.ifError(r.error);
  const out = `${r.stdout}${r.stderr}`;
  if (!unchecked) requireSequences(out, ids);
  if (wanted) requireCompleted(out, wanted, requestedEntries(args));
  return { status: r.status, out, work };
}
// the entries of a corpus directory in the order the driver runs them: [{id, seed}] (the id is the file name without .json)
function corpusSelection(dir) {
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => ({ id: f.slice(0, -5), seed: JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).seed }));
}
// The sequences a driver command line asks for: --seeds a,b / --from F --count C -> the seeds; --tape file -> the seed of each sequence the
// file holds; --corpus dir -> the seed of each entry; an unreadable selection -> null (nothing to compare).
function requestedSeeds(args) {
  const arg = (k) => { const i = args.indexOf(`--${k}`); return i < 0 ? undefined : args[i + 1]; };
  if (arg("corpus") !== undefined) {
    try { const entries = corpusSelection(arg("corpus")); return entries.length ? entries.map((e) => e.seed) : null; } catch { return null; }
  }
  if (arg("tape") !== undefined) {
    try {
      const saved = JSON.parse(fs.readFileSync(arg("tape"), "utf8"));
      return (Array.isArray(saved.sequences) && saved.sequences.length ? saved.sequences : [saved]).map((q) => q.seed);
    } catch { return null; }
  }
  if (arg("seeds") !== undefined) return arg("seeds").split(",").map(Number);
  const from = Number(arg("from") ?? "1");
  const count = Number(arg("count") ?? "10");
  return count > 0 ? Array.from({ length: count }, (_, i) => from + i) : null;
}
// the corpus entry ids a corpus command line asks for, in run order (undefined for any other selection)
function requestedEntries(args) {
  const i = args.indexOf("--corpus");
  if (i < 0) return undefined;
  try { return corpusSelection(args[i + 1]).map((e) => e.id); } catch { return undefined; }
}
// The completion record of a driver's output: the one `COMPLETED {"seeds":[...],"entries":[...]}` line the driver prints from the
// sequences it ran (not from its arguments). A second record, or a sequence listed twice, is refused; no record is an empty list.
function completedOf(out) {
  const records = [...out.matchAll(/^COMPLETED (\{.*\})$/gm)];
  if (records.length > 1) throw new Error(`refused: ${records.length} completion records in one child output, one expected`);
  if (!records.length) return { seeds: [], entries: [] };
  let record;
  try { record = JSON.parse(records[0][1]); } catch { throw new Error("refused: the completion record is not JSON"); }
  const seeds = record.seeds;
  const entries = record.entries ?? [];
  if (!Array.isArray(seeds) || !seeds.every(Number.isInteger) || !Array.isArray(entries)) throw new Error("refused: the completion record lists no seeds");
  for (const list of [seeds, entries]) if (new Set(list).size !== list.length) throw new Error(`refused: the completion record repeats a sequence: [${list}]`);
  return { seeds, entries };
}
// the seeds of the sequences a child completed, in the order it ran them
const completedSeeds = (out) => completedOf(out).seeds;
// F-012, F-018: the count in the summary is not enough; the sequences the child completed (its own record, in order) must be exactly the
// ones it was asked to run, and the summary must count as many
function requireCompleted(out, wanted, wantedEntries) {
  const got = completedOf(out);
  if (JSON.stringify(got.seeds) !== JSON.stringify(wanted)) throw new Error(`refused: the child completed sequences [${got.seeds}], not the requested [${wanted}]`);
  if (wantedEntries !== undefined && JSON.stringify(got.entries) !== JSON.stringify(wantedEntries)) throw new Error(`refused: the child completed corpus entries [${got.entries}], not the requested [${wantedEntries}]`);
  const counted = summaryOf(out)?.sequences;
  if (counted !== got.seeds.length) throw new Error(`refused: the summary counts ${counted} sequences, the completion record lists ${got.seeds.length}`);
  return got.seeds;
}
const summaryOf = (out) => JSON.parse(out.match(/^SUMMARY (\{.*\})$/m)?.[1] ?? "null");
// the first failure of a run: the sequence's seed and the first line under its FAIL line
function firstFailure(out) {
  const m = out.match(/^FAIL: inproc sequence seed (\d+)[^\n]*\n  ([^\n]*)$/m);
  return m ? { seed: Number(m[1]), message: m[2] } : null;
}
// a failure's class: the message without ids and numbers (so a replay must fail the same way, not just fail)
const classOf = (message) => message.replace(/[0-9a-f]{8,}/g, "X").replace(/\b(?:[TLFW]-)?\d+\b/g, "N").replace(/\s+/g, " ").slice(0, 80);

// a copy of server/ (node_modules linked), optionally with the fault of seed 1199 applied
const FAULT = {
  file: "impl.mjs",
  find: '    for (const l of retire) {\n      l.status = "superseded";',
  replace: "    for (const l of retire) {\n      void 0;",
};
function serverCopy(name, { fault = false } = {}) {
  const trackerCopy = fresh(name);
  const dir = path.join(trackerCopy, "server");
  const bin = path.join(trackerCopy, "bin");
  fs.mkdirSync(bin);
  fs.copyFileSync(path.join(RT, "bin", "check-delta.mjs"), path.join(bin, "check-delta.mjs"));
  const source = path.join(RT, "server");
  fs.cpSync(source, dir, { recursive: true, filter: (s) => s !== path.join(source, "node_modules") });
  fs.symlinkSync(path.join(source, "node_modules"), path.join(dir, "node_modules"));
  if (fault) {
    const file = path.join(dir, FAULT.file);
    const text = fs.readFileSync(file, "utf8");
    assert.equal(text.split(FAULT.find).length - 1, 1, "the fault's source text is found exactly once");
    fs.writeFileSync(file, text.replace(FAULT.find, () => FAULT.replace));
  }
  return dir;
}

// (a) the mutant, run in-process until a seed fails; the counterexample file it wrote
let mutantState;
function mutantRun(ctx) {
  if (mutantState) return mutantState;
  const clean = serverCopy("clean");
  const mutant = serverCopy("mutant", { fault: true });
  let found = null;
  const runs = [];
  for (const from of [1, 26, 51, 76]) {
    const run = runSeq(mutant, ["--from", String(from), "--count", "25"]);
    runs.push(run.out);
    if (run.status !== 0) { found = run; break; }
  }
  assert.ok(found, "no seed of 1..100 fails on the mutant");
  const first = firstFailure(found.out);
  assert.ok(first, found.out);
  const cePath = found.out.match(/^  counterexample: (.*)$/m)?.[1];
  assert.ok(cePath && fs.existsSync(cePath), `counterexample file named in the output: ${cePath}`);
  keep(ctx, "mutant-run.txt", runs.join("\n"));
  keep(ctx, "counterexample.json", fs.readFileSync(cePath, "utf8"));
  mutantState = { clean, mutant, run: found, first, cePath, ce: JSON.parse(fs.readFileSync(cePath, "utf8")) };
  return mutantState;
}

// a seed that passes on the mutant (not the failing one)
function passingSeed(mutant, not) {
  for (let seed = 1; seed < 200; seed++) {
    if (seed === not) continue;
    const run = runSeq(mutant, ["--seeds", String(seed)]);
    if (run.status === 0 && summaryOf(run.out)?.sequences === 1 && summaryOf(run.out).failed === 0) return seed;
  }
  throw new Error("no passing seed found");
}

t("P-1.1 a counterexample file written for a failing in-process sequence holds seed, gen and a non-empty tape", (ctx, end) => {
  const m = mutantRun(ctx);
  assert.match(m.first.message, /the merge takes branch \S+ of closed task/, "the failure is the retired-branch invariant, the fault's own symptom");
  assert.equal(m.ce.seed, m.first.seed);
  assert.equal(m.ce.gen, 1);
  assert.ok(Array.isArray(m.ce.tape) && m.ce.tape.length > 0 && m.ce.tape.every((d) => Number.isInteger(d) && d >= 0), "a tape of draws");
  // the control: the same seed on the clean server passes and writes no counterexample
  const clean = runSeq(m.clean, ["--seeds", String(m.ce.seed)]);
  assert.equal(clean.status, 0, clean.out);
  assert.equal(summaryOf(clean.out).failed, 0);
  assert.ok(!/counterexample:/.test(clean.out));
  end();
});

t("P-1.2 --tape in a fresh process against the same mutated server exits non-zero with the same failure class", (ctx, end) => {
  const m = mutantRun(ctx);
  const before = fs.readFileSync(m.cePath, "utf8");
  const replay = runSeq(m.mutant, ["--tape", m.cePath]);
  keep(ctx, "replay-mutant.txt", replay.out);
  assert.notEqual(replay.status, 0, replay.out);
  const again = firstFailure(replay.out);
  assert.ok(again, replay.out);
  assert.equal(classOf(again.message), classOf(m.first.message));
  assert.equal(again.seed, m.ce.seed);
  assert.equal(summaryOf(replay.out).sequences, 1);
  assert.equal(fs.readFileSync(m.cePath, "utf8"), before, "a replay leaves the counterexample as it was");
  end();
});

// ---------- a failure decided inside an operator-call probe ----------
// probe() issues next[0] on a copy of everything and takes it back, the random stream included. When that call is what fails, the draws
// that decided it have to stay on the saved tape, or the tape replays a calm probe and passes. Three servers, each a copy of server/ with
// one source replacement in reset_lane (called only when a draw sends a "wait for" step to it) or in create_impl_run:
//   refusing  reset_lane of a running lane is refused: the driver's advertised-call check fails ("reset_lane was refused")
//   crashing  reset_lane of a running lane throws a plain Error: the driver's own exception path
//   hollow    create_impl_run throws after the sequence drew its caps and plan: the tape keeps those draws and is replayable
const RESET_LANE_AT = '      const l0 = laneOf(s0, params.lane_id);\n      if (l0.status === "checking" || l0.status === "attesting") {';
const resetLaneWith = (line) => ({ find: RESET_LANE_AT, replace: `      const l0 = laneOf(s0, params.lane_id);\n      if (l0.status === "running") ${line}\n      if (l0.status === "checking" || l0.status === "attesting") {` });
const CREATE_RUN_AT = "    async run(params, preflight = false, generations = null) {\n";
function mutantServer(name, { find, replace }) {
  const dir = serverCopy(name);
  const file = path.join(dir, "impl.mjs");
  const text = fs.readFileSync(file, "utf8");
  assert.equal(text.split(find).length - 1, 1, `${name}: the source text is found exactly once`);
  fs.writeFileSync(file, text.replace(find, () => replace));
  return dir;
}
// the failures of one run, each with the counterexample file the driver wrote for it
function failuresOf(run) {
  return run.out.split(/^(?=FAIL: inproc sequence seed )/m).filter((b) => b.startsWith("FAIL: ")).map((block) => {
    const cePath = block.match(/^  counterexample: (.*)$/m)?.[1];
    return { block, seed: Number(block.match(/^FAIL: inproc sequence seed (\d+)/)[1]), message: block.match(/\n  ([^\n]*)/)?.[1] ?? "", cePath, ce: cePath && fs.existsSync(cePath) ? JSON.parse(fs.readFileSync(cePath, "utf8")) : null };
  });
}
// the first failure of seeds 1..200 that `decidedInProbe` accepts: the raw (unshrunk) counterexample, so the tape is the one the run made
function probeFailure(server, decidedInProbe) {
  for (const from of [1, 26, 51, 76, 101, 126, 151, 176]) {
    const run = runSeq(server, ["--from", String(from), "--count", "25", "--no-shrink"]);
    const found = failuresOf(run).find((f) => f.ce && decidedInProbe(f));
    if (found) return { ...found, run };
  }
  throw new Error("no seed of 1..200 fails inside an operator-call probe on this server");
}

t("P-1.2 a failure decided inside an operator-call probe, by a refusal or an exception, is saved with the draws that decided it and replays with --tape in a fresh process; a create_impl_run exception keeps the draws made before it and prints a replay command for that non-empty tape", (ctx, end) => {
  const clean = serverCopy("probe-clean");
  const kinds = {
    refusing: { server: mutantServer("probe-refusing", resetLaneWith('throw new ToolError("mutant: a running lane cannot be reset");')), probe: (f) => /^\(probe\) reset_lane /.test(f.ce.trace.at(-1)) && /REFUSED/.test(f.ce.trace.at(-1)), message: /^reset_lane was refused/ },
    crashing: { server: mutantServer("probe-crashing", resetLaneWith('throw new Error("mutant: reset_lane crashed");')), probe: (f) => /^driver error: Error: mutant: reset_lane crashed/.test(f.message) && /^    at probe \(/m.test(f.block), message: /^driver error: Error: mutant: reset_lane crashed/ },
  };
  for (const [kind, k] of Object.entries(kinds)) {
    const found = probeFailure(k.server, k.probe);
    keep(ctx, `probe-${kind}-run.txt`, found.run.out);
    assert.match(found.message, k.message);
    // the counterexample is a file the driver accepts back, and its replay line names it
    assert.ok(Array.isArray(found.ce.tape) && found.ce.tape.length > 0 && found.ce.tape.every((d) => Number.isInteger(d) && d >= 0), `${kind}: a non-empty tape`);
    assert.equal(found.ce.seed, found.seed);
    const replayLine = found.block.match(/^  replay: node \S+ --server \S+ --work \S+ --mode inproc --tape (\S+)$/m);
    assert.ok(replayLine, `${kind}: the replay command is printed for a non-empty tape\n${found.block}`);
    assert.equal(replayLine[1], found.cePath);
    // a fresh process on the same mutated server fails the same way from the saved tape alone
    const replay = runSeq(k.server, ["--tape", found.cePath]);
    keep(ctx, `probe-${kind}-replay.txt`, replay.out);
    assert.notEqual(replay.status, 0, `${kind}: the saved tape does not reproduce the failure\n${replay.out}`);
    const again = firstFailure(replay.out);
    assert.ok(again, replay.out);
    assert.equal(classOf(again.message), classOf(found.message), `${kind}: the replay fails the same way`);
    assert.equal(again.seed, found.seed);
    // the control: the clean server passes the same tape, so the failure came from the mutation and not from the tape
    const healed = runSeq(clean, ["--tape", found.cePath]);
    assert.equal(healed.status, 0, healed.out);
    assert.deepEqual([summaryOf(healed.out).sequences, summaryOf(healed.out).failed], [1, 0]);
    assert.match(found.block, /^  the failing call was made inside an operator-call probe: the tape keeps the draws it made \(\d+\)$/m, `${kind}: the run says the failure came from a probe`);
  }
  // the same seed with shrinking on: the shrunk tape still reproduces
  const seed = probeFailure(kinds.refusing.server, kinds.refusing.probe).seed;
  const shrunk = runSeq(kinds.refusing.server, ["--seeds", String(seed)]);
  const [one] = failuresOf(shrunk);
  assert.ok(one?.ce, shrunk.out);
  assert.notEqual(runSeq(kinds.refusing.server, ["--tape", one.cePath]).status, 0, "the shrunk tape reproduces the failure");
  // a create_impl_run exception after the sequence drew its caps and plan keeps those draws: a non-empty tape, with a replay
  // command, that raises the same exception in a fresh process (and passes on the clean server)
  const hollow = mutantServer("probe-hollow", { find: CREATE_RUN_AT, replace: `${CREATE_RUN_AT}      throw new Error("mutant: create_impl_run crashed");\n` });
  const made = runSeq(hollow, ["--seeds", "1", "--no-shrink"]);
  keep(ctx, "probe-hollow-run.txt", made.out);
  assert.notEqual(made.status, 0, made.out);
  assert.match(made.out, /^  driver error: Error: mutant: create_impl_run crashed/m);
  assert.doesNotMatch(made.out, /^  no counterexample saved: /m);
  const [hollowFail] = failuresOf(made);
  assert.ok(hollowFail?.ce, made.out);
  assert.ok(Array.isArray(hollowFail.ce.tape) && hollowFail.ce.tape.length > 0, "a non-empty tape");
  assert.match(made.out, new RegExp(`^  replay: node \\S+ --server \\S+ --work \\S+ --mode inproc --tape ${hollowFail.cePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
  const hollowReplay = runSeq(hollow, ["--tape", hollowFail.cePath]);
  keep(ctx, "probe-hollow-replay.txt", hollowReplay.out);
  assert.notEqual(hollowReplay.status, 0, hollowReplay.out);
  assert.match(hollowReplay.out, /^  driver error: Error: mutant: create_impl_run crashed/m);
  assert.equal(runSeq(clean, ["--tape", hollowFail.cePath]).status, 0, "the clean server passes the same tape");
  // F-008 residue: create_impl_run throwing null or undefined is formatted, not a crash of the formatter; the draws made before it stay
  // on the saved tape (not the empty-tape fallback [0]), and the tape replays to the same failure
  for (const value of ["null", "undefined"]) {
    const nullish = mutantServer(`probe-hollow-${value}`, { find: CREATE_RUN_AT, replace: `${CREATE_RUN_AT}      throw ${value};\n` });
    const run = runSeq(nullish, ["--seeds", "1", "--no-shrink"]);
    keep(ctx, `probe-hollow-${value}-run.txt`, run.out);
    assert.notEqual(run.status, 0, run.out);
    assert.match(run.out, new RegExp(`^  driver error: ${value}$`, "m"), `throw ${value}: the thrown value is formatted`);
    assert.doesNotMatch(run.out, /TypeError|Cannot read properties/, `throw ${value}: the formatter did not throw`);
    const [fail] = failuresOf(run);
    assert.ok(fail?.ce, run.out);
    assert.ok(fail.ce.tape.length > 1, `throw ${value}: the draws made before the throw are kept (tape ${JSON.stringify(fail.ce.tape)})`);
    assert.deepEqual(fail.ce.tape, hollowFail.ce.tape, `throw ${value}: the same draws as an Error thrown at the same place`);
    // F-020: the saved tape goes into the advertised AC-1 directory before scratch cleanup deletes it, listed in bundle.json, and the
    // copy (not the scratch file) is what replays here
    const kept = `probe-hollow-${value}-counterexample.json`;
    keep(ctx, kept, fs.readFileSync(fail.cePath, "utf8"));
    advertisedTapes.push(kept);
    const keptPath = path.join(outDir, kept);
    assert.deepEqual(readTapeLike(keptPath).map((q) => q.tape), [fail.ce.tape], `throw ${value}: the kept tape is the saved one`);
    assert.notEqual(path.dirname(fail.cePath), outDir);
    const again = runSeq(nullish, ["--tape", keptPath]);
    keep(ctx, `probe-hollow-${value}-replay.txt`, again.out);
    assert.notEqual(again.status, 0, again.out);
    assert.match(again.out, new RegExp(`^  driver error: ${value}$`, "m"), `throw ${value}: the tape replays to the same failure`);
    assert.equal(runSeq(clean, ["--tape", keptPath]).status, 0, `throw ${value}: the clean server passes the same tape`);
  }
  end();
});

t("P-1.3 the same tape against the clean server exits 0", (ctx, end) => {
  const m = mutantRun(ctx);
  const replay = runSeq(m.clean, ["--tape", m.cePath]);
  keep(ctx, "replay-clean.txt", replay.out);
  assert.equal(replay.status, 0, replay.out);
  assert.deepEqual([summaryOf(replay.out).sequences, summaryOf(replay.out).failed], [1, 0]);
  assert.ok(!/^FAIL:/m.test(replay.out));
  end();
});

// ---------- the corpus ----------
const corpusIds = (out) => [...out.matchAll(/^CORPUS (\S+) (pass|fail)$/gm)].map((x) => ({ id: x[1], result: x[2] }));
t("P-1.4 --corpus on the clean server reports exactly the corpus entries, each passing, and a corpus with one failing tape exits non-zero naming it", (ctx, end) => {
  const m = mutantRun(ctx);
  const listed = fs.readdirSync(CORPUS).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
  assert.deepEqual(listed, ["seed-1199", "seed-12684"], "the corpus directory holds the two entries the plan names");
  const clean = runSeq(m.clean, ["--corpus", CORPUS], { ids: listed });
  keep(ctx, "corpus-clean.txt", clean.out);
  assert.equal(clean.status, 0, clean.out);
  assert.deepEqual(corpusIds(clean.out).map((e) => e.id), listed);
  assert.ok(corpusIds(clean.out).every((e) => e.result === "pass"));
  assert.deepEqual([summaryOf(clean.out).sequences, summaryOf(clean.out).failed], [listed.length, 0]);
  // seed 1199 was found with this fault: its tape fails on the mutant, and only it does
  const onMutant = runSeq(m.mutant, ["--corpus", CORPUS], { ids: ["seed-12684"] });
  keep(ctx, "corpus-mutant.txt", onMutant.out);
  assert.notEqual(onMutant.status, 0);
  assert.deepEqual(corpusIds(onMutant.out), [{ id: "seed-1199", result: "fail" }, { id: "seed-12684", result: "pass" }]);
  // a fixture corpus: one passing entry of the real corpus and the known-failing counterexample
  const fixture = fresh("fixture-corpus");
  fs.copyFileSync(path.join(CORPUS, "seed-12684.json"), path.join(fixture, "seed-12684.json"));
  fs.copyFileSync(m.cePath, path.join(fixture, "known-failing.json"));
  const failing = runSeq(m.mutant, ["--corpus", fixture], { ids: ["seed-12684"] });
  keep(ctx, "corpus-fixture-mutant.txt", failing.out);
  assert.notEqual(failing.status, 0, failing.out);
  assert.deepEqual(corpusIds(failing.out), [{ id: "known-failing", result: "fail" }, { id: "seed-12684", result: "pass" }]);
  assert.match(failing.out, /^FAIL: inproc sequence seed \d+ \(tape known-failing\.json\)/m);
  // the control: the same fixture on the clean server passes entirely, so the failure came from the tape
  const control = runSeq(m.clean, ["--corpus", fixture], { ids: ["known-failing", "seed-12684"] });
  assert.equal(control.status, 0, control.out);
  assert.ok(corpusIds(control.out).every((e) => e.result === "pass") && corpusIds(control.out).length === 2);
  // an empty corpus is an error, never zero sequences passing
  const empty = runSeq(m.clean, ["--corpus", fresh("empty-corpus")], { unchecked: true });
  assert.equal(empty.status, 2, empty.out);
  assert.deepEqual(corpusIds(empty.out), []);
  // and a tape file that is not a counterexample (no tape) is refused, not run as a fresh random sequence
  const bad = fresh("bad-corpus");
  fs.writeFileSync(path.join(bad, "no-tape.json"), JSON.stringify({ gen: 1, seed: 5 }));
  const refused = runSeq(m.clean, ["--corpus", bad], { unchecked: true });
  assert.equal(refused.status, 2, refused.out);
  assert.deepEqual(corpusIds(refused.out), []);
  end();
});

t("P-1.7 a counterexample whose seed is replaced by a passing seed still fails from its tape with the same class", (ctx, end) => {
  const m = mutantRun(ctx);
  const seed = passingSeed(m.mutant, m.ce.seed);
  assert.notEqual(seed, m.ce.seed);
  // the replacement seed alone passes on the mutant
  const alone = runSeq(m.mutant, ["--seeds", String(seed)]);
  assert.equal(alone.status, 0, alone.out);
  assert.deepEqual([summaryOf(alone.out).sequences, summaryOf(alone.out).failed], [1, 0]);
  // the copy of the counterexample with only its seed field replaced
  const copy = path.join(fresh("replaced-seed"), "replaced.json");
  fs.writeFileSync(copy, JSON.stringify({ ...m.ce, seed }));
  assert.deepEqual({ ...JSON.parse(fs.readFileSync(copy, "utf8")), seed: m.ce.seed }, m.ce, "nothing but the seed differs");
  const replay = runSeq(m.mutant, ["--tape", copy]);
  keep(ctx, "replay-replaced-seed.txt", replay.out);
  assert.notEqual(replay.status, 0, replay.out);
  const again = firstFailure(replay.out);
  assert.ok(again, replay.out);
  assert.equal(again.seed, seed, "the replay ran the copy (its seed is only a label)");
  assert.equal(classOf(again.message), classOf(m.first.message));
  // F-012: runSeq already held this replay to the seed in the copy (the only sequence it completed); the control is a child that ran a
  // different passing seed, one sequence like this one, which is refused for the copy's seed
  assert.deepEqual(completedSeeds(replay.out), [seed]);
  const other = passingSeed(m.mutant, seed);
  assert.notEqual(other, seed);
  const otherRun = runSeq(m.mutant, ["--seeds", String(other)]);
  assert.equal(summaryOf(otherRun.out).sequences, summaryOf(replay.out).sequences, "the same sequence count");
  assert.throws(() => requireCompleted(otherRun.out, requestedSeeds(["--tape", copy])), new RegExp(`completed sequences \\[${other}\\], not the requested \\[${seed}\\]`));
  assert.throws(() => requireCompleted(otherRun.out, [m.ce.seed]), /refused/, "nor is it the original counterexample's seed");
  end();
});

// ---------- R-child: what a harness accepts from a child ----------
// The completed results of a TAP log: `ok`/`not ok` lines with their directive, and whether a cancellation follows.
function tapResults(text) {
  const lines = text.split("\n");
  const results = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(not )?ok (\d+) - (.*)$/);
    if (!m) continue;
    let name = m[3];
    let directive = null;
    const d = name.match(/ # (SKIP|TODO)\b.*$/i);
    if (d) { directive = d[1].toUpperCase(); name = name.slice(0, d.index); }
    let cancelled = false;
    for (let j = i + 1; j < lines.length && /^\s/.test(lines[j]); j++) if (/failureType: 'cancelledByParent'|cancelled/i.test(lines[j])) cancelled = true;
    results.push({ ok: !m[1], name, directive, cancelled });
  }
  return results;
}
// the result of the named test, only when it ran a body: not skipped, not a todo, not cancelled, and not the synthetic file entry
function requireRan(text, name) {
  const found = tapResults(text).filter((r) => r.name === name && !/\.m?js$/.test(r.name));
  if (!found.length) throw new Error(`refused: no completed result for ${JSON.stringify(name)}`);
  const bad = found.find((r) => r.directive || r.cancelled);
  if (bad) throw new Error(`refused: ${JSON.stringify(name)} is ${bad.directive ?? "cancelled"}, not a run body`);
  return found[0];
}
// a driver's output counts only with a positive count of sequences, and (for a corpus) every expected id passing
function requireSequences(out, ids = []) {
  const summary = summaryOf(out);
  if (!summary || !(summary.sequences > 0)) throw new Error("refused: the driver ran no sequence");
  for (const id of ids) if (!corpusIds(out).some((e) => e.id === id && e.result === "pass")) throw new Error(`refused: no passing result for entry ${id}`);
  return summary;
}

// ---------- (e) the receipt replay ----------
const NODE_ZERO = { find: "const nodeZero = executed === 0 && isNodeReport(text);", replace: "const nodeZero = false;" };
function trackerCopy({ nodeZeroOff }) {
  const copy = makeTrackerCopy("rt-cx-copy-");
  copies.push(copy);
  fs.cpSync(path.join(RT, "bin"), path.join(copy, "bin"), { recursive: true });
  const source = path.join(RT, "server");
  fs.cpSync(source, path.join(copy, "server"), { recursive: true, filter: (s) => s !== path.join(source, "node_modules") });
  fs.symlinkSync(path.join(source, "node_modules"), path.join(copy, "server", "node_modules"));
  if (nodeZeroOff) {
    const file = path.join(copy, "bin", "check-delta.mjs");
    const text = fs.readFileSync(file, "utf8");
    assert.equal(text.split(NODE_ZERO.find).length - 1, 1, "the nodeZero rule is found exactly once");
    fs.writeFileSync(file, text.replace(NODE_ZERO.find, () => NODE_ZERO.replace));
  }
  return copy;
}
function runSuite(copy, pbt = {}) {
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", SUITE], {
    env: childEnv({ RT_TRACKER_ROOT: copy, RT_ALLOW_TRACKER_ROOT: "1", RT_TRACKER_COPY_HANDOFF: handoffEnv(copy), ...pbt }),
    encoding: "utf8", timeout: 300000, maxBuffer: 1 << 26,
  });
  assert.ifError(r.error);
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const replayLines = (out) => [...out.matchAll(/^\s*# PBT-REPLAY (\{.*\})$/gm)].map((m) => JSON.parse(m[1]));
const FAILED_AFTER = /property (\S+) failed after (\d+) cases \(seed (-?\d+), (\d+) shrinks\)/;
const PROPERTY_TITLE = "P-6.1 P1";

let receiptState;
function receiptRun(ctx) {
  if (receiptState) return receiptState;
  const cleanCopy = trackerCopy({ nodeZeroOff: false });
  const control = runSuite(cleanCopy);
  keep(ctx, "receipt-clean-copy.tap", control.out);
  const copy = trackerCopy({ nodeZeroOff: true });
  const mutated = runSuite(copy);
  keep(ctx, "receipt-mutant.tap", mutated.out);
  const saved = replayLines(mutated.out).find((r) => r.property === "P1");
  receiptState = { cleanCopy, control, copy, mutated, saved };
  return receiptState;
}

t("P-1.5 a receipt property failing on the nodeZero-off copy prints a PBT-REPLAY line, and a fresh process replays the same property and counterexample", (ctx, end) => {
  const r = receiptRun(ctx);
  // the clean-copy control: the same suite on an unmutated copy passes, and its P1 ran its body
  assert.equal(r.control.status, 0, r.control.out);
  assert.equal(requireRan(r.control.out, PROPERTY_TITLE).ok, true);
  assert.ok(!replayLines(r.control.out).some((x) => x.property === "P1"), "no PBT-REPLAY line for P1 on the clean copy");
  // the nodeZero-off copy fails P1 and prints the replay line
  assert.notEqual(r.mutated.status, 0);
  assert.equal(requireRan(r.mutated.out, PROPERTY_TITLE).ok, false);
  assert.ok(r.saved, "a PBT-REPLAY line for P1");
  assert.ok(Number.isSafeInteger(r.saved.seed) && /^\d+(?::\d+)*$/.test(r.saved.path) && r.saved.counterexample);
  // a fresh process with that seed, path and property reports the same property and an identical counterexample
  const replay = runSuite(r.copy, { RT_PBT_SEED: String(r.saved.seed), RT_PBT_PATH: r.saved.path, RT_PBT_PROPERTY: r.saved.property });
  keep(ctx, "receipt-replay.tap", replay.out);
  assert.notEqual(replay.status, 0, replay.out);
  // the replay completed the named property's body and it failed (a TAP result, not only a diagnostic line)
  assert.equal(requireRan(replay.out, PROPERTY_TITLE).ok, false, "the replayed property completed with a failure");
  const lines = replayLines(replay.out);
  assert.equal(lines.length, 1, replay.out);
  assert.equal(lines[0].property, r.saved.property);
  assert.deepEqual(lines[0].counterexample, r.saved.counterexample);
  assert.equal(lines[0].path, r.saved.path);
  // the same replay on the clean copy has nothing to replay: the saved case passes
  const healed = runSuite(r.cleanCopy, { RT_PBT_SEED: String(r.saved.seed), RT_PBT_PATH: r.saved.path, RT_PBT_PROPERTY: r.saved.property });
  assert.equal(healed.status, 0, healed.out);
  assert.equal(requireRan(healed.out, PROPERTY_TITLE).ok, true, "the healed replay completed the property and it passed");
  assert.equal(replayLines(healed.out).length, 0);
  end();
});

t("P-1.7 with RT_PBT_NO_SHRINK=1 and the property named, the replay with RT_PBT_PATH reports the shrunk counterexample after one evaluation and the path-free one an unshrunk one", (ctx, end) => {
  const r = receiptRun(ctx);
  assert.ok(r.saved, "a PBT-REPLAY line for P1");
  const base = { RT_PBT_SEED: String(r.saved.seed), RT_PBT_PROPERTY: r.saved.property, RT_PBT_NO_SHRINK: "1" };
  const withPath = runSuite(r.copy, { ...base, RT_PBT_PATH: r.saved.path });
  const noPath = runSuite(r.copy, base);
  keep(ctx, "receipt-replay-nopath.tap", noPath.out);
  keep(ctx, "receipt-replay-nosrink-path.tap", withPath.out);
  // both replays completed the property's body and it failed
  assert.equal(requireRan(withPath.out, PROPERTY_TITLE).ok, false, "the path replay completed with a failure");
  assert.equal(requireRan(noPath.out, PROPERTY_TITLE).ok, false, "the path-free replay completed with a failure");
  // with the path: the shrunk counterexample, one evaluation, no shrinking
  assert.deepEqual(replayLines(withPath.out).map((x) => x.counterexample), [r.saved.counterexample]);
  const evaluatedWith = withPath.out.match(FAILED_AFTER);
  assert.ok(evaluatedWith, withPath.out);
  assert.deepEqual([Number(evaluatedWith[2]), Number(evaluatedWith[4])], [1, 0], "one evaluation, no shrinks");
  // without the path: the first failure of the seed, unshrunk, and a different counterexample
  const lines = replayLines(noPath.out);
  assert.equal(lines.length, 1, noPath.out);
  assert.notDeepEqual(lines[0].counterexample, r.saved.counterexample, "an unshrunk first failure differs from the shrunk one");
  assert.notEqual(lines[0].path, r.saved.path);
  const evaluatedWithout = noPath.out.match(FAILED_AFTER);
  assert.ok(evaluatedWithout, noPath.out);
  assert.equal(Number(evaluatedWithout[4]), 0, "no shrinking happened");
  // a replay that ignored the path would report the second kind; it cannot report the shrunk one under this setting
  assert.ok(Number(evaluatedWithout[2]) >= 1);
  end();
});

// ---------- (f) test-impl-seq.sh ----------
let scriptState;
function scriptRun(ctx) {
  if (scriptState) return scriptState;
  const dir = path.join(fresh("impl-seq-dir"), "run");
  const r = spawnSync("zsh", [SCRIPT], { env: childEnv({ RT_IMPL_SEQ_DIR: dir }), encoding: "utf8", timeout: 900000, maxBuffer: 1 << 26 });
  assert.ifError(r.error);
  keep(ctx, "test-impl-seq.txt", `${r.stdout}${r.stderr}`);
  scriptState = { status: r.status, out: `${r.stdout}${r.stderr}`, dir };
  scriptState.drivers = requireScriptSequences(dir);
  return scriptState;
}
const passedLines = (out) => [...out.matchAll(/^PASS: (.*)$/gm)].map((m) => m[1]);
// The script's drivers write their own output beside its run directory (seq-out/): each file goes through requireSequences, the corpus
// driver with its two expected ids, and every kind of driver the script starts must have written one. F-018: every file is credited for
// the sequences its own COMPLETED record names, exactly: the pinned-seed children the two seeds, a real-server child (real-<seed>.txt) its
// seed, the corpus child its entries in directory order, and the numbered slices (inproc-k, gen2-k) the consecutive seeds from 1 with as
// many as their summary counts. -> the files checked
const SCRIPT_SEEDS = [12684, 1199];
const SCRIPT_DRIVERS = ["inproc-", "seeds.txt", "real-", "gen2-", "corpus.txt"];
function requireScriptSequences(runDir) {
  const outDir = path.join(fs.realpathSync(runDir), "seq-out");
  const names = fs.readdirSync(outDir).sort();
  for (const kind of SCRIPT_DRIVERS) if (!names.some((n) => n.startsWith(kind))) throw new Error(`refused: no ${kind} driver output in ${outDir}`);
  const corpus = corpusSelection(CORPUS);
  const slices = { "inproc-": [], "gen2-": [] };
  for (const n of names) {
    const text = fs.readFileSync(path.join(outDir, n), "utf8");
    requireSequences(text, n === "corpus.txt" ? ["seed-1199", "seed-12684"] : []);
    const slice = n.match(/^(inproc-|gen2-)(\d+)\.txt$/);
    const real = n.match(/^real-(\d+)\.txt$/);
    if (slice) slices[slice[1]].push({ index: Number(slice[2]), text });
    else if (real) {
      requireCompleted(text, [Number(real[1])]);
      // F-001: the seed and the count do not show where the child ran; its own summary's mode does
      const mode = summaryOf(text)?.mode;
      if (mode !== "real") throw new Error(`refused: ${n} reports mode ${JSON.stringify(mode)}, not "real"`);
    }
    else if (n === "seeds.txt" || n === "seed-ids.txt") requireCompleted(text, SCRIPT_SEEDS);
    else if (n === "corpus.txt") requireCompleted(text, corpus.map((e) => e.seed), corpus.map((e) => e.id));
  }
  for (const files of Object.values(slices)) {
    let next = 1;
    for (const { text } of files.sort((x, y) => x.index - y.index)) {
      const count = summaryOf(text)?.sequences;
      requireCompleted(text, Array.from({ length: count }, (_, i) => next + i));
      next += count;
    }
  }
  return names;
}

t("P-1.6 test-impl-seq.sh run with a private RT_IMPL_SEQ_DIR reports 0 failed", (ctx, end) => {
  const s = scriptRun(ctx);
  assert.match(s.out, /^\d+ passed, 0 failed$/m, s.out.slice(-3000));
  assert.equal(s.status, 0);
  assert.ok(passedLines(s.out).length >= 60, `${passedLines(s.out).length} checks passed`);
  const real = fs.realpathSync(s.dir);
  assert.ok(fs.existsSync(path.join(real, "seq-out", "inproc-0.txt")) && fs.existsSync(path.join(real, "seq-out", "gen2-0.txt")) && fs.existsSync(path.join(real, "seq-out", "corpus.txt")), "the run's files are in the private directory");
  assert.ok(passedLines(s.out).some((n) => /^RT_IMPL_SEQ_DIR: /.test(n)));
  assert.ok(passedLines(s.out).some((n) => /^generator 2 exercised: pause: paused \(\d+ times\)$/.test(n)));
  assert.ok(passedLines(s.out).some((n) => /^the corpus replay: .*\(2 entries\)$/.test(n)));
  end();
});

// the check lines of a shell file: [{name, want, line}] for each line that starts `check "name" want`
function checkLines(text) {
  return text.split("\n").flatMap((line) => {
    const m = line.match(/^\s*check "((?:[^"\\]|\\.)*)" ('[^']*'|"(?:[^"\\]|\\.)*")/);
    return m ? [{ name: m[1], want: m[2], line }] : [];
  });
}
const SEQ_LINE = /impl-seq\.mjs/;
const BASE_GLOBS = /\$SEQOUT\/(?:inproc-|seeds\.txt|real-)/;
const OUT_LINES = ["OUT=$(cat $SEQOUT/inproc-*.txt)", "OUT=$(cat $SEQOUT/seeds.txt)", "OUT=$(cat $SEQOUT/real-*.txt)"];
// What the edited file must still hold of the base file, and how the new drivers must be kept apart. Returns the problems found.
function baseProblems(baseText, currentText) {
  const problems = [];
  const baseLines = baseText.split("\n");
  const cur = currentText.split("\n");
  const code = (l) => l.trim() && !/^\s*#/.test(l);
  // every base check line: name and want string, verbatim
  const curChecks = checkLines(currentText);
  for (const c of checkLines(baseText)) if (!curChecks.some((x) => x.line === c.line)) problems.push(`base check missing or changed: ${c.line.slice(0, 120)}`);
  // no new check takes a base check's name
  for (const c of checkLines(baseText)) {
    const n = curChecks.filter((x) => x.name === c.name).length, was = checkLines(baseText).filter((x) => x.name === c.name).length;
    if (n > was) problems.push(`a new check reuses the base name: ${c.name.slice(0, 100)}`);
  }
  // the base impl-seq invocations (the --from/--count slices, --seeds 12684,1199, the real-server runs), verbatim and without --tape/--corpus/--gen
  const invocations = baseLines.filter((l) => SEQ_LINE.test(l) && code(l));
  if (invocations.length < 3) problems.push("the base file's invocation lines were not found");
  for (const l of invocations) {
    if (!cur.includes(l)) problems.push(`base invocation missing or changed: ${l.trim().slice(0, 140)}`);
    if (/--(?:tape|corpus|gen)\b/.test(l)) problems.push(`a base invocation carries --tape, --corpus or --gen: ${l.trim().slice(0, 100)}`);
  }
  if (!invocations.some((l) => l.includes("--seeds 12684,1199"))) problems.push("the base --seeds 12684,1199 line was not found");
  // the three output lines the generator-1 gates read
  for (const l of OUT_LINES) if (!baseLines.includes(l) || !cur.includes(l)) problems.push(`output line missing: ${l}`);
  // every other code line of the base file is still there, in order (an edit adds lines, it does not replace the file)
  // The one base line that may change is the check function's definition, and only in its PASS output: it prints the want string under
  // the name (the runtime inventory of P-1.8 compares it). The comparison and the FAIL output stay as they were.
  const PASS_OLD = 'print "PASS: $1"';
  const PASS_NEW = 'print "PASS: $1\\n  want: $2"';
  const defs = baseLines.filter((l) => l.startsWith("check() {"));
  if (defs.length !== 1 || !defs[0].includes(PASS_OLD)) problems.push("the base check() definition was not found");
  else if (!cur.includes(defs[0].replace(PASS_OLD, PASS_NEW))) problems.push(`the check() definition changed beyond its PASS output: ${cur.find((l) => l.startsWith("check() {"))?.slice(0, 160)}`);
  let at = 0;
  for (const l of baseLines.filter((x) => code(x) && !x.startsWith("check() {"))) {
    const i = cur.indexOf(l, at);
    if (i < 0) problems.push(`base line missing or out of order: ${l.trim().slice(0, 140)}`);
    else at = i + 1;
  }
  // every driver started with --gen 2 or --corpus or --tape writes outside the base globs, to gen2-*.txt or corpus.txt
  const newDrivers = cur.filter((l) => SEQ_LINE.test(l) && code(l) && !baseLines.includes(l));
  for (const l of newDrivers) {
    const target = [...l.matchAll(/>\s*(\$SEQOUT\/\S+)/g)].at(-1)?.[1] ?? "";
    if (BASE_GLOBS.test(target)) problems.push(`a new driver writes where a generator-1 gate reads: ${l.trim().slice(0, 140)}`);
    if (/--gen 2/.test(l) && !/\$SEQOUT\/gen2-[^/\s]*\.txt$/.test(target)) problems.push(`a generator-2 driver does not write to gen2-*.txt: ${l.trim().slice(0, 140)}`);
    if (/--corpus/.test(l) && !/\$SEQOUT\/corpus\.txt$/.test(target)) problems.push(`a corpus driver does not write to corpus.txt: ${l.trim().slice(0, 140)}`);
    if (/--tape/.test(l)) problems.push(`a tape driver is not expected here: ${l.trim().slice(0, 100)}`);
  }
  if (!newDrivers.some((l) => /--gen 2/.test(l))) problems.push("no generator-2 driver");
  if (!newDrivers.some((l) => /--corpus/.test(l))) problems.push("no corpus driver");
  const names = curChecks.map((c) => c.name);
  const baseNames = new Set(checkLines(baseText).map((c) => c.name));
  for (const [what, re] of [["a corpus replay check", /corpus replay/], ["a generator-2 check", /^generator 2/], ["an RT_IMPL_SEQ_DIR check", /RT_IMPL_SEQ_DIR/]]) {
    if (!names.some((n) => re.test(n) && !baseNames.has(n))) problems.push(`no new ${what}`);
  }
  return problems;
}

t("P-1.6 every base check line, impl-seq invocation line and OUT= line is still in the edited test-impl-seq.sh, and the new drivers write outside the generator-1 globs", (ctx, end) => {
  const base = fs.readFileSync(BASE_SCRIPT, "utf8");
  const current = fs.readFileSync(SCRIPT, "utf8");
  assert.deepEqual(baseProblems(base, current), []);
  // the base file is what the plan says it is: the checks it names are in it
  const names = checkLines(base).map((c) => c.name);
  for (const need of ["the seeds that found a defect pass", "most of them reach close_impl_run complete on impl_status.next alone", "…and some end at the wave cap", "exercised: $want (${n:-0} times)", "…and runs reach complete through the real gate run"]) assert.ok(names.includes(need), need);
  assert.ok(base.includes("--seeds 12684,1199") && base.includes("--from $from --count $count") && OUT_LINES.every((l) => base.includes(l)));
  end();
});

t("P-1.6 the base-file comparison refuses a removed check, a changed threshold, a tape on a base line, a shared output file, a reused name and a removed OUT= line", (ctx, end) => {
  const base = fs.readFileSync(BASE_SCRIPT, "utf8");
  const current = fs.readFileSync(SCRIPT, "utf8");
  assert.deepEqual(baseProblems(base, current), [], "the control: the real file passes");
  const without = (needle) => current.split("\n").filter((l) => !l.includes(needle)).join("\n");
  const cases = {
    "a base check removed": without('check "…and some end at the wave cap"'),
    "a threshold changed": current.replace("INPROC * 8", "INPROC * 7"),
    "a want string changed": current.replace('"\\"sequences\\":2,\\"failed\\":0,"', '"\\"sequences\\":1,\\"failed\\":0,"').replace("'\"sequences\":2,\"failed\":0,'", "'\"sequences\":1,\"failed\":0,'"),
    "the --seeds 12684,1199 run replaced": current.replace("--seeds 12684,1199", "--tape x.json"),
    "--corpus on a base invocation": current.replace("--mode inproc --seeds 12684,1199", "--mode inproc --corpus $TD/corpus/impl-seq --seeds 12684,1199"),
    "--gen on a base slice": current.replace("--mode inproc --from $from --count $count > $SEQOUT/inproc-$k.txt", "--mode inproc --gen 2 --from $from --count $count > $SEQOUT/inproc-$k.txt"),
    "generator 2 writing where the generator-1 gate reads": current.replace("> $SEQOUT/gen2-$k.txt", "> $SEQOUT/inproc-g2-$k.txt"),
    "the corpus driver writing to seeds.txt": current.replace("> $SEQOUT/corpus.txt", "> $SEQOUT/seeds.txt"),
    "a base OUT= line removed": without("OUT=$(cat $SEQOUT/seeds.txt)"),
    "a base check name reused": `${current}\ncheck "…and some end at the wave cap" 'yes' "yes"\n`,
    "the check() comparison changed": current.replace('[[ "$3" == *"$2"* ]]', '[[ "$3" != "" ]]'),
    "the check() definition reverted to a bare PASS name": current.replace('print "PASS: $1\\n  want: $2"', 'print "PASS: $1"'),
    "the exercised loop removed": current.replace('check "exercised: $want (${n:-0} times)"', "true"),
    "the generator-2 driver removed": without("--gen 2 --from"),
  };
  for (const [what, text] of Object.entries(cases)) {
    assert.notEqual(text, current, `${what}: the control text differs from the file`);
    assert.notDeepEqual(baseProblems(base, text), [], `${what}: the comparison accepted it`);
  }
  end();
});

// ---------- (g2) the base runtime inventory ----------
// Every `PASS:` name of the inventory (the base run) must be a PASS in the current run, printed with the same want string the base
// file's check line gives it. A passing check prints `PASS: <name>` and `  want: <want>` (the check function's PASS output). The inventory
// holds the base names; their want strings are the base file's check lines, with the shell variables of a default run filled in.
const passedChecks = (out) => [...out.matchAll(/^PASS: (.*)\n  want: (.*)$/gm)].map((m) => ({ name: m[1], want: m[2] }));
// the want a base check line passes, as the shell hands it to check (a default run: INPROC=400, three real-server seeds)
function baseWant(raw) {
  if (raw.startsWith("'")) return raw.slice(1, -1);
  return raw.slice(1, -1).replace(/\\"/g, '"').replace("$INPROC", "400").replace("${#REAL}", "3");
}
// the want of each inventory name: an exercised: name is the loop's check, whose name carries the COVER item
function wantsOf(baseText, names) {
  const checks = checkLines(baseText);
  return names.map((name) => {
    const c = checks.find((x) => x.name === name) ?? (name.startsWith("exercised: ") ? checks.find((x) => x.name === "exercised: $want (${n:-0} times)") : null);
    return { name, want: c ? baseWant(c.want) : null };
  });
}
function inventoryProblems(inventoryText, baseText, runOut) {
  const names = inventoryText.split("\n").filter((l) => l.startsWith("PASS: ")).map((l) => l.slice(6));
  const problems = [];
  if (!names.length) problems.push("the inventory holds no PASS name");
  const passed = passedChecks(runOut);
  for (const { name, want } of wantsOf(baseText, names)) {
    if (want === null) problems.push(`no base check line gives a want string for: ${name.slice(0, 140)}`);
    else if (!passed.some((p) => p.name === name && p.want === want)) problems.push(`not reported as PASS with the want ${JSON.stringify(want)} in the current run: ${name.slice(0, 140)}`);
  }
  return problems;
}

t("P-1.8 every base PASS name of test-impl-seq.sh, each exercised: COVER item included, passes in the current run with the same want string", (ctx, end) => {
  const inventory = fs.readFileSync(BASE_INVENTORY, "utf8");
  assert.match(inventory.split("\n")[0], /^# .*4c6a4fb02c5a804b6c793c3cd09aaa67c4112637.*RT_ONLY=impl-seq zsh .*run-all\.sh/, "the first line records the command and the base SHA");
  const names = inventory.split("\n").filter((l) => l.startsWith("PASS: ")).map((l) => l.slice(6));
  const exercised = names.filter((n) => n.startsWith("exercised: "));
  // the COVER items of the base want list: the inventory has one exercised: name for each, and the golden base file lists them
  const base = fs.readFileSync(BASE_SCRIPT, "utf8");
  const wantList = base.slice(base.indexOf("for want in"), base.indexOf("; do\n", base.indexOf("for want in")));
  const items = [...wantList.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
  assert.equal(items.length, 52);
  assert.equal(exercised.length, items.length);
  for (const item of items) assert.ok(exercised.some((n) => n.startsWith(`exercised: ${item} (`)), `the inventory has the COVER item ${item}`);
  const s = scriptRun(ctx);
  // the want string of an exercised item is the base loop's `yes`, and the name carries the COVER item with a positive count
  const passed = passedChecks(s.out);
  for (const item of items) assert.ok(passed.some((p) => p.want === "yes" && new RegExp(`^exercised: ${item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\([1-9]\\d* times\\)$`).test(p.name)), `current run: ${item}`);
  // the base file's want strings are what the current run printed: the threshold check and the sequence counts included
  const wants = wantsOf(base, names);
  assert.ok(wants.every((w) => w.want !== null), "every inventory name has a base check line");
  assert.ok(wants.some((w) => w.want === '"sequences":400,"failed":0,') && wants.some((w) => w.want === '"sequences":3,"failed":0,') && wants.some((w) => w.want === '"sequences":2,"failed":0,'));
  assert.deepEqual(inventoryProblems(inventory, base, s.out), []);
  end();
});

t("P-1.8 the inventory comparison refuses a missing name, a name that only failed, a changed count, a changed want string and an empty inventory", (ctx, end) => {
  const inventory = fs.readFileSync(BASE_INVENTORY, "utf8");
  const base = fs.readFileSync(BASE_SCRIPT, "utf8");
  const s = scriptRun(ctx);
  assert.deepEqual(inventoryProblems(inventory, base, s.out), [], "the control: the current run passes");
  const victim = passedLines(s.out).find((n) => n.startsWith("exercised: attest: FIXED"));
  assert.ok(victim);
  const lines = s.out.split("\n");
  const drop = lines.filter((l) => l !== `PASS: ${victim}`).join("\n");
  assert.notDeepEqual(inventoryProblems(inventory, base, drop), [], "a removed exercised: name");
  const failed = lines.map((l) => (l === `PASS: ${victim}` ? `FAIL: ${victim}` : l)).join("\n");
  assert.notDeepEqual(inventoryProblems(inventory, base, failed), [], "a name that only failed");
  const recount = lines.map((l) => l.replace(/^PASS: exercised: attest: FIXED \(\d+ times\)$/, "PASS: exercised: attest: FIXED (0 times)")).join("\n");
  assert.notDeepEqual(inventoryProblems(inventory, base, recount), [], "a changed count");
  // a changed want string: the same names, passing, with a different value compared (the sequence count, an exercised item's `yes`)
  const wantChanged = (name, from, to) => lines.map((l, i) => (lines[i - 1] === `PASS: ${name}` && l === `  want: ${from}` ? `  want: ${to}` : l)).join("\n");
  const firstName = passedChecks(s.out).find((p) => p.want === '"sequences":400,"failed":0,').name;
  const changedCount = wantChanged(firstName, '"sequences":400,"failed":0,', '"sequences":1,"failed":0,');
  assert.notEqual(changedCount, s.out, "the control text differs");
  assert.notDeepEqual(inventoryProblems(inventory, base, changedCount), [], "a changed sequence-count want string");
  const changedYes = wantChanged(victim, "yes", "no");
  assert.notEqual(changedYes, s.out, "the control text differs");
  assert.notDeepEqual(inventoryProblems(inventory, base, changedYes), [], "a changed exercised: want string");
  assert.notDeepEqual(inventoryProblems("# only a header\n", base, s.out), [], "an empty inventory");
  end();
});

// ---------- P-1.9 ----------
// A second, complete, marked checkout copy that gives a different, detectable result than this checkout: its check-delta has the nodeZero
// rule off (the receipt property P1 fails there) and its server has the fault of seed 1199 (test-impl-seq.sh fails there, on the 1199
// checks and nothing else). It is a full copy of the tracker (bin, server, companions, hooks, docs and the whole test directory with
// its helpers, fixtures and corpus; only node_modules directories are linked), so it runs: a child that used it would report the fault.
function otherCheckout() {
  const other = trackerCopy({ nodeZeroOff: true });
  const file = path.join(other, "server", FAULT.file);
  const text = fs.readFileSync(file, "utf8");
  assert.equal(text.split(FAULT.find).length - 1, 1, "the fault's source text is found exactly once");
  fs.writeFileSync(file, text.replace(FAULT.find, () => FAULT.replace));
  for (const name of fs.readdirSync(RT)) {
    if (name === "bin" || name === "server") continue; // trackerCopy made these (with the mutations)
    const from = path.join(RT, name);
    const nested = path.join(from, "node_modules");
    fs.cpSync(from, path.join(other, name), { recursive: true, filter: (s) => s !== nested });
    if (fs.existsSync(nested)) fs.symlinkSync(nested, path.join(other, name, "node_modules"));
  }
  return other;
}

t("P-1.9 a child started with an inherited RT_TD or RT_TRACKER_ROOT pointing at another working checkout still runs against the test's own checkout", (ctx, end) => {
  const other = otherCheckout();
  // the pollution is passed through childEnv's `extra`, on top of the scrub; the scrubbed child is built from a source that carries it
  const pollution = {
    RT_TD: path.join(other, "test"), RT_TRACKER_ROOT: other, RT_ALLOW_TRACKER_ROOT: "1", RT_TRACKER_COPY_HANDOFF: handoffEnv(other),
    RT_PBT_SEED: "7", RT_PBT_RUNS: "3", RT_PBT_PATH: "1:2", RT_PBT_PROPERTY: "nothing", RT_PBT_NO_SHRINK: "1", RT_S01_OUT: other, NODE_TEST_CONTEXT: "child-v8",
  };
  const polluted = (more = {}) => childEnv({ ...pollution, ...more });
  const scrubbed = (more = {}) => childEnv(more, { ...process.env, ...pollution });
  for (const k of Object.keys(pollution)) {
    assert.equal(polluted()[k], pollution[k], `${k} reaches the polluted control child`);
    assert.ok(!(k in scrubbed()), `${k} is scrubbed`);
  }
  // node: the runner's tracker root. The polluted child resolves the other checkout, the scrubbed one this checkout.
  const probe = (env) => spawnSync(process.execPath, ["--input-type=module", "-e", `import { trackerRoot } from ${JSON.stringify(PBT_URL)}; console.log(trackerRoot());`], { env, encoding: "utf8" });
  const ranOther = probe(polluted());
  assert.equal(ranOther.status, 0, ranOther.stderr);
  assert.equal(ranOther.stdout.trim(), other, "the control: the inherited override sends the child to the other checkout");
  assert.notEqual(other, RT);
  const own = probe(scrubbed());
  assert.equal(own.status, 0, own.stderr);
  assert.equal(own.stdout.trim(), RT);
  // the property suite: against the other checkout (nodeZero off) P1 completes with a failure, against this one it completes and passes
  const suite = (env) => {
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", SUITE], { env, encoding: "utf8", timeout: 300000, maxBuffer: 1 << 26 });
    assert.ifError(r.error);
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  // (only the tracker pollution here: an inherited NODE_TEST_CONTEXT would make the child print no TAP at all, and RT_PBT_* would pin another run)
  const trackerOnly = { RT_TD: pollution.RT_TD, RT_TRACKER_ROOT: other, RT_ALLOW_TRACKER_ROOT: "1", RT_TRACKER_COPY_HANDOFF: pollution.RT_TRACKER_COPY_HANDOFF };
  const suiteOther = suite(childEnv(trackerOnly));
  keep(ctx, "p19-suite-polluted.tap", suiteOther.out);
  assert.equal(requireRan(suiteOther.out, PROPERTY_TITLE).ok, false, "the control: the other checkout's P1 fails");
  const suiteOwn = suite(scrubbed());
  keep(ctx, "p19-suite-scrubbed.tap", suiteOwn.out);
  assert.equal(requireRan(suiteOwn.out, PROPERTY_TITLE).ok, true, suiteOwn.out.slice(-2000));
  // the script: RT_TD at the other checkout runs its (faulted) server and fails; the scrubbed child runs this checkout and passes
  const script = (env) => {
    const runDir = path.join(fresh("p19"), "run");
    const r = spawnSync("zsh", [SCRIPT], { env: { ...env, RT_IMPL_SEQ_DIR: runDir }, encoding: "utf8", timeout: 600000, maxBuffer: 1 << 26 });
    return Object.assign(r, { runDir });
  };
  const sent = script(polluted());
  assert.notEqual(sent.status, 0, "the control: RT_TD at the other checkout runs that checkout's server");
  assert.match(sent.stdout, /^\d+ passed, [1-9]\d* failed$/m, sent.stdout.slice(-2000));
  // the other checkout ran, and failed for its fault: the 1199 signature (a merge taking the branch of a closed task) is in its output,
  // seed 12684 still replays there and seed 1199 does not, and nothing failed to load. The scrubbed child below shows none of it.
  const FAULT_SIGNATURE = /the merge takes branch \S+ of closed task T-\d+/;
  assert.match(sent.stdout, FAULT_SIGNATURE, "the control: the other checkout's server fault shows in its run");
  assert.match(sent.stdout, /^FAIL: the corpus replay names exactly the entries of the directory: seed-1199 seed-12684 $\n  want: seed-1199 seed-12684 $\n  got: seed-12684 $/m, "the control: the other checkout replays seed-12684 and fails seed-1199");
  assert.doesNotMatch(sent.stdout, /Cannot find module|ERR_MODULE_NOT_FOUND|ENOENT|SyntaxError|command not found/, "the other checkout loaded and ran: its failure is its fault, not a broken copy");
  const mine = script(scrubbed());
  keep(ctx, "p19-script-scrubbed.txt", mine.stdout);
  assert.ok(requireScriptSequences(mine.runDir).length >= 5, "the scrubbed child's drivers each ran sequences");
  assert.match(mine.stdout, /^\d+ passed, 0 failed$/m, mine.stdout.slice(-2000));
  assert.doesNotMatch(mine.stdout, FAULT_SIGNATURE, "the scrubbed child shows none of the other checkout's fault: it ran this checkout");
  assert.equal(mine.status, 0);
  end();
});

// ---------- F-018: child output the harness is shown in a control ----------
const SUMMARY_LINE = (sequences, failed = 0, mode = "inproc") => `SUMMARY ${JSON.stringify({ mode, sequences, failed, steps: 0, calls: 0 })}`;
const COMPLETED_LINE = (seeds, entries) => `COMPLETED ${JSON.stringify({ seeds, ...(entries ? { entries } : {}) })}`;
const FAIL_BLOCK = (seed) => [`FAIL: inproc sequence seed ${seed} (3 steps, 4 calls)`, "  the merge takes branch b of closed task T-1"];
// the text of a driver that ran `seeds` (a corpus run names its entries too): CORPUS lines, the completion record, the summary
const driverOut = (seeds, { entries, sequences = seeds.length, mode = "inproc" } = {}) => [...(entries ?? []).map((e) => `CORPUS ${e} pass`), COMPLETED_LINE(seeds, entries), SUMMARY_LINE(sequences, 0, mode)].join("\n") + "\n";
// a child written as a bash script: it prints its lines and nothing else (the generated shell child of a script run)
function bashChild(lines) {
  const file = path.join(fresh("bash-child"), "child.sh");
  fs.writeFileSync(file, `#!/bin/bash\nprintf '%s\\n' ${lines.map((l) => `'${l}'`).join(" ")}\n`);
  const r = spawnSync("bash", [file], { env: childEnv(), encoding: "utf8" });
  assert.ifError(r.error);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
// a script run directory whose seq-out files each come from a bash child; `files` maps a name to its lines (null drops the file)
function fakeScriptRun(files = {}) {
  const corpus = corpusSelection(CORPUS);
  const lines = (text) => text.split("\n").filter(Boolean);
  const all = {
    "inproc-0.txt": lines(driverOut([1, 2])), "inproc-1.txt": lines(driverOut([3, 4])),
    "seeds.txt": lines(driverOut(SCRIPT_SEEDS)), "seed-ids.txt": lines(driverOut(SCRIPT_SEEDS)),
    "real-5081.txt": lines(driverOut([5081], { mode: "real" })), "gen2-0.txt": lines(driverOut([1, 2])),
    "corpus.txt": lines(driverOut(corpus.map((e) => e.seed), { entries: corpus.map((e) => e.id) })), ...files,
  };
  const dir = fresh("fake-script-run");
  fs.mkdirSync(path.join(dir, "seq-out"));
  for (const [name, body] of Object.entries(all)) if (body) fs.writeFileSync(path.join(dir, "seq-out", name), bashChild(body));
  return dir;
}

t("P-1.9 the harness refuses a child that inherits NODE_TEST_CONTEXT, selects zero tests or sequences, or reports the name only as skipped or a bodyless todo", (ctx, end) => {
  const dir = fresh("child-fixture");
  const NAME = "P-1.9 fixture test";
  const write = (file, body) => fs.writeFileSync(path.join(dir, file), `import { test } from "node:test";\n${body}\n`);
  write("ran.test.mjs", `test(${JSON.stringify(NAME)}, () => {});`);
  write("skipped.test.mjs", `test.skip(${JSON.stringify(NAME)}, () => {});`);
  write("todo.test.mjs", `test.todo(${JSON.stringify(NAME)});`);
  const child = (file, { env = childEnv(), args = [] } = {}) => spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...args, file], { cwd: dir, env, encoding: "utf8" });
  // the positive control: a child that ran its body is accepted
  const ran = child("ran.test.mjs");
  assert.equal(ran.status, 0);
  assert.equal(requireRan(ran.stdout, NAME).ok, true);
  // NODE_TEST_CONTEXT inherited: the child prints no TAP and exits 0
  const inherited = child("ran.test.mjs", { env: { ...childEnv(), NODE_TEST_CONTEXT: "child-v8" } });
  assert.equal(inherited.status, 0);
  assert.throws(() => requireRan(inherited.stdout, NAME), /refused: no completed result/);
  // zero tests selected
  const none = child("ran.test.mjs", { args: ["--test-name-pattern", "^matches nothing$"] });
  assert.throws(() => requireRan(none.stdout, NAME), /refused/);
  // the expected name registered as a skip, and as a bodyless todo
  const skipped = child("skipped.test.mjs");
  assert.match(skipped.stdout, /# SKIP/);
  assert.throws(() => requireRan(skipped.stdout, NAME), /is SKIP/);
  const todo = child("todo.test.mjs");
  assert.match(todo.stdout, /# TODO/);
  assert.throws(() => requireRan(todo.stdout, NAME), /is TODO/);
  // the synthetic file entry is not a result for the name
  assert.throws(() => requireRan("ok 1 - /x/ran.test.mjs\n", "/x/ran.test.mjs"), /refused/);
  // the same for a driver: zero sequences are refused, a corpus entry that did not pass is refused, a positive count is accepted
  const clean = serverCopy("p19-clean");
  const good = runSeq(clean, ["--seeds", "1,2"]);
  assert.equal(requireSequences(good.out).sequences, 2);
  assert.throws(() => runSeq(clean, ["--from", "1", "--count", "0"]), /ran no sequence/, "the real child-result path refuses a driver that ran nothing");
  const zero = runSeq(clean, ["--from", "1", "--count", "0"], { unchecked: true });
  assert.throws(() => requireSequences(zero.out), /ran no sequence/);
  const corpus = runSeq(clean, ["--corpus", CORPUS], { ids: ["seed-1199", "seed-12684"] });
  assert.equal(requireSequences(corpus.out, ["seed-1199", "seed-12684"]).sequences, 2);
  assert.throws(() => requireSequences(corpus.out, ["seed-1199", "seed-99999"]), /no passing result for entry seed-99999/);
  assert.throws(() => requireSequences("", []), /ran no sequence/);
  // the controls on the real child-result path: a child that exits 0 with a clean summary that counts zero sequences (or lists none of the
  // expected entries) is refused by runSeq itself, and the same child with a positive count is accepted
  const stubDriver = (name, lines) => {
    const file = path.join(fresh("stub-driver"), name);
    fs.writeFileSync(file, `${lines.map((l) => `console.log(${JSON.stringify(l)});`).join("\n")}\n`);
    return file;
  };
  const SUMMARY = SUMMARY_LINE;
  const hollow = stubDriver("hollow.mjs", [SUMMARY(0)]);
  assert.throws(() => runSeq(clean, ["--seeds", "1"], { script: hollow }), /ran no sequence/, "a clean zero-sequence child is refused");
  assert.throws(() => runSeq(clean, ["--corpus", CORPUS], { script: hollow, ids: ["seed-12684"] }), /ran no sequence/);
  const countOnly = stubDriver("count-only.mjs", [SUMMARY(2)]);
  assert.throws(() => runSeq(clean, ["--seeds", "1,2"], { script: countOnly }), /completed sequences \[\], not the requested \[1,2\]/, "F-012: a child that prints only a positive count is refused");
  const named = stubDriver("named.mjs", [COMPLETED_LINE([1, 2]), SUMMARY(2)]);
  assert.equal(runSeq(clean, ["--seeds", "1,2"], { script: named }).status, 0, "the same child naming the requested seeds is accepted");
  // F-012 control: the same count, other (passing) seeds
  const wrongSeeds = stubDriver("wrong-seeds.mjs", [COMPLETED_LINE([3, 4]), SUMMARY(2)]);
  assert.throws(() => runSeq(clean, ["--seeds", "1,2"], { script: wrongSeeds }), /completed sequences \[3,4\], not the requested \[1,2\]/, "a child that ran two other passing seeds is refused");
  assert.throws(() => runSeq(clean, ["--from", "5", "--count", "2"], { script: wrongSeeds }), /not the requested \[5,6\]/, "the --from/--count selection is held to its seeds too");
  assert.equal(runSeq(clean, ["--from", "3", "--count", "2"], { script: wrongSeeds }).status, 0, "the control: the same child on the seeds it did run");
  const realClean = runSeq(clean, ["--seeds", "3,4"]);
  assert.deepEqual(completedSeeds(realClean.out), [3, 4], "the real driver names the seeds it completed");
  assert.throws(() => runSeq(clean, ["--corpus", CORPUS], { script: countOnly, ids: ["seed-12684"] }), /no passing result for entry seed-12684/, "a count without the expected corpus entry is refused");
  // the same for the script's seq-out files: a directory whose corpus driver wrote a clean zero-sequence summary is refused
  const fakeRun = fakeScriptRun();
  assert.equal(requireScriptSequences(fakeRun).length, 7, "the control: every driver wrote its own completion record");
  const seqOut = (name) => path.join(fakeRun, "seq-out", name);
  // F-012: the pinned-seed file with the same count but other seeds, or with no seed identities at all, is refused
  fs.writeFileSync(seqOut("seeds.txt"), driverOut([3, 4]));
  assert.throws(() => requireScriptSequences(fakeRun), /completed sequences \[3,4\], not the requested \[12684,1199\]/, "the shell's seeds child with two other passing seeds is refused");
  fs.writeFileSync(seqOut("seeds.txt"), `${SUMMARY(2)}\n`);
  assert.throws(() => requireScriptSequences(fakeRun), /completed sequences \[\], not the requested \[12684,1199\]/, "a count alone is refused on the shell path");
  fs.writeFileSync(seqOut("seeds.txt"), driverOut(SCRIPT_SEEDS));
  fs.writeFileSync(seqOut("gen2-0.txt"), `${SUMMARY(0)}\n`);
  assert.throws(() => requireScriptSequences(fakeRun), /ran no sequence/);
  fs.rmSync(seqOut("gen2-0.txt"));
  assert.throws(() => requireScriptSequences(fakeRun), /no gen2- driver output/);
  // the contract of impl_status.next[]: an advertised call that is refused is a failure. Known issue KI-6 (a paused run that advertised
  // the compound reset_lane-then-assign_lane_iteration hint and refused its assign half with "is paused") was the one tolerated path, taken
  // by seed 45 of generator 2. A paused run no longer advertises that hint, so the seed passes on the clean server without reporting KI-6.
  const ki6 = runSeq(clean, ["--gen", "2", "--seeds", "45"]);
  keep(ctx, "p19-ki6-clean.txt", ki6.out);
  assert.equal(ki6.status, 0, ki6.out);
  assert.doesNotMatch(ki6.out, /^KNOWN ISSUE KI-6 /m);
  assert.doesNotMatch(ki6.out, /^COVER +\d+ +known issue KI-6: /m);
  // the control: a stub in which a paused run still advertises another call it refuses (open_wave_gate is dropped from the server's
  // list of calls a paused run leaves out of next[], kept in orchestration.mjs) makes the driver fail, naming the refused call; the same
  // seeds pass on the clean copy
  const stub = serverCopy("p19-stub");
  const stubFile = path.join(stub, "orchestration.mjs");
  const stubText = fs.readFileSync(stubFile, "utf8");
  const LIST = "|assign_wave_merge|retry_wave_verification|open_wave_gate|route_wave)";
  assert.equal(stubText.split(LIST).length - 1, 1, "the paused-refuses list is found exactly once");
  fs.writeFileSync(stubFile, stubText.replace(LIST, () => "|assign_wave_merge|retry_wave_verification|route_wave)"));
  const stubbed = runSeq(stub, ["--gen", "2", "--from", "1", "--count", "40", "--no-shrink"]);
  keep(ctx, "p19-ki6-stub.txt", stubbed.out);
  assert.notEqual(stubbed.status, 0, stubbed.out);
  assert.match(stubbed.out, /^ {2}open_wave_gate was refused: .* is paused/m);
  const unstubbed = runSeq(clean, ["--gen", "2", "--from", "1", "--count", "40", "--no-shrink"]);
  assert.equal(unstubbed.status, 0, unstubbed.out.slice(-2000));
  end();
});

// F-018: a seeded receipt counts only for the exact sequences its credited child ran, judged from that child's own COMPLETED record.
// Each path gets the two controls, both refused: a failed seed repeated (two FAIL blocks for one seed, a summary counting 2) and the same
// count of sequences with another seed (5084 completed where 5081 was requested).
const TITLE_RECEIPT = "P-1.9 a seeded receipt is credited only for the sequences its child's own completion record names: a repeated failed seed and a same-count different seed are refused on the in-process, shell and real-backend paths";
t(TITLE_RECEIPT, (ctx, end) => {
  const m = mutantRun(ctx);
  const clean = m.clean;
  const failSeed = m.ce.seed;
  const REPEATED = /refused: the completion record repeats a sequence: \[(\d+),\1\]/;
  // -- the direct in-process replay, with the real driver: the seed that fails, twice
  const once = runSeq(m.mutant, ["--seeds", String(failSeed), "--no-shrink"]);
  assert.deepEqual(completedSeeds(once.out), [failSeed], "the control: one run of the failing seed completes it once");
  const twice = runSeq(m.mutant, ["--seeds", `${failSeed},${failSeed}`, "--no-shrink"], { unchecked: true });
  keep(ctx, "p19-receipt-repeated-seed.txt", twice.out);
  assert.notEqual(twice.status, 0, twice.out);
  assert.equal(twice.out.match(new RegExp(`^FAIL: inproc sequence seed ${failSeed} `, "gm")).length, 2, "two FAIL blocks for the one seed");
  assert.equal(summaryOf(twice.out).sequences, 2);
  assert.throws(() => requireCompleted(twice.out, [failSeed]), REPEATED, "the repeated failed seed is not credited for the one it was asked for");
  assert.throws(() => requireCompleted(twice.out, [failSeed, failSeed]), REPEATED, "nor for a selection that names it twice");
  // -- the same child as a stub: every shape of a repeated failed seed (1199: two FAIL blocks, a summary counting 2)
  const stubDriver = (name, lines) => {
    const file = path.join(fresh("receipt-stub"), name);
    fs.writeFileSync(file, `${lines.map((l) => `console.log(${JSON.stringify(l)});`).join("\n")}\n`);
    return file;
  };
  const twoFails = [...FAIL_BLOCK(1199), ...FAIL_BLOCK(1199)];
  const repeats = [
    ["a completion record listing the seed twice", [...twoFails, COMPLETED_LINE([1199, 1199]), SUMMARY_LINE(2, 2)], /repeats a sequence: \[1199,1199\]/],
    ["a record naming it once beside a summary counting two", [...twoFails, COMPLETED_LINE([1199]), SUMMARY_LINE(2, 2)], /the summary counts 2 sequences, the completion record lists 1/],
    ["no completion record at all", [...twoFails, SUMMARY_LINE(2, 2)], /completed sequences \[\], not the requested \[1199\]/],
    ["two completion records", [...twoFails, COMPLETED_LINE([1199]), COMPLETED_LINE([1199]), SUMMARY_LINE(2, 2)], /2 completion records in one child output/],
  ];
  for (const [what, lines, message] of repeats) assert.throws(() => runSeq(clean, ["--seeds", "1199"], { script: stubDriver("repeat.mjs", lines) }), message, `in-process: ${what}`);
  // -- the same count, another seed: the real driver names the seed it ran, not the one it was asked for
  const other = runSeq(clean, ["--seeds", "5084"]);
  assert.deepEqual(completedSeeds(other.out), [5084], "the driver names the seed it completed");
  assert.equal(summaryOf(other.out).sequences, 1);
  assert.throws(() => requireCompleted(other.out, [5081]), /completed sequences \[5084\], not the requested \[5081\]/, "in-process: 5084 completed where 5081 was requested");
  const different = stubDriver("different.mjs", [COMPLETED_LINE([5084]), SUMMARY_LINE(1)]);
  assert.throws(() => runSeq(clean, ["--seeds", "5081"], { script: different }), /completed sequences \[5084\], not the requested \[5081\]/);
  assert.equal(runSeq(clean, ["--seeds", "5084"], { script: different }).status, 0, "the control: the same child on the seed it did run");
  // -- the generated shell child (bash writes each seq-out file): the pinned-seed file and a numbered slice
  const shell = (files, message, what) => assert.throws(() => requireScriptSequences(fakeScriptRun(files)), message, `shell: ${what}`);
  assert.equal(requireScriptSequences(fakeScriptRun()).length, 7, "the control: the generated run is credited");
  shell({ "seeds.txt": [...twoFails, COMPLETED_LINE([1199, 1199]), SUMMARY_LINE(2, 2)] }, /repeats a sequence: \[1199,1199\]/, "seeds.txt repeats a failed seed");
  shell({ "seeds.txt": [...FAIL_BLOCK(12684), ...FAIL_BLOCK(12684), COMPLETED_LINE([12684]), SUMMARY_LINE(2, 2)] }, /completed sequences \[12684\], not the requested \[12684,1199\]/, "seeds.txt: two FAIL blocks for one seed, the other pinned seed never completed");
  shell({ "seeds.txt": [COMPLETED_LINE([12684, 1198]), SUMMARY_LINE(2)] }, /completed sequences \[12684,1198\], not the requested \[12684,1199\]/, "seeds.txt completes another seed with the same count");
  shell({ "inproc-0.txt": [COMPLETED_LINE([1, 3]), SUMMARY_LINE(2)] }, /completed sequences \[1,3\], not the requested \[1,2\]/, "a slice completes another seed with the same count");
  shell({ "inproc-1.txt": [...FAIL_BLOCK(3), ...FAIL_BLOCK(3), COMPLETED_LINE([3, 3]), SUMMARY_LINE(2, 2)] }, /repeats a sequence: \[3,3\]/, "a slice repeats a failed seed");
  shell({ "gen2-0.txt": [COMPLETED_LINE([2, 1]), SUMMARY_LINE(2)] }, /completed sequences \[2,1\], not the requested \[1,2\]/, "a slice out of order");
  // -- the real-backend child (real-<seed>.txt)
  shell({ "real-5081.txt": [COMPLETED_LINE([5084]), SUMMARY_LINE(1)] }, /completed sequences \[5084\], not the requested \[5081\]/, "real-5081.txt completes 5084");
  shell({ "real-5081.txt": [...FAIL_BLOCK(5081), ...FAIL_BLOCK(5081), COMPLETED_LINE([5081, 5081]), SUMMARY_LINE(2, 2)] }, /repeats a sequence: \[5081,5081\]/, "real-5081.txt repeats a failed seed");
  shell({ "real-5081.txt": [...FAIL_BLOCK(5081), COMPLETED_LINE([5081]), SUMMARY_LINE(2, 1)] }, /the summary counts 2 sequences, the completion record lists 1/, "real-5081.txt: a summary counting a second sequence");
  shell({ "real-5081.txt": [SUMMARY_LINE(1)] }, /completed sequences \[\], not the requested \[5081\]/, "real-5081.txt: a count alone");
  shell({ "corpus.txt": [`CORPUS seed-1199 pass`, `CORPUS seed-12684 pass`, COMPLETED_LINE([1199, 12684], ["seed-12684", "seed-1199"]), SUMMARY_LINE(2)] }, /completed corpus entries \[seed-12684,seed-1199\], not the requested \[seed-1199,seed-12684\]/, "the corpus child names its entries in another order");
  // a run with no real-backend child at all is not credited either
  const realDir = fakeScriptRun({ "real-5081.txt": null });
  assert.throws(() => requireScriptSequences(realDir), /no real- driver output/, "a run without a real-backend child is refused");
  end();
});

// F-001: a real-backend receipt (real-<seed>.txt) counts only when its child's own SUMMARY reports mode "real"; a child that ran in-process
// under a real- name, with the same seed and the same count, is refused.
const TITLE_REAL_MODE = "P-1.9 a real-backend receipt is credited only when its child's own summary reports mode real: a same-seed, same-count mode inproc receipt under a real- name is refused";
t(TITLE_REAL_MODE, (ctx, end) => {
  const shell = (files, message, what) => assert.throws(() => requireScriptSequences(fakeScriptRun(files)), message, what);
  assert.equal(requireScriptSequences(fakeScriptRun({ "real-5081.txt": [COMPLETED_LINE([5081]), SUMMARY_LINE(1, 0, "real")] })).length, 7, "the control: mode real, the requested seed and count is credited");
  const NOT_REAL = /refused: real-5081\.txt reports mode "inproc", not "real"/;
  shell({ "real-5081.txt": [COMPLETED_LINE([5081]), SUMMARY_LINE(1, 0, "inproc")] }, NOT_REAL, "the same seed and count in mode inproc is refused");
  shell({ "real-5081.txt": [COMPLETED_LINE([5081]), `SUMMARY ${JSON.stringify({ sequences: 1, failed: 0, steps: 0, calls: 0 })}`] }, /refused: real-5081\.txt reports mode undefined, not "real"/, "a summary naming no mode is refused");
  shell({ "real-5081.txt": [COMPLETED_LINE([5081]), SUMMARY_LINE(1, 0, "REAL")] }, /reports mode "REAL", not "real"/, "another spelling of the mode is refused");
  // the other drivers are not held to mode real: the in-process slices and the pinned seeds still run in-process
  assert.equal(requireScriptSequences(fakeScriptRun()).length, 7, "the in-process receipts keep mode inproc");
  end();
});

// F-001: the shell's own per-file check. The real-server children's summaries are added up by the checks above, which cannot show a child
// with none: one file with two summaries and another with none adds up like two files with one each. The test runs the script's own lines
// (the check() definition, realeach and the check that uses it) over a seq-out directory it writes.
const TITLE_REAL_EACH = "P-1.9 the shell credits each real-<seed>.txt only for exactly one SUMMARY that reports mode real: two summaries in one file and none in another are refused";
t(TITLE_REAL_EACH, (ctx, end) => {
  const src = fs.readFileSync(SCRIPT, "utf8").split("\n");
  const pick = (re) => { const l = src.filter((x) => re.test(x)); assert.equal(l.length, 1, `exactly one script line matches ${re}`); return l[0]; };
  const code = [pick(/^check\(\) \{/), pick(/^realeach\(\) \{/), pick(/^check ".*real-<seed>\.txt.*realeach /)].join("\n");
  const verdict = (files) => {
    const dir = fresh("real-each");
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body.join("\n") + "\n");
    const r = spawnSync("zsh", ["-c", `pass=0; fail=0; SEQOUT=${JSON.stringify(dir)}\n${code}`], { env: childEnv(), encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const real = SUMMARY_LINE(1, 0, "real");
  assert.match(verdict({ "real-5081.txt": [COMPLETED_LINE([5081]), real], "real-5084.txt": [COMPLETED_LINE([5084]), real] }), /^PASS: /, "the control: one real summary in each file passes");
  const refused = (files, what) => assert.match(verdict(files), /^FAIL: /, what);
  refused({ "real-5081.txt": [real, real], "real-5084.txt": [COMPLETED_LINE([5084])] }, "two summaries in one file and none in the other is refused");
  refused({ "real-5081.txt": [real], "real-5084.txt": [SUMMARY_LINE(1, 0, "inproc")] }, "an in-process summary in one file is refused");
  refused({ "real-5081.txt": [real, SUMMARY_LINE(1, 0, "inproc")], "real-5084.txt": [real] }, "a real and an in-process summary in one file is refused");
  refused({ "real-5081.txt": [real], "real-5084.txt": [`SUMMARY ${JSON.stringify({ sequences: 1, failed: 0 })}`] }, "a summary naming no mode is refused");
  refused({ "other.txt": [real] }, "no real-<seed>.txt file is refused");
  end();
});

// ---------- R-exec ----------
const EXPECTED_TITLES = [
  "P-1.1 a counterexample file written for a failing in-process sequence holds seed, gen and a non-empty tape",
  "P-1.2 --tape in a fresh process against the same mutated server exits non-zero with the same failure class",
  "P-1.2 a failure decided inside an operator-call probe, by a refusal or an exception, is saved with the draws that decided it and replays with --tape in a fresh process; a create_impl_run exception keeps the draws made before it and prints a replay command for that non-empty tape",
  "P-1.3 the same tape against the clean server exits 0",
  "P-1.4 --corpus on the clean server reports exactly the corpus entries, each passing, and a corpus with one failing tape exits non-zero naming it",
  "P-1.7 a counterexample whose seed is replaced by a passing seed still fails from its tape with the same class",
  "P-1.5 a receipt property failing on the nodeZero-off copy prints a PBT-REPLAY line, and a fresh process replays the same property and counterexample",
  "P-1.7 with RT_PBT_NO_SHRINK=1 and the property named, the replay with RT_PBT_PATH reports the shrunk counterexample after one evaluation and the path-free one an unshrunk one",
  "P-1.6 test-impl-seq.sh run with a private RT_IMPL_SEQ_DIR reports 0 failed",
  "P-1.6 every base check line, impl-seq invocation line and OUT= line is still in the edited test-impl-seq.sh, and the new drivers write outside the generator-1 globs",
  "P-1.6 the base-file comparison refuses a removed check, a changed threshold, a tape on a base line, a shared output file, a reused name and a removed OUT= line",
  "P-1.8 every base PASS name of test-impl-seq.sh, each exercised: COVER item included, passes in the current run with the same want string",
  "P-1.8 the inventory comparison refuses a missing name, a name that only failed, a changed count, a changed want string and an empty inventory",
  "P-1.9 a child started with an inherited RT_TD or RT_TRACKER_ROOT pointing at another working checkout still runs against the test's own checkout",
  "P-1.9 the harness refuses a child that inherits NODE_TEST_CONTEXT, selects zero tests or sequences, or reports the name only as skipped or a bodyless todo",
  "P-1.9 a seeded receipt is credited only for the sequences its child's own completion record names: a repeated failed seed and a same-count different seed are refused on the in-process, shell and real-backend paths",
  "P-1.9 a real-backend receipt is credited only when its child's own summary reports mode real: a same-seed, same-count mode inproc receipt under a real- name is refused",
  "P-1.9 the shell credits each real-<seed>.txt only for exactly one SUMMARY that reports mode real: two summaries in one file and none in another are refused",
];
// the declared titles against the hand-written list: exact equality, in both directions
function titleProblems(expected, declared) {
  const problems = [];
  for (const e of expected) if (!declared.includes(e)) problems.push(`not registered: ${e}`);
  for (const d of declared) if (!expected.includes(d)) problems.push(`registered but not in the list: ${d}`);
  if (new Set(declared).size !== declared.length) problems.push("a title is registered twice");
  return problems;
}

test("guard: executed-count", () => {
  const declared = guard.declared.map((d) => d.name);
  assert.deepEqual(titleProblems(EXPECTED_TITLES, declared), [], "declared titles differ from the hand-written list");
  assert.deepEqual(guard.problems(), [], "declared tests that did not run to their last assertion");
  assert.ok(guard.declared.every((d) => !d.skip));
  // every pin P-1.1 to P-1.9 has a test, each title starting with its pin id
  for (let n = 1; n <= 9; n++) assert.ok(declared.some((d) => d.startsWith(`P-1.${n} `)), `a test for P-1.${n}`);
  // the artifact directory holds every file bundle.json lists
  bundleHolds();
  // negative controls: a removed registration, an extra one and a duplicate are reported
  assert.deepEqual(titleProblems(EXPECTED_TITLES, declared.slice(1)), [`not registered: ${EXPECTED_TITLES[0]}`]);
  assert.equal(titleProblems(EXPECTED_TITLES, [...declared, "P-1.9 an unlisted test"]).length, 1);
  assert.notDeepEqual(titleProblems(EXPECTED_TITLES, [...declared, declared[0]]), []);
  // a body that returns early is listed, and its test fails
  const early = execGuard();
  const body = early.wrap("early", (ctx, end) => { if (ctx) return; end(); });
  return assert.rejects(body(true), /returned before its last statement/).then(() => assert.deepEqual(early.problems(), ["early"]));
});
