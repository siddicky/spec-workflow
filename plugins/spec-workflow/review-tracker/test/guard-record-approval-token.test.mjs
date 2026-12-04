// guard-record.mjs, a wrong approval token is refused on every covered guard (guard-lifecycle-2 step 1, F-009, AC-1, pins P-1.1 to
// P-1.5). A guard is covered when its model dir has Coverage.json, or its readable history has an attempt whose result.json.coverage
// is non-null. On a covered guard a supplied --approve-property token other than the current one is refused (exit 3, stderr
// `--approve-property <first 8> does not match the current property <T0 first 8>`) before the lock and before anything is written,
// whether or not the property changed and whether or not a baseline exists. A guard with no coverage anywhere is not refused.
//
// Every expected token is computed here from the model files' text (the plan's definition), never read from the recorder.
// Sandbox helpers are those of guard-record-property-approval.test.mjs (copied: that file runs its tests on import).
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { orderAttempts } from "../../skills/spec-guard/scripts/guard-record.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
const FX = path.join(TD, "fixtures/tlc");
const CAPTURED = path.join(FX, "captured");
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];

const A_JS = ["// module a", "// helpers below", "function f() {", "  state.status = 1;", "}", ""].join("\n");
const F_SHA = crypto.createHash("sha256").update(["function f() {", "  state.status = 1;", "}"].join("\n")).digest("hex");
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");

// the plan's approval token (F-024), over the rule definitions given as text
const token = (propertyText, rules) => sha(JSON.stringify({
  property: sha(propertyText),
  rules: Object.entries(rules).map(([n, def]) => [n, sha(def)]).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
}));

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-1 | plan F-011 | a retry after a timeout | two charges | send the same key | open |",
  "| KI-2 | plan F-012 | a second retry | two charges | send the same key | open |",
  "| KI-3 | plan F-013 | a third retry | two charges | send the same key | open |",
  "",
].join("\n");

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

// the checkout fixture's own text: Property.md as it is, and the one rule's full definition (the line after it is blank, then a
// comment, then Witness ==, so the full definition is the one line)
const PROPERTY = fs.readFileSync(path.join(FX, "checkout/Property.md"), "utf8");
const RULE = "AtMostOneCharge == charges <= 1";
const T0 = token(PROPERTY, { AtMostOneCharge: RULE });

// a Rules.tla around the given rule lines (the rule is followed by a blank line and Witness, unless `after` says otherwise)
const rulesTla = (ruleLines, after = ["", "Witness == timedOut /\\ attempts >= 2 /\\ lateProcessed"]) => [
  "------------------------------ MODULE Rules ------------------------------",
  "EXTENDS Checkout",
  "",
  ...ruleLines,
  ...after,
  "=========================================================================",
  "",
].join("\n");

const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

const WRAPPER = (log) => `#!/bin/sh
printf 'call %s\\n' "$*" >> ${JSON.stringify(log)}
cp "$REPLAY_MAP" replay.map
exec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"
`;

const TRAP = `import fs from "node:fs";
import { constants } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const note = fs.appendFileSync.bind(fs);
const isLock = (p) => typeof p === "string" ? p.endsWith(".guards.lock") : p instanceof URL ? p.pathname.endsWith(".guards.lock") : Buffer.isBuffer(p) && p.toString().endsWith(".guards.lock");
const exclusive = (f) => typeof f === "number" ? (f & constants.O_EXCL) !== 0 : typeof f === "string" && f.includes("x");
const guard = (name, flagOf) => {
  const real = fs[name];
  fs[name] = function (...args) {
    if (isLock(args[0]) && exclusive(flagOf(args))) {
      note(process.env.LOCK_TRAP_LOG, name + " " + String(args[0]) + "\\n");
      throw Object.assign(new Error("lock trap: exclusive open of " + String(args[0])), { code: "ELOCKTRAP" });
    }
    return real.apply(this, args);
  };
};
guard("openSync", (a) => a[1]);
guard("writeFileSync", (a) => (a[2] && typeof a[2] === "object" ? a[2].flag : undefined));
// the patched properties are on the default object only: copy them to the named exports, so a named openSync import is trapped too
syncBuiltinESMExports();
`;

// scratch children for the trap's positive controls: each opens the lock path exclusively through one import style
const SCRATCH = {
  "named openSync": `import { openSync } from "node:fs"; openSync(process.argv[2], "wx");`,
  "named writeFileSync": `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], "x", { flag: "wx" });`,
  "named openSync with numeric O_EXCL": `import { openSync, constants } from "node:fs"; openSync(process.argv[2], constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);`,
  "default openSync": `import fs from "node:fs"; fs.openSync(process.argv[2], "wx");`,
  "namespace openSync": `import * as fs from "node:fs"; fs.openSync(process.argv[2], "wx");`,
};

const coverageAt = (S) => ({
  schema_version: 1,
  repos: { repo: { synced: S } },
  items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5] }],
});

function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-record-property-approval-")));
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  const specs = path.join(repo, ".claude/specs");
  fs.mkdirSync(path.join(outside, "tmp"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(repo, "src/a.js"), A_JS);
  fs.writeFileSync(path.join(repo, "src/app.txt"), "one\n");
  fs.writeFileSync(path.join(specs, "demo.md"), "# Spec: demo\n> Status: APPROVED by user on 2026-12-01\n\nBody.\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), KI_FILE);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "S");
  const S = git(repo, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(repo, "src/app.txt"), "two\n");
  git(repo, "commit", "-q", "-am", "B");
  const tracker = path.join(outside, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({ kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: S }));
  const log = path.join(outside, "calls.log");
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(wrapper, WRAPPER(log), { mode: 0o755 });
  const map = path.join(outside, "replay.map");
  fs.writeFileSync(map, `${PASS.join("\n")}\n`);
  const modelDir = (id) => path.join(specs, "demo.guards", id);
  // a model dir: the checkout fixture with Coverage.json over f (coverage false: none), and any file replaced by `files`
  const model = (id, { coverage = true, files = {} } = {}) => {
    const dir = modelDir(id);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
    if (coverage) fs.writeFileSync(path.join(dir, "Coverage.json"), `${JSON.stringify(coverageAt(S), null, 2)}\n`);
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
    return dir;
  };
  const edit = (id, f, text) => fs.writeFileSync(path.join(modelDir(id), f), text);
  const env = () => {
    const e = { ...process.env, TMPDIR: path.join(outside, "tmp"), TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, REPLAY_MAP: map };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
    return e;
  };
  // a --import preload that fails any exclusive open (wx / O_EXCL) of a *.guards.lock path and logs the attempt, so a refusal that
  // is only observed after the child exits cannot hide a recorder that took (and released) the publication lock first
  const lockLog = path.join(outside, "lock-attempts.log");
  const trap = path.join(outside, "lock-trap.mjs");
  fs.writeFileSync(trap, TRAP);
  const record = (id, args = [], { node = [], trapLock = false } = {}) => {
    const flags = trapLock ? ["--import", pathToFileURL(trap).href] : [];
    const r = spawnSync("node", [...flags, ...node, RECORD, specs, "demo", id, modelDir(id), tracker, ...args], { encoding: "utf8", env: { ...env(), LOCK_TRAP_LOG: lockLog } });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  // run a scratch child under the trap preload; it tries an exclusive open of a *.guards.lock path (which it must never create)
  const scratch = (code) => {
    const file = path.join(outside, "scratch.mjs");
    const lock = path.join(outside, "scratch.guards.lock");
    fs.writeFileSync(file, code);
    const r = spawnSync("node", ["--import", pathToFileURL(trap).href, file, lock], { encoding: "utf8", env: { ...process.env, LOCK_TRAP_LOG: lockLog } });
    return { rc: r.status, err: r.stderr, lock };
  };
  const lockAttempts = () => (fs.existsSync(lockLog) ? fs.readFileSync(lockLog, "utf8").split("\n").filter(Boolean) : []);
  const head = () => git(repo, "rev-parse", "HEAD");
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  const clearCalls = () => fs.rmSync(log, { force: true });
  const evidenceRoot = (id) => path.join(specs, "demo.guards.evidence", id);
  const attempts = (id) => (fs.existsSync(evidenceRoot(id)) ? orderAttempts(fs.readdirSync(evidenceRoot(id))) : []);
  const result = (id, a = attempts(id).at(-1)) => JSON.parse(fs.readFileSync(path.join(evidenceRoot(id), a, "result.json"), "utf8"));
  const kiFile = path.join(specs, "demo.known-issues.md");
  const guardsFile = path.join(specs, "demo.guards.md");
  const row = (id) => fs.readFileSync(kiFile, "utf8").split("\n").find((l) => l.startsWith(`| ${id} |`));
  const status = (id) => /\| ([^|]*) \|$/.exec(row(id))[1];
  const setStatus = (id, text) => fs.writeFileSync(kiFile, fs.readFileSync(kiFile, "utf8").replace(new RegExp(`^(\\| ${id} \\|.*\\| )[^|]*( \\|)$`, "m"), `$1${text}$2`));
  const section = (id) => fs.readFileSync(guardsFile, "utf8").split(/^(?=## )/m).find((t) => t.startsWith(`## ${id}\n`));
  // a credited pass planted as a result.json fixture. property: the Property.md text it checked; rules: name -> { legacy, full }
  // (the definition texts by ruleDefinition and by the full definition; full omitted: a pass recorded before full hashes existed);
  // covered: whether it recorded coverage
  const plant = (id, { name = "20261101T000000Z-001", property = PROPERTY, rules = { AtMostOneCharge: { legacy: RULE, full: RULE } }, covered = true } = {}) => {
    const dir = path.join(evidenceRoot(id), name);
    fs.mkdirSync(dir, { recursive: true });
    const res = {
      schema_version: 1, entry: id, slug: "demo", attempt: name, date: `${name.slice(0, 4)}-${name.slice(4, 6)}-${name.slice(6, 8)}`,
      outcome: "pass", reason: "", fix_slug: `demo-ki-${id.slice(3)}`, bound_by: "build",
      repos: [{ alias: null, path: repo, build_head: S, head: head(), specs_changes: [], dirty_outside_specs: false }],
      model_digest: "ccc", configs: { "Normal.cfg": "ddd", "Broken.cfg": "ggg" },
      coverage: covered ? {
        repos: { repo: { synced: S, head: head() } },
        items: [{ repo: "repo", path: "src/a.js", symbol: "f", synced_sha256: F_SHA, head_sha256: F_SHA, head_path: "src/a.js", head_line: 3, drift: null }],
        report: [], new_writers: [],
      } : null,
      checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" },
      property: {
        sha256: sha(property),
        sentence: "planted",
        rules: Object.entries(rules).map(([n, d]) => ({
          name: n, definition: d.legacy, definition_sha256: sha(d.legacy), ...(d.full !== undefined ? { full_definition_sha256: sha(d.full) } : {}),
        })),
      },
      rule_text: [`AtMostOneCharge: ${RULE}`], bounds: ["CONSTANTS"], negative_controls: [], trace: null,
    };
    fs.writeFileSync(path.join(dir, "result.json"), `${JSON.stringify(res, null, 2)}\n`);
    return name;
  };
  const snapshot = () => {
    const out = {};
    const walk = (rel) => {
      for (const e of fs.readdirSync(path.join(specs, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(r); else out[r] = fs.readFileSync(path.join(specs, r)).toString("base64");
      }
    };
    walk("");
    return out;
  };
  return { root, outside, S, model, edit, record, calls, clearCalls, scratch, lockAttempts, evidenceRoot, attempts, result, status, setStatus, section, plant, snapshot, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const sha256File = (f) => sha(fs.readFileSync(f));
const wrongStderr = (given) => `--approve-property ${given.slice(0, 8)} does not match the current property ${T0.slice(0, 8)}`;

// the specs dir files a refusal must leave as they were
const guarded = (s) => {
  const specs = path.join(s.root, "repo/.claude/specs");
  const ki = path.join(specs, "demo.known-issues.md");
  const guards = path.join(specs, "demo.guards.md");
  return { ki: sha256File(ki), guards: fs.existsSync(guards) ? sha256File(guards) : null };
};

// an existing guards file with known content, planted before a refused call so byte preservation (not just absence) is checked
const GUARDS_TEXT = ["# Guards: demo", "", "## KI-1", "", "planted by the test: a hand-kept section the refusal must not touch", ""].join("\n");
const plantGuards = (s) => {
  const f = path.join(s.root, "repo/.claude/specs/demo.guards.md");
  fs.writeFileSync(f, GUARDS_TEXT);
  return f;
};

test("P-1.1 a covered guard with an unchanged property and a wrong token is refused, whatever the wrong token is", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  s.plant("KI-1");
  plantGuards(s);
  const before = guarded(s);
  assert.equal(before.guards, sha(GUARDS_TEXT), "the planted guards file is what is hashed");
  const snap = s.snapshot();
  for (const bad of ["0".repeat(64), T0.slice(0, 8) + "0".repeat(56), T0.slice(0, 8), T0 + "0", T0.toUpperCase()]) {
    s.clearCalls();
    const r = s.record("KI-1", ["--approve-property", bad], { trapLock: true });
    assert.equal(r.rc, 3, `${bad}: ${r.err}`);
    assert.ok(r.err.includes(wrongStderr(bad)), r.err);
    assert.equal(s.attempts("KI-1").length, 1, "only the planted attempt");
    assert.deepEqual(s.lockAttempts(), [], "the publication lock was never taken before the refusal");
    assert.deepEqual(s.calls(), [], "the checker was not called");
    assert.deepEqual(guarded(s), before);
    assert.deepEqual(s.snapshot(), snap);
  }
});

test("P-1.2 a first covered recording (no attempts, no baseline) with a wrong token is refused", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  const before = guarded(s);
  const r = s.record("KI-1", ["--approve-property", "0".repeat(64)], { trapLock: true });
  assert.equal(r.rc, 3, r.err);
  assert.ok(r.err.includes(wrongStderr("0".repeat(64))), r.err);
  assert.deepEqual(s.lockAttempts(), [], "the publication lock was never taken before the refusal");
  assert.deepEqual(s.attempts("KI-1"), [], "no attempt dir");
  assert.deepEqual(s.calls(), []);
  assert.deepEqual(guarded(s), before);
  assert.equal(before.guards, null, "no guards file created");
  assert.equal(fs.existsSync(path.join(s.root, "repo/.claude/specs/demo.guards.lock")), false);
});

test("P-1.3 no Coverage.json but a planted attempt that recorded coverage: a wrong token is refused", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", { coverage: false });
  s.plant("KI-1", { covered: true });
  // a newer attempt that recorded no coverage: coverage is found anywhere in the history, not only in the latest attempt
  s.plant("KI-1", { name: "20261102T000000Z-001", covered: false });
  assert.equal(s.result("KI-1").coverage, null, "the latest planted attempt has null coverage");
  plantGuards(s);
  const before = guarded(s);
  assert.equal(before.guards, sha(GUARDS_TEXT), "the planted guards file is what is hashed");
  const r = s.record("KI-1", ["--approve-property", "0".repeat(64)], { trapLock: true });
  assert.equal(r.rc, 3, r.err);
  assert.ok(r.err.includes(wrongStderr("0".repeat(64))), r.err);
  assert.deepEqual(s.lockAttempts(), [], "the publication lock was never taken before the refusal");
  assert.equal(s.attempts("KI-1").length, 2, "no new attempt: the two planted ones");
  assert.deepEqual(s.calls(), []);
  assert.deepEqual(guarded(s), before);
  assert.equal(fs.readFileSync(path.join(s.root, "repo/.claude/specs/demo.guards.md"), "utf8"), GUARDS_TEXT);
});

test("P-1.3 a null-coverage attempt first and a covered attempt second: a wrong token is refused", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", { coverage: false });
  s.plant("KI-1", { covered: false });
  s.plant("KI-1", { name: "20261102T000000Z-001", covered: true });
  assert.equal(s.result("KI-1", "20261101T000000Z-001").coverage, null, "the first planted attempt has null coverage");
  assert.notEqual(s.result("KI-1").coverage, null, "the latest planted attempt recorded coverage");
  plantGuards(s);
  const before = guarded(s);
  const r = s.record("KI-1", ["--approve-property", "0".repeat(64)], { trapLock: true });
  assert.equal(r.rc, 3, r.err);
  assert.ok(r.err.includes(wrongStderr("0".repeat(64))), r.err);
  assert.deepEqual(s.lockAttempts(), [], "the publication lock was never taken before the refusal");
  assert.equal(s.attempts("KI-1").length, 2, "no new attempt: the two planted ones");
  assert.deepEqual(s.calls(), []);
  assert.deepEqual(guarded(s), before);
  assert.equal(fs.readFileSync(path.join(s.root, "repo/.claude/specs/demo.guards.md"), "utf8"), GUARDS_TEXT);
});

for (const [style, code] of Object.entries(SCRATCH)) {
  test(`P-1.1 lock trap control: an exclusive open of a lock path through ${style} is trapped`, (t) => {
    const s = sandbox();
    t.after(s.done);
    const r = s.scratch(code);
    assert.notEqual(r.rc, 0, "the child failed on the trap");
    assert.match(r.err, /ELOCKTRAP/);
    assert.equal(s.lockAttempts().length, 1, "the attempt is logged");
    assert.ok(s.lockAttempts()[0].includes(r.lock), s.lockAttempts()[0]);
    assert.equal(fs.existsSync(r.lock), false, "the lock file was not created");
  });
}

test("P-1.1 lock trap control: a recorder run that goes on to publish (current token) hits the trap", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  s.plant("KI-1");
  const r = s.record("KI-1", ["--approve-property", T0], { trapLock: true });
  assert.notEqual(r.rc, 3, r.err);
  assert.ok(s.lockAttempts().some((l) => l.includes("demo.guards.lock")), `the recorder's lock open was logged: ${s.lockAttempts()}`);
});

test("P-1.4 the same covered guard with the current token is not refused: an attempt is recorded and the checker is called", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  s.plant("KI-1");
  const r = s.record("KI-1", ["--approve-property", T0]);
  assert.notEqual(r.rc, 3, r.err);
  assert.doesNotMatch(r.err, /does not match the current property/);
  assert.equal(s.attempts("KI-1").length, 2, "the planted attempt and the new one");
  assert.equal(s.calls().length, 3, "the checker ran its three runs");
});

test("P-1.5 a guard with an empty history (no attempts, no Coverage.json) and a wrong token is not refused", (t) => {
  const s = sandbox();
  t.after(s.done);
  const dir = s.model("KI-1", { coverage: false });
  assert.deepEqual(s.attempts("KI-1"), [], "no attempts before the call");
  assert.equal(fs.existsSync(path.join(dir, "Coverage.json")), false, "no Coverage.json");
  const r = s.record("KI-1", ["--approve-property", "0".repeat(64)]);
  assert.notEqual(r.rc, 3, r.err);
  assert.doesNotMatch(r.err, /does not match the current property/);
  assert.equal(s.attempts("KI-1").length, 1, "exactly the new attempt");
  assert.equal(s.calls().length, 3, "the checker ran");
});

test("P-1.5 a guard whose history has only null-coverage attempts and a wrong token is not refused", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", { coverage: false });
  // an existing history with no coverage in any attempt: having a history is not being covered
  s.plant("KI-1", { covered: false });
  s.plant("KI-1", { name: "20261102T000000Z-001", covered: false });
  const r = s.record("KI-1", ["--approve-property", "0".repeat(64)]);
  assert.notEqual(r.rc, 3, r.err);
  assert.doesNotMatch(r.err, /does not match the current property/);
  assert.equal(s.attempts("KI-1").length, 3, "the two planted attempts and the new one");
  assert.equal(s.calls().length, 3, "the checker ran");
});
