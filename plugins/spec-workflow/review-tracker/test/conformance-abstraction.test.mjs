// The conformance definition (model-conformance plan step 2, AC-3, pins P-3.1 to P-3.4): observe reads the abstract state from a
// hand-built specs dir, expected takes it from a model state, and classify gives each step its verdict. Expected values come from
// the plan's rules, never from the module under test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderSection } from "../../skills/spec-guard/scripts/guard-record.mjs";
import { observe, expected, classify } from "../../skills/spec-guard/scripts/conformance/abstraction.mjs";

const SLUG = "demo";
const ID = "KI-1";
const PIDS = { r1: 41001, r2: 41002 };

function specsDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-abstraction-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const attemptRecord = (attempt, outcome, extra = {}) => ({ entry: ID, slug: SLUG, attempt, outcome, date: "2026-12-21", ...extra });

function writeGuards(dir, sections) {
  fs.writeFileSync(path.join(dir, `${SLUG}.guards.md`), `# Guards: ${SLUG}\n\n${sections.join("\n")}\n`);
}

function writeStatus(dir, status) {
  const rows = [
    "| ID | Trigger | Status |",
    "|---|---|---|",
    `| KI-0 | other entry | guarded 2026-12-01 |`,
    `| ${ID} | the demo trigger | ${status} |`,
  ];
  fs.writeFileSync(path.join(dir, `${SLUG}.known-issues.md`), `# Known issues\n\n${rows.join("\n")}\n`);
}

test("P-3.1 observe reads attempts in orderAttempts order, persisted only with a parsing result.json", (t) => {
  const dir = specsDir(t);
  const entry = path.join(dir, `${SLUG}.guards.evidence`, ID);
  const make = (name, result) => {
    fs.mkdirSync(path.join(entry, name), { recursive: true });
    if (result !== undefined) fs.writeFileSync(path.join(entry, name, "result.json"), result);
  };
  make("20261221T000000Z-010", JSON.stringify(attemptRecord("20261221T000000Z-010", "stale")));
  make("20261221T000000Z-002", JSON.stringify(attemptRecord("20261221T000000Z-002", "failed")));
  make("20261220T235959Z-001", JSON.stringify(attemptRecord("20261220T235959Z-001", "pass")));
  make("20261221T000000Z-011");
  make("20261221T000000Z-012", "{not json");
  make("20261221T000000Z-013", JSON.stringify({ entry: ID }));
  make("not-an-attempt", JSON.stringify({ outcome: "pass" }));
  assert.deepEqual(observe({ specsDir: dir, slug: SLUG, id: ID, pids: PIDS }).attempts, [
    { persisted: true, outcome: "pass" },
    { persisted: true, outcome: "failed" },
    { persisted: true, outcome: "stale" },
    { persisted: false, outcome: null },
    { persisted: false, outcome: null },
    { persisted: false, outcome: null },
  ]);
});

test("P-3.1 observe reads attempts as an empty list when the entry has no evidence dir", (t) => {
  const dir = specsDir(t);
  assert.deepEqual(observe({ specsDir: dir, slug: SLUG, id: ID, pids: PIDS }).attempts, []);
});

test("P-3.1 observe reads the section none, blocked, pass, failed and stale", (t) => {
  const dir = specsDir(t);
  const section = () => observe({ specsDir: dir, slug: SLUG, id: ID, pids: PIDS }).section;
  assert.equal(section(), "none");

  const other = renderSection("KI-0", [attemptRecord("20261201T000000Z-001", "pass")], null);
  writeGuards(dir, [other]);
  assert.equal(section(), "none");

  const writeAhead = attemptRecord("20261221T000000Z-002", "blocked", {
    reason: "recheck 20261221T000000Z-002 in progress since 2026-12-21T00:00:00.000Z; if this stays, the recorder was interrupted",
  });
  const history = [attemptRecord("20261221T000000Z-001", "pass")];
  writeGuards(dir, [renderSection(ID, [...history, writeAhead], null), other]);
  assert.equal(section(), "blocked");

  for (const outcome of ["pass", "failed", "stale"]) {
    const latest = attemptRecord("20261221T000000Z-003", outcome, outcome === "stale" ? { reason: "covered code changed" } : {});
    writeGuards(dir, [other, renderSection(ID, [...history, latest], null)]);
    assert.equal(section(), outcome);
  }
});

test("P-3.1 observe reads the status guarded only for a Status cell starting `guarded `", (t) => {
  const dir = specsDir(t);
  const cases = [
    ["guarded 2026-12-21", "guarded"],
    ["open", "not guarded"],
    ["guard blocked 2026-12-21 (last pass 2026-12-20)", "not guarded"],
    ["guard failed 2026-12-21: demo-ki-1", "not guarded"],
  ];
  for (const [cell, want] of cases) {
    writeStatus(dir, cell);
    assert.equal(observe({ specsDir: dir, slug: SLUG, id: ID, pids: PIDS }).status, want, cell);
  }
});

test("P-3.1 observe reads the lock holder r1, r2, other and none", (t) => {
  const dir = specsDir(t);
  const lockFile = path.join(dir, `${SLUG}.guards.lock`);
  const lock = () => observe({ specsDir: dir, slug: SLUG, id: ID, pids: PIDS }).lock;
  assert.equal(lock(), "none");
  fs.writeFileSync(lockFile, `${PIDS.r1} 1766275200000 0123456789ab\n`);
  assert.equal(lock(), "r1");
  fs.writeFileSync(lockFile, `${PIDS.r2} 1766275200000 0123456789ab\n`);
  assert.equal(lock(), "r2");
  fs.writeFileSync(lockFile, `41003 1766275200000 0123456789ab\n`);
  assert.equal(lock(), "other");
});

test("P-3.1 expected keeps attempts, section, status and lock and drops phase and witnessed", () => {
  const model = {
    attempts: [{ outcome: "pass", persisted: true }, { outcome: "failed", persisted: false }],
    section: "blocked",
    status: "guard blocked",
    lock: "r2",
    phase: { r1: "finished", r2: "created" },
    witnessed: true,
  };
  assert.deepEqual(expected(model), {
    attempts: [{ persisted: true, outcome: "pass" }, { persisted: false, outcome: null }],
    section: "blocked",
    status: "not guarded",
    lock: "r2",
  });
  assert.deepEqual(expected({ attempts: [], section: "none", status: "open", lock: "none", phase: {}, witnessed: false }), {
    attempts: [],
    section: "none",
    status: "not guarded",
    lock: "none",
  });
  assert.equal(expected({ ...model, status: "guarded" }).status, "guarded");
});

const P = (outcome) => ({ persisted: true, outcome });
const U = { persisted: false, outcome: null };
const st = (attempts, section, status, lock) => ({ attempts, section, status, lock });

// AD-1: a non-pass PublishSection whose recorder wrote the Status (not guarded) and left the section as it was
function ad1Input() {
  return {
    action: "PublishSection",
    params: { r: "r1" },
    pre: st([P("pass"), P("failed")], "blocked", "guarded", "r1"),
    expected: st([P("pass"), P("failed")], "failed", "guarded", "r1"),
    observed: st([P("pass"), P("failed")], "blocked", "not guarded", "r1"),
    ops: [{ op: "renameSync", path: `${SLUG}.known-issues.md` }],
    crashedHolder: null,
  };
}

// AD-2: DemoteStatus on a Status that is not guarded, with no recorder operation behind it
function ad2Input() {
  const s = st([P("failed")], "failed", "not guarded", "r2");
  return { action: "DemoteStatus", params: { r: "r2" }, pre: s, expected: s, observed: { ...s }, ops: [], crashedHolder: null };
}

// AD-3: after Reclaim the dead holder's lock file is still on disk
function ad3Input() {
  return {
    action: "Reclaim",
    params: {},
    pre: st([P("pass"), U], "blocked", "not guarded", "r1"),
    expected: st([P("pass"), U], "blocked", "not guarded", "none"),
    observed: st([P("pass"), U], "blocked", "not guarded", "r1"),
    ops: [],
    crashedHolder: "r1",
  };
}

const withObserved = (input, change) => ({ ...input, observed: { ...input.observed, ...change } });

test("P-3.2 classify admits AD-1, AD-2 and AD-3 on one input built to each predicate", () => {
  assert.deepEqual(classify(ad1Input()), { kind: "admitted", ad: "AD-1", fields: ["section", "status"] });
  assert.deepEqual(classify(ad2Input()), { kind: "admitted", ad: "AD-2", fields: [] });
  assert.deepEqual(classify(ad3Input()), { kind: "admitted", ad: "AD-3", fields: ["lock"] });
});

test("P-3.2 classify gives conforms for equal states that no AD describes", () => {
  const s = st([P("pass")], "pass", "guarded", "r1");
  assert.deepEqual(classify({ action: "PublishStatus", params: { r: "r1" }, pre: s, expected: s, observed: { ...s }, ops: [] }), {
    kind: "conforms", ad: null, fields: [],
  });
  const demoted = st([P("pass")], "pass", "not guarded", "r1");
  const withRename = { action: "DemoteStatus", params: { r: "r1" }, pre: st([P("pass")], "pass", "guarded", "r1"), expected: demoted, observed: { ...demoted }, ops: [{ op: "renameSync", path: `${SLUG}.known-issues.md` }] };
  assert.equal(classify(withRename).kind, "conforms");
});

test("P-3.2 AD-1 with a difference outside section and status is a discrepancy", () => {
  const base = ad1Input();
  assert.deepEqual(classify(withObserved(base, { attempts: [P("pass"), U] })), { kind: "discrepancy", ad: null, fields: ["attempts", "section", "status"] });
  assert.deepEqual(classify(withObserved(base, { lock: "none" })), { kind: "discrepancy", ad: null, fields: ["section", "status", "lock"] });
  assert.deepEqual(classify(withObserved(base, { section: "stale" })), { kind: "discrepancy", ad: null, fields: ["section", "status"] });
  const notGuardedExpected = { ...base, expected: { ...base.expected, status: "not guarded" } };
  assert.equal(classify(notGuardedExpected).kind, "admitted");
  assert.deepEqual(classify(withObserved(notGuardedExpected, { status: "guarded" })), { kind: "discrepancy", ad: null, fields: ["section", "status"] });
  const passPublication = { ...base, expected: { ...base.expected, attempts: [P("failed"), P("pass")], section: "pass" }, observed: { ...base.observed, attempts: [P("failed"), P("pass")] } };
  assert.equal(classify(passPublication).kind, "discrepancy");
  assert.equal(classify({ ...base, action: "PublishStatus" }).kind, "discrepancy");
});

test("P-3.2 AD-2 with any field differing is a discrepancy", () => {
  const base = ad2Input();
  assert.deepEqual(classify(withObserved(base, { attempts: [U] })), { kind: "discrepancy", ad: null, fields: ["attempts"] });
  assert.deepEqual(classify(withObserved(base, { lock: "none" })), { kind: "discrepancy", ad: null, fields: ["lock"] });
  assert.deepEqual(classify(withObserved(base, { section: "stale" })), { kind: "discrepancy", ad: null, fields: ["section"] });
  assert.deepEqual(classify(withObserved(base, { status: "guarded" })), { kind: "discrepancy", ad: null, fields: ["status"] });
  assert.deepEqual(classify({ ...base, ops: [{ op: "renameSync", path: `${SLUG}.known-issues.md` }] }), { kind: "conforms", ad: null, fields: [] });
});

test("P-3.2 AD-3 with a difference besides the crashed holder's lock is a discrepancy", () => {
  const base = ad3Input();
  assert.deepEqual(classify(withObserved(base, { attempts: [P("pass"), P("failed")] })), { kind: "discrepancy", ad: null, fields: ["attempts", "lock"] });
  assert.deepEqual(classify(withObserved(base, { section: "failed" })), { kind: "discrepancy", ad: null, fields: ["section", "lock"] });
  assert.deepEqual(classify(withObserved(base, { lock: "r2" })), { kind: "discrepancy", ad: null, fields: ["lock"] });
  assert.deepEqual(classify(withObserved(base, { lock: "other" })), { kind: "discrepancy", ad: null, fields: ["lock"] });

  const passed = st([P("failed"), P("pass")], "pass", "guarded", "none");
  const guardedBase = { ...base, pre: { ...passed, lock: "r1" }, expected: passed, observed: { ...passed, lock: "r1" } };
  assert.equal(classify(guardedBase).kind, "admitted");
  assert.deepEqual(classify(withObserved(guardedBase, { status: "not guarded" })), { kind: "discrepancy", ad: null, fields: ["status", "lock"] });
  const notGuarded = { ...guardedBase, expected: { ...passed, status: "not guarded" }, observed: { ...passed, status: "not guarded", lock: "r1" } };
  assert.equal(classify(notGuarded).kind, "admitted");
  assert.deepEqual(classify(withObserved(notGuarded, { status: "guarded" })), { kind: "discrepancy", ad: null, fields: ["status", "lock"] });
});

test("P-3.2 AD-3 with crashedHolder null is a discrepancy", () => {
  assert.deepEqual(classify({ ...ad3Input(), crashedHolder: null }), { kind: "discrepancy", ad: null, fields: ["lock"] });
  assert.deepEqual(classify({ ...ad3Input(), crashedHolder: undefined }), { kind: "discrepancy", ad: null, fields: ["lock"] });
});

test("P-3.3 classify gives a discrepancy for a section difference with no AD", () => {
  const want = st([P("pass")], "pass", "not guarded", "r1");
  const input = { action: "PublishSection", params: { r: "r1" }, pre: st([P("pass")], "blocked", "not guarded", "r1"), expected: want, observed: { ...want, section: "failed" }, ops: [{ op: "renameSync", path: `${SLUG}.guards.md` }], crashedHolder: null };
  assert.deepEqual(classify(input), { kind: "discrepancy", ad: null, fields: ["section"] });
  const persist = { action: "PersistResult", params: { r: "r1" }, pre: st([U], "blocked", "not guarded", "r1"), expected: st([P("failed")], "blocked", "not guarded", "r1"), observed: st([P("failed")], "failed", "not guarded", "r1"), ops: [], crashedHolder: null };
  assert.deepEqual(classify(persist), { kind: "discrepancy", ad: null, fields: ["section"] });
});

test("P-3.3 classify gives a discrepancy for a status difference on DemoteStatus with pre.status guarded", () => {
  const pre = st([P("pass")], "pass", "guarded", "r1");
  const input = { action: "DemoteStatus", params: { r: "r1" }, pre, expected: { ...pre, status: "not guarded" }, observed: { ...pre }, ops: [], crashedHolder: null };
  assert.deepEqual(classify(input), { kind: "discrepancy", ad: null, fields: ["status"] });
});

test("P-3.3 a rename onto a result.json or a second create of one is a settleBlocked discrepancy", () => {
  const want = st([P("pass"), P("blocked")], "blocked", "not guarded", "r1");
  const step = (ops) => ({ action: "PersistResult", params: { r: "r1" }, pre: st([P("pass"), U], "blocked", "not guarded", "r1"), expected: want, observed: { ...want }, ops, crashedHolder: null });
  const resultJson = `${SLUG}.guards.evidence/${ID}/20261221T000000Z-002/result.json`;
  assert.deepEqual(classify(step([{ op: "renameSync", path: resultJson }])), { kind: "discrepancy", ad: null, fields: ["settleBlocked"] });
  assert.deepEqual(classify(step([{ op: "writeFileSync", path: resultJson }, { op: "writeFileSync", path: resultJson }])), { kind: "discrepancy", ad: null, fields: ["settleBlocked"] });
  assert.deepEqual(classify(step([{ op: "writeFileSync", path: resultJson }])), { kind: "conforms", ad: null, fields: [] });
  const earlier = `${SLUG}.guards.evidence/${ID}/20261221T000000Z-001/result.json`;
  const onEarlier = classify({ ...ad3Input(), ops: [{ op: "renameSync", path: earlier }] });
  assert.deepEqual(onEarlier, { kind: "discrepancy", ad: null, fields: ["settleBlocked", "lock"] });
});

test("P-3.4 an AD-3 shape with observed status guarded over a latest attempt that is not a persisted pass is a discrepancy", () => {
  const masquerade = st([P("pass"), U], "blocked", "guarded", "none");
  const input = { ...ad3Input(), pre: { ...masquerade, lock: "r1" }, expected: masquerade, observed: { ...masquerade, lock: "r1" } };
  assert.deepEqual(classify(input), { kind: "discrepancy", ad: null, fields: ["lock"] });
  const overFailed = st([P("pass"), P("failed")], "pass", "not guarded", "none");
  const sectionInput = { ...ad3Input(), pre: { ...overFailed, lock: "r1" }, expected: overFailed, observed: { ...overFailed, lock: "r1" } };
  assert.deepEqual(classify(sectionInput), { kind: "discrepancy", ad: null, fields: ["lock"] });
});

test("P-3.4 an AD-1 or AD-2 shape whose observed section is pass over a non-pass latest attempt is a discrepancy", () => {
  const ad1 = ad1Input();
  const ad1Masquerade = { ...ad1, pre: { ...ad1.pre, section: "pass" }, observed: { ...ad1.observed, section: "pass" } };
  assert.deepEqual(classify(ad1Masquerade), { kind: "discrepancy", ad: null, fields: ["section", "status"] });
  const s = st([P("pass"), P("failed")], "pass", "not guarded", "r2");
  const ad2Masquerade = { ...ad2Input(), pre: s, expected: s, observed: { ...s } };
  assert.deepEqual(classify(ad2Masquerade), { kind: "discrepancy", ad: null, fields: ["section"] });
});
