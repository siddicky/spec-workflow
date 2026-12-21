// The replay harness (model-conformance plan step 3, AC-2, pins P-2.1 to P-2.6): real Normal traces replayed against the repo's
// guard-record.mjs, expected states altered in memory, and stand-in recorders that make the wrong operation, exit early or stall.
// Expected results come from the plan's rules (the step-to-operation table, the result and run-result rules), never from the
// harness under test.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FIXTURE_FILES, loadFixture } from "../../skills/spec-guard/scripts/conformance/traces.mjs";
import { replayRun, replayTrace, runResult } from "../../skills/spec-guard/scripts/conformance/replay.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(TD, "../../../..");
const SCRIPTS = path.join(TD, "../../skills/spec-guard/scripts");
const RECORD = path.join(SCRIPTS, "guard-record.mjs");
const MAINTAIN = path.join(SCRIPTS, "guard-maintain.mjs");
const PRELOAD = path.join(SCRIPTS, "conformance/preload.mjs");
const RESULTS = new Set(["conforms", "admitted divergence", "discrepancy", "inconclusive"]);
const KINDS = new Set(["conforms", "admitted", "discrepancy"]);

const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const fileSha = (file) => sha(fs.readFileSync(file));

const { fixture: NORMAL, problems } = loadFixture(FIXTURE_FILES["Normal.cfg"]);
assert.deepEqual(problems, [], "the committed Normal fixture loads");

const edgeAt = (trace, k) => NORMAL.edges[trace.edges[k]];
const stepIndex = (trace, pred) => trace.edges.findIndex((i, k) => pred(NORMAL.edges[i], k, trace));
const firstTrace = (pred) => {
  for (const trace of NORMAL.traces) {
    const k = stepIndex(trace, pred);
    if (k >= 0) return { trace, k };
  }
  throw new Error("no trace matches");
};

const lastPersisted = (attempts) => [...attempts].reverse().find((a) => a.persisted)?.outcome ?? "none";
const isPassPublication = (e) => (e.action === "PublishSection" || e.action === "PublishStatus") && lastPersisted(NORMAL.states[e.from].attempts) === "pass";

// the first Normal traces that together contain a Crash, a Reclaim, a pass publication and a failed, a blocked and a stale CreateAttempt
const SUBSET = (() => {
  const want = {
    crash: (e) => e.action === "Crash",
    reclaim: (e) => e.action === "Reclaim",
    passPublication: isPassPublication,
    failed: (e) => e.action === "CreateAttempt" && e.params.o === "failed",
    blocked: (e) => e.action === "CreateAttempt" && e.params.o === "blocked",
    stale: (e) => e.action === "CreateAttempt" && e.params.o === "stale",
  };
  const missing = new Set(Object.keys(want));
  const out = [];
  for (const trace of NORMAL.traces) {
    if (!missing.size) break;
    out.push(trace);
    for (const key of [...missing]) if (trace.edges.some((i) => want[key](NORMAL.edges[i]))) missing.delete(key);
  }
  assert.equal(missing.size, 0);
  return out;
})();

function walkSha(dir) {
  const out = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r); else if (e.isFile()) out[r] = fileSha(path.join(dir, r));
    }
  };
  walk("");
  return out;
}

const protectedShas = () => ({ specs: walkSha(path.join(REPO, ".claude/specs")), record: fileSha(RECORD), maintain: fileSha(MAINTAIN) });

let subsetRun = null;
const runSubset = () => {
  subsetRun ??= (async () => {
    const before = protectedShas();
    const run = await replayRun({ traces: SUBSET.map((t) => t.id), variant: "base", jobs: 4 });
    return { run, before, after: protectedShas() };
  })();
  return subsetRun;
};

const scratch = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "conformance-replay-test-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const standIn = (dir, name, source) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, source);
  return { path: file, sha256: fileSha(file) };
};

const assertPidsGone = (record) => {
  assert.ok(Object.keys(record.pids).length > 0, "the trace started a recorder");
  for (const pid of Object.values(record.pids)) {
    assert.throws(() => process.kill(pid, 0), (err) => err.code === "ESRCH", `recorder pid ${pid} is not alive`);
  }
};

// an in-memory copy of the fixture whose expected state at step k of the trace is `alter` of the original target; the step's edge
// is a new edge with the same source, action and params, so no other step's state and no operation changes
function alteredAt(trace, k, alter) {
  const fixture = structuredClone(NORMAL);
  const edge = edgeAt(trace, k);
  const id = "altered-expected-state";
  fixture.states[id] = alter(structuredClone(NORMAL.states[edge.to]));
  fixture.edges.push({ ...edge, to: id });
  const edges = [...trace.edges];
  edges[k] = fixture.edges.length - 1;
  return { fixture, trace: { ...trace, edges } };
}

test("P-2.1 a subset of real Normal traces each runs to its end with exactly one result and the outcomes its CreateAttempts name", async () => {
  const { run } = await runSubset();
  assert.equal(run.variant, "base");
  assert.equal(run.recorder_sha256, fileSha(RECORD));
  assert.deepEqual(run.traces.map((t) => t.id), SUBSET.map((t) => t.id));
  const persisted = [];
  for (const [i, record] of run.traces.entries()) {
    const trace = SUBSET[i];
    assert.ok(RESULTS.has(record.result), `${record.id}: one result, got ${record.result}`);
    assert.equal(record.steps, trace.edges.length);
    assert.equal(record.truncated, false, `${record.id} runs to its end: ${JSON.stringify(record.discrepancies[0] ?? record.reason ?? null)}`);
    assert.equal(record.steps_run, trace.edges.length, `${record.id} runs to its end`);
    const created = trace.edges.map((e) => NORMAL.edges[e]).filter((e) => e.action === "CreateAttempt").map((e) => e.params.o);
    for (const [j, a] of record.end_state.attempts.entries()) {
      if (a.persisted) assert.equal(a.outcome, created[j], `${record.id} attempt ${j + 1}`);
    }
    assert.deepEqual(record.attempts.map((a) => a.outcome), record.end_state.attempts.filter((a) => a.persisted).map((a) => a.outcome));
    persisted.push(...record.attempts);
  }
  assert.ok(persisted.some((a) => a.outcome === "blocked" && a.reason === "uncommitted changes outside .claude/specs: blocked.flag"), JSON.stringify(persisted));
  assert.ok(persisted.some((a) => a.outcome === "stale"), JSON.stringify(persisted));
});

test("P-2.2 the run is not established for no traces, a recorder sha256 mismatch, an inconclusive trace and a truncated one", async (t) => {
  const empty = await replayRun({ traces: [], variant: "base" });
  assert.equal(empty.result, "not established: no traces");
  assert.equal(runResult([]), "not established: no traces");

  const first = NORMAL.traces[0];
  const mismatch = await replayTrace({ trace: first, fixture: NORMAL, recorderPath: RECORD, expectedSha256: "0".repeat(64), timeoutMs: 5000 });
  assert.deepEqual(mismatch.pids, {}, "no recorder starts when its sha256 differs");
  assert.match(runResult([mismatch]), /^not established: recorder sha256 [0-9a-f]{64} differs from 0{64}$/);

  const dir = scratch(t);
  const stall = standIn(dir, "stall.mjs", "setInterval(() => {}, 1000);\n");
  const stalled = await replayTrace({ trace: first, fixture: NORMAL, recorderPath: stall.path, expectedSha256: stall.sha256, timeoutMs: 500 });
  assert.equal(stalled.result, "inconclusive");
  assert.match(runResult([stalled]), new RegExp(`^not established: inconclusive ${first.id} \\(.+\\)$`));
  assertPidsGone(stalled);

  const record = { id: "N-009", result: "conforms", truncated: false, steps: 15, steps_run: 12, discrepancies: [], admitted: [] };
  assert.equal(runResult([record]), "not established: truncated N-009 at step 13");
});

test("P-2.2 a sandbox setup failure is an inconclusive trace naming sandbox setup, and the run is not established", async (t) => {
  const first = NORMAL.traces[0];
  const parent = scratch(t);
  const run = () => replayRun({ traces: [first.id], variant: "base" });
  const single = () => replayTrace({ trace: first, fixture: NORMAL, recorderPath: RECORD, expectedSha256: fileSha(RECORD) });
  const cases = [
    { name: "git missing for the run template", key: "PATH", value: path.join(parent, "no-bin"), replay: run },
    { name: "no temp dir for the run root", key: "TMPDIR", value: path.join(parent, "no-temp"), replay: run },
    { name: "no temp dir for a stand-alone trace root", key: "TMPDIR", value: path.join(parent, "no-temp"), replay: single },
  ];
  for (const { name, key, value, replay } of cases) {
    const saved = process.env[key];
    process.env[key] = value;
    let result;
    try {
      result = await replay();
    } finally {
      if (saved === undefined) delete process.env[key]; else process.env[key] = saved;
    }
    const records = result.traces ?? [result];
    assert.deepEqual(records.map((r) => r.id), [first.id], name);
    assert.equal(records[0].result, "inconclusive", name);
    assert.match(records[0].reason, /^sandbox setup: /, name);
    assert.match(result.traces ? result.result : runResult(records), new RegExp(`^not established: inconclusive ${first.id} \\(sandbox setup: `), name);
  }
});

test("P-2.3 a wrong expected state at one step is a discrepancy at that step naming the field, and the trace runs to its end", async () => {
  const persist = firstTrace((e) => e.action === "PersistResult");
  const section = firstTrace((e) => e.action === "PublishSection" && isPassPublication(e));
  const status = firstTrace((e) => e.action === "PublishStatus" && isPassPublication(e));
  const cases = [
    { ...persist, field: "attempts", alter: (s) => { s.attempts[s.attempts.length - 1].persisted = false; return s; } },
    { ...section, field: "section", alter: (s) => { s.section = "failed"; return s; } },
    { ...status, field: "status", alter: (s) => { s.status = "not guarded"; return s; } },
  ];
  const sha256 = fileSha(RECORD);
  const records = await Promise.all(cases.map(({ trace, k, alter }) => {
    const altered = alteredAt(trace, k, alter);
    return replayTrace({ trace: altered.trace, fixture: altered.fixture, recorderPath: RECORD, expectedSha256: sha256 });
  }));
  for (const [i, record] of records.entries()) {
    const { trace, k, field } = cases[i];
    assert.equal(record.result, "discrepancy", `${trace.id}: ${JSON.stringify(record.discrepancies)}`);
    assert.equal(record.discrepancies[0].step, k + 1, `${trace.id} first discrepancy at step ${k + 1}`);
    assert.deepEqual(record.discrepancies[0].fields, [field]);
    assert.equal(record.truncated, false);
    assert.equal(record.steps_run, trace.edges.length, `${trace.id} ran to its last step`);
    assert.equal(record.ledger.length, record.steps_run);
    for (const entry of record.ledger) assert.ok(KINDS.has(entry.kind), JSON.stringify(entry));
  }
  assert.match(runResult([records[1]]), /^not established: /);
});

test("P-2.4 a wrong-operation stand-in and an early-exit stand-in are truncated discrepancies with no recorder left alive", async (t) => {
  const dir = scratch(t);
  const recordUrl = pathToFileURL(RECORD).href;
  const takeLock = [
    "const lock = path.join(specs, `${slug}.guards.lock`);",
    "const fd = fs.openSync(lock, \"wx\");",
    "fs.writeSync(fd, `${process.pid} ${Date.now()} 000000000000\\n`);",
    "fs.closeSync(fd);",
  ].join("\n");
  const head = "import fs from \"node:fs\";\nimport path from \"node:path\";\nconst [specs, slug, id] = process.argv.slice(2);\n";
  const wrongOp = standIn(dir, "wrong-op.mjs", `${head}
const row = fs.readFileSync(path.join(specs, \`\${slug}.known-issues.md\`), "utf8").split("\\n").find((l) => l.startsWith(\`| \${id} |\`));
if (/\\| guarded [^|]*\\|\\s*$/.test(row)) {
${takeLock}
  const guards = path.join(specs, \`\${slug}.guards.md\`);
  fs.writeFileSync(\`\${guards}.stand-in\`, "stand-in\\n");
  fs.renameSync(\`\${guards}.stand-in\`, guards);
} else {
  process.argv[1] = ${JSON.stringify(RECORD)};
  await import(${JSON.stringify(recordUrl)});
}
`);
  const exitAfterLock = standIn(dir, "exit-after-lock.mjs", `${head}${takeLock}\nprocess.exit(0);\n`);

  const demote = firstTrace((e, k, trace) => e.action === "DemoteStatus" && NORMAL.states[e.from].status === "guarded"
    && !trace.edges.slice(0, k).some((i) => NORMAL.edges[i].action === "Crash"));
  const wrong = await replayTrace({ trace: demote.trace, fixture: NORMAL, recorderPath: wrongOp.path, expectedSha256: wrongOp.sha256 });
  assert.equal(wrong.result, "discrepancy", JSON.stringify(wrong.discrepancies));
  assert.equal(wrong.truncated, true);
  assert.equal(wrong.discrepancies[0].step, demote.k + 1);
  assert.match(wrong.discrepancies[0].expected, /renameSync demo\.known-issues\.md/);
  assert.match(wrong.discrepancies[0].observed, /renameSync demo\.guards\.md/);
  assert.ok(wrong.steps_run < wrong.steps);
  assert.match(runResult([wrong]), /^not established: /);
  assertPidsGone(wrong);

  const first = NORMAL.traces[0];
  assert.equal(edgeAt(first, 0).action, "TakeLock");
  const early = await replayTrace({ trace: first, fixture: NORMAL, recorderPath: exitAfterLock.path, expectedSha256: exitAfterLock.sha256 });
  assert.equal(early.result, "discrepancy", JSON.stringify(early.discrepancies));
  assert.equal(early.truncated, true);
  assert.equal(early.discrepancies[0].step, 2);
  assert.equal(early.steps_run, 1);
  assert.match(runResult([early]), /^not established: /);
  assertPidsGone(early);
});

test("P-2.5 the subset run kills and reaps at each Crash and admits AD-3 from the Reclaim with the crashed recorder as holder", async () => {
  const { run } = await runSubset();
  let crashes = 0;
  let reclaims = 0;
  for (const [i, record] of run.traces.entries()) {
    const trace = SUBSET[i];
    const crashEdge = trace.edges.map((e) => NORMAL.edges[e]).find((e) => e.action === "Crash");
    for (const [j, step] of record.step_records.entries()) {
      if (step.action === "Crash") {
        crashes += 1;
        assert.equal(step.exit.signal, "SIGKILL", `${record.id} step ${step.step}`);
        assert.equal(step.reaped, "ESRCH", `${record.id} step ${step.step}`);
        const next = record.step_records[j + 1];
        if (next) assert.equal(next.step, step.step + 1, "the crash is recorded before the next step");
      }
      if (step.action === "Reclaim") {
        reclaims += 1;
        assert.equal(step.kind, "admitted", `${record.id} step ${step.step}: ${JSON.stringify(step)}`);
        assert.equal(step.ad, "AD-3");
        assert.equal(step.crashedHolder, crashEdge.params.r);
        assert.ok(record.admitted.some((a) => a.ad === "AD-3" && a.step === step.step));
      }
    }
  }
  assert.ok(crashes >= 1, "at least one Crash step ran");
  assert.ok(reclaims >= 1, "at least one Reclaim step ran");
});

test("P-2.6 the run changes no repo file, leaves no temp dir or model copy, and the preload refuses to run outside a marked root", async (t) => {
  const { run, before, after } = await runSubset();
  assert.deepEqual(after, before, "the repo's .claude/specs, guard-record.mjs and guard-maintain.mjs are unchanged");
  assert.equal(fs.existsSync(run.root), false, "the run's temp root is removed");

  const parent = scratch(t);
  const crashAfterLock = NORMAL.traces.find((tr) => tr.edges.some((_, k) => k > 0
    && edgeAt(tr, k - 1).action === "TakeLock" && edgeAt(tr, k).action === "Crash" && edgeAt(tr, k - 1).params.r === edgeAt(tr, k).params.r));
  assert.ok(crashAfterLock, "some trace crashes a recorder right after TakeLock");
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = parent;
  let crashed;
  try {
    crashed = await replayRun({ traces: [crashAfterLock.id], variant: "base" });
  } finally {
    if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
  }
  assert.ok(crashed.traces[0].step_records.some((s) => s.action === "Crash" && s.exit.signal === "SIGKILL"));
  assert.deepEqual(fs.readdirSync(parent), [], "no guard-model-* copy and no temp root is left in the parent temp dir");

  const marked = scratch(t);
  fs.writeFileSync(path.join(marked, ".conformance-root"), "");
  const inside = path.join(marked, "specs");
  fs.mkdirSync(inside);
  const outside = scratch(t);
  const load = (watch) => spawnSync(process.execPath, ["--import", pathToFileURL(PRELOAD).href, "-e", "process.exit(0)"], {
    encoding: "utf8",
    env: { ...process.env, CONF_CTL: marked, CONF_WATCH: watch, CONF_ROOT: marked, NODE_OPTIONS: "" },
  });
  const refused = load(outside);
  assert.equal(refused.status, 70);
  assert.match(refused.stderr, /conformance preload: outside the harness/);
  assert.equal(load(inside).status, 0, "the same preload loads under the marked root");
});
