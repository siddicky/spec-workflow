// The shared comparator (plan step 1): observation, classification, delta and the stage policies.
// Expected values are the plan's literals (Pin rule, P-4.x, P-5.x), never read back from the code under test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  COMPARATOR_VERSION, failureSignatureList, observationOf, classifyObservation, judgeDelta, preflightDisposition, gateVerdict,
  applyDelta, environmentReceipt,
} from "../bin/check-delta.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rt-comparator-"));
let n = 0;
const logFile = (text) => { const f = path.join(tmp, `log-${++n}.log`); fs.writeFileSync(f, text); return f; };

const TS2590 = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.";
const RED_ON_BASE = `${TS2590}\nFound 1 error.\n`;
const S0 = ["Found <n> error.", "compiler:src/a.ts:TS2590:Expression produces a union type that is too complex to represent."];
const TS2322 = "src/b.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.";
const TS2322_SIG = "compiler:src/b.ts:TS2322:Type 'string' is not assignable to type 'number'.";
const TS2590_SIG = S0[1];

const baselineOf = (sigs, extra = {}) => ({ sigs, capped: false, truncated: false, environment: "env-1", comparator: 1, ...extra });
const obs = (exit, output, extra = {}) => observationOf({ exit, output, environment: "env-1", ...extra });
const diagnostics = (count) => Array.from({ length: count }, (_, i) => `src/f${i}.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.`).join("\n") + "\n";

test("the red-on-base tsc log has the plan's literal signatures S0 and the comparator is version 1", () => {
  assert.equal(COMPARATOR_VERSION, 1);
  const list = failureSignatureList(logFile(RED_ON_BASE));
  assert.deepEqual(list.sigs, S0);
  assert.equal(list.capped, false);
  const o = obs(2, RED_ON_BASE);
  assert.deepEqual(o.sigs, S0);
  assert.equal(o.comparator, 1);
  assert.equal(classifyObservation(o), "recognized-failure");
});

test("P-4.1 the same TS2590 against S0 passes delta, and an ESLint log is a recognized failure credited as applyDelta credits it", () => {
  const same = judgeDelta(baselineOf(S0), obs(2, RED_ON_BASE));
  assert.equal(same.ok, true);
  assert.deepEqual(same.new_sigs, []);
  assert.equal(gateVerdict("baseline-delta", baselineOf(S0), obs(2, RED_ON_BASE)).verdict, "verified");
  assert.equal(gateVerdict("baseline-delta", baselineOf(S0), obs(2, RED_ON_BASE)).reason, "pre-existing failures only");

  const eslint = "/repo/src/a.ts\n  3:7  error  x is defined but never used  no-unused-vars\n\n1 problem (1 error, 0 warnings)\n";
  const e = obs(1, eslint);
  assert.equal(classifyObservation(e), "recognized-failure");
  const judged = judgeDelta(baselineOf(e.sigs), obs(1, eslint));
  assert.equal(judged.ok, true);
  assert.deepEqual(judged.new_sigs, []);
  // the host lane path (applyDelta) gives the same credit, as it did before the comparator existed
  const row = applyDelta({ baseline_sigs: failureSignatureList(logFile(eslint)).sigs }, { exit: 1, log: logFile(eslint) });
  assert.equal(row.delta_ok, true);
  assert.deepEqual(row.new_sigs, []);
  assert.equal(row.delta_incomplete, undefined);
});

test("P-4.2 a candidate that exits 0 with no output is verified", () => {
  const clean = obs(0, "");
  assert.equal(classifyObservation(clean), "passed");
  assert.equal(gateVerdict("baseline-delta", baselineOf(S0), clean).verdict, "verified");
  assert.equal(gateVerdict("absolute", null, clean).verdict, "verified");
});

test("P-4.3 S0 plus a TS2322 fails delta naming only the TS2322 signature", () => {
  const candidate = obs(2, `${TS2590}\n${TS2322}\nFound 1 error.\n`); // S0's lines plus the TS2322 line
  const judged = judgeDelta(baselineOf(S0), candidate);
  assert.equal(judged.ok, false);
  assert.deepEqual(judged.new_sigs, [TS2322_SIG]);
  const verdict = gateVerdict("baseline-delta", baselineOf(S0), candidate);
  assert.equal(verdict.verdict, "failed");
  assert.equal(verdict.reason, "new failures: 1");
  assert.deepEqual(verdict.new_sigs, [TS2322_SIG]);
});

test("P-4.4 a TS2590 with another file, and one with another message, each fail with exactly one new signature", () => {
  const otherFile = judgeDelta(baselineOf(S0), obs(2, `${TS2590.replace("src/a.ts", "src/c.ts")}\nFound 1 error.\n`));
  assert.equal(otherFile.ok, false);
  assert.deepEqual(otherFile.new_sigs, ["compiler:src/c.ts:TS2590:Expression produces a union type that is too complex to represent."]);
  const otherMessage = judgeDelta(baselineOf(S0), obs(2, "src/a.ts(3,7): error TS2590: Expression produces a different union.\nFound 1 error.\n"));
  assert.equal(otherMessage.ok, false);
  assert.deepEqual(otherMessage.new_sigs, ["compiler:src/a.ts:TS2590:Expression produces a different union."]);
});

test("P-4.5 two identical TS2590 lines against a baseline of one fail: multiplicity is kept", () => {
  const candidate = obs(2, `${TS2590}\n${TS2590}\nFound 2 errors.\n`);
  const judged = judgeDelta(baselineOf(S0), candidate);
  assert.equal(judged.ok, false);
  assert.equal(judged.new_sigs.filter((s) => s === TS2590_SIG).length, 1);
  assert.notEqual(gateVerdict("baseline-delta", baselineOf(S0), candidate).verdict, "verified");
  // the host lane path keeps multiplicity too
  const row = applyDelta({ baseline_sigs: S0 }, { exit: 2, log: logFile(`${TS2590}\n${TS2590}\nFound 2 errors.\n`) });
  assert.notEqual(row.delta_ok, true);
  assert.equal(row.new_sigs.filter((s) => s === TS2590_SIG).length, 1);
});

test("P-4.6 exit 127 and an infrastructure failure are execution errors and blocked, never verified", () => {
  const notFound = obs(127, "sh: tsc: not found\n");
  assert.equal(classifyObservation(notFound), "execution-error");
  assert.equal(gateVerdict("baseline-delta", baselineOf(S0), notFound).verdict, "blocked");
  const refused = obs(1, "connect ECONNREFUSED 127.0.0.1:5432\n");
  assert.equal(classifyObservation(refused), "execution-error");
  assert.equal(gateVerdict("baseline-delta", baselineOf(S0), refused).verdict, "blocked");
  assert.equal(gateVerdict("absolute", null, refused).verdict, "blocked");
  assert.equal(preflightDisposition(notFound), "blocked");
  assert.equal(preflightDisposition(refused), "blocked");
});

test("P-5.1 a list of 200 or more signatures is capped and refused delta credit on either side", () => {
  const logs = [199, 200, 201].map((c) => diagnostics(c));
  assert.deepEqual(logs.map((l) => failureSignatureList(logFile(l)).capped), [false, true, true]);
  assert.deepEqual(logs.map((l) => failureSignatureList(logFile(l)).sigs.length), [199, 200, 200]);
  assert.deepEqual(logs.map((l) => classifyObservation(obs(2, l))), ["recognized-failure", "recognized-failure", "recognized-failure"]);

  const capped = obs(2, logs[1]);
  const asCandidate = judgeDelta(baselineOf(S0), capped);
  assert.equal(asCandidate.ok, false);
  assert.equal(asCandidate.refused, "signature list capped");
  const cappedBaseline = baselineOf(capped.sigs, { capped: true });
  const asBaseline = judgeDelta(cappedBaseline, obs(2, RED_ON_BASE));
  assert.equal(asBaseline.ok, false);
  assert.equal(asBaseline.refused, "signature list capped");
  const failed = gateVerdict("baseline-delta", cappedBaseline, obs(2, RED_ON_BASE));
  assert.equal(failed.verdict, "failed");
  assert.equal(failed.reason, "signature list capped");

  // a clean candidate against a capped baseline is verified absolutely
  assert.equal(gateVerdict("baseline-delta", cappedBaseline, obs(0, "")).verdict, "verified");

  // 199 on both sides is below the cap and compared normally
  const below = obs(2, logs[0]);
  const same = judgeDelta(baselineOf(below.sigs, { capped: below.capped }), obs(2, logs[0]));
  assert.equal(same.ok, true);
  assert.deepEqual(same.new_sigs, []);
});

test("P-5.2 applyDelta names the cap, and a log that says it was cut is refused as evidence incomplete on either side", () => {
  const capped = applyDelta({ baseline_sigs: S0 }, { exit: 2, log: logFile(diagnostics(200)) });
  assert.equal(capped.delta_incomplete, true);
  assert.equal(capped.delta_reason, "signature list capped");
  assert.notEqual(capped.delta_ok, true);
  // a baseline of 200 signatures can only have come from a capped list
  const cappedBase = applyDelta({ baseline_sigs: failureSignatureList(logFile(diagnostics(201))).sigs }, { exit: 2, log: logFile(RED_ON_BASE) });
  assert.equal(cappedBase.delta_incomplete, true);
  assert.equal(cappedBase.delta_reason, "signature list capped");

  const three = diagnostics(3);
  const cut = obs(2, `${three}... 40 more diagnostics omitted\n`);
  assert.equal(cut.capped, false);
  assert.equal(cut.truncated, true);
  const complete = obs(2, three);
  assert.equal(complete.truncated, false);
  assert.deepEqual(cut.sigs, complete.sigs);
  const candidateCut = judgeDelta(baselineOf(complete.sigs), cut);
  assert.equal(candidateCut.ok, false);
  assert.equal(candidateCut.refused, "evidence incomplete");
  const baselineCut = judgeDelta(baselineOf(cut.sigs, { truncated: cut.truncated }), complete);
  assert.equal(baselineCut.ok, false);
  assert.equal(baselineCut.refused, "evidence incomplete");
});

test("a mismatched comparator or environment refuses delta credit, naming which one", () => {
  const comparator = judgeDelta(baselineOf(S0, { comparator: 0 }), obs(2, RED_ON_BASE));
  assert.deepEqual([comparator.ok, comparator.refused], [false, "comparator changed"]);
  const environment = judgeDelta(baselineOf(S0, { environment: "env-0" }), obs(2, RED_ON_BASE));
  assert.deepEqual([environment.ok, environment.refused], [false, "environment changed"]);
  assert.equal(gateVerdict("baseline-delta", baselineOf(S0, { environment: "env-0" }), obs(2, RED_ON_BASE)).reason, "environment changed");
  const changed = judgeDelta(baselineOf(S0, { changed: true }), obs(2, RED_ON_BASE));
  assert.deepEqual([changed.ok, changed.refused], [false, "baseline changed"]);
  assert.deepEqual(judgeDelta(null, obs(2, RED_ON_BASE)), { ok: false, refused: "no baseline" });
  assert.equal(gateVerdict("baseline-delta", null, obs(2, RED_ON_BASE)).verdict, "failed");
});

test("refusals are checked in the plan's order", () => {
  const all = { changed: true, capped: true, truncated: true, comparator: 0, environment: "env-0" };
  const order = ["baseline changed", "signature list capped", "evidence incomplete", "comparator changed", "environment changed"];
  const keys = ["changed", "capped", "truncated", "comparator", "environment"];
  keys.forEach((_, i) => {
    const b = baselineOf(S0, Object.fromEntries(keys.slice(i).map((k) => [k, all[k]])));
    assert.equal(judgeDelta(b, obs(2, RED_ON_BASE)).refused, order[i]);
  });
  assert.equal(judgeDelta(baselineOf(S0), obs(127, "sh: tsc: not found\n")).refused, "not a recognized failure");
});

test("classification and preflight dispositions follow the Context's order", () => {
  assert.equal(preflightDisposition(obs(0, "ok\n")), "ready");
  assert.equal(preflightDisposition(obs(2, RED_ON_BASE)), "baseline-captured");
  // exit 2 printing nothing: no recognized signature
  assert.equal(classifyObservation(obs(2, "")), "execution-error");
  assert.equal(preflightDisposition(obs(2, "")), "blocked");
  // exit 0 with no executed test
  assert.equal(classifyObservation(obs(0, "# tests 0\n")), "not-executed");
  assert.equal(gateVerdict("absolute", null, obs(0, "# tests 0\n")).verdict, "blocked");
  // killed or timed out
  assert.equal(classifyObservation(obs(2, RED_ON_BASE, { killed: true })), "execution-error");
  assert.equal(classifyObservation(obs(2, RED_ON_BASE, { timed_out: true })), "execution-error");
  // on exit 0 only stderr is searched for an infrastructure failure
  assert.equal(classifyObservation(obs(0, "test: handles ECONNREFUSED\n", { stderr: "" })), "passed");
  assert.equal(classifyObservation(obs(0, "connect ECONNREFUSED\n", { stderr: "connect ECONNREFUSED\n" })), "execution-error");
  // a capped list stays a recognized failure
  assert.equal(classifyObservation(obs(2, diagnostics(250))), "recognized-failure");
  // absolute strategy gives no delta credit
  const absolute = gateVerdict("absolute", baselineOf(S0), obs(2, RED_ON_BASE));
  assert.equal(absolute.verdict, "failed");
  assert.equal(absolute.reason, "new failures: 2");
});

test("toolchain_fingerprint ignores dependency files, and applyDelta compares it only for kind toolchain", () => {
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "package.json"), '{"name":"x"}\n');
  fs.writeFileSync(path.join(repo, "package-lock.json"), '{"lockfileVersion":3}\n');
  execFileSync("git", ["add", "."], { cwd: repo });
  const before = environmentReceipt(repo, process.env.PATH, ["npm ci"]);
  fs.writeFileSync(path.join(repo, "package-lock.json"), '{"lockfileVersion":3,"packages":{}}\n');
  const after = environmentReceipt(repo, process.env.PATH, ["npm ci"]);
  assert.notEqual(before.fingerprint, after.fingerprint);
  assert.equal(typeof before.toolchain_fingerprint, "string");
  assert.equal(before.toolchain_fingerprint, after.toolchain_fingerprint);
  assert.notEqual(environmentReceipt(repo, process.env.PATH, ["pnpm i"]).toolchain_fingerprint, before.toolchain_fingerprint);

  const log = logFile(RED_ON_BASE);
  const toolchain = applyDelta({ baseline_sigs: S0, baseline_environment: before.toolchain_fingerprint, baseline_environment_kind: "toolchain" }, { exit: 2, log, environment: after });
  assert.equal(toolchain.delta_ok, true);
  assert.equal(toolchain.delta_incomplete, undefined);
  const full = applyDelta({ baseline_sigs: S0, baseline_environment: before.fingerprint }, { exit: 2, log, environment: after });
  assert.equal(full.delta_incomplete, true);
  assert.notEqual(full.delta_ok, true);
  const unchanged = applyDelta({ baseline_sigs: S0, baseline_environment: before.fingerprint }, { exit: 2, log, environment: before });
  assert.equal(unchanged.delta_ok, true);
});

test("a nonzero run with no log still reports a capped baseline by name", () => {
  const baseline = Array.from({ length: 200 }, (_, i) => `error TS2322 in f${i}`);
  const row = applyDelta({ baseline_sigs: baseline }, { exit: 2 });
  assert.equal(row.delta_incomplete, true);
  assert.equal(row.delta_reason, "signature list capped");
  // an exit-0 run is unchanged: no delta fields
  assert.equal(applyDelta({ baseline_sigs: baseline }, { exit: 0 }).delta_incomplete, undefined);
});

// One rule across every verdict path: a capped or truncated list on either side is named on every result that is not
// credited, whichever branch (delta, no baseline, empty failing log, timeout, absolute) decided it.
test("every non-credited verdict names a capped or truncated list, on every path", () => {
  const CUT = `${TS2590}\nFound 1 error.\n... 40 more diagnostics omitted\n`;
  const cappedBaseSigs = obs(2, diagnostics(200)).sigs;
  const sides = {
    "capped candidate": { reason: "signature list capped", baseline: () => baselineOf(S0), baselineSigs: S0, output: diagnostics(200) },
    "capped baseline": { reason: "signature list capped", baseline: () => baselineOf(cappedBaseSigs, { capped: true }), baselineSigs: cappedBaseSigs, output: RED_ON_BASE },
    "truncated candidate": { reason: "evidence incomplete", baseline: () => baselineOf(S0), baselineSigs: S0, output: CUT },
  };
  // [path, applies to the side?, gateVerdict call, applyDelta row (or null where the path has no applyDelta form)]
  const paths = [
    ["delta with baseline", () => true, (s) => gateVerdict("baseline-delta", s.baseline(), obs(2, s.output)), (s) => ({ exit: 2, log: logFile(s.output) })],
    // without a baseline only the candidate's own list can be capped or cut
    ["no baseline", (name) => name !== "capped baseline", (s) => gateVerdict("baseline-delta", null, obs(2, s.output)), null],
    // an empty failing log has no list of its own: only the baseline's can be capped
    ["empty failing log", (name) => name === "capped baseline", (s) => gateVerdict("baseline-delta", s.baseline(), obs(2, "")), () => ({ exit: 2, log: logFile("") })],
    ["timed out", () => true, (s) => gateVerdict("baseline-delta", s.baseline(), obs(2, s.output, { timed_out: true })), (s) => ({ exit: 2, timed_out: true, log: logFile(s.output) })],
    ["absolute", () => true, (s) => gateVerdict("absolute", s.baseline(), obs(2, s.output)), null],
  ];
  let cells = 0;
  for (const [name, side] of Object.entries(sides)) {
    for (const [pathName, applies, gate, row] of paths) {
      if (!applies(name)) continue;
      const label = `${name} × ${pathName}`;
      const verdict = gate(side);
      assert.notEqual(verdict.verdict, "verified", label);
      assert.ok(verdict.reason.includes(side.reason), `${label}: gateVerdict reason ${JSON.stringify(verdict.reason)}`);
      if (row) {
        const applied = applyDelta({ baseline_sigs: side.baselineSigs }, row(side));
        assert.notEqual(applied.delta_ok, true, label);
        assert.equal(applied.delta_incomplete, true, label);
        assert.equal(applied.delta_reason, side.reason, label);
      }
      cells++;
    }
  }
  assert.equal(cells, 12);
  // credited results are untouched: a clean candidate against a capped baseline stays verified absolutely
  assert.equal(gateVerdict("baseline-delta", sides["capped baseline"].baseline(), obs(0, "")).verdict, "verified");
  assert.equal(applyDelta({ baseline_sigs: cappedBaseSigs }, { exit: 0 }).delta_incomplete, undefined);
});

// One case per `return` of the private cores, which the exported wrappers guard (check-delta.mjs lists them):
//   applyDeltaCore  A1 no baseline_sigs  A2 exit 0  A3 timed out or no signature  A4 refused  A5 judged
//   judgeDeltaCore  J1 no baseline  J2 baseline changed  J3 capped  J4 evidence incomplete  J5 comparator changed
//                   J6 environment changed  J7 not a recognized failure  J8 the multiset delta
//   gateVerdictCore G1 passed  G2 blocked  G3 refused  G4 pre-existing only  G5 new failures  G6 absolute
// Where a capped or cut list can reach the return, the non-credited result names it; returns that a capped or cut list
// can never reach (a refusal comes first) are covered clean and carry no incompleteness.
test("every return of the comparator cores carries the cap rule, including no-baseline and exit 0 with zero tests", async () => {
  const { checkResult, checkPassed } = await import("../bin/check-delta.mjs");
  const CAP = "signature list capped";
  const cappedLog = () => logFile(diagnostics(200));
  const cappedBaseSigs = obs(2, diagnostics(200)).sigs;
  const cases = [];
  const fields = (r) => [r.delta_incomplete, r.delta_reason];

  // A1: a host delta check whose baseline is unavailable
  { const check = { cmd: "tsc", delta_of: 0 }; const row = applyDelta(check, checkResult(check, { exit: 2, log: cappedLog() }));
    assert.equal(checkPassed(row), false); assert.deepEqual(fields(row), [true, CAP]); cases.push("A1"); }
  // A1: an ordinary check (no delta_of, no baseline) stays unchanged
  { const row = applyDelta({ cmd: "tsc" }, { exit: 2, log: cappedLog() }); assert.deepEqual(fields(row), [undefined, undefined]); }
  // A2: exit 0 with zero tests executed is not credited, and names the capped candidate
  { const log = logFile(diagnostics(200) + "1..0\n# tests 0\n# pass 0\n# fail 0\n"); const check = { cmd: "node --test", baseline_sigs: [] };
    const row = applyDelta(check, checkResult(check, { exit: 0, log }));
    assert.equal(checkPassed(row), false); assert.deepEqual(fields(row), [true, CAP]); cases.push("A2"); }
  // A2: a clean exit 0 that ran its tests, against a capped baseline, is credited with no refusal (P-5.1)
  { const check = { cmd: "node --test", baseline_sigs: cappedBaseSigs };
    const row = applyDelta(check, checkResult(check, { exit: 0, log: logFile("# tests 1\n# pass 1\n# fail 0\n") }));
    assert.equal(checkPassed(row), true); assert.deepEqual(fields(row), [undefined, undefined]); }
  // A3: timed out (capped candidate), and an empty failing log (capped baseline)
  { const row = applyDelta({ baseline_sigs: S0 }, { exit: 2, timed_out: true, log: cappedLog() }); assert.deepEqual(fields(row), [true, CAP]);
    const empty = applyDelta({ baseline_sigs: cappedBaseSigs }, { exit: 2, log: logFile("") }); assert.deepEqual(fields(empty), [true, CAP]); cases.push("A3"); }
  // A4: refused for the cap
  { const row = applyDelta({ baseline_sigs: S0 }, { exit: 2, log: cappedLog() }); assert.notEqual(row.delta_ok, true); assert.deepEqual(fields(row), [true, CAP]); cases.push("A4"); }
  // A5: judged, below the cap: credited with no fields, or new failures with no fields
  { const ok = applyDelta({ baseline_sigs: S0 }, { exit: 2, log: logFile(RED_ON_BASE) }); assert.equal(ok.delta_ok, true); assert.deepEqual(fields(ok), [undefined, undefined]);
    const bad = applyDelta({ baseline_sigs: S0 }, { exit: 2, log: logFile(`${RED_ON_BASE}${TS2322}\n`) }); assert.equal(bad.delta_ok, false); assert.deepEqual(fields(bad), [undefined, undefined]); cases.push("A5"); }

  const capped = obs(2, diagnostics(200));
  assert.deepEqual(judgeDelta(null, capped), { ok: false, refused: "no baseline", incomplete: CAP }); cases.push("J1");
  assert.deepEqual(judgeDelta(baselineOf(S0, { changed: true }), capped), { ok: false, refused: "baseline changed", incomplete: CAP }); cases.push("J2");
  assert.deepEqual(judgeDelta(baselineOf(S0), capped), { ok: false, refused: CAP }); cases.push("J3");
  // a 200-signature baseline is capped even when its flag was not recorded
  assert.deepEqual(judgeDelta(baselineOf(cappedBaseSigs), obs(2, RED_ON_BASE)), { ok: false, refused: CAP });
  assert.deepEqual(judgeDelta(baselineOf(S0), obs(2, `${RED_ON_BASE}... 40 more diagnostics omitted\n`)), { ok: false, refused: "evidence incomplete" }); cases.push("J4");
  assert.deepEqual(judgeDelta(baselineOf(S0, { comparator: 0 }), obs(2, RED_ON_BASE)), { ok: false, refused: "comparator changed" }); cases.push("J5");
  assert.deepEqual(judgeDelta(baselineOf(S0, { environment: "env-0" }), obs(2, RED_ON_BASE)), { ok: false, refused: "environment changed" }); cases.push("J6");
  assert.deepEqual(judgeDelta(baselineOf(S0), obs(127, "sh: tsc: not found\n")), { ok: false, refused: "not a recognized failure" }); cases.push("J7");
  assert.deepEqual(judgeDelta(baselineOf(S0), obs(2, RED_ON_BASE)), { ok: true, new_sigs: [] }); cases.push("J8");

  const cappedBase = baselineOf(cappedBaseSigs, { capped: true });
  { const g = gateVerdict("baseline-delta", cappedBase, obs(0, "")); assert.equal(g.verdict, "verified"); assert.equal(g.incomplete, undefined); cases.push("G1"); }
  { const g = gateVerdict("baseline-delta", baselineOf(S0), obs(2, diagnostics(200), { timed_out: true })); assert.equal(g.verdict, "blocked"); assert.ok(g.reason.includes(CAP), g.reason); cases.push("G2"); }
  { const g = gateVerdict("baseline-delta", baselineOf(S0), capped); assert.deepEqual([g.verdict, g.reason], ["failed", CAP]); cases.push("G3"); }
  { const g = gateVerdict("baseline-delta", baselineOf(S0), obs(2, RED_ON_BASE)); assert.deepEqual([g.verdict, g.incomplete], ["verified", undefined]); cases.push("G4"); }
  { const g = gateVerdict("baseline-delta", baselineOf(S0), obs(2, `${RED_ON_BASE}${TS2322}\n`)); assert.deepEqual([g.verdict, g.reason, g.incomplete], ["failed", "new failures: 1", undefined]); cases.push("G5"); }
  { const g = gateVerdict("absolute", null, capped); assert.equal(g.verdict, "failed"); assert.ok(g.reason.includes(CAP), g.reason); cases.push("G6"); }

  // The table covers every return the cores have: a new early return in a core fails here until it gets its case.
  const source = fs.readFileSync(new URL("../bin/check-delta.mjs", import.meta.url), "utf8");
  const returnsOf = (name) => {
    const start = source.indexOf(`\nfunction ${name}(`);
    assert.notEqual(start, -1, name);
    const rest = source.slice(start + 1);
    const end = rest.slice(1).search(/\n(?:function |export |const |\/\/ ---- )/);
    return (end === -1 ? rest : rest.slice(0, end + 1)).match(/\breturn\b/g).length;
  };
  const count = (prefix) => cases.filter((c) => c.startsWith(prefix)).length;
  assert.deepEqual(
    [returnsOf("applyDeltaCore"), returnsOf("judgeDeltaCore"), returnsOf("gateVerdictCore")],
    [count("A"), count("J"), count("G")],
  );
  assert.deepEqual(cases, ["A1", "A2", "A3", "A4", "A5", "J1", "J2", "J3", "J4", "J5", "J6", "J7", "J8", "G1", "G2", "G3", "G4", "G5", "G6"]);
});
