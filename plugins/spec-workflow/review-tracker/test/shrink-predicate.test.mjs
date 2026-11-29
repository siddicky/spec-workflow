// AC-2: shrinking preserves the failure predicate, for both kinds of counterexample.
//
// impl-seq: next to a counterexample the driver writes the original (unshrunk) tape and its failure class, and the shrunk tape and its
// class; the shrinker accepts a candidate only when its class equals the original's (`shrinkAccepts`, reachable through `--self-test`).
// Receipts: `classPreserving` of helpers/pbt.mjs records the class of the first failure and treats a candidate of another class as a
// pass; the class comes from the run model (modelOf in zero-test-property.test.mjs, passed to runProperty as classOf), never from check-delta.
//
// The faults are two fixed source replacements in a copy of server/: the one seed 1199 found (closing a task no longer retires its
// unmerged branch) and the one seed 12684 found (a task closed by the gate no longer marks the run unverified). The receipt fault is
// check-delta's nodeZero rule switched off (a copy of bin/ and server/), run through the ordinary entry point zero-test-property.test.mjs.
// R-child: every child starts from childEnv(); a private tracker copy reaches a fresh child only through handoffEnv(copy).
// R-out: the logs and counterexamples are written to one s01Out("AC-2") directory, with a bundle.json that lists them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { fc, handoffEnv, makeTrackerCopy, runProperty } from "./helpers/pbt.mjs";
import { childEnv, execGuard, executedCount, tapCounts, TODO_BODY_ARGS } from "./helpers/node-report.mjs";
import { s01Out } from "./helpers/s01-out.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..");
const IMPL_SEQ = path.join(HERE, "impl-seq.mjs");
const SUITE = path.join(HERE, "zero-test-property.test.mjs");

// R-exec: a test counts as run only when its body reaches its last statement, which calls end()
const guard = execGuard();
const t = (name, fn) => test(name, { timeout: 900000 }, guard.wrap(name, fn));

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shrink-pred-")));
const copies = [];
after(() => { for (const dir of [scratch, ...copies]) fs.rmSync(dir, { recursive: true, force: true }); });
let counter = 0;
const fresh = (name) => { const dir = path.join(scratch, `${name}-${counter++}`); fs.mkdirSync(dir, { recursive: true }); return dir; };

// ---------- R-out: artifacts ----------
let outDir;
const files = new Set();
function keep(ctx, name, content) {
  outDir ??= s01Out("AC-2", { t: ctx });
  fs.writeFileSync(path.join(outDir, name), typeof content === "string" ? content : JSON.stringify(content, null, 1));
  files.add(name);
  fs.writeFileSync(path.join(outDir, "bundle.json"), `${JSON.stringify({ files: [...files, "bundle.json"] }, null, 1)}\n`);
}
function bundleHolds() {
  const listed = JSON.parse(fs.readFileSync(path.join(outDir, "bundle.json"), "utf8")).files;
  for (const f of listed) assert.ok(fs.statSync(path.join(outDir, f)).size > 0, `${f} is missing or empty in ${outDir}`);
  assert.ok(listed.length > 1);
}

// ---------- impl-seq children ----------
function seqEnv() {
  const source = { ...process.env };
  delete source.SPEC_RALPH_EXECUTOR_CMD;
  return childEnv({
    REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_STATE_DIR: fresh("state"),
    REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"), SPEC_RALPH_SERVER_ROOT: RT,
  }, source);
}
// Every run is credited only on the child's own output: a positive count of sequences (a run that ran none proves nothing).
function runSeq(server, args, { selfTest = false } = {}) {
  const work = fresh("work");
  const r = spawnSync(process.execPath, [IMPL_SEQ, "--server", server, "--work", work, "--mode", "inproc", ...args], { env: seqEnv(), encoding: "utf8", timeout: 300000, maxBuffer: 1 << 26 });
  assert.ifError(r.error);
  const out = `${r.stdout}${r.stderr}`;
  if (!selfTest) assert.ok(summaryOf(out)?.sequences > 0, `the driver ran no sequence:\n${out.slice(-2000)}`);
  return { status: r.status, out };
}
const summaryOf = (out) => JSON.parse(out.match(/^SUMMARY (\{.*\})$/m)?.[1] ?? "null");
// the first failure of a run: the sequence's seed and the first line under its FAIL line
function firstFailure(out) {
  const m = out.match(/^FAIL: inproc sequence seed (\d+)[^\n]*\n  ([^\n]*)$/m);
  return m ? { seed: Number(m[1]), message: m[2] } : null;
}
// A failure's class as this test reads it, written here and not taken from the driver: the check named before the first colon, and the
// message after it with ids and numbers taken out. Two failures are the same class when these are equal.
function classOf(message) {
  const check = message.match(/^([^:\n]{1,60}):/)?.[1].trim();
  assert.ok(check, `a failure names its check: ${message}`);
  const rest = message.slice(check.length + 1).replace(/[0-9a-f]{8,}/g, "X").replace(/\b(?:[TLFW]-)?\d+\b/g, "N").replace(/\s+/g, " ").trim();
  return `${check} | ${rest}`;
}

// The two fixed faults: a source replacement in a copy of server/ (node_modules linked), each applied exactly once.
const FAULTS = {
  1199: {
    seed: 1199, check: "after assign_wave_merge", file: "impl.mjs",
    find: '    for (const l of retire) {\n      l.status = "superseded";',
    replace: "    for (const l of retire) {\n      void 0;",
  },
  12684: {
    seed: 12684, check: "after record_wave_gate", file: "impl.mjs",
    find: '      if ((task.local_checks ?? []).length) stamp(s, { kind: "resolved", task: task.id',
    replace: '      if (false) stamp(s, { kind: "resolved", task: task.id',
  },
};
function serverCopy(name, fault) {
  const dir = fresh(name);
  const source = path.join(RT, "server");
  fs.cpSync(source, dir, { recursive: true, filter: (s) => s !== path.join(source, "node_modules") });
  fs.symlinkSync(path.join(source, "node_modules"), path.join(dir, "node_modules"));
  if (fault) {
    const file = path.join(dir, fault.file);
    const text = fs.readFileSync(file, "utf8");
    assert.equal(text.split(fault.find).length - 1, 1, "the fault's source text is found exactly once");
    fs.writeFileSync(file, text.replace(fault.find, () => fault.replace));
  }
  return dir;
}

// the run of one fault with shrinking on: its failure, its counterexample file and the clean server it is compared with
const faultRuns = new Map();
function faultRun(ctx, id) {
  if (faultRuns.has(id)) return faultRuns.get(id);
  const fault = FAULTS[id];
  const clean = serverCopy(`clean-${id}`, null);
  const mutant = serverCopy(`mutant-${id}`, fault);
  const run = runSeq(mutant, ["--seeds", String(fault.seed)]);
  keep(ctx, `mutant-${id}-run.txt`, run.out);
  assert.notEqual(run.status, 0, run.out);
  const first = firstFailure(run.out);
  assert.ok(first, run.out);
  assert.equal(first.seed, fault.seed);
  assert.match(run.out, /^  shrunk: \d+ draws -> \d+, /m, "the driver shrank the failure");
  const cePath = run.out.match(/^  counterexample: (.*)$/m)?.[1];
  assert.ok(cePath && fs.existsSync(cePath), `counterexample file named in the output: ${cePath}`);
  const ce = JSON.parse(fs.readFileSync(cePath, "utf8"));
  keep(ctx, `counterexample-${id}.json`, ce);
  const state = { fault, clean, mutant, run, first, cePath, ce };
  faultRuns.set(id, state);
  return state;
}
const validTape = (tape) => Array.isArray(tape) && tape.length > 0 && tape.every((d) => Number.isInteger(d) && d >= 0);

// replay a tape ({gen, seed, tape}) in a fresh process against `server`
function replay(ctx, label, server, ce, tape) {
  const file = path.join(fresh("tape"), `${label}.json`);
  fs.writeFileSync(file, JSON.stringify({ gen: ce.gen, seed: ce.seed, tape }));
  const r = runSeq(server, ["--tape", file]);
  keep(ctx, `replay-${label}.txt`, r.out);
  return { ...r, failure: firstFailure(r.out), file };
}

t("P-2.1 the shrunk impl-seq failure class equals the unshrunk class for both fixed faults (1199, 12684)", (ctx, end) => {
  for (const id of Object.keys(FAULTS)) {
    const m = faultRun(ctx, id);
    const { ce } = m;
    // the file holds both classes, and they are equal; each names the check the fault trips
    assert.equal(typeof ce.original?.class, "string");
    assert.equal(typeof ce.shrunk?.class, "string", `${id}: the failure was shrunk`);
    assert.ok(ce.original.class.length > 0 && ce.original.class.startsWith(`${m.fault.check} |`), `${id}: ${ce.original.class}`);
    assert.equal(ce.shrunk.class, ce.original.class);
    assert.equal(ce.class, ce.shrunk.class, "the file's class is the class of the tape it saves");
    // the same, read from the failure messages with this test's own class function (so a driver that mislabels both is caught)
    assert.equal(classOf(ce.original.message), classOf(ce.shrunk.message));
    assert.equal(classOf(ce.original.message), classOf(m.first.message), "the class of the failure the run printed");
    assert.match(ce.original.message, new RegExp(`^${m.fault.check}: `));
    // the control: the clean server fails nothing on the same seed, so the class belongs to the fault
    const clean = runSeq(m.clean, ["--seeds", String(m.fault.seed)]);
    assert.equal(clean.status, 0, clean.out);
    assert.ok(!/counterexample:/.test(clean.out));
  }
  end();
});

t("P-2.2 the shrunk impl-seq tape has no more draws than the original, for both fixed faults", (ctx, end) => {
  for (const id of Object.keys(FAULTS)) {
    const { ce } = faultRun(ctx, id);
    assert.ok(validTape(ce.original.tape) && validTape(ce.shrunk.tape), `${id}: both tapes are non-empty tapes of draws`);
    assert.ok(ce.shrunk.tape.length <= ce.original.tape.length, `${id}: ${ce.shrunk.tape.length} draws against ${ce.original.tape.length}`);
    assert.ok(ce.shrunk.calls <= ce.original.calls);
    assert.deepEqual(ce.tape, ce.shrunk.tape, "the file's tape is the shrunk one");
    assert.equal(ce.seed, FAULTS[id].seed);
  }
  end();
});

t("P-2.3 the shrunk and the original impl-seq tapes both fail on replay with that class, and both pass on the clean server", (ctx, end) => {
  for (const id of Object.keys(FAULTS)) {
    const m = faultRun(ctx, id);
    const want = classOf(m.ce.original.message);
    for (const which of ["original", "shrunk"]) {
      const again = replay(ctx, `${id}-${which}`, m.mutant, m.ce, m.ce[which].tape);
      assert.notEqual(again.status, 0, `${id} ${which}: ${again.out}`);
      assert.ok(again.failure, again.out);
      assert.equal(classOf(again.failure.message), want, `${id} ${which} replays with the original class`);
      // the control: the same tape on the clean server passes, so the failure came from the fault
      const healed = replay(ctx, `${id}-${which}-clean`, m.clean, m.ce, m.ce[which].tape);
      assert.equal(healed.status, 0, healed.out);
      assert.deepEqual([summaryOf(healed.out).sequences, summaryOf(healed.out).failed], [1, 0]);
    }
  }
  end();
});

// the shrinker against a stub (--self-test): the original failure, and the candidates a stub run reports as failing
function selfTest(ctx, label, spec) {
  const file = path.join(fresh("self-test"), `${label}.json`);
  fs.writeFileSync(file, JSON.stringify(spec));
  const r = runSeq(serverCopy(`self-test-${label}`, null), ["--self-test", file], { selfTest: true });
  keep(ctx, `self-test-${label}.txt`, r.out);
  assert.equal(r.status, 0, r.out);
  const line = r.out.match(/^SELFTEST (\{.*\})$/m)?.[1];
  assert.ok(line, r.out);
  return JSON.parse(line);
}
const sameTape = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const evaluatedOf = (result, tape) => result.evaluated.filter((e) => sameTape(e.tape, tape));

t("P-2.4 the impl-seq shrinker rejects a candidate whose class differs from the original (stub predicate)", (ctx, end) => {
  const m = faultRun(ctx, 1199);
  const original = { tape: m.ce.original.tape, calls: m.ce.original.calls, message: m.ce.original.message };
  // a smaller candidate that fails, with another check and another message: evaluated, never accepted
  const different = { tape: m.ce.shrunk.tape.slice(0, 20), calls: 3, message: "after resolve_task: a different invariant broke for task T-1" };
  assert.ok(different.tape.length < original.tape.length && different.calls < original.calls);
  assert.notEqual(classOf(different.message), classOf(original.message));
  const onlyDifferent = selfTest(ctx, "different-only", { ...original, offers: [different] });
  assert.equal(onlyDifferent.class, m.ce.original.class, "the stub run's original class is the class the driver saved");
  const seen = evaluatedOf(onlyDifferent, different.tape);
  assert.equal(seen.length, 1, "the different-class candidate was evaluated");
  assert.equal(seen[0].accepted, false);
  assert.notEqual(seen[0].class, onlyDifferent.class);
  assert.equal(onlyDifferent.result, null, "nothing was accepted: every other candidate passes in the stub");
  assert.ok(onlyDifferent.evaluated.every((e) => !e.accepted));
  // the positive control: the same candidate with the original's class (only its ids differ) is accepted
  const same = { ...different, message: m.ce.shrunk.message };
  assert.equal(classOf(same.message), classOf(original.message));
  const onlySame = selfTest(ctx, "same-only", { ...original, offers: [same] });
  assert.equal(evaluatedOf(onlySame, same.tape)[0].accepted, true);
  assert.deepEqual(onlySame.result?.tape, same.tape);
  // two messages that share their first 80 characters (after the check name) and differ only after that: a different class, rejected
  const sharedPrefix = "the same long description of the broken rule, repeated so that it runs past the eightieth character and then ";
  const longOriginal = { ...original, message: `after record_wave_gate: ${sharedPrefix}reports a missing result` };
  const longDifferent = { tape: m.ce.shrunk.tape.slice(0, 20), calls: 3, message: `after record_wave_gate: ${sharedPrefix}reports a failed result` };
  const longSame = { tape: m.ce.shrunk.tape.slice(0, 30), calls: 4, message: longOriginal.message };
  assert.ok(sharedPrefix.length > 80);
  assert.notEqual(classOf(longDifferent.message), classOf(longOriginal.message));
  assert.equal(classOf(longSame.message), classOf(longOriginal.message));
  const longRun = selfTest(ctx, "long-prefix", { ...longOriginal, offers: [longDifferent, longSame] });
  assert.equal(evaluatedOf(longRun, longDifferent.tape)[0].accepted, false, "a difference after character 80 is a different class");
  assert.equal(evaluatedOf(longRun, longSame.tape)[0].accepted, true);
  assert.deepEqual(longRun.result?.tape, longSame.tape);
  // the control for the controls: with no candidate offered, nothing is accepted (every candidate the shrinker makes itself passes in the stub)
  const passing = selfTest(ctx, "no-offer", { ...original, offers: [] });
  assert.equal(passing.result, null);
  end();
});

t("P-2.5 for a receipt P1 failure raised through the ordinary zero-test-property.test.mjs entry point, the shrunk counterexample's model class equals the first one's, and its size is no larger", (ctx, end) => {
  const r = receiptRun(ctx);
  // the clean-copy control: the same suite, seed and property on an unmutated copy passes, and P1 ran its body
  assert.equal(r.control.status, 0, r.control.out);
  assert.ok(executedCount(tapCounts(r.control.out)) > 0, "the clean-copy run executed tests");
  assert.equal(propertyResult(r.control.out), "ok");
  assert.equal(replayLines(r.control.out).length, 0, "no PBT-REPLAY line for P1 on the clean copy");
  // the nodeZero-off copy fails P1 twice: stopped at the first failure, and shrunk
  for (const run of [r.first, r.shrunk]) {
    assert.notEqual(run.status, 0);
    assert.equal(propertyResult(run.out), "not ok", "P1 ran its body and failed");
    assert.equal(run.lines.length, 1, run.out);
    assert.equal(run.lines[0].property, "P1");
    assert.equal(run.lines[0].seed, RECEIPT_SEED);
  }
  const first = r.first.lines[0], shrunk = r.shrunk.lines[0];
  // the classes come from the run model and are equal; the first class the shrunk run recorded is the first run's
  assert.match(first.class, /^[a-z-]+\/[a-z-]+\/[a-z_]+$/, "a model class: runner/why nothing ran/kind");
  assert.equal(shrunk.class, first.class);
  assert.equal(shrunk.firstClass, first.class);
  assert.equal(first.firstClass, first.class);
  assert.equal(first.class.split("/")[2], first.counterexample.kind, "the class names the counterexample's own kind");
  assert.equal(shrunk.class.split("/")[2], shrunk.counterexample.kind);
  // sizes: files plus tests, counted here from the counterexamples themselves
  assert.ok(sizeOf(shrunk.counterexample) <= sizeOf(first.counterexample), `${sizeOf(shrunk.counterexample)} against ${sizeOf(first.counterexample)}`);
  assert.ok(first.path !== shrunk.path && Number(r.shrunk.out.match(FAILED_AFTER)?.[2]) > 0, "the second run shrank");
  // F-015: the seed discriminates. The unrestricted control (the same entry point, same seed and property, no class enforcement) fails on the
  // same first case but shrinks to a failure of another class; the production path above kept the first class.
  assert.notEqual(r.unrestricted.status, 0);
  assert.equal(propertyResult(r.unrestricted.out), "not ok", "P1 ran its body and failed in the control too");
  const unrestricted = JSON.parse(r.unrestricted.out.match(/^\s*# UNRESTRICTED-CLASSES (\{.*\})$/m)?.[1] ?? "null");
  assert.ok(unrestricted, r.unrestricted.out.slice(-2000));
  assert.equal(unrestricted.first, first.class, "the control's first failure is the production run's first class");
  assert.notEqual(unrestricted.last, first.class, `without class enforcement the shrink changes class (${unrestricted.first} -> ${unrestricted.last})`);
  assert.equal(shrunk.class, first.class, "with class enforcement the shrink keeps it");
  assert.equal(r.unrestricted.lines.length, 1);
  assert.equal(r.unrestricted.lines[0].seed, RECEIPT_SEED);
  assert.equal(r.unrestricted.lines[0].class, undefined, "the control enforced no class");
  keep(ctx, "receipt-classes.json", { seed: RECEIPT_SEED, first: { class: first.class, size: sizeOf(first.counterexample) }, shrunk: { class: shrunk.class, size: sizeOf(shrunk.counterexample) }, unrestricted });
  end();
});

// ---------- the receipt run: P1 on the nodeZero-off copy ----------
// F-015: fixed at a seed where class enforcement matters. P1 fails on the nodeZero-off copy at this seed, and the ordinary shrink of that
// failure (the production path, with classPreserving) keeps its class, while the same shrink with no class enforcement ends in another one
// (node/filtered/manual_evidence kept; node/filtered/static_assertion unrestricted). At 4242 both shrink to the same class, so that seed
// could not tell the enforcement from its absence.
const RECEIPT_SEED = 7;
const NODE_ZERO = { find: "const nodeZero = executed === 0 && isNodeReport(text);", replace: "const nodeZero = false;" };
function trackerCopy({ nodeZeroOff }) {
  const copy = makeTrackerCopy("rt-shrink-copy-");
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
// the ordinary receipt entry point, as a child with a private copy handed over (and the todo-body marker, so executed tests are countable)
function runSuite(copy, pbt, suite = SUITE) {
  const r = spawnSync(process.execPath, [...TODO_BODY_ARGS, "--test", "--test-reporter=tap", suite], {
    env: childEnv({ RT_TRACKER_ROOT: copy, RT_ALLOW_TRACKER_ROOT: "1", RT_TRACKER_COPY_HANDOFF: handoffEnv(copy), ...pbt }),
    encoding: "utf8", timeout: 300000, maxBuffer: 1 << 26,
  });
  assert.ifError(r.error);
  const out = `${r.stdout}${r.stderr}`;
  return { status: r.status, out, lines: replayLines(out) };
}
const replayLines = (out) => [...out.matchAll(/^\s*# PBT-REPLAY (\{.*\})$/gm)].map((m) => JSON.parse(m[1]));
const FAILED_AFTER = /property (\S+) failed after (\d+) cases \(seed (-?\d+), (\d+) shrinks\)/;
// the TAP result of the property's own test, only when it ran a body (not a skip or a todo)
function propertyResult(out) {
  const found = [...out.matchAll(/^(not )?ok \d+ - P-6\.1 P1( # .*)?$/gm)];
  assert.equal(found.length, 1, `exactly one result for P-6.1 P1:\n${out.slice(-2000)}`);
  assert.equal(found[0][2], undefined, "P1 is not skipped or a todo");
  return found[0][1] ? "not ok" : "ok";
}
const sizeOf = (run) => run.files.length + run.files.reduce((n, f) => n + (f.tests?.length ?? 0), 0);

// The unrestricted control: the same ordinary entry point with one change, in a copy of the suite that lives under os.tmpdir() (every other
// file of test/ is linked in beside it): its properties run without classOf, so the shrinker may move to a failure of another class. The
// copy reports the class of the first failing case and of the last one (the shrunk counterexample), both from the suite's own run model.
const PROPERTY_CALL = "    try { runProperty(name, arb, predicate, { classOf, ...options }); if (todo) knownIssueOutcome.set(title, \"held\"); }\n    catch (error) { if (todo) knownIssueOutcome.set(title, error?.pbtFailed === true ? \"failed\" : \"broken\"); throw error; }\n";
const UNRESTRICTED_CALL = "    const seen = [];\n    const watched = (run) => { let ok; try { ok = predicate(run); } catch (e) { seen.push(classOf(run)); throw e; } if (ok === false) seen.push(classOf(run)); return ok; };\n    try { runProperty(name, arb, watched, { ...options }); if (todo) knownIssueOutcome.set(title, \"held\"); }\n    catch (error) { console.log(`UNRESTRICTED-CLASSES ${JSON.stringify({ first: seen[0], last: seen.at(-1) })}`); if (todo) knownIssueOutcome.set(title, error?.pbtFailed === true ? \"failed\" : \"broken\"); throw error; }\n";
function unrestrictedSuite() {
  const source = fs.readFileSync(SUITE, "utf8");
  assert.equal(source.split(PROPERTY_CALL).length - 1, 1, "the suite's property call is found exactly once");
  const dir = fresh("unrestricted-suite");
  for (const name of fs.readdirSync(HERE)) if (name !== path.basename(SUITE)) fs.symlinkSync(path.join(HERE, name), path.join(dir, name));
  const file = path.join(dir, path.basename(SUITE));
  fs.writeFileSync(file, source.replace(PROPERTY_CALL, () => UNRESTRICTED_CALL));
  return file;
}

let receiptState;
function receiptRun(ctx) {
  if (receiptState) return receiptState;
  const pbt = { RT_PBT_SEED: String(RECEIPT_SEED), RT_PBT_PROPERTY: "P1" };
  const control = runSuite(trackerCopy({ nodeZeroOff: false }), pbt);
  keep(ctx, "receipt-clean-copy.tap", control.out);
  const copy = trackerCopy({ nodeZeroOff: true });
  const first = runSuite(copy, { ...pbt, RT_PBT_NO_SHRINK: "1" });
  keep(ctx, "receipt-first.tap", first.out);
  const shrunk = runSuite(copy, pbt);
  keep(ctx, "receipt-shrunk.tap", shrunk.out);
  const unrestricted = runSuite(copy, pbt, unrestrictedSuite());
  keep(ctx, "receipt-unrestricted.tap", unrestricted.out);
  receiptState = { control, first, shrunk, unrestricted };
  return receiptState;
}

// ---------- stubs for classPreserving ----------
// P-2.6: a stub model whose class changes as the input gets smaller. Everything of at least 10 fails; the class is the size band.
const band = (n) => (n >= 500 ? "large" : n >= 100 ? "medium" : "small");
t("P-2.6 with a stub model whose class changes for smaller inputs, classPreserving keeps the first class", (ctx, end) => {
  const SEED = 11;
  const fails = (n) => n < 10;
  const kept = runProperty("stub-class-kept", fc.integer({ min: 0, max: 1000 }), fails, { classOf: band, seed: SEED, numRuns: 50, expectFailure: true });
  assert.ok(kept.failed && kept.shrunk > 0, "the stub failure was shrunk");
  assert.ok(kept.firstClass === "large" || kept.firstClass === "medium", `the first failure is not in the smallest band (${kept.firstClass})`);
  assert.equal(band(kept.counterexample), kept.firstClass, "the shrunk counterexample keeps the first class");
  assert.equal(fails(kept.counterexample), false, "and it still fails");
  // the control: the same property without a class goes all the way down to the smallest failing input, in another class
  const blind = runProperty("stub-class-blind", fc.integer({ min: 0, max: 1000 }), fails, { seed: SEED, numRuns: 50, expectFailure: true });
  assert.equal(blind.counterexample, 10);
  assert.notEqual(band(blind.counterexample), kept.firstClass, "without classPreserving the shrink moves to another class");
  end();
});

// P-2.7 (receipts half): the stub offers the different-class candidate first, then the same-class one, and records what it evaluates.
class Offered extends fc.Arbitrary {
  constructor(offers) { super(); this.offers = offers; }
  generate() { return new fc.Value(this.offers.first, this.offers.first); }
  canShrinkWithoutContext() { return false; }
  shrink(value) {
    // a shrunk candidate of the rejected class would be shrunk further: one more candidate that must never be evaluated
    const next = value.id === "first" ? [this.offers.different, this.offers.same] : value.id === "different" ? [this.offers.differentSmaller] : [];
    return fc.Stream.of(...next.map((v) => new fc.Value(v, v)));
  }
}
const OFFERS = {
  first: { id: "first", size: 10, cls: "A" },
  different: { id: "different", size: 2, cls: "B" },
  differentSmaller: { id: "differentSmaller", size: 1, cls: "B" },
  same: { id: "same", size: 5, cls: "A" },
};

t("P-2.7 given a smaller different-class candidate (offered first) and a smaller same-class candidate, each shrinker evaluates and rejects the different-class one, accepts the same-class one, and returns a strictly smaller counterexample that replays with the original class", (ctx, end) => {
  // ---- classPreserving, through runProperty
  const evaluated = [];
  const fails = (v) => { evaluated.push(v.id); return false; };
  const result = runProperty("stub-offered", new Offered(OFFERS), fails, { classOf: (v) => v.cls, seed: 5, numRuns: 1, expectFailure: true });
  assert.deepEqual(evaluated, ["first", "different", "same"], "the first failure, the different-class candidate (offered first), then the same-class one");
  assert.ok(!evaluated.includes("differentSmaller"), "the rejected candidate was not shrunk further");
  assert.equal(result.firstClass, "A");
  assert.equal(result.counterexample.id, "same", "it ends on the same-class candidate");
  assert.ok(result.counterexample.size < OFFERS.first.size, "strictly smaller than the first counterexample");
  assert.equal(result.counterexample.cls, result.firstClass);
  // re-running that counterexample fails with the first class
  assert.equal(fails(result.counterexample), false);
  const again = runProperty("stub-offered-rerun", fc.constant(result.counterexample), (v) => { evaluated.push(`rerun:${v.id}`); return false; }, { classOf: (v) => v.cls, numRuns: 1, expectFailure: true });
  assert.equal(again.firstClass, result.firstClass);
  assert.deepEqual(again.counterexample, result.counterexample);
  // the control: without classOf the different-class candidate is taken (it fails and is smaller) and the shrink ends in the other class
  const blindSeen = [];
  const blind = runProperty("stub-offered-blind", new Offered(OFFERS), (v) => { blindSeen.push(v.id); return false; }, { seed: 5, numRuns: 1, expectFailure: true });
  assert.equal(blind.counterexample.cls, "B");
  assert.ok(blindSeen.includes("differentSmaller"));

  // ---- the impl-seq shrinker, through --self-test, with the real tapes of the 1199 fault
  const m = faultRun(ctx, 1199);
  const original = { tape: m.ce.original.tape, calls: m.ce.original.calls, message: m.ce.original.message };
  assert.ok(m.ce.shrunk.tape.length < original.tape.length, "the real shrink made the tape shorter");
  // the different-class candidate is smaller than the same-class one in draws and calls, so a shrinker that looked at size alone would take it first
  const different = { tape: m.ce.shrunk.tape.slice(0, 20), calls: Math.max(1, m.ce.shrunk.calls - 1), message: "after resolve_task: a different invariant broke for task T-1" };
  const same = { tape: m.ce.shrunk.tape, calls: m.ce.shrunk.calls, message: m.ce.shrunk.message };
  assert.ok(different.tape.length < same.tape.length && different.calls < same.calls && same.tape.length < original.tape.length);
  assert.notEqual(classOf(different.message), classOf(original.message));
  assert.equal(classOf(same.message), classOf(original.message));
  const self = selfTest(ctx, "offered", { ...original, offers: [different, same] });
  const order = self.evaluated.map((e) => e.tape);
  const at = (tape) => order.findIndex((x) => sameTape(x, tape));
  assert.ok(at(different.tape) >= 0 && at(same.tape) > at(different.tape), "the different-class candidate was evaluated first");
  assert.equal(evaluatedOf(self, different.tape)[0].accepted, false, "and rejected");
  assert.equal(evaluatedOf(self, same.tape)[0].accepted, true, "the same-class one was accepted");
  assert.deepEqual(self.result.tape, same.tape);
  assert.ok(self.result.tape.length < original.tape.length && self.result.calls < original.calls, "strictly smaller than the original");
  assert.equal(self.result.class, self.class);
  // the accepted reduction replays with the original class against the faulty server, and passes on the clean one
  const replayed = replay(ctx, "accepted-reduction", m.mutant, m.ce, self.result.tape);
  assert.notEqual(replayed.status, 0, replayed.out);
  assert.equal(classOf(replayed.failure.message), classOf(original.message));
  assert.equal(runSeq(m.clean, ["--tape", replayed.file]).status, 0, "the clean server passes the accepted reduction");
  end();
});

// ---------- R-exec ----------
const EXPECTED_TITLES = [
  "P-2.1 the shrunk impl-seq failure class equals the unshrunk class for both fixed faults (1199, 12684)",
  "P-2.2 the shrunk impl-seq tape has no more draws than the original, for both fixed faults",
  "P-2.3 the shrunk and the original impl-seq tapes both fail on replay with that class, and both pass on the clean server",
  "P-2.4 the impl-seq shrinker rejects a candidate whose class differs from the original (stub predicate)",
  "P-2.5 for a receipt P1 failure raised through the ordinary zero-test-property.test.mjs entry point, the shrunk counterexample's model class equals the first one's, and its size is no larger",
  "P-2.6 with a stub model whose class changes for smaller inputs, classPreserving keeps the first class",
  "P-2.7 given a smaller different-class candidate (offered first) and a smaller same-class candidate, each shrinker evaluates and rejects the different-class one, accepts the same-class one, and returns a strictly smaller counterexample that replays with the original class",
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
  // every pin P-2.1 to P-2.7 has a test, each title starting with its pin id
  for (let n = 1; n <= 7; n++) assert.ok(declared.some((d) => d.startsWith(`P-2.${n} `)), `a test for P-2.${n}`);
  // the artifact directory holds every file bundle.json lists
  bundleHolds();
  // negative controls: a removed registration, an extra one and a duplicate are reported
  assert.deepEqual(titleProblems(EXPECTED_TITLES, declared.slice(1)), [`not registered: ${EXPECTED_TITLES[0]}`]);
  assert.equal(titleProblems(EXPECTED_TITLES, [...declared, "P-2.8 an unlisted test"]).length, 1);
  assert.notDeepEqual(titleProblems(EXPECTED_TITLES, [...declared, declared[0]]), []);
  // a body that returns early is listed, and its test fails
  const early = execGuard();
  const body = early.wrap("early", (ctx, end) => { if (ctx) return; end(); });
  return assert.rejects(body(true), /returned before its last statement/).then(() => assert.deepEqual(early.problems(), ["early"]));
});
