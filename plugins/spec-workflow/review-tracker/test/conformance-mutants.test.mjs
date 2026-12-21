// Mutation detection (model-conformance plan step 4, AC-4, pins P-4.1 to P-4.5): the six fixed mutants of guard-record.mjs, their
// replay against Normal traces, and M1's control against the Broken traces. Patch texts and expected results come from the plan.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FIXTURE_FILES, loadFixture } from "../../skills/spec-guard/scripts/conformance/traces.mjs";
import { buildMutant, controlRun, mutationRun } from "../../skills/spec-guard/scripts/conformance/mutants.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(TD, "../../../..");
const SCRIPTS = path.join(TD, "../../skills/spec-guard/scripts");
const RECORD = path.join(SCRIPTS, "guard-record.mjs");
const MAINTAIN = path.join(SCRIPTS, "guard-maintain.mjs");
const WORKSPACE = path.join(TD, "../server/workspace.mjs");
const IDS = ["M1", "M2", "M3", "M4", "M5", "M6"];
const JOBS = Math.max(2, Math.min(8, os.availableParallelism()));

const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const fileSha = (file) => sha(fs.readFileSync(file));
const RECORD_SHA = fileSha(RECORD);
const MAINTAIN_SHA = fileSha(MAINTAIN);

const PLAN_REPLACEMENTS = {
  M1: ["    if (false) {", "    void 0;"],
  M2: ["  const guardedLast = false;"],
  M3: ["      const attempts = [...history, { ...buildResult(), attempt }];", "      writeNew(resultFile, resultText());"],
  M4: ['      if (err?.code === "ENOENT") return { entry: id, slug, attempt, outcome: "pass", reason: "", date: attemptDate(attempt) };'],
  M5: ["    if (false) {", "    writeAtomic(guardsFile, putSection(guardsText, slug, id, renderSection(id, [...history, pending], fixSlug)));"],
  M6: ["      releaseLock(lockFile, holder);"],
};
const PLAN_REMOVED = {
  M1: ["    if (next !== was) {", "    publishAttempts({ specsDir, slug, id, fix: fixSlug, attempts: [...history, pending], guardsText, guardsFault: false, kiLines });"],
  M2: ['  const guardedLast = next.startsWith("guarded ");'],
  M3: ["      writeNew(resultFile, resultText());   // a new file in a new attempt dir", "      const attempts = readAttempts(entryDir, slug, id, faults);"],
  M4: ['      if (err?.code === "ENOENT") missing = true;'],
  M5: ["    if (next !== was) {", "    publishAttempts({ specsDir, slug, id, fix: fixSlug, attempts: [...history, pending], guardsText, guardsFault: false, kiLines });"],
  M6: [],
};
const PUBLICATION = "      pub = publishAttempts({ specsDir, slug, id, fix, attempts, guardsText, guardsFault, kiLines });";

const { fixture: NORMAL, problems: normalProblems } = loadFixture(FIXTURE_FILES["Normal.cfg"]);
assert.deepEqual(normalProblems, [], "the committed Normal fixture loads");
const { fixture: BROKEN, problems: brokenProblems } = loadFixture(FIXTURE_FILES["Broken.cfg"]);
assert.deepEqual(brokenProblems, [], "the committed Broken fixture loads");

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const lineCount = (text, line) => text.split("\n").filter((l) => l === line).length;
const stepNo = (trace, pred) => trace.edges.findIndex((i) => pred(NORMAL.edges[i])) + 1;
const demotesGuarded = (e) => e.action === "DemoteStatus" && NORMAL.states[e.from].status === "guarded";
const writesAhead = (e) => e.action === "WriteAheadSection";

const GUARDED_DEMOTE = NORMAL.traces.find((t) => t.edges.some((i) => demotesGuarded(NORMAL.edges[i])));
const SUBSET = [GUARDED_DEMOTE, ...NORMAL.traces.filter((t) => t !== GUARDED_DEMOTE && t.edges.some((i) => writesAhead(NORMAL.edges[i]))).slice(0, 3)];

let mutationResult = null;
const runMutants = () => (mutationResult ??= mutationRun({ fixture: NORMAL, traces: SUBSET, jobs: JOBS }));
let controlResult = null;
const runControl = () => (controlResult ??= controlRun({ fixture: BROKEN, jobs: JOBS }));

test("P-4.1 buildMutant writes each patched recorder with absolute imports outside the repo, and refuses an unmatched anchor", () => {
  const original = fs.readFileSync(RECORD, "utf8");
  const outRoot = tmp("conf-mutants-");
  try {
    const shas = new Set();
    for (const id of IDS) {
      const built = buildMutant(id, path.join(outRoot, id));
      assert.equal(built.path, path.join(outRoot, id, "guard-record.mjs"));
      const text = fs.readFileSync(built.path, "utf8");
      assert.equal(built.sha256, sha(text));
      assert.notEqual(built.sha256, RECORD_SHA, `${id} differs from the original`);
      assert.notEqual(built.sourceSha256, RECORD_SHA, `${id} source differs from the original`);
      shas.add(built.sourceSha256);
      assert.ok(text.includes(`from ${JSON.stringify(pathToFileURL(WORKSPACE).href)};`), `${id} imports workspace.mjs by file URL`);
      assert.ok(text.includes(`from ${JSON.stringify(pathToFileURL(MAINTAIN).href)};`), `${id} imports guard-maintain.mjs by file URL`);
      assert.ok(!text.includes('"../../../review-tracker/server/workspace.mjs"') && !text.includes('"./guard-maintain.mjs"'));
      for (const line of PLAN_REPLACEMENTS[id]) assert.ok(text.split("\n").includes(line), `${id} contains ${line}`);
      for (const line of PLAN_REMOVED[id]) {
        assert.equal(lineCount(original, line), 1, `${id}: the plan's anchor is one line of the original`);
        assert.equal(lineCount(text, line), 0, `${id} no longer contains ${line}`);
      }
      const unrewritten = text
        .replace(JSON.stringify(pathToFileURL(WORKSPACE).href), '"../../../review-tracker/server/workspace.mjs"')
        .replace(JSON.stringify(pathToFileURL(MAINTAIN).href), '"./guard-maintain.mjs"');
      assert.equal(built.sourceSha256, sha(unrewritten), `${id} sourceSha256 is the patched text with the relative imports`);
    }
    assert.equal(shas.size, IDS.length, "six distinct mutants");

    const lines = (id) => fs.readFileSync(path.join(outRoot, id, "guard-record.mjs"), "utf8").split("\n");
    const m3 = lines("M3");
    assert.equal(m3[m3.indexOf(PUBLICATION) + 1], "      writeNew(resultFile, resultText());", "M3 writes result.json right after the publication");
    const m6 = lines("M6");
    assert.equal(m6[m6.indexOf(PUBLICATION) - 1], "      releaseLock(lockFile, holder);", "M6 releases the lock right before the publication");

    const anchorless = path.join(outRoot, "anchorless.mjs");
    fs.writeFileSync(anchorless, original.split("\n").filter((l) => l !== '  const guardedLast = next.startsWith("guarded ");').join("\n"));
    assert.throws(() => buildMutant("M2", path.join(outRoot, "skipped"), { source: anchorless }), { message: "mutant M2: anchor 1 matched 0 times" });
    assert.equal(fs.existsSync(path.join(outRoot, "skipped")), false, "nothing is written for a refused mutant");

    const doubled = path.join(outRoot, "doubled.mjs");
    fs.writeFileSync(doubled, `${original}\n  const guardedLast = next.startsWith("guarded ");\n`);
    assert.throws(() => buildMutant("M2", path.join(outRoot, "twice"), { source: doubled }), { message: "mutant M2: anchor 1 matched 2 times" });

    const inRepo = path.join(SCRIPTS, "conformance", "mutant-out");
    assert.throws(() => buildMutant("M1", inRepo), /inside the repo/);
    assert.equal(fs.existsSync(inRepo), false, "nothing is written in the repo");
  } finally {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
  assert.equal(fileSha(RECORD), RECORD_SHA, "the repo recorder is unchanged");
});

test("P-4.2 mutationRun reports every mutant with its source sha256, traces run, detection and rate", async () => {
  assert.ok(GUARDED_DEMOTE, "a Normal trace demotes a guarded Status");
  assert.equal(SUBSET.length, 4);
  const result = await runMutants();
  assert.deepEqual(Object.keys(result.mutants), IDS);
  const outRoot = tmp("conf-mutants-sha-");
  try {
    for (const id of IDS) {
      const m = result.mutants[id];
      assert.deepEqual(Object.keys(m).sort(), ["detected", "first", "recorder_sha256", "traces_run"]);
      assert.equal(m.recorder_sha256, buildMutant(id, path.join(outRoot, id)).sourceSha256, `${id} recorder_sha256`);
      assert.notEqual(m.recorder_sha256, RECORD_SHA);
      assert.equal(m.traces_run, 4);
      if (m.detected) {
        assert.ok(SUBSET.some((t) => t.id === m.first.trace), `${id} first names a replayed trace`);
        assert.ok(Number.isInteger(m.first.step) && m.first.step >= 1);
        const firstIdx = SUBSET.findIndex((t) => t.id === m.first.trace);
        const records = result.runs[id];
        assert.equal(records[firstIdx].result, "discrepancy");
        assert.ok(records.slice(0, firstIdx).every((r) => r.result !== "discrepancy"), `${id} first is the lowest trace index`);
        assert.equal(m.first.step, records[firstIdx].discrepancies[0].step);
      } else {
        assert.equal(m.first, null);
        assert.ok(result.runs[id].every((r) => r.result !== "discrepancy"));
      }
    }
  } finally {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
  assert.equal(new Set(IDS.map((id) => result.mutants[id].recorder_sha256)).size, 6);
  assert.match(result.rate, /^[0-6]\/6$/);
  assert.equal(result.rate, `${IDS.filter((id) => result.mutants[id].detected).length}/6`);
  assert.equal(fileSha(RECORD), RECORD_SHA, "the repo recorder is unchanged");
  assert.equal(fileSha(MAINTAIN), MAINTAIN_SHA, "the repo maintainer is unchanged");
});

test("P-4.3 M1 is detected by its write-ahead step, M5 on the guarded demotion, M3 at its PersistResult step", async () => {
  const result = await runMutants();
  const byId = new Map(SUBSET.map((t) => [t.id, t]));

  const m1 = result.mutants.M1;
  assert.equal(m1.detected, true, "M1 is detected");
  assert.ok(m1.first.step <= stepNo(byId.get(m1.first.trace), writesAhead), "M1 first discrepancy at or before its WriteAheadSection");

  assert.equal(result.mutants.M5.detected, true, "M5 is detected");
  const m5Demote = result.runs.M5[SUBSET.indexOf(GUARDED_DEMOTE)];
  assert.equal(m5Demote.id, GUARDED_DEMOTE.id);
  assert.equal(m5Demote.result, "discrepancy", "M5 is detected on the trace that demotes a guarded Status");

  const m3 = result.mutants.M3;
  assert.equal(m3.detected, true, "M3 is detected");
  const m3Trace = byId.get(m3.first.trace);
  assert.equal(m3.first.step, stepNo(m3Trace, (e) => e.action === "PersistResult"), "M3 first discrepancy is the first PersistResult step");
  const d = result.runs.M3[SUBSET.indexOf(m3Trace)].discrepancies[0];
  assert.match(String(d.expected), /^writeFileSync .*result\.json$/, "the result.json create was expected");
  assert.match(String(d.observed), /^renameSync demo\.(guards|known-issues)\.md$/, "a rename onto the guards or known-issues file was observed");
});

test("P-4.4 controlRun replays M1 over every Broken trace and reaches a masquerade, the first in trace order", async () => {
  const control = await runControl();
  assert.equal(control.traces_run, BROKEN.traces.length, "every Broken trace is replayed");
  assert.equal(control.runs.length, BROKEN.traces.length);
  assert.ok(control.masquerade, "M1 reaches a masquerade under Broken.cfg");

  const isMasquerade = (o) => o && typeof o === "object"
    && (o.status === "guarded" || o.section === "pass")
    && !(o.attempts.length && o.attempts.at(-1).persisted && o.attempts.at(-1).outcome === "pass");
  const traceIdx = control.runs.findIndex((r) => r.id === control.masquerade.trace);
  assert.equal(control.runs[traceIdx].id, BROKEN.traces[traceIdx].id);
  for (const r of control.runs.slice(0, traceIdx)) {
    assert.ok(r.step_records.every((s) => !isMasquerade(s.observed)), `no masquerade in ${r.id} before the reported one`);
  }
  const records = control.runs[traceIdx].step_records;
  const at = records.find((s) => s.step === control.masquerade.step);
  assert.ok(isMasquerade(at.observed), "the observed state masquerades");
  assert.ok(records.filter((s) => s.step < control.masquerade.step).every((s) => !isMasquerade(s.observed)), "it is the trace's first");
  assert.equal(fileSha(RECORD), RECORD_SHA, "the repo recorder is unchanged");
  assert.ok(!fs.existsSync(path.join(REPO, ".claude/specs/demo.guards.md")), "nothing is written in the repo's specs dir");
});

test("P-4.5 the repo's guard-record.mjs has the same sha256 before and after the P-4.2 and P-4.4 runs", async () => {
  const before = fileSha(RECORD);
  assert.equal(before, RECORD_SHA, "the hash taken at load is the repo recorder's");
  const [mutation, control] = await Promise.all([runMutants(), runControl()]);
  assert.equal(Object.keys(mutation.mutants).length, IDS.length, "the P-4.2 run replayed every mutant");
  assert.equal(control.traces_run, BROKEN.traces.length, "the P-4.4 run replayed every Broken trace");
  assert.equal(fileSha(RECORD), before, "guard-record.mjs is unchanged after the P-4.2 and P-4.4 runs");
});
