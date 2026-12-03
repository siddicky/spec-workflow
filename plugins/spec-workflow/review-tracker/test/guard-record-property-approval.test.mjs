// guard-record.mjs, property changes need approval (guard-lifecycle step 5, AC-6, pins P-6.1 to P-6.6). For a guard with
// Coverage.json, or whose history recorded coverage, a recording whose approval token differs from the baseline's is blocked
// `property changed; not approved (approve with --approve-property <token>)` without running the checker, on every retry;
// `--approve-property <token>` must name the current token (else refused, exit 3, nothing written) and records
// result.json.property_approval, which is the baseline from then on. A guard with no coverage anywhere behaves as at 670914b.
//
// Every expected token is computed here from the model files' text (the plan's definition, F-024, F-045), never read from the
// recorder: sha256(JSON.stringify({property: <Property.md sha256>, rules: [[name, <full definition sha256>], ...] by name})).
//
// Sandbox (under os.tmpdir()): <root>/repo is a git repository. Commit S holds src/a.js (function f, lines 3-5) and .claude/specs
// with the approved spec and the known-issues file; HEAD changes only src/app.txt. <root>/outside holds the tracker (final head
// S), the checker wrapper (fake TLC, one `call` line per checker run in calls.log) and TMPDIR. A model dir is a copy of
// fixtures/tlc/checkout (plus Coverage.json over f, synced at S, unless none), uncommitted under .claude/specs. The fake checker is
// never credited: a credited pass is planted (a result.json fixture) or comes from a test-only preload standing in for a pinned
// checker that says `holds`.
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
const EDITED = PROPERTY.replace(
  "For one purchase, the provider records at most one charge across all attempts.",
  "For one purchase, the provider records at most one charge, whatever the client retries.",
);
const T1 = token(EDITED, { AtMostOneCharge: RULE });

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
  const record = (id, args = [], { node = [] } = {}) => {
    const r = spawnSync("node", [...node, RECORD, specs, "demo", id, modelDir(id), tracker, ...args], { encoding: "utf8", env: env() });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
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
  return { root, outside, S, model, edit, record, calls, clearCalls, evidenceRoot, attempts, result, status, setStatus, section, plant, snapshot, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// A test-only preload that stands in for a pinned checker that says `holds`: the runner (tlc-check.sh) is not run; its evidence
// files and its stdout are written as the pinned runner writes them, and one line per stubbed run is appended to `log`.
function pinnedPassPreload(s, log) {
  const file = path.join(s.outside, "pinned-pass.mjs");
  fs.writeFileSync(file, `import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const spawnSync = cp.spawnSync;
cp.spawnSync = (cmd, args, opts, ...more) => {
  if (cmd === "sh" && String(args?.[0]).endsWith("tlc-check.sh")) {
    const pin = args[1];
    const dir = opts.env.TLC_EVIDENCE_DIR;
    fs.appendFileSync(${JSON.stringify(log)}, "stub " + pin + "\\n");
    for (const run of ["normal", "witness", "broken"]) {
      fs.writeFileSync(dir + "/" + pin + "." + run + ".out", run + "\\n");
      fs.writeFileSync(dir + "/" + pin + "." + run + ".rc", run === "normal" ? "0\\n" : "12\\n");
    }
    const lines = [
      "tlc-check: checker mode local",
      "tlc-check: checker jar sha256 " + "a".repeat(64) + " pinned yes tla2tools 1.7.4",
      "tlc-check: checker runtime openjdk version \\"21.0.1\\"",
      pin + ": negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)",
      pin + ": holds",
    ];
    return { status: 0, signal: null, stdout: Buffer.from(lines.join("\\n") + "\\n"), stderr: Buffer.alloc(0), pid: 0, output: [], error: undefined };
  }
  return spawnSync(cmd, args, opts, ...more);
};
syncBuiltinESMExports();
`);
  return ["--import", pathToFileURL(file).href];
}

const changed = (tok) => `property changed; not approved (approve with --approve-property ${tok})`;

// the latest attempt is blocked for the property with the given token, and the checker was not run (result.json only)
function assertPropertyBlocked(s, id, r, tok) {
  assert.equal(r.rc, 2, r.err);
  const res = s.result(id);
  assert.equal(res.outcome, "blocked");
  assert.equal(res.reason, changed(tok));
  assert.deepEqual(s.calls(), [], "the checker was not called");
  assert.deepEqual(fs.readdirSync(path.join(s.evidenceRoot(id), s.attempts(id).at(-1))), ["result.json"]);
  assert.ok(!s.status(id).startsWith("guarded"), s.status(id));
  assert.ok(!s.section(id).split("\n").includes("- Current result: pass"));
}

// the latest attempt reached the (fake, never credited) checker: not blocked for the property
function assertReachedChecker(s, id, r) {
  assert.equal(r.rc, 2, r.err);
  assert.equal(s.calls().length, 3, "the checker ran its three runs");
  const res = s.result(id);
  assert.equal(res.reason, "unpinned checker");
  assert.doesNotMatch(r.err, /property changed/);
}

// ===================================================================================================================
// P-6.1 / P-6.3 / P-6.4: a Property.md edit is blocked on every retry, a wrong token is refused, the right one is recorded
// ===================================================================================================================

test("P-6.1 a planted pass with token T0, then Property.md edited: blocked with the current token, runner not called, on every retry", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  s.plant("KI-1");
  s.setStatus("KI-1", "guarded 2026-11-01");
  assert.notEqual(T0, T1);
  s.edit("KI-1", "Property.md", EDITED);
  const r1 = s.record("KI-1");
  assertPropertyBlocked(s, "KI-1", r1, T1);
  assert.equal(s.status("KI-1"), `guard blocked ${today()} (last pass 2026-11-01)`);
  // a blocked attempt never becomes the baseline: the same recording again is blocked the same way
  const r2 = s.record("KI-1");
  assertPropertyBlocked(s, "KI-1", r2, T1);
  assert.equal(s.attempts("KI-1").length, 3);
});

test("P-6.4 --approve-property with a token that is not the current one: exit 3, nothing written", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  s.plant("KI-1");
  s.edit("KI-1", "Property.md", EDITED);
  const before = s.snapshot();
  const r = s.record("KI-1", ["--approve-property", "0".repeat(64)]);
  assert.equal(r.rc, 3, r.err);
  assert.ok(r.err.includes(`--approve-property 00000000 does not match the current property ${T1.slice(0, 8)}`), r.err);
  assert.equal(s.attempts("KI-1").length, 1, "no attempt dir");
  assert.deepEqual(s.snapshot(), before);
  assert.deepEqual(s.calls(), []);
});

test("P-6.3 --approve-property T1 records the approval, reaches the checker; the approval is the baseline from then on", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  s.plant("KI-1");
  s.edit("KI-1", "Property.md", EDITED);
  const stubLog = path.join(s.outside, "stub.log");
  const node = pinnedPassPreload(s, stubLog);
  const r1 = s.record("KI-1", ["--approve-property", T1], { node });
  assert.equal(r1.rc, 0, r1.err);
  assert.equal(fs.readFileSync(stubLog, "utf8"), "stub P-1.1\n", "the checker was called");
  const approving = s.attempts("KI-1").at(-1);
  const res = s.result("KI-1");
  assert.equal(res.outcome, "pass");
  assert.deepEqual(res.property_approval, {
    token: T1,
    property_sha256: sha(EDITED),
    rules: [{ name: "AtMostOneCharge", definition_sha256: sha(RULE) }],
    approved_at: today(),
  });
  assert.equal(s.status("KI-1"), `guarded ${today()}`);
  // the next recording without the flag is not blocked for the property
  const r2 = s.record("KI-1", [], { node });
  assert.equal(r2.rc, 0, r2.err);
  assert.equal(fs.readFileSync(stubLog, "utf8"), "stub P-1.1\nstub P-1.1\n");
  assert.equal(s.result("KI-1").outcome, "pass");
  assert.equal(s.result("KI-1").property_approval, undefined);
  const line = s.section("KI-1").split("\n").find((l) => l.startsWith(`  - ${approving} `));
  assert.ok(line?.endsWith(` property approved ${T1.slice(0, 8)}`), line);
  // and the fake (uncredited) checker after it: still not blocked for the property
  const r3 = s.record("KI-1");
  assertReachedChecker(s, "KI-1", r3);
});

// ===================================================================================================================
// P-6.2: a rule definition change alone is a property change; the full definition reaches past blank and comment lines,
// and stops at the next top-level definition
// ===================================================================================================================

test("P-6.2 only Rules.tla's rule definition changed (Property.md untouched): blocked, a token other than T0, runner not called", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  s.plant("KI-1");
  const tla = fs.readFileSync(path.join(FX, "checkout/Rules.tla"), "utf8");
  const edited = "AtMostOneCharge == charges < 2";
  s.edit("KI-1", "Rules.tla", tla.replace(RULE, edited));
  const tok = token(PROPERTY, { AtMostOneCharge: edited });
  assert.notEqual(tok, T0);
  assertPropertyBlocked(s, "KI-1", s.record("KI-1"), tok);
});

test("P-6.2 F-045 a rule with a blank line between its conjuncts: changing only the one after the blank is blocked, a new token", (t) => {
  const s = sandbox();
  t.after(s.done);
  const before = ["AtMostOneCharge ==", "  /\\ charges <= 1", "", "  /\\ attempts <= 2"];
  const after = ["AtMostOneCharge ==", "  /\\ charges <= 1", "", "  /\\ attempts <= 3"];
  s.model("KI-1", { files: { "Rules.tla": rulesTla(before) } });
  s.plant("KI-1", { rules: { AtMostOneCharge: { legacy: before.slice(0, 2).join("\n"), full: before.join("\n") } } });
  s.edit("KI-1", "Rules.tla", rulesTla(after));
  const tok = token(PROPERTY, { AtMostOneCharge: after.join("\n") });
  assert.notEqual(tok, token(PROPERTY, { AtMostOneCharge: before.join("\n") }));
  assertPropertyBlocked(s, "KI-1", s.record("KI-1"), tok);
});

test("P-6.2 F-059 a column-0 comment line between the conjuncts: changing only the one after it is blocked, a new token", (t) => {
  const s = sandbox();
  t.after(s.done);
  const before = ["AtMostOneCharge ==", "  /\\ charges <= 1", "\\* note", "  /\\ attempts <= 2"];
  const after = ["AtMostOneCharge ==", "  /\\ charges <= 1", "\\* note", "  /\\ attempts <= 3"];
  s.model("KI-1", { files: { "Rules.tla": rulesTla(before) } });
  s.plant("KI-1", { rules: { AtMostOneCharge: { legacy: before.slice(0, 2).join("\n"), full: before.join("\n") } } });
  s.edit("KI-1", "Rules.tla", rulesTla(after));
  const tok = token(PROPERTY, { AtMostOneCharge: after.join("\n") });
  assertPropertyBlocked(s, "KI-1", s.record("KI-1"), tok);
});

test("P-6.2 F-062 a rule followed directly by Helper[x \\in {1, 2}] == x: editing only Helper is not a property change", (t) => {
  const s = sandbox();
  t.after(s.done);
  const rule = ["AtMostOneCharge ==", "  /\\ charges <= 1"];
  const tail = (helper) => [helper, "", "Witness == timedOut /\\ attempts >= 2 /\\ lateProcessed"];
  s.model("KI-1", { files: { "Rules.tla": rulesTla(rule, tail("Helper[x \\in {1, 2}] == x")) } });
  s.plant("KI-1", { rules: { AtMostOneCharge: { legacy: rule.join("\n"), full: rule.join("\n") } } });
  s.edit("KI-1", "Rules.tla", rulesTla(rule, tail("Helper[x \\in {1, 2}] == x + 1")));
  assertReachedChecker(s, "KI-1", s.record("KI-1"));
});

// ===================================================================================================================
// P-6.5: the baseline is the earliest credited pass, with or without coverage; legacy hashes (F-060, F-061)
// ===================================================================================================================

test("P-6.5 a pass with no coverage, then Coverage.json added and Property.md edited in the same recording: blocked", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  s.plant("KI-1", { covered: false });
  s.edit("KI-1", "Property.md", EDITED);
  const r = s.record("KI-1");
  assert.equal(r.rc, 2, r.err);
  assert.ok(s.result("KI-1").reason.startsWith("property changed; not approved"), s.result("KI-1").reason);
  assert.deepEqual(s.calls(), []);
});

test("P-6.5 F-060 a legacy pass whose rule has an internal blank line, then Coverage.json added with nothing changed: not blocked", (t) => {
  const s = sandbox();
  t.after(s.done);
  const rule = ["AtMostOneCharge ==", "  /\\ charges <= 1", "", "  /\\ attempts <= 2"];
  s.model("KI-1", { files: { "Rules.tla": rulesTla(rule) } });
  // recorded before full hashes: definition_sha256 only, of the definition up to the blank line
  s.plant("KI-1", { covered: false, rules: { AtMostOneCharge: { legacy: rule.slice(0, 2).join("\n") } } });
  assertReachedChecker(s, "KI-1", s.record("KI-1"));
});

test("P-6.5 F-061 a legacy pass, then a pass with full hashes over the same files: editing only the conjunct after the blank is blocked", (t) => {
  const s = sandbox();
  t.after(s.done);
  const before = ["AtMostOneCharge ==", "  /\\ charges <= 1", "", "  /\\ attempts <= 2"];
  const after = ["AtMostOneCharge ==", "  /\\ charges <= 1", "", "  /\\ attempts <= 3"];
  s.model("KI-1", { files: { "Rules.tla": rulesTla(before) } });
  s.plant("KI-1", { covered: false, rules: { AtMostOneCharge: { legacy: before.slice(0, 2).join("\n") } } });
  s.plant("KI-1", { name: "20261102T000000Z-001", rules: { AtMostOneCharge: { legacy: before.slice(0, 2).join("\n"), full: before.join("\n") } } });
  s.edit("KI-1", "Rules.tla", rulesTla(after));
  const r = s.record("KI-1");
  assert.equal(r.rc, 2, r.err);
  assert.ok(s.result("KI-1").reason.startsWith("property changed; not approved"), s.result("KI-1").reason);
  assert.deepEqual(s.calls(), []);
});

// ===================================================================================================================
// P-6.6: no coverage anywhere: as at 670914b
// ===================================================================================================================

test("P-6.6 a guard with no coverage in its history and an edited Property.md: no property reason, the runner is called", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", { coverage: false });
  s.plant("KI-1", { covered: false });
  s.edit("KI-1", "Property.md", EDITED);
  assertReachedChecker(s, "KI-1", s.record("KI-1"));
  const res = s.result("KI-1");
  assert.equal(res.property_approval, undefined);
  assert.deepEqual(Object.keys(res.property.rules[0]).sort(), ["definition", "definition_sha256", "name"]);
});
