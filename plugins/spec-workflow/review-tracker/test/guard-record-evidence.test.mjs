// guard-record.mjs, evidence half (guard-integrity step 2): every recording is an append-only attempt dir with a result.json
// bound to the revision, the model, the configs, the checker and the approved property. The checker is the fake TLC the
// runner's contract suite uses (fixtures/tlc/fake-tlc.sh replaying captured TLC output), behind a wrapper in the sandbox.
//
// Sandbox layout: <root>/repo is a git repository (commit A = the build head; commit B, a child of A that changes src/app.txt,
// is the checkout HEAD) holding .claude/specs with the known-issues file and demo.guards/<KI>/ (the model dirs);
// <root>/outside holds the tracker JSON, the checker wrapper, the call log and TMPDIR.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { orderAttempts, checkRunner, publishResult } from "../../skills/spec-guard/scripts/guard-record.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
const RUNNER = path.join(TD, "../../skills/spec-guard/scripts/tlc-check.sh");
const FX = path.join(TD, "fixtures/tlc");
const CAPTURED = path.join(FX, "captured");
const PIN = "P-1.1";
const pinOf = (id) => `P-${id.slice(3)}.1`;
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-2 | plan F-009 | a crash | stale card | re-send | open |",
  "| KI-1 | plan F-011 | a retry after a timeout | two charges | send the same key | open |",
  "",
].join("\n");

// replay maps: config -> captured fixture, for the runner's three TLC runs
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const withNormal = (fx) => [`Normal.cfg ${fx}`, "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const withWitness = (fx) => ["Normal.cfg pass-normal", `Witness.cfg ${fx}`, "Broken.cfg broken-violated"];
const withBroken = (fx) => ["Normal.cfg pass-normal", "Witness.cfg witness-reached", `Broken.cfg ${fx}`];

const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

// a git repo with src/app.txt and .claude/specs/<slug>.known-issues.md in commit A, and src/app.txt changed in commit B
function initRepo(dir, { known = true } = {}) {
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".claude/specs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src/app.txt"), "one\n");
  if (known) fs.writeFileSync(path.join(dir, ".claude/specs/demo.known-issues.md"), KI_FILE);
  else fs.writeFileSync(path.join(dir, ".claude/specs/.keep"), "");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "A");
  const A = git(dir, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(dir, "src/app.txt"), "two\n");
  git(dir, "commit", "-q", "-am", "B");
  return { A, B: git(dir, "rev-parse", "HEAD") };
}

// the wrapper around the fake checker: logs the call, copies this recording's replay map into the private model copy, and
// can run $BROKEN_HOOK on the broken run
const WRAPPER = (log) => `#!/bin/sh
printf 'call %s\\n' "$*" >> ${JSON.stringify(log)}
cp "$REPLAY_MAP" replay.map
if [ -n "\${BROKEN_HOOK:-}" ]; then case " $* " in *" Broken.cfg "*) eval "$BROKEN_HOOK" ;; esac; fi
exec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"
`;

function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-evidence-")));
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(outside, "tmp"));
  fs.mkdirSync(repo);
  const { A, B } = initRepo(repo);
  const specs = path.join(repo, ".claude/specs");
  const tracker = path.join(outside, "tracker.json");
  const trackerDoc = { kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: A };
  fs.writeFileSync(tracker, JSON.stringify(trackerDoc));
  const log = path.join(outside, "calls.log");
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(wrapper, WRAPPER(log), { mode: 0o755 });
  let n = 0;
  const maps = new Map();
  const model = (id, replay = PASS, { files = {} } = {}) => {
    const dir = path.join(specs, "demo.guards", id);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
    const map = path.join(outside, `replay-${++n}.map`);
    fs.writeFileSync(map, replay.join("\n") + "\n");
    maps.set(dir, map);
    return dir;
  };
  const env = (dir, extra = {}) => {
    const e = { ...process.env, TMPDIR: path.join(outside, "tmp"), TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, ...(dir && maps.has(dir) ? { REPLAY_MAP: maps.get(dir) } : {}) };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "BROKEN_HOOK", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
    return { ...e, ...extra };
  };
  const record = (id, dir, { t = tracker, extra = {}, fix } = {}) => {
    const r = spawnSync("node", [RECORD, specs, "demo", id, dir, t, ...(fix ? [fix] : [])], { encoding: "utf8", env: env(dir, extra) });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const evidenceRoot = (id) => path.join(specs, "demo.guards.evidence", id);
  const attempts = (id) => (fs.existsSync(evidenceRoot(id)) ? orderAttempts(fs.readdirSync(evidenceRoot(id))) : []);
  const latest = (id) => attempts(id).at(-1);
  const attemptDir = (id, a = latest(id)) => path.join(evidenceRoot(id), a);
  const result = (id, a = latest(id)) => JSON.parse(fs.readFileSync(path.join(attemptDir(id, a), "result.json"), "utf8"));
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []);
  const writeTracker = (doc, name = "tracker-x.json") => { const f = path.join(outside, name); fs.writeFileSync(f, JSON.stringify(doc)); return f; };
  return { root, repo, outside, specs, A, B, tracker, trackerDoc, wrapper, model, env, record, attempts, latest, attemptDir, result, calls, writeTracker, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const read = (...p) => fs.readFileSync(path.join(...p));
const listFiles = (dir, rel = "") => fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? listFiles(dir, path.join(rel, e.name)) : [path.join(rel, e.name)]))
  .sort();

// ---- the two-rule model of the runner's per-rule group: AtMostOneCharge (guard UseKey) and NoRetryWithoutTimeout (UseTimeout)
const cfg3 = (key, timeout, max) => ["SPECIFICATION Spec", "CONSTANTS", `  UseKey = ${key}`, `  UseTimeout = ${timeout}`, `  MaxAttempts = ${max}`, "INVARIANTS", "  AtMostOneCharge", "  NoRetryWithoutTimeout", ""].join("\n");
function twoRuleModel(s, id) {
  const base = fs.readFileSync(path.join(FX, "checkout", "Rules.tla"), "utf8");
  const rules = base.replace("\\* A timeout, then", "NoRetryWithoutTimeout == attempts <= 2\n\n\\* A timeout, then");
  const prop = fs.readFileSync(path.join(FX, "checkout", "Property.md"), "utf8").replace("Rules: AtMostOneCharge", "Rules: AtMostOneCharge, NoRetryWithoutTimeout");
  const replay = [...PASS, "Broken.AtMostOneCharge.cfg broken-violated", "Broken.NoRetryWithoutTimeout.cfg broken-second-rule-violated"];
  return s.model(id, replay, {
    files: {
      "Rules.tla": rules,
      "Property.md": prop,
      "Normal.cfg": cfg3("TRUE", "TRUE", 2),
      "Broken.cfg": cfg3("FALSE", "TRUE", 2),
      "Broken.AtMostOneCharge.cfg": cfg3("FALSE", "TRUE", 2),
      "Broken.NoRetryWithoutTimeout.cfg": cfg3("TRUE", "FALSE", 2),
    },
  });
}

// ===================================================================================================================
// result.json: the binding
// ===================================================================================================================

test("P-1.1 result.json binds the attempt to the revision, the model, the configs, the checker and the property", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    const r = s.record("KI-1", dir);
    // the TLC_CMD run is never credited: blocked with the unpinned checker
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.equal(res.schema_version, 1);
    assert.equal(res.entry, "KI-1");
    assert.equal(res.slug, "demo");
    assert.match(res.attempt, /^\d{8}T\d{6}Z-001$/);
    assert.match(res.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, "unpinned checker");
    assert.equal(res.repos.length, 1);
    assert.equal(res.repos[0].build_head, s.A);
    assert.equal(res.repos[0].head, s.B);
    assert.notEqual(res.repos[0].build_head, res.repos[0].head);
    assert.equal(res.repos[0].dirty_outside_specs, false);
    // the model dir is untracked under .claude/specs: it is listed and never blocks
    const files = fs.readdirSync(dir).sort();
    assert.deepEqual(files, ["Broken.cfg", "Checkout.tla", "Normal.cfg", "Property.md", "Rules.tla"]);
    assert.deepEqual(res.repos[0].specs_changes, files.map((f) => `.claude/specs/demo.guards/KI-1/${f}`));
    const model = files.map((f) => ({ path: f, sha256: sha(read(dir, f)) }));
    assert.deepEqual(res.model, model);
    assert.equal(res.model_digest, sha(JSON.stringify(model)));
    assert.deepEqual(res.configs, { "Broken.cfg": sha(read(dir, "Broken.cfg")), "Normal.cfg": sha(read(dir, "Normal.cfg")) });
    assert.deepEqual(res.checker, { mode: "custom", jar_sha256: null, pinned: false, tla2tools: null, runtime: "custom" });
    assert.equal(res.property.sha256, sha(read(dir, "Property.md")));
    assert.equal(res.property.sentence, "For one purchase, the provider records at most one charge across all attempts.");
    const line = fs.readFileSync(path.join(dir, "Rules.tla"), "utf8").split("\n").find((l) => l.startsWith("AtMostOneCharge =="));
    assert.deepEqual(res.property.rules, [{ name: "AtMostOneCharge", definition: line, definition_sha256: sha(line) }]);
    assert.deepEqual(res.rule_text, ["AtMostOneCharge: AtMostOneCharge == charges <= 1"]);
    assert.deepEqual(res.bounds, ["CONSTANTS", "UseKey = TRUE", "MaxAttempts = 2"]);
    assert.deepEqual(res.negative_controls, [{ rule: "AtMostOneCharge", config: "Broken.cfg", constant: "UseKey" }]);
    assert.match(res.witness, /witness reached/);
    assert.equal(res.trace, null);
    assert.deepEqual(res.runner, { status: 0, signal: null });
    assert.deepEqual(res.evidence_runs, ["normal", "witness", "broken"]);
  } finally { s.done(); }
});

test("P-1.2 a rule defined over two lines is recorded with both lines and its own hash", () => {
  const s = sandbox();
  try {
    const one = s.model("KI-2");
    s.record("KI-2", one);
    const rules = fs.readFileSync(path.join(FX, "checkout", "Rules.tla"), "utf8").replace("AtMostOneCharge == charges <= 1", "AtMostOneCharge ==\n  charges <= 2");
    const two = s.model("KI-1", PASS, { files: { "Rules.tla": rules } });
    s.record("KI-1", two);
    const def = "AtMostOneCharge ==\n  charges <= 2";
    const rule = s.result("KI-1").property.rules[0];
    assert.equal(rule.definition, def);
    assert.equal(rule.definition_sha256, sha(def));
    assert.notEqual(rule.definition_sha256, s.result("KI-2").property.rules[0].definition_sha256);
    assert.deepEqual(s.result("KI-1").rule_text, ["AtMostOneCharge: AtMostOneCharge == charges <= 2"]);
  } finally { s.done(); }
});

test("P-1.4 a second rule's own Broken config is hashed with the others and its negative control recorded", () => {
  const s = sandbox();
  try {
    const dir = twoRuleModel(s, "KI-1");
    const r = s.record("KI-1", dir);
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.equal(res.reason, "unpinned checker", res.reason);
    assert.equal(res.configs["Broken.NoRetryWithoutTimeout.cfg"], sha(read(dir, "Broken.NoRetryWithoutTimeout.cfg")));
    assert.equal(res.configs["Normal.cfg"], sha(read(dir, "Normal.cfg")));
    assert.deepEqual(res.negative_controls.map((c) => c.rule), ["AtMostOneCharge", "NoRetryWithoutTimeout"]);
    assert.deepEqual(res.property.rules.map((x) => x.name), ["AtMostOneCharge", "NoRetryWithoutTimeout"]);
    assert.ok(res.evidence_runs.includes("broken.NoRetryWithoutTimeout"), res.evidence_runs.join());
  } finally { s.done(); }
});

test("P-1.5 a workspace run records every member, and blocks on the first dirty or detached member by name", () => {
  const s = sandbox();
  try {
    const web = path.join(s.root, "web");
    fs.mkdirSync(web);
    const w = initRepo(web, { known: false });
    // api is the sandbox repo, clean at its build head (B); web is clean at a commit that descends from its build head (A)
    const doc = { ...s.trackerDoc, layout: 3, repos: { api: { path: s.repo }, web: { path: web } }, final_heads: { api: s.B, web: w.A } };
    delete doc.repo; delete doc.final_head;
    const t = s.writeTracker(doc);
    const dir = s.model("KI-1");
    s.record("KI-1", dir, { t });
    let res = s.result("KI-1");
    assert.equal(res.reason, "unpinned checker");
    assert.deepEqual(res.repos.map(({ alias, path: p, build_head, head, dirty_outside_specs }) => ({ alias, path: p, build_head, head, dirty_outside_specs })), [
      { alias: "api", path: s.repo, build_head: s.B, head: s.B, dirty_outside_specs: false },
      { alias: "web", path: web, build_head: w.A, head: w.B, dirty_outside_specs: false },
    ]);
    // an untracked src/new.txt in web only
    fs.writeFileSync(path.join(web, "src/new.txt"), "x\n");
    assert.equal(s.record("KI-1", dir, { t }).rc, 2);
    res = s.result("KI-1");
    assert.equal(res.reason, "uncommitted changes outside .claude/specs in web: src/new.txt");
    assert.equal(res.repos.find((m) => m.alias === "web").dirty_outside_specs, true);
    assert.equal(res.repos.find((m) => m.alias === "api").dirty_outside_specs, false);
    // web's HEAD on an orphan commit, tree clean
    fs.rmSync(path.join(web, "src/new.txt"));
    git(web, "checkout", "-q", "--orphan", "orphan");
    git(web, "commit", "-q", "-m", "orphan");
    const orphan = git(web, "rev-parse", "HEAD");
    assert.equal(s.record("KI-1", dir, { t }).rc, 2);
    assert.equal(s.result("KI-1").reason, `HEAD ${orphan} does not descend from the build head ${w.A} in web`);
  } finally { s.done(); }
});

test("P-1.3 a build closed complete with no final head is blocked, not credited and not refused", () => {
  const s = sandbox();
  try {
    const doc = { ...s.trackerDoc };
    delete doc.final_head;
    const r = s.record("KI-1", s.model("KI-1"), { t: s.writeTracker(doc) });
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, "the build recorded no final head");
    assert.match(r.err, /the build recorded no final head/);
    // a null head is the same
    const r2 = s.record("KI-1", s.model("KI-1"), { t: s.writeTracker({ ...s.trackerDoc, final_head: null }, "t2.json") });
    assert.equal(r2.rc, 2);
    assert.equal(s.result("KI-1").reason, "the build recorded no final head");
  } finally { s.done(); }
});

test("P-7.7 specs-only edits never block the revision; an edit outside .claude/specs does", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    fs.appendFileSync(path.join(s.specs, "demo.known-issues.md"), "\nedited\n");
    assert.equal(s.record("KI-1", dir).rc, 2);
    let res = s.result("KI-1");
    assert.equal(res.reason, "unpinned checker");
    assert.ok(res.repos[0].specs_changes.includes(".claude/specs/demo.known-issues.md"), res.repos[0].specs_changes.join());
    fs.appendFileSync(path.join(s.repo, "src/app.txt"), "dirty\n");
    assert.equal(s.record("KI-1", dir).rc, 2);
    res = s.result("KI-1");
    assert.equal(res.reason, "uncommitted changes outside .claude/specs: src/app.txt");
    assert.equal(res.repos[0].dirty_outside_specs, true);
  } finally { s.done(); }
});

test("P-7.8 a HEAD on an orphan commit unrelated to the build head is blocked", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    git(s.repo, "checkout", "-q", "--orphan", "orphan");
    git(s.repo, "commit", "-q", "-m", "orphan", "--allow-empty");
    const orphan = git(s.repo, "rev-parse", "HEAD");
    assert.equal(s.record("KI-1", dir).rc, 2);
    assert.equal(s.result("KI-1").reason, `HEAD ${orphan} does not descend from the build head ${s.A}`);
  } finally { s.done(); }
});

// ===================================================================================================================
// the runner's record against the files it left
// ===================================================================================================================

test("P-5.1 a clean normal run whose exit is 1 is blocked with the runner's own reason", () => {
  const s = sandbox();
  try {
    const r = s.record("KI-1", s.model("KI-1", withNormal("clean-nonzero-exit")));
    assert.equal(r.rc, 2, r.err);
    const a = s.attemptDir("KI-1");
    assert.match(fs.readFileSync(path.join(a, "runner.stdout"), "utf8"), /^P-1\.1: NOT CHECKED \(normal config: TLC output \(clean\) and exit 1 disagree\)$/m);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, "normal config: TLC output (clean) and exit 1 disagree");
    assert.deepEqual(res.runner, { status: 2, signal: null });
  } finally { s.done(); }
});

test("P-5.2 an interrupted or unfinished TLC run is never decided", () => {
  const s = sandbox();
  try {
    const synth = path.join(s.outside, "synth");
    fs.mkdirSync(synth);
    fs.writeFileSync(path.join(synth, "empty143.out"), "");
    fs.writeFileSync(path.join(synth, "empty143.rc"), "143\n");
    const cases = [
      [withNormal("signal-exit"), "TLC was interrupted (exit 143)"],
      [withNormal(path.join(synth, "empty143")), "TLC was interrupted (exit 143)"],
      [withNormal("unfinished-clean"), "TLC did not finish"],
      [withNormal("unfinished-footer"), 'normal config: TLC did not finish (no "Finished in" line)'],
      [withWitness("unfinished-violation"), ["witness never reached", "did not finish"]],
      [withBroken("unfinished-violation"), ["broken config", "did not finish"]],
    ];
    for (const [replay, want] of cases) {
      const r = s.record("KI-1", s.model("KI-1", replay));
      assert.equal(r.rc, 2, `${replay.join(" | ")}: ${r.err}`);
      const res = s.result("KI-1");
      assert.equal(res.outcome, "blocked");
      for (const w of [].concat(want)) assert.ok(res.reason.includes(w), `${replay.join(" | ")}: "${res.reason}" lacks "${w}"`);
      assert.doesNotMatch(res.reason, /TLC produced no output/);
    }
  } finally { s.done(); }
});

test("P-5.7 a complete witness or broken output replayed with exit 1 is blocked, never holds", () => {
  const s = sandbox();
  try {
    const synth = path.join(s.outside, "synth");
    fs.mkdirSync(synth);
    for (const fx of ["witness-reached", "broken-violated"]) {
      fs.copyFileSync(path.join(CAPTURED, `${fx}.out`), path.join(synth, `${fx}-rc1.out`));
      fs.writeFileSync(path.join(synth, `${fx}-rc1.rc`), "1\n");
    }
    let r = s.record("KI-1", s.model("KI-1", withWitness(path.join(synth, "witness-reached-rc1"))));
    assert.equal(r.rc, 2, r.err);
    assert.ok(s.result("KI-1").reason.includes("witness never reached: TLC output (violated) and exit 1 disagree"), s.result("KI-1").reason);
    r = s.record("KI-1", s.model("KI-1", withBroken(path.join(synth, "broken-violated-rc1"))));
    assert.equal(r.rc, 2, r.err);
    assert.ok(s.result("KI-1").reason.includes("broken config: TLC output (violated) and exit 1 disagree"), s.result("KI-1").reason);
    for (const a of s.attempts("KI-1")) assert.doesNotMatch(fs.readFileSync(path.join(s.attemptDir("KI-1", a), "runner.stdout"), "utf8"), /^P-1\.1: holds$/m);
  } finally { s.done(); }
});

test("P-5.3 a runner killed mid-run leaves the partial output and a signal, and the attempt is blocked", () => {
  const s = sandbox();
  try {
    const killer = path.join(s.outside, "kill-runner-tlc");
    // writes the first 512 bytes of pass-normal.out, then SIGKILLs the runner itself: the outermost ancestor whose command
    // line is `... tlc-check.sh P-<n>...` (the runner's own subshells carry the same command line)
    fs.writeFileSync(killer, `#!/bin/sh
head -c 512 "$FAKE_FIXTURES/pass-normal.out"
p=$$; target=""
n=0
while [ "$p" -gt 1 ] && [ $n -lt 40 ]; do
  cmd=$(ps -o command= -p "$p" 2>/dev/null)
  case $cmd in
    *"tlc-check.sh P-"*) target=$p ;;
    *) [ -z "$target" ] || break ;;
  esac
  p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  [ -n "$p" ] || break
  n=$((n + 1))
done
[ -n "$target" ] || { echo "kill-runner-tlc: found no runner above pid $$" >&2; exit 98; }
kill -9 "$target"
`, { mode: 0o755 });
    const r = s.record("KI-1", s.model("KI-1"), { extra: { TLC_CMD: killer } });
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, "runner killed by SIGKILL");
    const a = s.attemptDir("KI-1");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a, "runner.json"), "utf8")), { status: null, signal: "SIGKILL" });
    assert.deepEqual(fs.readFileSync(path.join(a, "tlc", "P-1.1.normal.out")), fs.readFileSync(path.join(CAPTURED, "pass-normal.out")).subarray(0, 512));
    assert.equal(fs.existsSync(path.join(a, "tlc", "P-1.1.normal.rc")), false, "TLC never returned");
  } finally { s.done(); }
});

test("P-5.4 checkRunner compares the runner's exit, outcome line and evidence files", () => {
  const ev = fs.mkdtempSync(path.join(os.tmpdir(), "check-runner-"));
  try {
    const holds = [`${PIN}: evidence normal`, `${PIN}: evidence witness`, `${PIN}: evidence broken`, `${PIN}: negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)`, `${PIN}: holds`].join("\n");
    assert.deepEqual(checkRunner({ stdout: `${PIN}: holds\n`, status: 2, signal: null }, PIN, ev, ["AtMostOneCharge"]), { ok: false, reason: "runner exit 2 disagrees with outcome holds" });
    assert.deepEqual(checkRunner({ stdout: "tlc-check: nothing\n", status: 0, signal: null }, PIN, ev, []), { ok: false, reason: "the checker printed no outcome line" });
    assert.deepEqual(checkRunner({ stdout: "", status: null, signal: "SIGKILL" }, PIN, ev, []), { ok: false, reason: "runner killed by SIGKILL" });
    assert.deepEqual(checkRunner({ stdout: `${PIN}: VIOLATED\n`, status: 0, signal: null }, PIN, ev, []), { ok: false, reason: "runner exit 0 disagrees with outcome VIOLATED" });
    assert.deepEqual(checkRunner({ stdout: `${PIN}: NOT CHECKED (x)\n`, status: 1, signal: null }, PIN, ev, []), { ok: false, reason: "runner exit 1 disagrees with outcome NOT CHECKED" });
    // evidence: raw output, then exit code, run by run
    assert.deepEqual(checkRunner({ stdout: holds, status: 0, signal: null }, PIN, ev, ["AtMostOneCharge"]), { ok: false, reason: "raw output missing for normal" });
    for (const run of ["normal", "witness", "broken"]) fs.writeFileSync(path.join(ev, `${PIN}.${run}.out`), "x");
    assert.deepEqual(checkRunner({ stdout: holds, status: 0, signal: null }, PIN, ev, ["AtMostOneCharge"]), { ok: false, reason: "exit code missing for normal" });
    for (const run of ["normal", "witness", "broken"]) fs.writeFileSync(path.join(ev, `${PIN}.${run}.rc`), "0\n");
    assert.deepEqual(checkRunner({ stdout: holds, status: 0, signal: null }, PIN, ev, ["AtMostOneCharge"]), { ok: true, reason: "" });
    // a holds with no negative control line for a Normal.cfg rule
    assert.deepEqual(checkRunner({ stdout: holds, status: 0, signal: null }, PIN, ev, ["AtMostOneCharge", "Other"]), { ok: false, reason: "no negative control recorded for Other" });
    // a rule whose own Broken config ran needs its own evidence
    const two = holds.replace(`${PIN}: holds`, `${PIN}: negative control: Other <- Broken.Other.cfg (constant UseTimeout)\n${PIN}: holds`);
    assert.deepEqual(checkRunner({ stdout: two, status: 0, signal: null }, PIN, ev, ["AtMostOneCharge", "Other"]), { ok: false, reason: "raw output missing for broken.Other" });
    // VIOLATED needs the normal run only
    assert.deepEqual(checkRunner({ stdout: `${PIN}: evidence normal\n${PIN}: VIOLATED\n`, status: 1, signal: null }, PIN, ev, ["AtMostOneCharge"]), { ok: true, reason: "" });
    // a reported evidence run whose files are not there
    assert.deepEqual(checkRunner({ stdout: `${PIN}: evidence normal\n${PIN}: evidence witness\n${PIN}: NOT CHECKED (r)\n`, status: 2, signal: null }, PIN, ev, []), { ok: true, reason: "" });
    assert.deepEqual(checkRunner({ stdout: `${PIN}: evidence gone\n${PIN}: NOT CHECKED (r)\n`, status: 2, signal: null }, PIN, ev, []), { ok: false, reason: "raw output missing for gone" });
    // a Buffer is read as text
    assert.deepEqual(checkRunner({ stdout: Buffer.from(`${PIN}: holds\n`), status: 2, signal: null }, PIN, ev, []), { ok: false, reason: "runner exit 2 disagrees with outcome holds" });
  } finally { fs.rmSync(ev, { recursive: true, force: true }); }
});

test("P-5.4 (per-rule evidence) a pin with several rules is credited only with a distinct complete broken run for each rule", () => {
  const ev = fs.mkdtempSync(path.join(os.tmpdir(), "check-runner-"));
  try {
    for (const run of ["normal", "witness", "broken", "broken.Second"]) for (const x of ["out", "rc"]) fs.writeFileSync(path.join(ev, `${PIN}.${run}.${x}`), "x");
    const head = [`${PIN}: evidence normal`, `${PIN}: evidence witness`];
    const ctl = (rule, cfg) => `${PIN}: negative control: ${rule} <- ${cfg} (constant UseGuard)`;
    const run = (lines) => checkRunner({ stdout: [...head, ...lines, `${PIN}: holds`].join("\n"), status: 0, signal: null }, PIN, ev, ["First", "Second"]);
    // one Broken.cfg pair never covers two rules
    assert.deepEqual(run([ctl("First", "Broken.cfg"), ctl("Second", "Broken.cfg")]), { ok: false, reason: "negative control for Second shares the broken run with First" });
    // a rule's control from another rule's config
    assert.deepEqual(run([ctl("First", "Broken.cfg"), ctl("Second", "Broken.Third.cfg")]), { ok: false, reason: "raw output missing for broken.Third" });
    fs.writeFileSync(path.join(ev, `${PIN}.broken.Third.out`), "x");
    fs.writeFileSync(path.join(ev, `${PIN}.broken.Third.rc`), "0\n");
    assert.deepEqual(run([ctl("First", "Broken.cfg"), ctl("Second", "Broken.Third.cfg")]), { ok: false, reason: "negative control for Second comes from Broken.Third.cfg, not Broken.cfg or Broken.Second.cfg" });
    // a control for something that is not a rule of the pin
    assert.deepEqual(run([ctl("First", "Broken.cfg"), ctl("Second", "Broken.Second.cfg"), ctl("Extra", "Broken.Extra.cfg")]), { ok: false, reason: "negative control recorded for Extra, which is not a rule of the pin" });
    // one distinct pair per rule
    assert.deepEqual(run([ctl("First", "Broken.cfg"), ctl("Second", "Broken.Second.cfg")]), { ok: true, reason: "" });
    // the second rule's own pair deleted: blocked
    fs.rmSync(path.join(ev, `${PIN}.broken.Second.rc`));
    assert.deepEqual(run([ctl("First", "Broken.cfg"), ctl("Second", "Broken.Second.cfg")]), { ok: false, reason: "exit code missing for broken.Second" });
  } finally { fs.rmSync(ev, { recursive: true, force: true }); }
});

test("P-5.4 (whole control set) duplicate, reused or conflicting control lines and a second outcome line block holds", () => {
  const ev = fs.mkdtempSync(path.join(os.tmpdir(), "check-runner-"));
  try {
    for (const run of ["normal", "witness", "broken", "broken.Second"]) for (const x of ["out", "rc"]) fs.writeFileSync(path.join(ev, `${PIN}.${run}.${x}`), "x");
    const ctl = (rule, cfg) => `${PIN}: negative control: ${rule} <- ${cfg} (constant UseGuard)`;
    const run = (lines, out = [`${PIN}: holds`]) => checkRunner({ stdout: [...lines, ...out].join("\n"), status: 0, signal: null }, PIN, ev, ["First", "Second"]);
    // the same line twice for one rule
    assert.equal(run([ctl("First", "Broken.cfg"), ctl("First", "Broken.cfg"), ctl("Second", "Broken.Second.cfg")]).ok, false);
    // a second line for a known rule that reuses the other rule's pair
    assert.match(run([ctl("First", "Broken.cfg"), ctl("Second", "Broken.Second.cfg"), ctl("Second", "Broken.cfg")]).reason, /^conflicting negative control lines for Second: /);
    // a late extra line for a rule that is not the pin's
    assert.match(run([ctl("First", "Broken.cfg"), ctl("Second", "Broken.Second.cfg"), ctl("Extra", "Broken.cfg")]).reason, /Extra, which is not a rule of the pin/);
    // two outcome lines
    assert.equal(run([ctl("First", "Broken.cfg"), ctl("Second", "Broken.Second.cfg")], [`${PIN}: holds`, `${PIN}: holds`]).reason, "the checker printed 2 outcome lines");
    assert.deepEqual(run([ctl("First", "Broken.cfg"), ctl("Second", "Broken.Second.cfg")]), { ok: true, reason: "" });
  } finally { fs.rmSync(ev, { recursive: true, force: true }); }
});

test("P-5.5 raw output or an exit code deleted during the run is a consistency block, ahead of the checker", () => {
  const s = sandbox();
  try {
    let r = s.record("KI-1", s.model("KI-1"), { extra: { BROKEN_HOOK: 'rm -f "$TLC_EVIDENCE_DIR/P-1.1.witness.out"' } });
    assert.equal(r.rc, 2, r.err);
    assert.equal(s.result("KI-1").reason, "raw output missing for witness");
    r = s.record("KI-1", s.model("KI-1"), { extra: { BROKEN_HOOK: 'rm -f "$TLC_EVIDENCE_DIR/P-1.1.witness.rc"' } });
    assert.equal(r.rc, 2, r.err);
    assert.equal(s.result("KI-1").reason, "exit code missing for witness");
  } finally { s.done(); }
});

test("P-5.6 an exit code file that cannot be written is reported by the runner and blocks the attempt", () => {
  const s = sandbox();
  try {
    const r = s.record("KI-1", s.model("KI-1"), { extra: { BROKEN_HOOK: 'mkdir "$TLC_EVIDENCE_DIR/P-1.1.broken.rc"' } });
    assert.equal(r.rc, 2, r.err);
    assert.match(fs.readFileSync(path.join(s.attemptDir("KI-1"), "runner.stdout"), "utf8"), /^P-1\.1: evidence broken not written$/m);
    assert.equal(s.result("KI-1").reason, "exit code missing for broken");
  } finally { s.done(); }
});

// ===================================================================================================================
// append-only evidence
// ===================================================================================================================

const treeState = (dir) => listFiles(dir).map((f) => {
  const st = fs.statSync(path.join(dir, f));
  return { f, sha: sha(fs.readFileSync(path.join(dir, f))), mtime: st.mtimeMs };
});

test("P-6.1 a second attempt creates its own dir and leaves every file of the first as it was", async () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    s.record("KI-1", dir);
    const first = s.latest("KI-1");
    const before = treeState(s.attemptDir("KI-1", first));
    assert.ok(before.length >= 4 + 6, `${before.length} files in the first attempt`);
    await new Promise((res) => setTimeout(res, 20));
    s.record("KI-1", dir);
    assert.equal(s.attempts("KI-1").length, 2);
    assert.notEqual(s.latest("KI-1"), first);
    assert.deepEqual(treeState(s.attemptDir("KI-1", first)), before);
  } finally { s.done(); }
});

// what a direct run of the runner prints for the same model, env and a fresh evidence dir
function direct(s, id, dir) {
  const ev = fs.mkdtempSync(path.join(s.outside, "direct-"));
  const r = spawnSync("sh", [RUNNER, pinOf(id), dir], { env: { ...s.env(dir), TLC_EVIDENCE_DIR: ev } });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

function assertEvidence(s, id, dir, { normal, rc: normalRc, status, witness, witnessRc = 12, broken, brokenRc = 12 }) {
  const a = s.attemptDir(id);
  const PIN = pinOf(id);
  const d = direct(s, id, dir);
  assert.deepEqual(fs.readFileSync(path.join(a, "runner.stdout")), d.stdout, "runner.stdout is byte-identical to a direct run");
  assert.deepEqual(fs.readFileSync(path.join(a, "runner.stderr")), d.stderr, "runner.stderr is byte-identical to a direct run");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a, "runner.json"), "utf8")), { status, signal: null });
  assert.equal(d.status, status);
  assert.deepEqual(fs.readFileSync(path.join(a, "tlc", `${PIN}.normal.out`)), fs.readFileSync(path.join(CAPTURED, `${normal}.out`)));
  assert.equal(fs.readFileSync(path.join(a, "tlc", `${PIN}.normal.rc`), "utf8").trim(), String(normalRc));
  for (const [run, fx, rc] of [["witness", witness, witnessRc], ["broken", broken, brokenRc]]) {
    if (!fx) continue;
    assert.deepEqual(fs.readFileSync(path.join(a, "tlc", `${PIN}.${run}.out`)), fs.readFileSync(path.join(CAPTURED, `${fx}.out`)));
    assert.equal(fs.readFileSync(path.join(a, "tlc", `${PIN}.${run}.rc`), "utf8").trim(), String(rc));
  }
}

test("P-6.2 a holds run keeps TLC's raw output, exit codes and the runner's own stdout and stderr byte for byte", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    assert.equal(s.record("KI-1", dir).rc, 2);
    assertEvidence(s, "KI-1", dir, { normal: "pass-normal", rc: 0, status: 0, witness: "witness-reached", broken: "broken-violated" });
    assert.ok(fs.statSync(path.join(s.attemptDir("KI-1"), "runner.stderr")).size > 0, "runner.stderr holds the TLC_CMD warning");
    assert.match(fs.readFileSync(path.join(s.attemptDir("KI-1"), "runner.stderr"), "utf8"), /TLC_CMD replaces TLC/);
    // the two-rule model: the second rule's own broken run is kept too
    const two = twoRuleModel(s, "KI-2");
    assert.equal(s.record("KI-2", two).rc, 2);
    const a = s.attemptDir("KI-2");
    assert.deepEqual(fs.readFileSync(path.join(a, "tlc", `${pinOf("KI-2")}.broken.NoRetryWithoutTimeout.out`)), fs.readFileSync(path.join(CAPTURED, "broken-second-rule-violated.out")));
    assert.equal(fs.readFileSync(path.join(a, "tlc", `${pinOf("KI-2")}.broken.NoRetryWithoutTimeout.rc`), "utf8").trim(), "12");
  } finally { s.done(); }
});

test("P-6.7 a VIOLATED attempt and a witness-unreached attempt keep their evidence byte for byte too", () => {
  const s = sandbox();
  try {
    const v = s.model("KI-1", withNormal("normal-violated"));
    assert.equal(s.record("KI-1", v).rc, 2);
    assert.equal(s.result("KI-1").reason, "unpinned checker");
    assertEvidence(s, "KI-1", v, { normal: "normal-violated", rc: 12, status: 1 });
    const u = s.model("KI-2", withWitness("witness-unreached"));
    assert.equal(s.record("KI-2", u).rc, 2);
    assertEvidence(s, "KI-2", u, { normal: "pass-normal", rc: 0, status: 2, witness: "witness-unreached", witnessRc: 0 });
    assert.match(s.result("KI-2").reason, /witness never reached/);
    assert.deepEqual(fs.readdirSync(path.join(s.attemptDir("KI-2"), "tlc")).sort(), ["normal", "witness"].flatMap((r) => [`${pinOf("KI-2")}.${r}.out`, `${pinOf("KI-2")}.${r}.rc`]));
  } finally { s.done(); }
});

test("P-6.4 eleven attempts at one fixed time are numbered 001 to 011 and ordered by the counter's value", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    for (let i = 0; i < 11; i++) assert.equal(s.record("KI-1", dir, { extra: { GUARD_RECORD_NOW: "2026-11-28T10:20:30Z" } }).rc, 2);
    const names = fs.readdirSync(s.attemptDir("KI-1", "")).sort();
    assert.deepEqual(names, Array.from({ length: 11 }, (_, i) => `20261128T102030Z-${String(i + 1).padStart(3, "0")}`));
    assert.equal(orderAttempts(names.slice().reverse()).at(-1), "20261128T102030Z-011");
    // the counter is read as a number, and an earlier timestamp sorts first whatever its counter
    assert.deepEqual(orderAttempts(["20261128T102030Z-1000", "20261128T102030Z-999", "20261128T102029Z-1500", "notes.txt"]), ["20261128T102029Z-1500", "20261128T102030Z-999", "20261128T102030Z-1000"]);
  } finally { s.done(); }
});

test("P-6.5 a planted attempt from the future keeps its place: the new attempt takes its timestamp with the next counter", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    fs.mkdirSync(path.join(s.specs, "demo.guards.evidence", "KI-1", "20991231T000000Z-001"), { recursive: true });
    assert.equal(s.record("KI-1", dir).rc, 2);
    assert.deepEqual(s.attempts("KI-1"), ["20991231T000000Z-001", "20991231T000000Z-002"]);
    assert.equal(s.result("KI-1").attempt, "20991231T000000Z-002");
  } finally { s.done(); }
});

test("P-6.6 GUARD_RECORD_NOW without a TLC_CMD (unset or empty) is ignored and said so", () => {
  const s = sandbox();
  try {
    const bin = path.join(s.outside, "bin");
    fs.mkdirSync(bin);
    // a fake java: `java -version` answers, `java ... tlc2.TLC <args>` runs the wrapped fake checker
    fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh
if [ "\${1:-}" = -version ]; then echo 'openjdk version "21.0.1" 2026-01-01' >&2; exit 0; fi
while [ $# -gt 0 ] && [ "$1" != tlc2.TLC ]; do shift; done; shift
exec ${JSON.stringify(s.wrapper)} "$@"
`, { mode: 0o755 });
    const jar = path.join(s.outside, "not-pinned.jar");
    fs.writeFileSync(jar, "not the pinned jar\n");
    const dir = s.model("KI-1");
    for (const tlcCmd of [undefined, ""]) {
      const extra = { PATH: `${bin}:${process.env.PATH}`, TLA2TOOLS_JAR: jar, XDG_CACHE_HOME: path.join(s.outside, "cache"), GUARD_RECORD_NOW: "2001-02-03T04:05:06Z" };
      const e = s.env(dir, extra);
      if (tlcCmd === undefined) delete e.TLC_CMD; else e.TLC_CMD = tlcCmd;
      const before = Date.now();
      const r = spawnSync("node", [RECORD, s.specs, "demo", "KI-1", dir, s.tracker], { encoding: "utf8", env: e });
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, /^guard-record: GUARD_RECORD_NOW ignored without TLC_CMD$/m);
      const res = s.result("KI-1");
      assert.equal(res.outcome, "blocked");
      assert.equal(res.reason, "unpinned checker");
      assert.equal(res.checker.mode, "local");
      assert.equal(res.checker.pinned, false);
      assert.equal(res.checker.jar_sha256, sha("not the pinned jar\n"));
      assert.ok(res.attempt >= new Date(before - 2000).toISOString().slice(0, 19).replace(/[-:]/g, "") + "Z", `the real clock's timestamp, not 2001: ${res.attempt}`);
      assert.doesNotMatch(res.attempt, /^2001/);
    }
  } finally { s.done(); }
});

test("P-7.6 with no TLC_CMD, a fake java on PATH and a jar whose sha256 is not the pinned one, a replayed pass is blocked as an unpinned checker", () => {
  const s = sandbox();
  try {
    const bin = path.join(s.outside, "bin");
    fs.mkdirSync(bin);
    // a fake java: `java -version` answers, `java ... tlc2.TLC <args>` replays a pass through the wrapped fake checker
    fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh
if [ "\${1:-}" = -version ]; then echo 'openjdk version "21.0.1" 2026-01-01' >&2; exit 0; fi
while [ $# -gt 0 ] && [ "$1" != tlc2.TLC ]; do shift; done; shift
exec ${JSON.stringify(s.wrapper)} "$@"
`, { mode: 0o755 });
    const jar = path.join(s.outside, "not-pinned.jar");
    fs.writeFileSync(jar, "not the pinned jar\n");
    const dir = s.model("KI-1", PASS);
    const e = s.env(dir, { PATH: `${bin}:${process.env.PATH}`, TLA2TOOLS_JAR: jar, XDG_CACHE_HOME: path.join(s.outside, "cache") });
    delete e.TLC_CMD;
    const r = spawnSync("node", [RECORD, s.specs, "demo", "KI-1", dir, s.tracker], { encoding: "utf8", env: e });
    assert.equal(r.status, 2, r.stderr);
    assert.ok(s.calls().length > 0, "the fake java replayed the checker run");
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, "unpinned checker");
    assert.equal(res.checker.mode, "local");
    assert.equal(res.checker.pinned, false);
    assert.equal(res.checker.jar_sha256, sha("not the pinned jar\n"));
  } finally { s.done(); }
});

test("P-6.3 an attempt dir that already exists is never reused: the recorder takes the next counter and leaves it alone", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    const now = { GUARD_RECORD_NOW: "2026-11-28T10:20:30Z" };
    const planted = path.join(s.specs, "demo.guards.evidence", "KI-1", "20261128T102030Z-001");
    fs.mkdirSync(planted, { recursive: true });
    fs.writeFileSync(path.join(planted, "result.json"), "planted\n");
    assert.equal(s.record("KI-1", dir, { extra: now }).rc, 2);
    assert.deepEqual(s.attempts("KI-1"), ["20261128T102030Z-001", "20261128T102030Z-002"]);
    assert.deepEqual(fs.readdirSync(planted), ["result.json"]);
    assert.equal(fs.readFileSync(path.join(planted, "result.json"), "utf8"), "planted\n");
  } finally { s.done(); }
});

// ===================================================================================================================
// blocked before the runner: the model content
// ===================================================================================================================

function assertBlockedBeforeRunner(s, id, r, reason) {
  assert.equal(r.rc, 2, r.err);
  assert.equal(s.attempts(id).length, 1, "exactly one attempt dir");
  const a = s.attemptDir(id);
  const res = s.result(id);
  assert.equal(res.outcome, "blocked");
  assert.equal(res.reason, reason);
  assert.equal(fs.existsSync(path.join(a, "runner.json")), false, "the runner did not run");
  assert.equal(fs.existsSync(path.join(a, "tlc")), false, "no tlc dir");
  assert.deepEqual(s.calls(), [], "the checker never ran");
  return res;
}

test("P-10.1 a model dir without Property.md is blocked, with the attempt written and no runner files", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    fs.rmSync(path.join(dir, "Property.md"));
    assertBlockedBeforeRunner(s, "KI-1", s.record("KI-1", dir), "Property.md not found in the model directory");
  } finally { s.done(); }
});

test("P-10.2 a rule on Property.md's Rules line that Normal.cfg does not list is blocked", () => {
  const s = sandbox();
  try {
    const prop = fs.readFileSync(path.join(FX, "checkout", "Property.md"), "utf8").replace("Rules: AtMostOneCharge", "Rules: AtMostOneCharge, Other");
    const dir = s.model("KI-1", PASS, { files: { "Property.md": prop } });
    assertBlockedBeforeRunner(s, "KI-1", s.record("KI-1", dir), "Property.md names Other, which Normal.cfg does not list");
  } finally { s.done(); }
});

test("P-10.3 an invariant of Normal.cfg that Property.md does not list is blocked", () => {
  const s = sandbox();
  try {
    const cfg = fs.readFileSync(path.join(FX, "checkout", "Normal.cfg"), "utf8").replace("INVARIANT AtMostOneCharge", "INVARIANTS AtMostOneCharge Other");
    const dir = s.model("KI-1", PASS, { files: { "Normal.cfg": cfg } });
    assertBlockedBeforeRunner(s, "KI-1", s.record("KI-1", dir), "Normal.cfg names Other, which Property.md does not list");
  } finally { s.done(); }
});

test("P-10.7 a Property.md without its sentence, Bounds or Assumptions is blocked, one reason at a time", () => {
  const s = sandbox();
  try {
    const cases = [
      ["# Property\n\nRules: AtMostOneCharge\n", "Property.md lacks sentence"],
      ["# Property\n\nOne charge at most.\n\nBounds: one purchase.\nRules: AtMostOneCharge\n", "Property.md lacks Assumptions"],
      ["# Property\n\nOne charge at most.\n\nAssumptions: slow provider.\nRules: AtMostOneCharge\n", "Property.md lacks Bounds"],
      ["# Property\n\nOne charge at most.\n\nBounds:\nAssumptions: slow provider.\nRules: AtMostOneCharge\n", "Property.md lacks Bounds"],
    ];
    for (const [text, reason] of cases) {
      const id = "KI-1";
      const dir = s.model(id, PASS, { files: { "Property.md": text } });
      const before = s.attempts(id).length;
      const r = s.record(id, dir);
      assert.equal(r.rc, 2, r.err);
      assert.equal(s.attempts(id).length, before + 1);
      assert.equal(s.result(id).reason, reason);
      assert.equal(fs.existsSync(path.join(s.attemptDir(id), "runner.json")), false);
    }
    assert.deepEqual(s.calls(), []);
  } finally { s.done(); }
});

test("P-10.8 a model dir missing Rules.tla, Normal.cfg or Broken.cfg is blocked with the checker never started", () => {
  const s = sandbox();
  try {
    for (const f of ["Rules.tla", "Normal.cfg", "Broken.cfg"]) {
      const dir = s.model("KI-1");
      fs.rmSync(path.join(dir, f));
      const before = s.attempts("KI-1").length;
      const r = s.record("KI-1", dir);
      assert.equal(r.rc, 2, r.err);
      assert.equal(s.attempts("KI-1").length, before + 1);
      assert.equal(s.result("KI-1").reason, `${f} not found in the model directory`);
    }
    assert.deepEqual(s.calls(), []);
  } finally { s.done(); }
});

test("P-10.5 a rule that Rules.tla does not define itself (it sits in Checkout.tla) is blocked", () => {
  const s = sandbox();
  try {
    const rules = fs.readFileSync(path.join(FX, "checkout", "Rules.tla"), "utf8").replace("AtMostOneCharge == charges <= 1\n", "");
    const dir = s.model("KI-1", PASS, { files: { "Rules.tla": rules, "Checkout.tla": `${fs.readFileSync(path.join(FX, "checkout", "Checkout.tla"), "utf8")}\nAtMostOneCharge == charges <= 1\n` } });
    assertBlockedBeforeRunner(s, "KI-1", s.record("KI-1", dir), "rule AtMostOneCharge is not defined in Rules.tla");
  } finally { s.done(); }
});

test("P-10.4 a missing model dir is blocked with an attempt, not refused", () => {
  const s = sandbox();
  try {
    const dir = path.join(s.specs, "demo.guards", "KI-1");
    const res = assertBlockedBeforeRunner(s, "KI-1", s.record("KI-1", dir), `model directory ${dir} not found`);
    assert.deepEqual(res.model, []);
    assert.equal(res.property, null);
  } finally { s.done(); }
});

test("P-10.6 each of the eleven model content blocks: exit 2, exactly one new attempt, the pin's reason byte for byte, no runner.json, no tlc dir", () => {
  const s = sandbox();
  try {
    const orig = (f) => fs.readFileSync(path.join(FX, "checkout", f), "utf8");
    const prop = (rules, text = orig("Property.md")) => text.replace("Rules: AtMostOneCharge", rules);
    const write = (f, text) => (d) => fs.writeFileSync(path.join(d, f), text);
    const rm = (f) => (d) => fs.rmSync(path.join(d, f));
    const cases = [
      ["P-10.1", "Property.md not found in the model directory", rm("Property.md")],
      ["P-10.4", (d) => `model directory ${d} not found`, (d) => fs.rmSync(d, { recursive: true })],
      ["P-10.2", "Property.md names Other, which Normal.cfg does not list", write("Property.md", prop("Rules: AtMostOneCharge, Other"))],
      ["P-10.3", "Normal.cfg names Other, which Property.md does not list", write("Normal.cfg", orig("Normal.cfg").replace("INVARIANT AtMostOneCharge", "INVARIANTS AtMostOneCharge Other"))],
      ["P-10.5", "rule AtMostOneCharge is not defined in Rules.tla", (d) => {
        fs.writeFileSync(path.join(d, "Rules.tla"), orig("Rules.tla").replace("AtMostOneCharge == charges <= 1\n", ""));
        fs.appendFileSync(path.join(d, "Checkout.tla"), "\nAtMostOneCharge == charges <= 1\n");
      }],
      ["P-10.7 sentence", "Property.md lacks sentence", write("Property.md", "# Property\n\nRules: AtMostOneCharge\n")],
      ["P-10.7 Assumptions", "Property.md lacks Assumptions", write("Property.md", "# Property\n\nOne charge at most.\n\nBounds: one purchase.\nRules: AtMostOneCharge\n")],
      ["P-10.7 Bounds", "Property.md lacks Bounds", write("Property.md", "# Property\n\nOne charge at most.\n\nAssumptions: slow provider.\nRules: AtMostOneCharge\n")],
      ["P-10.8 Rules.tla", "Rules.tla not found in the model directory", rm("Rules.tla")],
      ["P-10.8 Normal.cfg", "Normal.cfg not found in the model directory", rm("Normal.cfg")],
      ["P-10.8 Broken.cfg", "Broken.cfg not found in the model directory", rm("Broken.cfg")],
    ];
    assert.equal(cases.length, 11);
    for (const [name, want, damage] of cases) {
      const dir = s.model("KI-1");
      damage(dir);
      const reason = typeof want === "function" ? want(dir) : want;
      const before = s.attempts("KI-1").length;
      const r = s.record("KI-1", dir);
      assert.equal(r.rc, 2, `${name}: ${r.err}`);
      assert.equal(s.attempts("KI-1").length, before + 1, `${name}: exactly one new attempt dir`);
      const res = s.result("KI-1");
      assert.equal(res.outcome, "blocked", name);
      assert.equal(res.reason, reason, name);
      assert.equal(fs.existsSync(path.join(s.attemptDir("KI-1"), "runner.json")), false, `${name}: no runner.json`);
      assert.equal(fs.existsSync(path.join(s.attemptDir("KI-1"), "tlc")), false, `${name}: no tlc dir`);
      assert.match(r.err, new RegExp(reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), name);
    }
    assert.deepEqual(s.calls(), [], "the checker never ran");
  } finally { s.done(); }
});

test("a model that passes the content check records its rule text, bounds and property whatever the outcome", () => {
  const s = sandbox();
  try {
    for (const replay of [withNormal("normal-violated"), withWitness("witness-unreached"), withNormal("clean-nonzero-exit")]) {
      const dir = s.model("KI-1", replay);
      assert.equal(s.record("KI-1", dir).rc, 2);
      const res = s.result("KI-1");
      assert.deepEqual(res.rule_text, ["AtMostOneCharge: AtMostOneCharge == charges <= 1"]);
      assert.deepEqual(res.bounds, ["CONSTANTS", "UseKey = TRUE", "MaxAttempts = 2"]);
      assert.equal(res.property.rules[0].name, "AtMostOneCharge");
    }
  } finally { s.done(); }
});

test("the model changed during the check is a consistency block", () => {
  const s = sandbox();
  try {
    // the checker edits the model dir under it (the runner's private copy is not the model dir, so the hook edits it by path)
    const dir = s.model("KI-1");
    const r = s.record("KI-1", dir, { extra: { BROKEN_HOOK: `echo edited >> ${JSON.stringify(path.join(dir, "Checkout.tla"))}` } });
    assert.equal(r.rc, 2, r.err);
    assert.equal(s.result("KI-1").reason, "the model changed during the check");
  } finally { s.done(); }
});

// ===================================================================================================================
// refusals and exit codes
// ===================================================================================================================

test("a refusal writes no attempt dir and exits 3", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    for (const [t, id] of [
      [s.writeTracker({ ...s.trackerDoc, outcome: "aborted" }), "KI-1"],
      [s.writeTracker({ ...s.trackerDoc, slug: "other" }, "t2.json"), "KI-1"],
      [path.join(s.outside, "nope.json"), "KI-1"],
      [s.tracker, "KI-9"],
    ]) {
      const r = s.record(id, dir, { t });
      assert.equal(r.rc, 3, r.err);
    }
    assert.equal(fs.existsSync(path.join(s.specs, "demo.guards.evidence")), false);
    assert.deepEqual(s.calls(), []);
  } finally { s.done(); }
});

test("a known-issues row with no Status cell is a refusal before any attempt is written", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    const f = path.join(s.specs, "demo.known-issues.md");
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/^\| KI-1 \|.*$/m, "| KI-1 | a row with no closing pipe"));
    const r = s.record("KI-1", dir);
    assert.equal(r.rc, 3, r.err);
    assert.equal(fs.existsSync(path.join(s.specs, "demo.guards.evidence")), false);
    assert.deepEqual(s.calls(), []);
  } finally { s.done(); }
});

test("importing guard-record does not run it", () => {
  const r = spawnSync("node", ["-e", `import(${JSON.stringify(RECORD)}).then((m) => console.log(typeof m.orderAttempts, typeof m.checkRunner))`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "function function");
  assert.equal(r.stderr, "");
});

test("an unexpected error exits 2 with an internal error message, never 1", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    // an evidence root that is a file: the attempt dir cannot be made
    fs.writeFileSync(path.join(s.specs, "demo.guards.evidence"), "in the way\n");
    const r = s.record("KI-1", dir);
    assert.equal(r.rc, 2);
    assert.match(r.err, /^guard-record: internal error: /m);
  } finally { s.done(); }
});

// ===================================================================================================================
// the publication seam: fed an already-decided result, it writes the section and Status. No test here can credit a run:
// real crediting needs the pinned jar and is asserted by the pinned live TLC test (tlc-live.sh).
// ===================================================================================================================

test("P-6.2 (publication seam) publishResult writes a decided pass or failed result's section and Status, and nothing else in the known-issues file", () => {
  const s = sandbox();
  try {
    const ki = () => fs.readFileSync(path.join(s.specs, "demo.known-issues.md"), "utf8");
    const words = { rules: ["AtMostOneCharge: AtMostOneCharge == charges <= 1"], bounds: ["UseKey = TRUE", "MaxAttempts = 2"] };
    const pass = publishResult({ specsDir: s.specs, slug: "demo", id: "KI-2", fixSlug: "demo-ki-2", result: { outcome: "pass", date: "2026-11-29", trace: null }, words });
    assert.equal(pass, "guarded 2026-11-29");
    assert.match(ki(), /\| KI-2 \|.*\| guarded 2026-11-29 \|\n/);
    const guards = () => fs.readFileSync(path.join(s.specs, "demo.guards.md"), "utf8");
    assert.match(guards(), /^## KI-2$/m);
    assert.match(guards(), /^- Current result: pass$/m);
    assert.match(guards(), /charges <= 1/);
    const trace = "State 1: [Init]\ncharges = 0\nState 2: [Pay]\ncharges = 2";
    const fail = publishResult({ specsDir: s.specs, slug: "demo", id: "KI-1", fixSlug: "demo-ki-1", result: { outcome: "failed", date: "2026-11-29", trace }, words });
    assert.equal(fail, "guard failed 2026-11-29: demo-ki-1");
    assert.match(ki(), /\| KI-1 \|.*\| guard failed 2026-11-29: demo-ki-1 \|\n/);
    assert.match(guards(), /^- Current result: failed$/m);
    assert.match(guards(), /^State 1: \[Init\]$/m);
    assert.match(guards(), /charges = 2/);
    // the KI-2 section is still there, and the known-issues file differs from the original only in the two Status cells
    assert.match(guards(), /^## KI-2$/m);
    const was = KI_FILE.split("\n");
    const now = ki().split("\n");
    assert.equal(now.length, was.length);
    assert.deepEqual(now.filter((l, i) => l !== was[i]).length, 2);
  } finally { s.done(); }
});

test("P-6.2 (publication seam) publishResult refuses a blocked result and writes nothing", () => {
  const s = sandbox();
  try {
    assert.throws(() => publishResult({ specsDir: s.specs, slug: "demo", id: "KI-1", fixSlug: "demo-ki-1", result: { outcome: "blocked", date: "2026-11-29" }, words: { rules: [], bounds: [] } }), /nothing to publish/);
    assert.equal(fs.existsSync(path.join(s.specs, "demo.guards.md")), false);
    assert.equal(fs.readFileSync(path.join(s.specs, "demo.known-issues.md"), "utf8"), KI_FILE);
  } finally { s.done(); }
});

test("P-6.2 (no credit in this suite) a recording on the fake checker is never credited: its section reads blocked and the Status is left alone", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    assert.equal(s.record("KI-1", dir).rc, 2);
    assert.equal(s.result("KI-1").outcome, "blocked");
    assert.equal(s.result("KI-1").reason, "unpinned checker");
    // a blocked attempt is published as a blocked section (never a pass), and the Status is not credited
    const blockedSection = fs.readFileSync(path.join(s.specs, "demo.guards.md"), "utf8");
    assert.match(blockedSection, /^- Current result: blocked$/m);
    assert.doesNotMatch(blockedSection, /^- Current result: pass$/m);
    assert.equal(fs.readFileSync(path.join(s.specs, "demo.known-issues.md"), "utf8"), KI_FILE);
  } finally { s.done(); }
});

// ===================================================================================================================
// the revision and the model are bound whole: no member, no credit; a symlinked model file is hashed or blocks
// ===================================================================================================================

test("P-1.3 (empty workspace) a workspace run with an empty repos map is blocked with the missing-final-head reason", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    for (const doc of [{ ...s.trackerDoc, repo: undefined, final_head: undefined, repos: {}, final_heads: {} }, { ...s.trackerDoc, repo: undefined, final_head: undefined, repos: {} }]) {
      const r = s.record("KI-1", dir, { t: s.writeTracker(doc) });
      assert.equal(r.rc, 2, r.err);
      assert.match(s.result("KI-1").reason, /no final head/);
      assert.equal(s.result("KI-1").outcome, "blocked");
      assert.deepEqual(s.result("KI-1").repos, []);
    }
    // a blocked attempt is published as a blocked section (never a pass), and the Status is not credited
    const blockedSection = fs.readFileSync(path.join(s.specs, "demo.guards.md"), "utf8");
    assert.match(blockedSection, /^- Current result: blocked$/m);
    assert.doesNotMatch(blockedSection, /^- Current result: pass$/m);
  } finally { s.done(); }
});

test("P-1.1 (symlinked model file) a symlinked model file is hashed by its target's bytes and its link is recorded", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    const target = path.join(s.outside, "extra.txt");
    fs.writeFileSync(target, "extra bytes\n");
    fs.symlinkSync(target, path.join(dir, "Extra.txt"));
    s.record("KI-1", dir);
    const entry = s.result("KI-1").model.find((e) => e.path === "Extra.txt");
    assert.deepEqual(entry, { path: "Extra.txt", sha256: sha("extra bytes\n"), link: target });
    // regular files keep their two-field entries
    assert.deepEqual(Object.keys(s.result("KI-1").model.find((e) => e.path === "Rules.tla")), ["path", "sha256"]);
  } finally { s.done(); }
});

test("P-1.1 (symlinked model file) a symlink in the model dir that does not resolve to a regular file blocks the attempt", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    fs.symlinkSync(path.join(s.outside, "missing.txt"), path.join(dir, "Dangling.txt"));
    assert.equal(s.record("KI-1", dir).rc, 2);
    assert.match(s.result("KI-1").reason, /Dangling\.txt is a symlink that does not resolve to a regular file/);
    assert.deepEqual(s.calls(), []);
    const dir2 = s.model("KI-2");
    fs.symlinkSync(s.outside, path.join(dir2, "Outside"));
    assert.equal(s.record("KI-2", dir2).rc, 2);
    assert.match(s.result("KI-2").reason, /Outside is a symlink/);
  } finally { s.done(); }
});
