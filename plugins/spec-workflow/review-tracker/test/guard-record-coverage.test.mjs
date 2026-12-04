// guard-record.mjs, coverage in the record (guard-lifecycle step 4): Coverage.json in the model dir is read with the model, its drift
// report decides `stale` (the checker is not run, exit 4), result.json.coverage records the coverage state, the section lists it,
// and `--check` refuses only when there is no coverage to check. Pins P-1.5 to P-1.8, P-2.7, P-10.1 to P-10.5 and the step's
// falsifying example (pass -> a new writer in an uncovered file -> --check -> Status still `guarded`).
//
// Sandbox (under os.tmpdir()): <root>/repo is a git repository. Commit S holds src/a.js, whose function f is lines 3-5 (with one
// write `state.status = 1;` inside it), and .claude/specs with the approved spec and the known-issues file; commit B (HEAD) changes
// only src/app.txt. <root>/outside holds the tracker (final head S), the checker wrapper (fake TLC, one `call` line per checker run
// in calls.log) and TMPDIR. The model dirs (a copy of fixtures/tlc/checkout plus Coverage.json, synced at S) stay uncommitted under
// .claude/specs, where the revision check allows changes. The fake checker is never credited; the cases that need a credited pass
// either plant one (a result.json fixture) or stub the runner with a pinned `holds` through a test-only preload.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { orderAttempts, renderSection, nextStatus } from "../../skills/spec-guard/scripts/guard-record.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
const MAINTAIN = path.join(TD, "../../skills/spec-guard/scripts/guard-maintain.mjs");
const FX = path.join(TD, "fixtures/tlc");
const CAPTURED = path.join(FX, "captured");
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];

const A_JS = ["// module a", "// helpers below", "function f() {", "  state.status = 1;", "}", ""].join("\n");
const F_LINES = ["function f() {", "  state.status = 1;", "}"];
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
const F_SHA = sha(F_LINES.join("\n"));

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

// the coverage of f at commit S, with the writer pattern of P-4.1 (its one hit is inside f)
const coverageAt = (S, over = {}) => ({
  schema_version: 1,
  repos: { repo: { synced: S } },
  items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5] }],
  writers: [{ repo: "repo", pattern: "state\\.status =", label: "the status" }],
  ...over,
});

function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-record-coverage-")));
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
  // a model dir: the checkout fixture, plus Coverage.json (an object is written as JSON, a string as it is, null: none)
  const model = (id, coverage = coverageAt(S)) => {
    const dir = modelDir(id);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
    if (coverage !== null) fs.writeFileSync(path.join(dir, "Coverage.json"), typeof coverage === "string" ? coverage : `${JSON.stringify(coverage, null, 2)}\n`);
    return dir;
  };
  const env = () => {
    const e = { ...process.env, TMPDIR: path.join(outside, "tmp"), TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, REPLAY_MAP: map };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
    return e;
  };
  const record = (id, args = [], { node = [] } = {}) => {
    const r = spawnSync("node", [...node, RECORD, specs, "demo", id, modelDir(id), tracker, ...args], { encoding: "utf8", env: env() });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const maintain = (...args) => {
    const r = spawnSync("node", [MAINTAIN, ...args], { encoding: "utf8", env: env() });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  // commit a change to the code (never to .claude/specs, which stays uncommitted)
  const commit = (msg, change) => {
    change(repo);
    git(repo, "add", "-A", "src");
    git(repo, "commit", "-q", "-m", msg);
    return git(repo, "rev-parse", "HEAD");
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
  // a credited pass that recorded the coverage of f at S with no drift, planted as a result.json fixture, and the Status guarded
  const plant = (id, { name = "20261101T000000Z-001", date = "2026-11-01", over = {} } = {}) => {
    const dir = path.join(evidenceRoot(id), name);
    fs.mkdirSync(dir, { recursive: true });
    const res = {
      schema_version: 1, entry: id, slug: "demo", attempt: name, date, outcome: "pass", reason: "", fix_slug: `demo-ki-${id.slice(3)}`, bound_by: "build",
      repos: [{ alias: null, path: repo, build_head: S, head: head(), specs_changes: [], dirty_outside_specs: false }],
      model_digest: "ccc", configs: { "Normal.cfg": "ddd", "Broken.cfg": "ggg" },
      coverage: {
        repos: { repo: { synced: S, head: head() } },
        items: [{ repo: "repo", path: "src/a.js", symbol: "f", synced_sha256: F_SHA, head_sha256: F_SHA, head_path: "src/a.js", head_line: 3, drift: null }],
        report: [], new_writers: [],
      },
      checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" },
      // the checkout fixture's property as T-5's approval check reads it: Property.md's sha256 and the rule's definition hash
      property: {
        sha256: sha(fs.readFileSync(path.join(FX, "checkout/Property.md"))), sentence: "One charge at most.",
        rules: [{ name: "AtMostOneCharge", definition: "AtMostOneCharge == charges <= 1", definition_sha256: sha("AtMostOneCharge == charges <= 1") }],
      },
      rule_text: ["AtMostOneCharge: AtMostOneCharge == charges <= 1"], bounds: ["CONSTANTS"], negative_controls: [], trace: null,
      ...over,
    };
    fs.writeFileSync(path.join(dir, "result.json"), `${JSON.stringify(res, null, 2)}\n`);
    return name;
  };
  // every file under the specs dir: what a refusal must leave byte-identical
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
  return { root, repo, outside, specs, S, tracker, env, model, modelDir, record, maintain, commit, head, calls, clearCalls, evidenceRoot, attempts, result, kiFile, guardsFile, status, setStatus, section, plant, snapshot, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// A test-only preload that stands in for a pinned checker that says `holds`: the runner (tlc-check.sh) is not run; its evidence files
// and its stdout are written as the pinned runner writes them, and one line per stubbed run is appended to `log`.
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

// the attempt dir holds result.json only: the checker was not run (no tlc/ dir, no runner files)
function assertNotRun(s, id) {
  assert.deepEqual(s.calls(), [], "the checker was not called");
  assert.deepEqual(fs.readdirSync(path.join(s.evidenceRoot(id), s.attempts(id).at(-1))), ["result.json"]);
}

// ===================================================================================================================
// P-1.5 to P-1.8: the coverage in result.json and the section
// ===================================================================================================================

test("P-1.5 a guard whose Coverage.json covers f (no drift) records its coverage state, lists it in the section, and reaches the checker", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  const r = s.record("KI-1");
  assert.equal(r.rc, 2, r.err);   // the fake checker is never credited
  assert.match(r.err, /^guard-record: KI-1 blocked: unpinned checker$/m);
  assert.equal(s.calls().length, 3, "the checker ran its three runs (Normal, Witness, Broken)");
  const res = s.result("KI-1");
  assert.equal(res.outcome, "blocked");
  const H = s.head();
  assert.deepEqual(res.coverage.items[0], { repo: "repo", path: "src/a.js", symbol: "f", synced_sha256: F_SHA, head_sha256: F_SHA, head_path: "src/a.js", head_line: 3, drift: null });
  assert.equal(res.coverage.items.length, 1);
  assert.deepEqual(res.coverage.repos.repo, { synced: s.S, head: H });
  assert.deepEqual(res.coverage.report, []);
  const sec = s.section("KI-1").split("\n");
  const at = sec.indexOf("- Coverage:");
  assert.ok(at > 0, sec.join("\n"));
  assert.deepEqual(sec.slice(at, at + 3), ["- Coverage:", `  - repo synced ${s.S.slice(0, 8)} HEAD ${H.slice(0, 8)}`, "  - repo src/a.js:3 f current"]);
});

test("P-1.6 an invalid Coverage.json blocks the attempt with its reason and the runner is not called", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", "{ not json");
  const r = s.record("KI-1");
  assert.equal(r.rc, 2, r.err);
  const res = s.result("KI-1");
  assert.equal(res.outcome, "blocked");
  assert.equal(res.reason, "Coverage.json is not valid JSON");
  assertNotRun(s, "KI-1");
  assert.ok(s.section("KI-1").split("\n").includes("- Reason: Coverage.json is not valid JSON"));
});

test("P-1.7 a guard without Coverage.json and no coverage in its history records coverage null and says drift is not detected", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", null);
  const r = s.record("KI-1");
  assert.equal(r.rc, 2, r.err);
  assert.equal(s.result("KI-1").coverage, null);
  assert.equal(s.calls().length, 3);
  assert.ok(s.section("KI-1").split("\n").includes("- Coverage: none declared; drift not detected"));
});

test("P-1.8 a covered path or definition not found at the synced commit blocks the attempt with its reason; the runner is not called", (t) => {
  const s = sandbox();
  t.after(s.done);
  const S8 = s.S.slice(0, 8);
  for (const [item, reason] of [
    [{ path: "src/nope.js" }, `Coverage.json item f: src/nope.js not found at ${S8}`],
    [{ definition: "^function zz\\(" }, `Coverage.json item f: definition not found in src/a.js at ${S8}`],
  ]) {
    s.clearCalls();
    const cov = coverageAt(s.S);
    Object.assign(cov.items[0], item);
    s.model("KI-1", cov);
    const r = s.record("KI-1");
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, reason);
    assertNotRun(s, "KI-1");
  }
});

// ===================================================================================================================
// P-2.7 and the --check refusal
// ===================================================================================================================

test("P-2.7 entries lists the guards with coverage (declared or recorded), and --check rechecks each: a lost registry is blocked", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  s.model("KI-2", null);
  const planted = s.plant("KI-2");
  s.model("KI-3", null);
  const e = s.maintain("entries", s.specs, "demo");
  assert.equal(e.rc, 0, e.err);
  assert.equal(e.out, "KI-1\nKI-2\n");
  // KI-1: a recording like any other (not refused), reaching the checker
  const r1 = s.record("KI-1", ["--check"]);
  assert.equal(r1.rc, 2, r1.err);
  assert.equal(s.result("KI-1").reason, "unpinned checker");
  assert.equal(s.calls().length, 3);
  // KI-2: its history recorded coverage and Coverage.json is gone: blocked, runner not called
  s.clearCalls();
  s.setStatus("KI-2", "guarded 2026-11-01");
  const r2 = s.record("KI-2", ["--check"]);
  assert.equal(r2.rc, 2, r2.err);
  const res2 = s.result("KI-2");
  assert.equal(res2.outcome, "blocked");
  assert.equal(res2.reason, `Coverage.json missing; attempt ${planted} recorded coverage`);
  assertNotRun(s, "KI-2");
  assert.equal(s.status("KI-2"), `guard blocked ${today()} (last pass 2026-11-01)`);
});

test("--check refuses (exit 3, nothing written) when the model dir has no Coverage.json and no earlier attempt recorded coverage", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-3", null);
  // an earlier attempt that recorded no coverage does not count
  s.plant("KI-3", { over: { coverage: null } });
  const before = s.snapshot();
  const r = s.record("KI-3", ["--check"]);
  assert.equal(r.rc, 3, r.err);
  assert.ok(r.err.includes(`guard-record: refused: --check needs Coverage.json in ${s.modelDir("KI-3")}`), r.err);
  assert.deepEqual(s.snapshot(), before);
  assert.equal(s.attempts("KI-3").length, 1);
  assert.equal(fs.existsSync(path.join(s.specs, "demo.guards.lock")), false);
  assert.deepEqual(s.calls(), []);
});

// ===================================================================================================================
// P-10.1, P-10.4, P-10.5 and the falsifying example: CLI sequences
// ===================================================================================================================

test("P-10.1 pass -> covered edit -> --check: stale, exit 4, runner not called, Status guard stale, section stale with the changed item", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  const planted = s.plant("KI-1");
  s.setStatus("KI-1", "guarded 2026-11-01");
  s.commit("edit f", (repo) => fs.writeFileSync(path.join(repo, "src/a.js"), A_JS.replace("state.status = 1;", "state.status = 2;")));
  const r = s.record("KI-1", ["--check"]);
  assert.equal(r.rc, 4, r.err);
  assert.match(r.out, /^guard-record: KI-1 stale; /m);
  const res = s.result("KI-1");
  assert.equal(res.outcome, "stale");
  assert.equal(res.reason, "covered code changed: changed f src/a.js:3");
  assert.equal(res.coverage.items[0].drift, "changed");
  assert.deepEqual(res.coverage.report, ["changed f src/a.js:3"]);
  assertNotRun(s, "KI-1");
  assert.equal(s.status("KI-1"), `guard stale ${today()} (last pass 2026-11-01)`);
  const sec = s.section("KI-1").split("\n");
  assert.ok(sec.includes("- Current result: stale"), sec.join("\n"));
  assert.ok(sec.includes("- Reason: covered code changed: changed f src/a.js:3"));
  assert.ok(sec.includes("  - repo src/a.js:3 f changed"));
  assert.ok(sec.includes(`  - ${planted} pass stale`));
  // a second --check while it is still stale keeps it stale
  const r2 = s.record("KI-1", ["--check"]);
  assert.equal(r2.rc, 4, r2.err);
  assert.equal(s.status("KI-1"), `guard stale ${today()} (last pass 2026-11-01)`);
});

test("P-10.1 pass -> rename of the covered file -> report prints renamed -> --check: stale, runner not called", (t) => {
  const s = sandbox();
  t.after(s.done);
  const dir = s.model("KI-1");
  s.plant("KI-1");
  s.setStatus("KI-1", "guarded 2026-11-01");
  s.commit("rename", (repo) => git(repo, "mv", "src/a.js", "src/b.js"));
  const rep = s.maintain("report", dir);
  assert.equal(rep.rc, 1, rep.err);
  assert.equal(rep.out, "renamed src/a.js -> src/b.js\ndrift: 1 finding(s)\n");
  const r = s.record("KI-1", ["--check"]);
  assert.equal(r.rc, 4, r.err);
  const res = s.result("KI-1");
  assert.equal(res.outcome, "stale");
  assert.equal(res.reason, "covered code changed: renamed src/a.js -> src/b.js");
  assertNotRun(s, "KI-1");
  assert.equal(s.status("KI-1"), `guard stale ${today()} (last pass 2026-11-01)`);
  assert.ok(s.section("KI-1").split("\n").includes("  - repo src/b.js:3 f renamed"));
});

test("P-10.4 a pass that recorded coverage, then Coverage.json deleted: blocked with the missing reason, runner not called, not guarded", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", null);
  const planted = s.plant("KI-1");
  s.setStatus("KI-1", "guarded 2026-11-01");
  const reason = `Coverage.json missing; attempt ${planted} recorded coverage`;
  const r = s.record("KI-1");
  assert.equal(r.rc, 2, r.err);
  assert.equal(s.result("KI-1").outcome, "blocked");
  assert.equal(s.result("KI-1").reason, reason);
  assert.equal(s.result("KI-1").coverage, null);   // null without Coverage.json
  assertNotRun(s, "KI-1");
  assert.equal(s.status("KI-1"), `guard blocked ${today()} (last pass 2026-11-01)`);
  // --check in the same state is not refused: the same blocked attempt
  const r2 = s.record("KI-1", ["--check"]);
  assert.equal(r2.rc, 2, r2.err);
  assert.equal(s.attempts("KI-1").length, 3);
  assert.equal(s.result("KI-1").reason, reason);
  assert.equal(s.result("KI-1").coverage, null);
  assert.ok(!s.status("KI-1").startsWith("guarded"));
});

test("P-10.5 after a rename and a resync, a recording is not stale: it reaches the runner and its item's drift is null", (t) => {
  const s = sandbox();
  t.after(s.done);
  const dir = s.model("KI-1");
  s.plant("KI-1");
  s.commit("rename", (repo) => git(repo, "mv", "src/a.js", "src/b.js"));
  const stale = s.record("KI-1", ["--check"]);
  assert.equal(stale.rc, 4, stale.err);
  const rs = s.maintain("resync", dir);
  assert.equal(rs.rc, 0, rs.err);
  assert.equal(rs.out, `resynced repo ${s.S.slice(0, 8)} -> ${s.head().slice(0, 8)}\n`);
  const r = s.record("KI-1", ["--check"]);
  assert.equal(r.rc, 2, r.err);   // the fake checker: unpinned
  assert.equal(s.calls().length, 3, "the checker ran its three runs");
  const res = s.result("KI-1");
  assert.equal(res.outcome, "blocked");
  assert.equal(res.reason, "unpinned checker");
  assert.equal(res.coverage.items[0].drift, null);
  assert.equal(res.coverage.items[0].path, "src/b.js");
  assert.deepEqual(res.coverage.report, []);
});

test("falsifying example: a credited pass, then a new writer in an uncovered file, then --check: stale, never guarded", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  const stubLog = path.join(s.outside, "stub.log");
  const node = pinnedPassPreload(s, stubLog);
  // no drift: the guard reaches the (stubbed, pinned) checker and its pass is credited
  const r1 = s.record("KI-1", [], { node });
  assert.equal(r1.rc, 0, r1.err);
  assert.equal(fs.readFileSync(stubLog, "utf8"), "stub P-1.1\n");
  const pass = s.result("KI-1");
  assert.equal(pass.outcome, "pass");
  assert.equal(pass.coverage.items[0].drift, null);
  assert.equal(s.status("KI-1"), `guarded ${today()}`);
  // a recheck with nothing changed: still a credited pass, the first listed superseded
  const r2 = s.record("KI-1", ["--check"], { node });
  assert.equal(r2.rc, 0, r2.err);
  assert.equal(s.status("KI-1"), `guarded ${today()}`);
  assert.ok(s.section("KI-1").split("\n").includes(`  - ${s.attempts("KI-1")[0]} pass superseded`));
  // a new writer outside every covered range
  s.commit("new writer", (repo) => fs.writeFileSync(path.join(repo, "src/d.js"), "// d\nstate.status = \"x\";\n"));
  const r3 = s.record("KI-1", ["--check"], { node });
  assert.equal(r3.rc, 4, r3.err);
  assert.equal(fs.readFileSync(stubLog, "utf8"), "stub P-1.1\nstub P-1.1\n", "the stale recording did not run the checker");
  const res = s.result("KI-1");
  assert.equal(res.outcome, "stale");
  assert.equal(res.reason, "covered code changed: new writer src/d.js:2");
  assert.deepEqual(res.coverage.new_writers, [{ repo: "repo", path: "src/d.js", line: 2 }]);
  assert.equal(s.status("KI-1"), `guard stale ${today()} (last pass ${today()})`);
  const sec = s.section("KI-1").split("\n");
  assert.ok(sec.includes("- Current result: stale"));
  assert.ok(sec.includes("  - repo src/a.js:3 f current"));
  assert.ok(sec.includes("  - new writer repo src/d.js:2"));
});

// ===================================================================================================================
// P-10.2, P-10.3 and the section's coverage lines: the pure functions on synthetic attempts
// ===================================================================================================================

let seq = 0;
function synthetic(outcome, over = {}) {
  seq += 1;
  return {
    schema_version: 1, entry: "KI-1", slug: "demo", attempt: `20261101T00${String(seq).padStart(4, "0")}Z-001`, date: "2026-11-01", outcome,
    reason: { blocked: "unpinned checker", failed: "P-1.1: VIOLATED", stale: "covered code changed: changed f src/a.js:3" }[outcome] ?? "",
    repos: [{ alias: null, path: "/r", build_head: "aaa", head: "bbb" }],
    model_digest: "ccc", configs: { "Normal.cfg": "ddd" },
    checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "x" },
    property: { sha256: "fff", sentence: "s", rules: [] },
    coverage: {
      repos: { repo: { synced: "1".repeat(40), head: "2".repeat(40) } },
      items: [{ repo: "repo", path: "src/a.js", symbol: "f", synced_sha256: "h1", head_sha256: outcome === "stale" ? "h2" : "h1", head_path: "src/a.js", head_line: 3, drift: outcome === "stale" ? "changed" : null }],
      report: outcome === "stale" ? ["changed f src/a.js:3"] : [], new_writers: [],
    },
    trace: outcome === "failed" ? "State 1: <Init>" : null,
    ...over,
  };
}

test("P-10.2 over every sequence of up to three attempts from {pass, stale, failed, blocked}, guarded and Current result: pass exactly when the latest is a pass", () => {
  const kinds = ["pass", "stale", "failed", "blocked"];
  const seqs = [];
  for (const a of kinds) {
    seqs.push([a]);
    for (const b of kinds) {
      seqs.push([a, b]);
      for (const c of kinds) seqs.push([a, b, c]);
    }
  }
  assert.equal(seqs.length, 4 + 16 + 64);
  for (const kindsOf of seqs) {
    const attempts = [];
    let status = "guarded 2026-11-01";
    let before = status;
    // each recording derives the Status from the one it finds and the history so far
    for (const k of kindsOf) {
      attempts.push(synthetic(k));
      before = status;
      status = nextStatus(status, attempts, "demo-ki-1");
    }
    const lastPass = kindsOf.at(-1) === "pass";
    assert.equal(status.startsWith("guarded "), lastPass, `${kindsOf.join(" -> ")}: ${status}`);
    const sec = renderSection("KI-1", attempts).split("\n");
    assert.equal(sec.includes("- Current result: pass"), lastPass, kindsOf.join(" -> "));
    if (kindsOf.at(-1) === "stale") {
      assert.ok(sec.includes("- Current result: stale"));
      assert.ok(sec.includes("- Reason: covered code changed: changed f src/a.js:3"));
      // over guarded, guard blocked (last pass) or guard stale (last pass): guard stale with the last pass; else unchanged
      if (/^guarded |^guard (blocked|stale) \S+ \(last pass /.test(before)) assert.equal(status, "guard stale 2026-11-01 (last pass 2026-11-01)", kindsOf.join(" -> "));
      else assert.equal(status, before, kindsOf.join(" -> "));
    }
  }
});

test("nextStatus for a stale latest attempt: guarded, guard blocked and guard stale become guard stale with the last pass; other Status stays", () => {
  const pass = { ...synthetic("pass"), date: "2026-11-05" };
  const stale = { ...synthetic("stale"), date: "2026-11-20" };
  assert.equal(nextStatus("guarded 2026-11-05", [pass, stale], "x"), "guard stale 2026-11-20 (last pass 2026-11-05)");
  // the write-ahead's demotion is turned into guard stale
  assert.equal(nextStatus("guard blocked 2026-11-20 (last pass 2026-11-05)", [pass, stale], "x"), "guard stale 2026-11-20 (last pass 2026-11-05)");
  assert.equal(nextStatus("guard stale 2026-11-10 (last pass 2026-11-05)", [pass, stale], "x"), "guard stale 2026-11-20 (last pass 2026-11-05)");
  // no pass in the history: the last pass comes from the Status
  assert.equal(nextStatus("guarded 2026-10-01", [stale], "x"), "guard stale 2026-11-20 (last pass 2026-10-01)");
  assert.equal(nextStatus("guard blocked 2026-11-19 (last pass 2026-10-01)", [stale], "x"), "guard stale 2026-11-20 (last pass 2026-10-01)");
  for (const other of ["open", "guard failed 2026-11-02: x", "guard blocked 2026-11-19"]) assert.equal(nextStatus(other, [stale], "x"), other);
  // a blocked attempt after a stale one leaves guard stale as it is
  assert.equal(nextStatus("guard stale 2026-11-20 (last pass 2026-11-05)", [pass, stale, synthetic("blocked")], "x"), "guard stale 2026-11-20 (last pass 2026-11-05)");
});

test("P-10.3 a pass followed by a pass with equal coverage head_sha256 is superseded; with a different head_sha256 it is stale", () => {
  const first = synthetic("pass");
  const same = synthetic("pass");
  assert.ok(renderSection("KI-1", [first, same]).split("\n").includes(`  - ${first.attempt} pass superseded`));
  const other = synthetic("pass");
  other.coverage = { ...other.coverage, items: [{ ...other.coverage.items[0], head_sha256: "h9" }] };
  assert.ok(renderSection("KI-1", [first, other]).split("\n").includes(`  - ${first.attempt} pass stale`));
  // a pass with coverage followed by one without (or the reverse) is another binding
  assert.ok(renderSection("KI-1", [first, synthetic("pass", { coverage: null })]).split("\n").includes(`  - ${first.attempt} pass stale`));
});

test("P-10.3 two covered ranges of one repo, path and symbol are bound per range: a later pass that differs in either one makes the earlier pass stale", () => {
  const twoRanges = (h1, h2) => {
    const a = synthetic("pass");
    const base = a.coverage.items[0];
    a.coverage = { ...a.coverage, items: [{ ...base, head_sha256: h1 }, { ...base, head_sha256: h2 }] };
    return a;
  };
  const first = twoRanges("h1", "h2");
  assert.ok(renderSection("KI-1", [first, twoRanges("h1", "h2")]).split("\n").includes(`  - ${first.attempt} pass superseded`));
  assert.ok(renderSection("KI-1", [first, twoRanges("h9", "h2")]).split("\n").includes(`  - ${first.attempt} pass stale`));
  assert.ok(renderSection("KI-1", [first, twoRanges("h1", "h9")]).split("\n").includes(`  - ${first.attempt} pass stale`));
});

test("the section's coverage lines: one per repo, one per item with its drift word, one per new writer; none declared without coverage", () => {
  const a = synthetic("stale", {
    coverage: {
      repos: { api: { synced: "a".repeat(40), head: "b".repeat(40) }, web: { synced: "c".repeat(40), head: "d".repeat(40) } },
      items: [
        { repo: "api", path: "src/a.js", symbol: "f", head_path: "src/a.js", head_line: 3, drift: null },
        { repo: "api", path: "src/old.js", symbol: "g", head_path: "src/new.js", head_line: 7, drift: "changed", renamed_from: "src/old.js" },
        { repo: "api", path: "src/c.js", symbol: "h", head_path: "src/c.js", head_line: 2, drift: "changed" },
        { repo: "web", path: "src/r.js", symbol: "r", head_path: "src/s.js", head_line: 1, drift: "renamed" },
        { repo: "web", path: "src/m.js", symbol: "m", head_path: "src/n.js", head_line: 9, drift: "moved" },
        { repo: "web", path: "src/u.js", symbol: "u", head_path: null, head_line: null, drift: "unlocated" },
        { repo: "web", path: "src/p.js", symbol: "p", head_path: "src/p.js", head_line: 4, drift: "pending" },
      ],
      report: ["x"],
      new_writers: [{ repo: "web", path: "src/w.js", line: 12 }],
    },
  });
  const sec = renderSection("KI-1", [a]).split("\n");
  const at = sec.indexOf("- Coverage:");
  assert.deepEqual(sec.slice(at, at + 11), [
    "- Coverage:",
    "  - api synced aaaaaaaa HEAD bbbbbbbb",
    "  - web synced cccccccc HEAD dddddddd",
    "  - api src/a.js:3 f current",
    "  - api src/new.js:7 g changed (renamed from src/old.js)",
    "  - api src/c.js:2 h changed",
    "  - web src/s.js:1 r renamed",
    "  - web src/n.js:9 m moved",
    "  - web src/u.js u unlocated",
    "  - web src/p.js:4 p pending",
    "  - new writer web src/w.js:12",
  ]);
  assert.ok(renderSection("KI-1", [synthetic("pass", { coverage: null })]).split("\n").includes("- Coverage: none declared; drift not detected"));
  // an attempt recorded before coverage existed has no coverage field at all
  const legacy = synthetic("pass");
  delete legacy.coverage;
  assert.ok(renderSection("KI-1", [legacy]).split("\n").includes("- Coverage: none declared; drift not detected"));
});

// ===================================================================================================================
// P-2.1 to P-2.6: the stale outcome and --check, as the plan pins them
// ===================================================================================================================

// a planted credited pass of KI-1 (coverage of f, drift null) with Status `guarded 2026-11-01`, then `change` committed, then --check
function staleAfter(t, change, coverage) {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", coverage ? coverage(s.S) : undefined);
  const planted = s.plant("KI-1");
  s.setStatus("KI-1", "guarded 2026-11-01");
  if (change) s.commit("change", change);
  const r = s.record("KI-1", ["--check"]);
  return { s, planted, r };
}

test("P-2.1 a planted pass, a commit changing line 4 of src/a.js, then --check: stale, exit 4, runner not called, guard stale", (t) => {
  const { s, planted, r } = staleAfter(t, (repo) => {
    const lines = A_JS.split("\n");
    lines[3] = "  state.status = 42;";
    fs.writeFileSync(path.join(repo, "src/a.js"), lines.join("\n"));
  });
  assert.equal(r.rc, 4, r.err);
  assert.match(r.out, /^guard-record: KI-1 stale; /m);
  const res = s.result("KI-1");
  assert.equal(res.outcome, "stale");
  assert.equal(res.reason, "covered code changed: changed f src/a.js:3");
  assertNotRun(s, "KI-1");
  assert.equal(s.status("KI-1"), `guard stale ${today()} (last pass 2026-11-01)`);
  const sec = s.section("KI-1").split("\n");
  assert.ok(sec.includes("- Current result: stale"), sec.join("\n"));
  assert.ok(sec.includes(`  - ${planted} pass stale`), sec.join("\n"));
  assert.ok(sec.includes("  - repo src/a.js:3 f changed"), sec.join("\n"));
});

test("P-2.2 a planted pass, src/a.js deleted (no rename), then --check: stale with reason unlocated f", (t) => {
  const { s, r } = staleAfter(t, (repo) => fs.rmSync(path.join(repo, "src/a.js")));
  assert.equal(r.rc, 4, r.err);
  assert.match(r.out, /^guard-record: KI-1 stale; /m);
  const res = s.result("KI-1");
  assert.equal(res.outcome, "stale");
  assert.equal(res.reason, "covered code changed: unlocated f");
  assertNotRun(s, "KI-1");
  assert.equal(s.status("KI-1"), `guard stale ${today()} (last pass 2026-11-01)`);
});

test("P-2.3 a planted pass, nothing changed, then --check: the runner is called for its three runs and the attempt is not stale", (t) => {
  const { s, r } = staleAfter(t, null);
  assert.equal(r.rc, 2, r.err);   // the fake checker is never credited
  assert.equal(s.calls().length, 3, "the checker ran its three runs (Normal, Witness, Broken)");
  const res = s.result("KI-1");
  assert.notEqual(res.outcome, "stale");
  assert.equal(res.outcome, "blocked");
  assert.equal(res.reason, "unpinned checker");
  assert.deepEqual(res.coverage.report, []);
});

test("P-2.4 --check on a model dir without Coverage.json and no coverage in its history: exit 3, refused, no attempt dir, Status unchanged", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", null);
  s.setStatus("KI-1", "guarded 2026-11-01");
  const before = s.snapshot();
  const r = s.record("KI-1", ["--check"]);
  assert.equal(r.rc, 3, r.err);
  assert.ok(r.err.includes(`--check needs Coverage.json in ${s.modelDir("KI-1")}`), r.err);
  assert.equal(fs.existsSync(s.evidenceRoot("KI-1")), false, "no attempt dir");
  assert.equal(s.status("KI-1"), "guarded 2026-11-01");
  assert.deepEqual(s.snapshot(), before);
  assert.deepEqual(s.calls(), []);
});

test("P-2.5 nextStatus on a stale latest attempt dated 2026-11-20 with the last pass 2026-11-01", () => {
  const pass = { ...synthetic("pass"), date: "2026-11-01" };
  const stale = { ...synthetic("stale"), date: "2026-11-20" };
  const h = [pass, stale];
  assert.equal(nextStatus("guarded 2026-11-01", h, "demo-ki-1"), "guard stale 2026-11-20 (last pass 2026-11-01)");
  assert.equal(nextStatus("guard blocked 2026-11-15 (last pass 2026-11-01)", h, "demo-ki-1"), "guard stale 2026-11-20 (last pass 2026-11-01)");
  assert.equal(nextStatus("open", h, "demo-ki-1"), "open");
  assert.equal(nextStatus("guard failed 2026-11-10: demo-ki-1", h, "demo-ki-1"), "guard failed 2026-11-10: demo-ki-1");
});

test("P-2.6 each drift kind on its own fixture after a planted pass: --check is stale with the kind's report line, runner not called", async (t) => {
  const cases = [
    ["rename", (repo) => git(repo, "mv", "src/a.js", "src/b.js"), null, /renamed src\/a\.js -> src\/b\.js/],
    ["move", (repo) => {
      fs.writeFileSync(path.join(repo, "src/a.js"), "// module a\n// helpers below\n");
      fs.writeFileSync(path.join(repo, "src/c.js"), ["// c", ...F_LINES, ""].join("\n"));
    }, null, /moved f -> src\/c\.js:\d+/],
    ["new writer", (repo) => fs.writeFileSync(path.join(repo, "src/d.js"), "// d\nstate.status = \"x\";\n"), null, /new writer src\/d\.js:\d+/],
    ["pending", (repo) => fs.writeFileSync(path.join(repo, "src/d.js"), ["function g() {", "  state.status = \"x\";", "}", ""].join("\n")),
      (S) => {
        const cov = coverageAt(S);
        cov.items.push({ repo: "repo", path: "src/d.js", symbol: "g", definition: "^function g\\(", lines: [1, 3], pending: true });
        return cov;
      }, /pending g src\/d\.js:1/],
  ];
  for (const [kind, change, coverage, line] of cases) {
    await t.test(kind, (tt) => {
      const { s, r } = staleAfter(tt, change, coverage);
      assert.equal(r.rc, 4, `${kind}: ${r.err}`);
      const res = s.result("KI-1");
      assert.equal(res.outcome, "stale", kind);
      assert.match(res.reason, /^covered code changed: /, kind);
      assert.match(res.reason, line, kind);
      assertNotRun(s, "KI-1");
      assert.ok(s.status("KI-1").startsWith("guard stale"), `${kind}: ${s.status("KI-1")}`);
    });
  }
});

// ===================================================================================================================
// An input file that cannot be read (operator ruling 2026-12-03): every file the recorder hashes or parses before the attempt is
// saved. Each case plants a credited pass with Status `guarded 2026-11-01`, makes one input unreadable (chmod 000, under os.tmpdir()),
// records, and expects a blocked attempt whose reason names the file and the error, the runner not called, and the Status demoted.
// Root reads through chmod 000, so the cases are skipped only when running as root.
// ===================================================================================================================

const AS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;
const GUARDED_BEFORE = "guarded 2026-11-01";

// make `target` unreadable for the rest of the test; its mode is restored before the sandbox is removed
function lockOut(t, s, target) {
  const mode = fs.statSync(target).mode & 0o777;
  fs.chmodSync(target, 0o000);
  t.after(() => { fs.chmodSync(target, mode); s.done(); });
}

function assertBlockedOnInput(s, r, reason) {
  assert.equal(r.rc, 2, r.err);
  assert.doesNotMatch(r.err, /internal error/);
  assert.match(r.err, new RegExp(`^guard-record: KI-1 blocked: ${reason.replace(/[^\w]/g, "\\$&")}$`, "m"));
  assert.equal(s.attempts("KI-1").length, 2, "the blocked attempt is saved after the planted pass");
  const res = s.result("KI-1");
  assert.equal(res.outcome, "blocked");
  assert.equal(res.reason, reason);
  assertNotRun(s, "KI-1");
  assert.equal(s.status("KI-1"), `guard blocked ${today()} (last pass 2026-11-01)`);
  assert.ok(s.section("KI-1").split("\n").includes(`- Reason: ${reason}`), s.section("KI-1"));
}

function inputCase(title, run) {
  test(title, { skip: AS_ROOT && "chmod 000 does not stop root" }, (t) => {
    const s = sandbox();
    s.model("KI-1");
    s.plant("KI-1");
    s.setStatus("KI-1", GUARDED_BEFORE);
    run(t, s);
  });
}

inputCase("an unreadable Coverage.json: --check records blocked `Coverage.json cannot be read: EACCES`, never an internal error", (t, s) => {
  lockOut(t, s, path.join(s.modelDir("KI-1"), "Coverage.json"));
  assertBlockedOnInput(s, s.record("KI-1", ["--check"]), "Coverage.json cannot be read: EACCES");
});

for (const f of ["Rules.tla", "Normal.cfg", "Broken.cfg", "Property.md", "Checkout.tla"]) {
  inputCase(`an unreadable model file ${f} records blocked \`${f} cannot be read: EACCES\` and demotes guarded`, (t, s) => {
    lockOut(t, s, path.join(s.modelDir("KI-1"), f));
    assertBlockedOnInput(s, s.record("KI-1"), `${f} cannot be read: EACCES`);
  });
}

inputCase("an unreadable model directory records blocked with the directory named and demotes guarded", (t, s) => {
  const dir = s.modelDir("KI-1");
  lockOut(t, s, dir);
  assertBlockedOnInput(s, s.record("KI-1", ["--check"]), `model directory ${dir} cannot be read: EACCES`);
});

inputCase("an unreadable tracker file records blocked `tracker.json cannot be read: EACCES` and demotes guarded", (t, s) => {
  lockOut(t, s, s.tracker);
  assertBlockedOnInput(s, s.record("KI-1", ["--check"]), "tracker.json cannot be read: EACCES");
});

inputCase("an unreadable spec on a commit-bound recording records blocked `demo.md cannot be read: EACCES` and demotes guarded", (t, s) => {
  lockOut(t, s, path.join(s.specs, "demo.md"));
  const r = spawnSync("node", [RECORD, s.specs, "demo", "KI-1", s.modelDir("KI-1"), "--commit", s.S], { encoding: "utf8", env: s.env() });
  assertBlockedOnInput(s, { rc: r.status, out: r.stdout, err: r.stderr }, "demo.md cannot be read: EACCES");
});

inputCase("an entry dir whose attempts cannot be listed: not recorded, exit 2, no internal error, and guarded is still demoted", (t, s) => {
  const entry = s.evidenceRoot("KI-1");
  lockOut(t, s, entry);
  const r = s.record("KI-1", ["--check"]);
  assert.equal(r.rc, 2, r.err);
  assert.doesNotMatch(r.err, /internal error/);
  assert.match(r.err, /^guard-record: not recorded: demo\.guards\.evidence\/KI-1 cannot be read: EACCES; no attempt was recorded$/m);
  assert.deepEqual(s.calls(), []);
  assert.equal(s.status("KI-1"), `guard blocked ${today()} (last pass 2026-11-01)`);
});

// The unreadable-input rule covers I/O errors only: a workspace marker that reads but holds bad content stays the resolver's
// refusal (exit 3, nothing written), and its Status is not touched.
test("a workspace marker that is not JSON (bad content, not an I/O error) on an aliased commit-bound recording is refused, nothing written", (t) => {
  const s = sandbox();
  t.after(() => s.done());
  s.model("KI-1");
  s.plant("KI-1");
  s.setStatus("KI-1", GUARDED_BEFORE);
  fs.writeFileSync(path.join(s.root, ".spec-workspace.json"), "{not json");
  const before = s.snapshot();
  const r = spawnSync("node", [RECORD, s.specs, "demo", "KI-1", s.modelDir("KI-1"), "--commit", `repo=${s.S}`, "--check"], { encoding: "utf8", env: s.env() });
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /^guard-record: refused: .*\.spec-workspace\.json is not readable JSON \(/m);
  assert.doesNotMatch(r.stderr, /cannot be read/);
  assert.deepEqual(s.snapshot(), before);
  assert.equal(s.status("KI-1"), GUARDED_BEFORE);
  assertNotRun(s, "KI-1");
});

// ===================================================================================================================
// F-005 (AC-2): --check compares HEAD's covered hashes with the latest credited pass's too, not only with the synced revision
// ===================================================================================================================

test("F-005 rollback: a credited pass whose head_sha256 differs from HEAD while the registry is clean: --check is stale, runner not called", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");   // Coverage.json synced at S, where f is F_SHA, as it is at HEAD: the registry reports no drift
  const other = "0".repeat(64);   // the pass checked another body of f (the code and Coverage.json were rolled back since)
  const planted = s.plant("KI-1", { over: { coverage: {
    repos: { repo: { synced: s.S, head: s.head() } },
    items: [{ repo: "repo", path: "src/a.js", symbol: "f", synced_sha256: F_SHA, head_sha256: other, head_path: "src/a.js", head_line: 3, drift: null }],
    report: [], new_writers: [],
  } } });
  s.setStatus("KI-1", "guarded 2026-11-01");
  const r = s.record("KI-1", ["--check"]);
  assert.equal(r.rc, 4, r.err);
  assert.match(r.out, /^guard-record: KI-1 stale; /m);
  const res = s.result("KI-1");
  assert.equal(res.outcome, "stale");
  assert.match(res.reason, /^covered code changed: changed f src\/a\.js:3\b/);
  assert.equal(res.coverage.items[0].head_sha256, F_SHA);
  assertNotRun(s, "KI-1");
  assert.equal(s.status("KI-1"), `guard stale ${today()} (last pass 2026-11-01)`);
  const sec = s.section("KI-1").split("\n");
  assert.ok(sec.includes("- Current result: stale"), sec.join("\n"));
  assert.ok(sec.includes(`  - ${planted} pass stale`), sec.join("\n"));
  assert.ok(sec.includes("  - repo src/a.js:3 f changed"), sec.join("\n"));
});

// a real credited pass (stubbed pinned checker) whose recorded head_sha256 of f is then replaced: the pass checked another body
function tamperedPass(t) {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1");
  const r = s.record("KI-1", [], { node: pinnedPassPreload(s, path.join(s.outside, "stub.log")) });
  assert.equal(r.rc, 0, r.err);
  const file = path.join(s.evidenceRoot("KI-1"), s.attempts("KI-1").at(-1), "result.json");
  const pass = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(pass.outcome, "pass");
  pass.coverage.items[0].head_sha256 = "0".repeat(64);
  fs.writeFileSync(file, `${JSON.stringify(pass, null, 2)}\n`);
  return s;
}

test("F-005 a clean registry synced before the credited pass: --check with a differing pass hash is stale, runner not called", (t) => {
  const s = tamperedPass(t);
  s.commit("unrelated", (repo) => fs.writeFileSync(path.join(repo, "src/app.txt"), "three\n"));
  const r = s.record("KI-1", ["--check"]);
  assert.equal(r.rc, 4, r.err);
  assert.equal(s.result("KI-1").outcome, "stale");
  assertNotRun(s, "KI-1");
});

test("F-005 a registry resynced after the credited pass is the new baseline: --check with a differing pass hash reaches the runner", (t) => {
  const s = tamperedPass(t);
  const later = s.commit("unrelated", (repo) => fs.writeFileSync(path.join(repo, "src/app.txt"), "three\n"));
  const rs = s.maintain("resync", s.modelDir("KI-1"));
  assert.equal(rs.rc, 0, rs.err);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.modelDir("KI-1"), "Coverage.json"), "utf8")).repos.repo.synced, later);
  const r = s.record("KI-1", ["--check"]);
  assert.equal(r.rc, 2, r.err);   // the fake checker: unpinned
  assert.equal(s.calls().length, 3, "the checker ran its three runs");
  const res = s.result("KI-1");
  assert.equal(res.outcome, "blocked");
  assert.equal(res.reason, "unpinned checker");
  assert.deepEqual(res.coverage.report, []);
});

test("P-10.3 a later pass whose covered ranges are only reordered keeps the earlier pass superseded; a changed range still makes it stale", () => {
  const first = synthetic("pass");
  const a = first.coverage.items[0];
  const b = { ...a, synced_sha256: "h3", head_sha256: "h3", head_line: 7 };
  first.coverage = { ...first.coverage, items: [a, b] };
  const reordered = synthetic("pass");
  reordered.coverage = { ...reordered.coverage, items: [b, a] };
  assert.ok(renderSection("KI-1", [first, reordered]).split("\n").includes(`  - ${first.attempt} pass superseded`));
  const changed = synthetic("pass");
  changed.coverage = { ...changed.coverage, items: [{ ...b, head_sha256: "h9" }, a] };
  assert.ok(renderSection("KI-1", [first, changed]).split("\n").includes(`  - ${first.attempt} pass stale`));
});
