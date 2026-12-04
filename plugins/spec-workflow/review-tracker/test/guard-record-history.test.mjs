// guard-record.mjs, publication half (guard-integrity step 3): the entry's guards section and Status are derived from the
// history of its attempts (every <slug>.guards.evidence/<KI-n>/<attempt>/result.json), blocked attempts included.
//   - renderSection and nextStatus are pure and are tested on synthetic result.json objects (no crediting involved);
//   - the CLI tests run guard-record on the sandbox of guard-record-evidence.test.mjs (repo/ = a git repository, commit A the build
//     head, commit B the checkout HEAD; outside/ = tracker, checker wrapper, call log, TMPDIR) with the fake checker. A fake
//     checker is never credited, so an earlier credited attempt is planted as a result.json fixture in the evidence dir, and the
//     Status cell is set to `guarded 2026-11-01`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { orderAttempts, renderSection, nextStatus } from "../../skills/spec-guard/scripts/guard-record.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
const FX = path.join(TD, "fixtures/tlc");
const CAPTURED = path.join(FX, "captured");

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

// ===================================================================================================================
// the two pure functions, on synthetic attempts
// ===================================================================================================================

// a synthetic result.json: a pass bound to commit aaa/bbb, model digest ccc, Normal.cfg ddd, a pinned checker and property fff
let seq = 0;
function attempt(outcome, over = {}) {
  seq += 1;
  const n = String(seq).padStart(3, "0");
  return {
    schema_version: 1,
    entry: "KI-1",
    slug: "demo",
    attempt: `20261101T0000${n.slice(-2)}Z-001`,
    date: "2026-11-01",
    outcome,
    reason: outcome === "blocked" ? "unpinned checker" : outcome === "failed" ? "P-1.1: VIOLATED" : "",
    repos: [{ alias: null, path: "/r", build_head: "aaa", head: "bbb", specs_changes: [], dirty_outside_specs: false }],
    model_digest: "ccc",
    configs: { "Normal.cfg": "ddd", "Broken.cfg": "ggg" },
    checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" },
    property: { sha256: "fff", sentence: "One charge at most.", rules: [] },
    rule_text: ["AtMostOneCharge: AtMostOneCharge == charges <= 1"],
    bounds: ["CONSTANTS", "UseKey = TRUE", "MaxAttempts = 2"],
    negative_controls: [{ rule: "AtMostOneCharge", config: "Broken.cfg", constant: "UseKey" }],
    trace: outcome === "failed" ? "State 1: <Init>\ncharges = 0" : null,
    ...over,
  };
}
const dated = (a, date) => ({ ...a, date });

test("P-7.1 nextStatus demotes a guarded entry whose latest attempt is blocked, naming the last pass", () => {
  const attempts = [dated(attempt("pass"), "2026-11-01"), dated(attempt("blocked"), "2026-11-28")];
  assert.equal(nextStatus("guarded 2026-11-01", attempts, "demo-ki-1"), "guard blocked 2026-11-28 (last pass 2026-11-01)");
});

test("P-7.1 the last pass is the newest pass attempt, not the oldest", () => {
  const attempts = [dated(attempt("pass"), "2026-11-01"), dated(attempt("pass"), "2026-11-10"), dated(attempt("blocked"), "2026-11-28")];
  assert.equal(nextStatus("guarded 2026-11-10", attempts, "demo-ki-1"), "guard blocked 2026-11-28 (last pass 2026-11-10)");
});

test("P-7.2 a legacy guarded entry with no pass in the history takes the last pass date from its Status", () => {
  assert.equal(nextStatus("guarded 2026-11-01", [dated(attempt("blocked"), "2026-11-28")], "demo-ki-1"), "guard blocked 2026-11-28 (last pass 2026-11-01)");
});

test("P-7.3 a blocked attempt leaves any Status that is not guarded as it was", () => {
  assert.equal(nextStatus("open", [attempt("blocked")], "demo-ki-1"), "open");
  assert.equal(nextStatus("guard failed 2026-11-02: demo-ki-1", [attempt("failed"), attempt("blocked")], "demo-ki-1"), "guard failed 2026-11-02: demo-ki-1");
  assert.equal(nextStatus("guard blocked 2026-11-20 (last pass 2026-11-01)", [attempt("blocked")], "demo-ki-1"), "guard blocked 2026-11-20 (last pass 2026-11-01)");
});

test("P-7.4 a failed latest attempt is guard failed with its date and the fix slug; a pass is guarded with its date", () => {
  for (const status of ["open", "guarded 2026-11-01", "guard failed 2026-11-02: x", "guard blocked 2026-11-03 (last pass 2026-11-01)"]) {
    assert.equal(nextStatus(status, [attempt("pass"), dated(attempt("failed"), "2026-12-05")], "demo-ki-2"), "guard failed 2026-12-05: demo-ki-2", status);
    assert.equal(nextStatus(status, [attempt("failed"), dated(attempt("pass"), "2026-12-06")], "demo-ki-2"), "guarded 2026-12-06", status);
  }
});

test("P-12.5 nextStatus for a failed attempt names the fix slug it is given", () => {
  assert.equal(nextStatus("open", [dated(attempt("failed"), "2026-11-28")], "demo-late-response"), "guard failed 2026-11-28: demo-late-response");
});

test("P-12.4 renderSection writes the property, the rule text, one line per bound, and the checks line", () => {
  const text = renderSection("KI-1", [attempt("pass")]);
  assert.match(text, /^## KI-1$/m);
  assert.match(text, /^- Entry: KI-1$/m);
  assert.match(text, /^- Property: One charge at most\.$/m);
  assert.match(text, /^- Rule: AtMostOneCharge: AtMostOneCharge == charges <= 1$/m);
  assert.match(text, /^- Bounds:\n  - `CONSTANTS`\n  - `UseKey = TRUE`\n  - `MaxAttempts = 2`\n/m);
  assert.match(text, /^- Checks: safety invariant\(s\) within the stated bounds; a pass does not establish liveness$/m);
  assert.match(text, /^- Current result: pass$/m);
  assert.match(text, /^- Date: 2026-11-01$/m);
  assert.doesNotMatch(text, /^- Reason:/m, "a pass has no reason line");
  assert.match(text, /^- Negative controls:\n  - AtMostOneCharge <- Broken\.cfg \(constant UseKey\)$/m);
  assert.match(text, /^- Evidence: demo\.guards\.evidence\/KI-1\/20261101T0000\d\dZ-001$/m);
  assert.ok(text.endsWith("\n\n"));
});

test("P-12.4 a blocked attempt's section carries its reason; an attempt with no recorded rule says so", () => {
  const text = renderSection("KI-1", [attempt("blocked", { reason: "Property.md not found in the model directory", rule_text: [], bounds: [], property: null, negative_controls: [] })]);
  assert.match(text, /^- Current result: blocked$/m);
  assert.match(text, /^- Reason: Property\.md not found in the model directory$/m);
  assert.match(text, /^- Rule: \(none named\)$/m);
  assert.match(text, /^- Bounds:\n  - \(none\)$/m);
});

test("P-12.8 renderSection shows a trace only when the latest attempt failed", () => {
  assert.doesNotMatch(renderSection("KI-1", [attempt("failed"), attempt("pass")]), /^- Trace:/m);
  const failed = renderSection("KI-1", [attempt("pass"), attempt("failed")]);
  assert.match(failed, /^- Trace:\n\n```\nState 1: <Init>\ncharges = 0\n```$/m);
  assert.match(failed, /^- Current result: failed$/m);
});

test("P-12.9 renderSection prints the binding of the latest attempt", () => {
  const text = renderSection("KI-1", [attempt("pass", {
    repos: [{ alias: null, path: "/r", build_head: "aaa", head: "bbb" }],
    model_digest: "ccc",
    configs: { "Normal.cfg": "ddd" },
    checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "x" },
    property: { sha256: "fff", sentence: "s", rules: [] },
  })]);
  const binding = text.slice(text.indexOf("- Binding:"), text.indexOf("- Negative controls:"));
  assert.equal(binding, [
    "- Binding:",
    "  - build head aaa",
    "  - HEAD bbb",
    "  - model ccc",
    "  - Normal.cfg ddd",
    "  - checker eee pinned yes tla2tools 1.7.4",
    "  - property fff",
    "",
  ].join("\n"));
  const workspace = renderSection("KI-1", [attempt("pass", { repos: [{ alias: "api", build_head: "a1", head: "b1" }, { alias: "web", build_head: "a2", head: "b2" }] })]);
  for (const line of ["  - api build head a1", "  - api HEAD b1", "  - web build head a2", "  - web HEAD b2"]) assert.ok(workspace.includes(`${line}\n`), line);
  const unpinned = renderSection("KI-1", [attempt("blocked", { checker: { mode: "custom", jar_sha256: null, pinned: false, tla2tools: null, runtime: "custom" } })]);
  assert.match(unpinned, /^ {2}- checker none pinned no tla2tools unknown$/m);
});

// the labels, against an oracle that shares nothing with the code: a sequence element is its kind, and a pass is labelled by
// whether every later element is the very same kind of pass
const KINDS = ["pass", "failed", "blocked", "pass-other-binding"];
const sequences = (len) => (len === 0 ? [[]] : sequences(len - 1).flatMap((s) => KINDS.map((k) => [...s, k])));
function build(kinds) {
  return kinds.map((kind, i) => {
    const id = `20261101T00000${i}Z-001`;
    const outcome = kind === "pass-other-binding" ? "pass" : kind;
    return attempt(outcome, { attempt: id, date: `2026-11-0${i + 1}`, ...(kind === "pass-other-binding" ? { model_digest: "other" } : {}) });
  });
}

test("P-8.1 over all 84 sequences of length 1 to 3, the Status is guarded and the result is pass exactly when the latest attempt is a pass", () => {
  let n = 0;
  for (const len of [1, 2, 3]) for (const kinds of sequences(len)) {
    n += 1;
    const attempts = build(kinds);
    const last = kinds.at(-1);
    const isPass = last === "pass" || last === "pass-other-binding";
    const status = nextStatus("guarded 2026-11-01", attempts, "demo-ki-1");
    assert.equal(status.startsWith("guarded "), isPass, `${kinds.join(" > ")}: ${status}`);
    assert.equal(/^- Current result: pass$/m.test(renderSection("KI-1", attempts)), isPass, kinds.join(" > "));
  }
  assert.equal(n, 84);
});

test("P-8.2 over all 84 sequences, an earlier pass is stale or superseded by what follows it and the latest attempt has no label", () => {
  for (const len of [1, 2, 3]) for (const kinds of sequences(len)) {
    const attempts = build(kinds);
    const text = renderSection("KI-1", attempts);
    const history = text.slice(text.indexOf("- History:"));
    kinds.forEach((kind, i) => {
      const id = attempts[i].attempt;
      const line = history.split("\n").find((l) => l.includes(id));
      if (i === kinds.length - 1) {
        assert.equal(line, undefined, `${kinds.join(" > ")}: the latest attempt is not in the history`);
        assert.match(text, new RegExp(`^- Evidence: .*${id}$`, "m"));
        return;
      }
      const outcome = kind === "pass-other-binding" ? "pass" : kind;
      let label = "";
      if (outcome === "pass") label = kinds.slice(i + 1).every((later) => later === kind) ? " superseded" : " stale";
      assert.equal(line, `  - ${id} ${outcome}${label}`, kinds.join(" > "));
    });
  }
});

test("P-8.3 a pass followed by a pass under the same binding is superseded; changing one binding component makes it stale", () => {
  const same = renderSection("KI-1", [attempt("pass"), attempt("pass")]);
  assert.match(same, /^ {2}- \S+ pass superseded$/m);
  assert.match(same, /^- Current result: pass$/m);
  const changes = {
    "build head": { repos: [{ alias: null, path: "/r", build_head: "zzz", head: "bbb" }] },
    HEAD: { repos: [{ alias: null, path: "/r", build_head: "aaa", head: "zzz" }] },
    "model digest": { model_digest: "zzz" },
    "a config sha": { configs: { "Normal.cfg": "zzz", "Broken.cfg": "ggg" } },
    "checker runtime": { checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "openjdk 22" } },
    "property sha": { property: { sha256: "zzz", sentence: "One charge at most.", rules: [] } },
  };
  for (const [name, over] of Object.entries(changes)) {
    const text = renderSection("KI-1", [attempt("pass"), attempt("pass", over)]);
    assert.match(text, /^ {2}- \S+ pass stale$/m, name);
    assert.match(text, /^- Current result: pass$/m, name);
  }
});

test("P-8.3 binding equality ignores key order inside configs and the checker", () => {
  const text = renderSection("KI-1", [
    attempt("pass", { configs: { "Normal.cfg": "ddd", "Broken.cfg": "ggg" } }),
    attempt("pass", { configs: { "Broken.cfg": "ggg", "Normal.cfg": "ddd" } }),
  ]);
  assert.match(text, /^ {2}- \S+ pass superseded$/m);
});

// ===================================================================================================================
// the CLI, on the step-2 sandbox with the fake checker
// ===================================================================================================================

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-2 | plan F-009 | a crash | stale card | re-send | open |",
  "| KI-1 | plan F-011 | a retry after a timeout | two charges | send the same key | open |",
  "",
].join("\n");

const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const withNormal = (fx) => [`Normal.cfg ${fx}`, "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const withWitness = (fx) => ["Normal.cfg pass-normal", `Witness.cfg ${fx}`, "Broken.cfg broken-violated"];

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

function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-history-")));
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(outside, "tmp"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".claude/specs"), { recursive: true });
  fs.writeFileSync(path.join(repo, "src/app.txt"), "one\n");
  fs.writeFileSync(path.join(repo, ".claude/specs/demo.known-issues.md"), KI_FILE);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "A");
  const A = git(repo, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(repo, "src/app.txt"), "two\n");
  git(repo, "commit", "-q", "-am", "B");
  const B = git(repo, "rev-parse", "HEAD");
  const specs = path.join(repo, ".claude/specs");
  const tracker = path.join(outside, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({ kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: A }));
  const log = path.join(outside, "calls.log");
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(wrapper, WRAPPER(log), { mode: 0o755 });
  let n = 0;
  const maps = new Map();
  const model = (id, replay = PASS, { files = {} } = {}) => {
    const dir = path.join(specs, "demo.guards", id);
    fs.rmSync(dir, { recursive: true, force: true });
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
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
    return { ...e, ...extra };
  };
  const record = (id, dir, { extra = {}, node = [], fix } = {}) => {
    const r = spawnSync("node", [...node, RECORD, specs, "demo", id, dir, tracker, ...(fix ? [fix] : [])], { encoding: "utf8", env: env(dir, extra) });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const evidenceRoot = (id) => path.join(specs, "demo.guards.evidence", id);
  const attempts = (id) => (fs.existsSync(evidenceRoot(id)) ? orderAttempts(fs.readdirSync(evidenceRoot(id))) : []);
  const result = (id, a = attempts(id).at(-1)) => JSON.parse(fs.readFileSync(path.join(evidenceRoot(id), a, "result.json"), "utf8"));
  const kiFile = path.join(specs, "demo.known-issues.md");
  const guardsFile = path.join(specs, "demo.guards.md");
  const ki = () => fs.readFileSync(kiFile, "utf8");
  const guards = () => fs.readFileSync(guardsFile, "utf8");
  const row = (id) => ki().split("\n").find((l) => l.startsWith(`| ${id} |`));
  const status = (id) => /\| ([^|]*) \|$/.exec(row(id))[1];
  const setStatus = (id, text) => fs.writeFileSync(kiFile, ki().replace(new RegExp(`^(\\| ${id} \\|.*\\| )[^|]*( \\|)$`, "m"), `$1${text}$2`));
  // an earlier credited attempt, planted as a result.json fixture (no test can run the pinned jar)
  const plant = (id, { name = "20261101T000000Z-001", date = "2026-11-01", over = {} } = {}) => {
    const dir = path.join(evidenceRoot(id), name);
    fs.mkdirSync(dir, { recursive: true });
    const res = {
      ...attempt("pass", { attempt: name, entry: id, date, repos: [{ alias: null, path: repo, build_head: A, head: B, specs_changes: [], dirty_outside_specs: false }] }),
      ...over,
    };
    fs.writeFileSync(path.join(dir, "result.json"), `${JSON.stringify(res, null, 2)}\n`);
    return dir;
  };
  const guarded = (id) => { plant(id); setStatus(id, "guarded 2026-11-01"); };
  const section = (id, text = guards()) => text.split(/^(?=## )/m).find((t) => t.startsWith(`## ${id}\n`));
  return { root, repo, outside, specs, A, B, tracker, wrapper, model, env, record, attempts, result, ki, guards, guardsFile, kiFile, row, status, setStatus, plant, guarded, section, evidenceRoot, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const BLOCKED_GUARDED = () => `guard blocked ${today()} (last pass 2026-11-01)`;

// a blocked recheck of a planted pass: the Status is demoted and the section says blocked, with the planted pass stale in History
function assertDemoted(s, id, reason, name = id) {
  assert.equal(s.status(id), BLOCKED_GUARDED(), `${name}: Status`);
  const sec = s.section(id);
  assert.ok(sec, `${name}: section`);
  assert.match(sec, /^- Current result: blocked$/m, name);
  if (reason !== undefined) assert.ok(sec.split("\n").includes(`- Reason: ${reason}`), `${name}: Reason line (${reason}) in\n${sec}`);
  assert.match(sec, /^ {2}- 20261101T000000Z-001 pass stale$/m, `${name}: the planted pass is stale`);
}

test("P-6.5 a planted credited attempt from the future: the recheck is blocked and demotes the Status to its last pass", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    s.plant("KI-1", { name: "20991231T000000Z-001" });
    s.setStatus("KI-1", "guarded 2026-11-01");
    const r = s.record("KI-1", dir);
    assert.equal(r.rc, 2, r.err);
    assert.deepEqual(s.attempts("KI-1"), ["20991231T000000Z-001", "20991231T000000Z-002"]);
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED());
    const sec = s.section("KI-1");
    assert.match(sec, /^- Current result: blocked$/m);
    assert.match(sec, /^- Evidence: demo\.guards\.evidence\/KI-1\/20991231T000000Z-002$/m);
    assert.match(sec, /^ {2}- 20991231T000000Z-001 pass stale$/m);
  } finally { s.done(); }
});

test("P-7.5 a replay through the fake checker (holds or VIOLATED) on a guarded entry is blocked as unpinned and demotes the Status", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    const holds = s.record("KI-1", s.model("KI-1", PASS));
    assert.equal(holds.rc, 2, holds.err);
    assert.equal(s.result("KI-1").reason, "unpinned checker");
    assertDemoted(s, "KI-1", "unpinned checker", "holds");
    s.setStatus("KI-1", "guarded 2026-11-01");
    const violated = s.record("KI-1", s.model("KI-1", withNormal("normal-violated")));
    assert.equal(violated.rc, 2, violated.err);
    assert.equal(s.result("KI-1").outcome, "blocked");
    assert.equal(s.result("KI-1").reason, "unpinned checker");
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED(), "a VIOLATED replay through the fake never writes guard failed");
    assert.match(s.section("KI-1"), /^- Reason: unpinned checker$/m);
    assert.doesNotMatch(s.section("KI-1"), /^- Trace:/m);
  } finally { s.done(); }
});

test("P-7.9 an untracked file outside .claude/specs blocks the recheck of a guarded entry and demotes its Status", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    fs.writeFileSync(path.join(s.repo, "src/new.txt"), "new\n");
    const r = s.record("KI-1", s.model("KI-1"));
    assert.equal(r.rc, 2, r.err);
    assertDemoted(s, "KI-1", "uncommitted changes outside .claude/specs: src/new.txt");
  } finally { s.done(); }
});

test("P-7.10 a violation replayed through a local, unpinned checker is blocked, not failed, and demotes a guarded Status exactly", () => {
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
    s.guarded("KI-1");
    const dir = s.model("KI-1", withNormal("normal-violated"));
    const e = s.env(dir, { PATH: `${bin}:${process.env.PATH}`, TLA2TOOLS_JAR: jar, XDG_CACHE_HOME: path.join(s.outside, "cache") });
    delete e.TLC_CMD;
    const r = spawnSync("node", [RECORD, s.specs, "demo", "KI-1", dir, s.tracker], { encoding: "utf8", env: e });
    assert.equal(r.status, 2, r.stderr);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, "unpinned checker");
    assert.equal(res.checker.mode, "local");
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED(), "exactly this Status");
    assertDemoted(s, "KI-1", "unpinned checker");
  } finally { s.done(); }
});

test("P-7.11 both Property.md / Normal.cfg mismatches demote a guarded entry and leave an open entry open, each with a blocked section", () => {
  const s = sandbox();
  try {
    const orig = (f) => fs.readFileSync(path.join(FX, "checkout", f), "utf8");
    const mismatches = [
      ["Property.md names Other, which Normal.cfg does not list", { "Property.md": orig("Property.md").replace("Rules: AtMostOneCharge", "Rules: AtMostOneCharge, Other") }],
      ["Normal.cfg names Other, which Property.md does not list", { "Normal.cfg": orig("Normal.cfg").replace("INVARIANT AtMostOneCharge", "INVARIANTS AtMostOneCharge Other") }],
    ];
    for (const [reason, files] of mismatches) {
      s.guarded("KI-1");
      let r = s.record("KI-1", s.model("KI-1", PASS, { files }));
      assert.equal(r.rc, 2, r.err);
      assertDemoted(s, "KI-1", reason);
      s.setStatus("KI-2", "open");
      r = s.record("KI-2", s.model("KI-2", PASS, { files }));
      assert.equal(r.rc, 2, r.err);
      assert.equal(s.status("KI-2"), "open");
      assert.ok(s.section("KI-2").split("\n").includes(`- Reason: ${reason}`));
      assert.match(s.section("KI-2"), /^- Current result: blocked$/m);
      fs.rmSync(s.evidenceRoot("KI-1"), { recursive: true });
      fs.rmSync(s.evidenceRoot("KI-2"), { recursive: true });
    }
  } finally { s.done(); }
});

test("P-10.6 each model content block, on an entry planted guarded and on an open entry, is published as a blocked section with its reason", () => {
  const s = sandbox();
  try {
    const orig = (f) => fs.readFileSync(path.join(FX, "checkout", f), "utf8");
    const prop = (rules) => orig("Property.md").replace("Rules: AtMostOneCharge", rules);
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
      for (const planted of [true, false]) {
        fs.rmSync(s.evidenceRoot("KI-1"), { recursive: true, force: true });
        const dir = s.model("KI-1");
        damage(dir);
        const reason = typeof want === "function" ? want(dir) : want;
        if (planted) s.guarded("KI-1"); else s.setStatus("KI-1", "open");
        const r = s.record("KI-1", dir);
        const label = `${name} (${planted ? "guarded" : "open"})`;
        assert.equal(r.rc, 2, `${label}: ${r.err}`);
        if (planted) assertDemoted(s, "KI-1", reason, label);
        else {
          assert.equal(s.status("KI-1"), "open", label);
          assert.ok(s.section("KI-1").split("\n").includes(`- Reason: ${reason}`), label);
          assert.match(s.section("KI-1"), /^- Current result: blocked$/m, label);
        }
      }
    }
  } finally { s.done(); }
});

test("P-8.4 recheck sequences on a guarded entry: NOT CHECKED, a killed runner and a would-be violation each demote it, the planted pass stale", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    // the runner says NOT CHECKED (the witness is never reached)
    let r = s.record("KI-1", s.model("KI-1", withWitness("witness-unreached")));
    assert.equal(r.rc, 2, r.err);
    assert.match(s.result("KI-1").reason, /witness never reached/);
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED());
    assert.match(s.section("KI-1"), /^- Reason: .*witness never reached/m);
    assert.match(s.section("KI-1"), /^ {2}- 20261101T000000Z-001 pass stale$/m);

    // the runner is killed mid-run (the same fake as P-5.3)
    s.setStatus("KI-1", "guarded 2026-11-01");
    const killer = path.join(s.outside, "kill-runner-tlc");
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
    r = s.record("KI-1", s.model("KI-1"), { extra: { TLC_CMD: killer } });
    assert.equal(r.rc, 2, r.err);
    assert.equal(s.result("KI-1").reason, "runner killed by SIGKILL");
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED());
    const sec = s.section("KI-1");
    assert.match(sec, /^- Current result: blocked$/m);
    assert.match(sec, /^- Reason: runner killed by SIGKILL$/m);
    assert.match(sec, /^ {2}- 20261101T000000Z-001 pass stale$/m);
    assert.equal((sec.match(/^ {2}- \S+ blocked$/gm) ?? []).length, 1, "the earlier NOT CHECKED attempt is listed as blocked");

    // a replay that would be VIOLATED is blocked as unpinned, not failed
    s.setStatus("KI-1", "guarded 2026-11-01");
    r = s.record("KI-1", s.model("KI-1", withNormal("normal-violated")));
    assert.equal(r.rc, 2, r.err);
    assert.equal(s.result("KI-1").reason, "unpinned checker");
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED());
  } finally { s.done(); }
});

test("P-8.5 the section's Evidence names the newest attempt dir: with eleven attempts, the -011 one", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    for (let i = 0; i < 11; i++) assert.equal(s.record("KI-1", dir, { extra: { GUARD_RECORD_NOW: "2026-11-28T10:20:30Z" } }).rc, 2);
    assert.equal(s.attempts("KI-1").at(-1), "20261128T102030Z-011");
    const sec = s.section("KI-1");
    assert.match(sec, /^- Evidence: demo\.guards\.evidence\/KI-1\/20261128T102030Z-011$/m);
    const lines = sec.split("\n").filter((l) => /^ {2}- 20261128T102030Z-\d+ blocked$/.test(l));
    assert.equal(lines.length, 10, "the ten earlier attempts are the history, oldest first");
    assert.match(lines[0], /-001 blocked$/);
    assert.match(lines[9], /-010 blocked$/);
  } finally { s.done(); }
});

test("P-12.3 rechecking one entry replaces only its own section and its own Status cell", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    assert.equal(s.record("KI-1", s.model("KI-1")).rc, 2);
    assert.equal(s.record("KI-2", s.model("KI-2")).rc, 2);
    const kiBefore = s.ki();
    const guardsBefore = s.guards();
    // an entry's whole marked range, from its `<!-- guard:ID:begin -->` line through its `<!-- guard:ID:end -->` line
    const marked = (id, text) => {
      const b = text.indexOf(`<!-- guard:${id}:begin -->\n`);
      const e = text.indexOf(`<!-- guard:${id}:end -->\n`);
      assert.ok(b >= 0 && e > b, `${id}: one begin marker line then its end marker line`);
      return { range: text.slice(b, e + `<!-- guard:${id}:end -->\n`.length), outside: text.slice(0, b) + text.slice(e + `<!-- guard:${id}:end -->\n`.length) };
    };
    const marked2Before = marked("KI-2", guardsBefore);
    assert.match(marked2Before.range, /^<!-- guard:KI-2:begin -->\n## KI-2\n/, "the planted KI-2 range opens with its marker");
    const sec2 = s.section("KI-2");
    const row2 = s.row("KI-2");
    const row1 = s.row("KI-1");
    s.setStatus("KI-1", "guarded 2026-11-01");   // a fresh `guarded` so the Status cell changes again
    assert.equal(s.record("KI-1", s.model("KI-1")).rc, 2);
    assert.equal(s.section("KI-2"), sec2, "KI-2's section is byte-identical");
    assert.equal(marked("KI-2", s.guards()).range, marked2Before.range, "KI-2's whole range, from its begin marker line through its end marker line, is byte-identical");
    assert.equal(count(s.guards(), "<!-- guard:KI-2:begin -->"), 1, "KI-2 keeps its one begin marker");
    assert.equal(count(s.guards(), "<!-- guard:KI-2:end -->"), 1, "KI-2 keeps its one end marker");
    assert.equal(marked("KI-1", s.guards()).outside, marked("KI-1", guardsBefore).outside, "every byte outside KI-1's marker pair is as it was");
    assert.equal(s.row("KI-2"), row2, "KI-2's row is byte-identical");
    const cell = (r) => r.replace(/\| [^|]*\|$/, "|");
    assert.equal(cell(s.row("KI-1")), cell(row1), "KI-1's row differs only in its Status cell");
    assert.notEqual(s.section("KI-1"), undefined);
    assert.equal(s.ki().split("\n").filter((l) => !l.startsWith("| KI-1 |")).join("\n"), kiBefore.split("\n").filter((l) => !l.startsWith("| KI-1 |")).join("\n"), "every other line of the known-issues file is as it was");
    const outside = (t) => t.replace(s.section("KI-1", t), "");
    assert.equal(outside(s.guards()), outside(guardsBefore), "everything outside KI-1's section is as it was");
    assert.notEqual(s.section("KI-1"), s.section("KI-1", guardsBefore), "KI-1's section was replaced");
  } finally { s.done(); }
});

test("P-12.7 a blocked attempt and then a re-record leave exactly one section for the entry", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    assert.equal(s.record("KI-1", dir).rc, 2);
    assert.equal(s.record("KI-1", dir).rc, 2);
    assert.equal(s.guards().match(/^## KI-1$/gm).length, 1);
    assert.match(s.section("KI-1"), /^ {2}- \S+ blocked$/m, "the first attempt is in the history");
  } finally { s.done(); }
});

test("P-12.10 an unreadable attempt record is a blocked attempt in the history and never stops the publication", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    const bad = path.join(s.evidenceRoot("KI-1"), "20261102T000000Z-001");
    fs.mkdirSync(bad);
    fs.writeFileSync(path.join(bad, "result.json"), '{"schema_version": 1, "outcome": "pa');
    const none = path.join(s.evidenceRoot("KI-1"), "20261103T000000Z-001");
    fs.mkdirSync(none);   // no result.json at all
    const r = s.record("KI-1", s.model("KI-1"));
    assert.equal(r.rc, 2, r.err);
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED());
    const sec = s.section("KI-1");
    assert.match(sec, /^ {2}- 20261102T000000Z-001: blocked \(attempt record unreadable\)$/m);
    assert.match(sec, /^ {2}- 20261103T000000Z-001: blocked \(attempt record unreadable\)$/m);
    assert.match(sec, /^ {2}- 20261101T000000Z-001 pass stale$/m);
    assert.match(sec, /^- Current result: blocked$/m);
    assert.match(sec, /^- Reason: unpinned checker$/m);
  } finally { s.done(); }
});

test("P-12.10 a result.json that cannot be read (an I/O error) is read as a blocked attempt, even where file modes are ignored", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    // a readable, valid pass dated after the planted one: were its read to succeed, History would call it a stale pass and the
    // Status would name 2026-11-02 as the last pass. The read error is injected (EACCES from fs.readFileSync, not a file mode, so
    // root is no exception), and the hook leaves a marker so the test knows the error really was raised for this file.
    s.plant("KI-1", { name: "20261102T000000Z-001", date: "2026-11-02" });
    const target = path.join(s.evidenceRoot("KI-1"), "20261102T000000Z-001", "result.json");
    const marker = path.join(s.outside, "eacces.marker");
    const hook = path.join(s.outside, "eacces-read.mjs");
    fs.writeFileSync(hook, `import fs from "node:fs";
const read = fs.readFileSync;
fs.readFileSync = (file, ...args) => {
  if (String(file) === ${JSON.stringify(target)}) {
    fs.appendFileSync(${JSON.stringify(marker)}, "x");
    throw Object.assign(new Error("EACCES: permission denied, open " + file), { code: "EACCES" });
  }
  return read(file, ...args);
};
`);
    const r = s.record("KI-1", s.model("KI-1"), { node: ["--import", pathToFileURL(hook).href] });
    assert.equal(r.rc, 2, r.err);
    assert.ok(fs.existsSync(marker), "the injected read error was raised for the planted result.json");
    const sec = s.section("KI-1");
    assert.match(sec, /^ {2}- 20261102T000000Z-001: blocked \(attempt record unreadable\)$/m);
    assert.doesNotMatch(sec, /20261102T000000Z-001 pass/, "the planted pass was not read");
    assert.match(sec, /^ {2}- 20261101T000000Z-001 pass stale$/m);
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED(), "last pass is the one that could be read");
  } finally { s.done(); }
});

test("the Status is written before the section: a failure between the two writes leaves a demoted Status, never a stale guarded", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    const hook = path.join(s.outside, "fail-guards-write.mjs");
    fs.writeFileSync(hook, `import fs from "node:fs";
const rename = fs.renameSync;
fs.renameSync = (from, to) => { if (String(to).endsWith("demo.guards.md")) throw new Error("injected write failure"); return rename(from, to); };
`);
    const r = s.record("KI-1", s.model("KI-1"), { node: ["--import", pathToFileURL(hook).href] });
    assert.equal(r.rc, 2);
    // the failure fires at write-ahead now: nothing is recorded, and the Status was demoted first
    assert.match(r.err, /^guard-record: not recorded: injected write failure; no attempt was recorded$/m);
    assert.equal(s.attempts("KI-1").length, 1, "no new attempt: only the planted pass exists");
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED(), "the Status was demoted first");
    assert.equal(fs.existsSync(s.guardsFile), false, "the section was not written");
    // the rerun publishes both
    const again = s.record("KI-1", s.model("KI-1"));
    assert.equal(again.rc, 2, again.err);
    assert.equal(s.attempts("KI-1").length, 2, "the rerun records one attempt");
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED());
    assert.match(s.section("KI-1"), /^- Current result: blocked$/m);
  } finally { s.done(); }
});

test("an entry whose Status is not changed by the attempt keeps its row byte-identical, whatever its spacing", () => {
  const s = sandbox();
  try {
    const odd = s.ki().replace("| two charges | send the same key | open |", "| two charges | send the same key |open|");
    fs.writeFileSync(s.kiFile, odd);
    assert.equal(s.record("KI-1", s.model("KI-1")).rc, 2);
    assert.equal(s.ki(), odd);
  } finally { s.done(); }
});

// ---- marker-based sections (operator ruling 2026-11-29): an entry's section is found only by the markers the recorder writes ----
const begin = (id) => `<!-- guard:${id}:begin -->`;
const end = (id) => `<!-- guard:${id}:end -->`;
const count = (text, line) => text.split(/\r?\n/).filter((l) => l === line).length;

test("renderSection wraps the whole section in its begin and end marker lines", () => {
  const text = renderSection("KI-4", [attempt("pass")]);
  const lines = text.split("\n");
  assert.equal(lines[0], begin("KI-4"));
  assert.equal(lines[1], "## KI-4");
  assert.equal(lines.at(-3), end("KI-4"));
  assert.equal(lines.at(-2) + lines.at(-1), "", "the section ends with a blank line after the end marker");
});

test("a trace line that looks like a marker or a heading cannot be taken for one", () => {
  const trace = `${begin("KI-4")}\n${end("KI-4")}\n## KI-9\nplain`;
  const text = renderSection("KI-4", [attempt("failed", { trace })]);
  assert.equal(count(text, begin("KI-4")), 1);
  assert.equal(count(text, end("KI-4")), 1);
  assert.equal(count(text, "## KI-9"), 0);
});

test("a recheck replaces the entry's marked section, found past another entry's language-tagged fence", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    const neighbor = `# Guards: demo\n\n${begin("KI-2")}\n## KI-2\n\n\`\`\`text\nA note.\n\`\`\`\n${end("KI-2")}\n\n`;
    fs.writeFileSync(s.guardsFile, `${neighbor}${begin("KI-1")}\n## KI-1\n- Current result: pass\n${end("KI-1")}\n\n`);
    assert.equal(s.record("KI-1", s.model("KI-1")).rc, 2);
    const g = s.guards();
    assert.ok(g.startsWith(neighbor), "the other entry's section is byte-identical");
    assert.equal(count(g, "## KI-1"), 1);
    assert.equal(count(g, begin("KI-1")), 1);
    assert.match(g, /^- Current result: blocked$/m);
    assert.doesNotMatch(g, /^- Current result: pass$/m);
  } finally { s.done(); }
});

test("a recheck replaces a marked section in a CRLF file and keeps its line endings", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    const before = `# Guards: demo\r\n\r\n${begin("KI-1")}\r\n## KI-1\r\n- Current result: pass\r\n${end("KI-1")}\r\n\r\n`;
    fs.writeFileSync(s.guardsFile, before);
    assert.equal(s.record("KI-1", s.model("KI-1")).rc, 2);
    const g = s.guards();
    assert.ok(g.startsWith("# Guards: demo\r\n\r\n"));
    assert.equal(count(g, "## KI-1"), 1);
    assert.doesNotMatch(g, /[^\r]\n/, "every line break is still CRLF");
    assert.doesNotMatch(g, /^- Current result: pass\r?$/m);
  } finally { s.done(); }
});

test("a heading inside another entry's text never diverts a recheck (headings are not read at all)", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    fs.writeFileSync(s.guardsFile, `# Guards: demo\n\n${begin("KI-1")}\n## KI-1\n- Current result: pass\n${end("KI-1")}\n\n`);
    assert.equal(s.record("KI-1", path.join(s.root, "missing\n## KI-1\nmodel")).rc, 2);
    assert.equal(count(s.guards(), "## KI-1"), 1);
    assert.doesNotMatch(s.guards(), /^- Current result: pass$/m);
  } finally { s.done(); }
});

// an unmarked legacy section, two pairs, or a begin without its end: nothing is published, no attempt is recorded (the recorder says
// why), and a guarded Status is still demoted
for (const [name, planted, reason] of [
  ["an unmarked legacy section", "## KI-1\n- Current result: pass\n\n", "guards.md has an unmarked section for KI-1; wrap it in guard markers or delete it"],
  ["two marker pairs", `${begin("KI-1")}\n## KI-1\n${end("KI-1")}\n\n${begin("KI-1")}\n## KI-1\n${end("KI-1")}\n\n`, "guards.md has 2 begin and 2 end guard markers for KI-1, not one pair; fix or delete them"],
  ["a begin without an end", `${begin("KI-1")}\n## KI-1\n- Current result: pass\n\n`, "guards.md has 1 begin and 0 end guard markers for KI-1, not one pair; fix or delete them"],
]) {
  test(`${name} in the guards file publishes nothing, records no attempt, and demotes a guarded Status`, () => {
    const s = sandbox();
    try {
      s.guarded("KI-1");
      const file = `# Guards: demo\n\n${planted}`;
      fs.writeFileSync(s.guardsFile, file);
      const r = s.record("KI-1", s.model("KI-1"));
      assert.equal(r.rc, 2, r.err);
      assert.equal(s.guards(), file, "the guards file is untouched");
      assert.equal(s.status("KI-1"), BLOCKED_GUARDED());
      assert.deepEqual(s.attempts("KI-1"), ["20261101T000000Z-001"], "no attempt was saved: only the planted pass exists");
      assert.ok(r.err.includes(`guard-record: not recorded: ${reason}; no attempt was recorded`), r.err);
    } finally { s.done(); }
  });
}

test("with no section and no heading for the entry, a new marked section is appended after the others", () => {
  const s = sandbox();
  try {
    const other = `# Guards: demo\n\n${begin("KI-2")}\n## KI-2\n- Current result: pass\n${end("KI-2")}\n\n`;
    fs.writeFileSync(s.guardsFile, other);
    assert.equal(s.record("KI-1", s.model("KI-1")).rc, 2);
    const g = s.guards();
    assert.ok(g.startsWith(other));
    assert.equal(count(g, begin("KI-1")), 1);
    assert.equal(count(g, end("KI-1")), 1);
  } finally { s.done(); }
});

// ===================================================================================================================
// step 6: write-ahead publication. No failed or interrupted recording leaves an earlier `guarded` on show.
// ===================================================================================================================

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PLANTED_SECTION = (id = "KI-1") => `# Guards: demo\n\n${begin(id)}\n## ${id}\n- Current result: pass\n${end(id)}\n\n`;

// the test-only Node preload of the CLI test seam: honoured only when TLC_CMD is set (custom mode, never credited). It stubs the
// runner subprocess with a replayed, pinned-identity violation (writing the evidence files the runner would have left) and then
// injects one filesystem fault, once, after the checker has run: a failing read of the known-issues file (`read-ki`), a failing
// rename onto the guards file (`write-guards`), a failing rename onto the known-issues file from the very start (`write-ki`), or a
// failing read of the known-issues file made after the newest attempt's result.json exists (`read-ki-late`), or a known-issues read
// that fails every time once the runner has returned, whenever it is made (`read-ki-persist`).
// A fault that fires leaves a line in the marker file.
function seamPreload(s, fault, marker) {
  const file = path.join(s.outside, `seam-${fault}.mjs`);
  fs.writeFileSync(file, `import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
if (process.env.TLC_CMD) {
  const fault = ${JSON.stringify(fault)};
  const ki = ${JSON.stringify(s.kiFile)};
  const guards = ${JSON.stringify(s.guardsFile)};
  let armed = fault === "write-ki";   // armed once the stubbed runner has returned
  let fired = false;
  const fire = (what) => { fired = true; fs.appendFileSync(${JSON.stringify(marker)}, what + "\\n"); };
  const spawnSync = cp.spawnSync;
  cp.spawnSync = (cmd, args, opts, ...rest) => {
    if (cmd === "sh" && String(args?.[0]).endsWith("tlc-check.sh")) {
      const pin = args[1];
      const dir = opts.env.TLC_EVIDENCE_DIR;
      fs.writeFileSync(dir + "/" + pin + ".normal.out", "Error: Invariant AtMostOneCharge is violated.\\n");
      fs.writeFileSync(dir + "/" + pin + ".normal.rc", "12\\n");
      armed = true;
      const lines = [
        "tlc-check: checker mode local",
        "tlc-check: checker jar sha256 " + "a".repeat(64) + " pinned yes tla2tools 1.7.4",
        "tlc-check: checker runtime openjdk version \\"21.0.1\\"",
        pin + ": VIOLATED",
      ];
      return { status: 1, signal: null, stdout: Buffer.from(lines.join("\\n") + "\\n"), stderr: Buffer.alloc(0), pid: 0, output: [], error: undefined };
    }
    return spawnSync(cmd, args, opts, ...rest);
  };
  const read = fs.readFileSync;
  const exists = fs.existsSync;
  const entry = ${JSON.stringify(path.join(s.specs, "demo.guards.evidence", "KI-1"))};
  const resultSaved = () => {
    const names = fs.readdirSync(entry).sort();
    return names.length > 0 && exists(entry + "/" + names.at(-1) + "/result.json");
  };
  fs.readFileSync = (f, ...args) => {
    if (fault === "read-ki-late" && armed && !fired && String(f) === ki && resultSaved()) { fire("late read " + f); throw Object.assign(new Error("injected late known-issues read error"), { code: "EIO" }); }
    if (fault === "read-ki-persist" && armed && String(f) === ki) { fire((resultSaved() ? "late read " : "read ") + f); throw Object.assign(new Error("injected known-issues read error"), { code: "EIO" }); }
    if (fault === "read-ki" && armed && !fired && String(f) === ki) { fire("read " + f); throw Object.assign(new Error("injected known-issues read error"), { code: "EIO" }); }
    return read(f, ...args);
  };
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (!fired && armed && ((fault === "write-guards" && String(to) === guards) || (fault === "write-ki" && String(to) === ki))) {
      fire("rename " + to);
      throw new Error("injected write failure");
    }
    return rename(from, to);
  };
  syncBuiltinESMExports();
}
`);
  return file;
}

// plant the old pass section for KI-1 next to a `guarded 2026-11-01` Status
function plantGuarded(s) {
  s.guarded("KI-1");
  fs.writeFileSync(s.guardsFile, PLANTED_SECTION());
}

test("P-8.6 a recheck killed after the write-ahead leaves guard blocked, with the in-progress reason and no rerun", async () => {
  const s = sandbox();
  try {
    plantGuarded(s);
    const dir = s.model("KI-1");
    const started = path.join(s.outside, "runner-started");
    const slow = path.join(s.outside, "slow-checker.sh");
    fs.writeFileSync(slow, `#!/bin/sh\nprintf x > ${JSON.stringify(started)}\nexec sleep 60\n`, { mode: 0o755 });
    const child = spawn("node", [RECORD, s.specs, "demo", "KI-1", dir, s.tracker], { env: s.env(dir, { TLC_CMD: slow }), stdio: "ignore", detached: true });
    const closed = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
    try {
      const deadline = Date.now() + 15000;
      while (!fs.existsSync(started) && Date.now() < deadline) await delay(20);
      assert.ok(fs.existsSync(started), "the fake runner is running, so the write-ahead is done");
    } finally {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone already */ }   // the recorder and its runner
    }
    assert.equal((await closed).signal, "SIGKILL");
    // without any rerun
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED());
    const sec = s.section("KI-1");
    assert.match(sec, /^- Current result: blocked$/m);
    const attemptsNow = s.attempts("KI-1");
    assert.equal(attemptsNow.length, 2, "the planted pass and the interrupted attempt's dir");
    const interrupted = attemptsNow.at(-1);
    assert.match(sec, new RegExp(`^- Reason: recheck ${escapeRe(interrupted)} in progress since \\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z; if this stays, the recorder was interrupted$`, "m"));
    assert.match(sec, /^ {2}- 20261101T000000Z-001 pass stale$/m);
  } finally {
    s.done();
  }
});

test("P-8.7 a final publication whose known-issues read fails is saved as blocked with the error, and shows no pass", () => {
  const s = sandbox();
  try {
    plantGuarded(s);
    const dir = s.model("KI-1");
    const marker = path.join(s.outside, "fault.marker");
    const r = s.record("KI-1", dir, { node: ["--import", pathToFileURL(seamPreload(s, "read-ki", marker)).href] });
    assert.ok(fs.existsSync(marker), `the injected read error fired: ${r.err}`);
    assert.equal(r.rc, 2, r.err);
    assert.match(r.err, /injected known-issues read error/);
    assert.ok(!s.status("KI-1").startsWith("guarded "), s.status("KI-1"));
    assert.doesNotMatch(s.section("KI-1"), /^- Current result: pass$/m);
    assert.equal(s.attempts("KI-1").length, 2);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.match(res.reason, /injected known-issues read error/);
  } finally { s.done(); }
});

test("P-8.7 no known-issues read happens after result.json is saved, so the attempt never lands as failed without its error", () => {
  const s = sandbox();
  try {
    plantGuarded(s);
    const dir = s.model("KI-1");
    const marker = path.join(s.outside, "fault.marker");
    const r = s.record("KI-1", dir, { node: ["--import", pathToFileURL(seamPreload(s, "read-ki-late", marker)).href] });
    assert.ok(!fs.existsSync(marker), `a known-issues read was made after result.json was saved: ${fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : ""}`);
    assert.equal(r.rc, 1, r.err);   // the replayed violation is recorded as failed, published whole
    assert.equal(s.result("KI-1").outcome, "failed");
    assert.match(s.status("KI-1"), /^guard failed /);
  } finally { s.done(); }
});

test("P-8.7 the blocked fallback path reads no known-issues file after result.json is saved: the attempt is blocked with the injected error and shows no pass", () => {
  const s = sandbox();
  try {
    plantGuarded(s);
    const dir = s.model("KI-1");
    const marker = path.join(s.outside, "fault.marker");
    const r = s.record("KI-1", dir, { node: ["--import", pathToFileURL(seamPreload(s, "read-ki-persist", marker)).href] });
    assert.ok(fs.existsSync(marker), `the injected read error fired: ${r.err}`);
    const fired = fs.readFileSync(marker, "utf8");
    assert.doesNotMatch(fired, /late read/, `a known-issues read was made after result.json was saved:\n${fired}`);
    assert.equal(r.rc, 2, r.err);
    assert.equal(s.attempts("KI-1").length, 2);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.match(res.reason, /injected known-issues read error/);
    assert.ok(!s.status("KI-1").startsWith("guarded "), s.status("KI-1"));
    assert.doesNotMatch(s.section("KI-1"), /^- Current result: pass$/m);
  } finally { s.done(); }
});

test("P-8.8 a final guards-section write that fails leaves the write-ahead display, not the old pass", () => {
  const s = sandbox();
  try {
    plantGuarded(s);
    const dir = s.model("KI-1");
    const marker = path.join(s.outside, "fault.marker");
    const r = s.record("KI-1", dir, { node: ["--import", pathToFileURL(seamPreload(s, "write-guards", marker)).href] });
    assert.ok(fs.existsSync(marker), `the injected write fault fired: ${r.err}`);
    assert.ok(!s.status("KI-1").startsWith("guarded "), s.status("KI-1"));
    assert.doesNotMatch(s.section("KI-1"), /^- Current result: pass$/m);
    assert.match(s.section("KI-1"), /^- Current result: blocked$/m, "the section shows a non-pass");
    // the operator's guarded-region rule (iteration 4): an error in the publication, after result.json is saved, rewrites it as blocked
    // with the error, so a replayed violation whose publication failed is never left as failed without that error
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.match(res.reason, /injected write failure/);
  } finally { s.done(); }
});

test("P-8.9 a known-issues file that cannot be written at write-ahead records nothing and leaves both files byte-identical", () => {
  const s = sandbox();
  try {
    plantGuarded(s);
    const dir = s.model("KI-1");
    const kiBefore = fs.readFileSync(s.kiFile);
    const guardsBefore = fs.readFileSync(s.guardsFile);
    const marker = path.join(s.outside, "fault.marker");
    const r = s.record("KI-1", dir, { node: ["--import", pathToFileURL(seamPreload(s, "write-ki", marker)).href] });
    assert.ok(fs.existsSync(marker), `the injected write fault fired: ${r.err}`);
    assert.equal(r.rc, 2, r.err);
    assert.match(r.err, /^guard-record: not recorded: .*; no attempt was recorded$/m);
    assert.deepEqual(s.attempts("KI-1"), ["20261101T000000Z-001"], "no new attempt dir");
    assert.ok(fs.readFileSync(s.kiFile).equals(kiBefore), "the known-issues file is byte-identical");
    assert.ok(fs.readFileSync(s.guardsFile).equals(guardsBefore), "the guards file is byte-identical");
    assert.equal(fs.existsSync(path.join(s.specs, "demo.guards.lock")), false, "the lock was released");
  } finally { s.done(); }
});

test("P-8.10 a lock held by a live process other than the recorder past the wait records nothing and leaves everything as it was", async () => {
  const s = sandbox();
  const holder = spawn("sleep", ["120"], { stdio: "ignore" });
  try {
    plantGuarded(s);
    const dir = s.model("KI-1");
    const lock = path.join(s.specs, "demo.guards.lock");
    const lockBytes = `${holder.pid} ${Date.now()} other-holder\n`;
    fs.writeFileSync(lock, lockBytes);
    const kiBefore = fs.readFileSync(s.kiFile);
    const guardsBefore = fs.readFileSync(s.guardsFile);
    const r = await new Promise((resolve) => {
      const c = spawn("node", [RECORD, s.specs, "demo", "KI-1", dir, s.tracker], { env: s.env(dir), stdio: ["ignore", "pipe", "pipe"] });
      let err = "";
      c.stderr.on("data", (d) => { err += d; });
      c.once("close", (rc) => resolve({ rc, err }));
    });
    assert.equal(r.rc, 2, r.err);
    assert.match(r.err, /^guard-record: not recorded: publication lock held by \d+ since .*; no attempt was recorded$/m);
    assert.deepEqual(s.attempts("KI-1"), ["20261101T000000Z-001"], "no new attempt dir");
    assert.ok(fs.readFileSync(s.kiFile).equals(kiBefore), "the known-issues file is byte-identical");
    assert.ok(fs.readFileSync(s.guardsFile).equals(guardsBefore), "the guards file is byte-identical");
    assert.equal(fs.readFileSync(lock, "utf8"), lockBytes, "the lock bytes are unchanged");
  } finally {
    holder.kill("SIGKILL");
    s.done();
  }
});

test("a recheck repairs a stale guarded left behind a newer blocked attempt, at write-ahead and without a new pass", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    s.plant("KI-1", { name: "20261102T000000Z-001", date: "2026-11-02", over: { outcome: "blocked", reason: "unpinned checker" } });
    assert.equal(s.status("KI-1"), "guarded 2026-11-01", "the stale display inherited from an older recorder");
    const r = s.record("KI-1", s.model("KI-1"));
    assert.equal(r.rc, 2, r.err);
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED());
  } finally { s.done(); }
});

// ---- P-8.7, the guarded region: every fs call between the attempt dir and the end of the publication ----
// The test-only preload of the CLI test seam for the guarded region (honoured only when TLC_CMD is set). It stubs the runner as seamPreload
// does. Once the attempt dir exists it records every read and write of the files the recorder uses (the lock file is outside the region),
// as an ordered list of normalised descriptors; in inject mode it throws EIO from exactly the call at one index, once.
function regionPreload(s, { mode, file, index = -1, expect = "" }) {
  const out = path.join(s.outside, `region-${mode}-${index}.mjs`);
  fs.writeFileSync(out, `import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
if (process.env.TLC_CMD) {
  const mode = ${JSON.stringify(mode)};
  const file = ${JSON.stringify(file)};
  const INDEX = ${JSON.stringify(index)};
  const EXPECT = ${JSON.stringify(expect)};
  const specs = ${JSON.stringify(s.specs)};
  const entry = ${JSON.stringify(path.join(s.specs, "demo.guards.evidence", "KI-1"))};
  const orig = { append: fs.appendFileSync, write: fs.writeFileSync };
  let inRegion = false;
  let busy = false;   // appendFileSync calls writeFileSync inside Node
  let calls = 0;
  const norm = (p) => String(p).replace(specs, "$SPECS").replace(/^.*?\\/outside\\/tmp(?=\\/)/, "$TMP").replace(/guard-model-[A-Za-z0-9]{6}/, "guard-model-COPY").replace(/\\d{8}T\\d{6}Z-\\d{3,}/g, (m) => (m === "20261101T000000Z-001" ? m : "<attempt>")).replace(/\\.tmp\\.\\d+$/, ".tmp.PID");
  // a call's descriptor: the operation (the function's name without Sync) and its absolute path arguments (data and flags are not paths)
  const hit = (op, args) => {
    const paths = args.filter((a) => typeof a === "string" && a.startsWith("/"));
    if (busy || !inRegion) return;
    if (paths.some((p) => /\\.guards\\.lock$/.test(p))) { inRegion = false; return; }   // the lock release: the region has ended
    const desc = op + " " + paths.map(norm).join(" -> ");
    const n = calls++;
    busy = true;
    try {
      if (mode === "trace") { orig.append(file, desc + "\\n"); return; }
      if (n !== INDEX) return;
      orig.append(file, (desc === EXPECT ? "fired " : "mismatch ") + desc + "\\n");
    } finally { busy = false; }
    if (desc === EXPECT) throw Object.assign(new Error("EIO: injected i/o error at call " + n + " (" + desc + ")"), { code: "EIO" });
  };
  // every function the fs module exports is wrapped, found by enumerating the module, never by a list of names, so a call the recorder
  // adds later cannot escape the sweep
  for (const name of Object.keys(fs)) {
    const f = fs[name];
    if (typeof f !== "function" || !/^[a-z]/.test(name) || name === "appendFileSync") continue;
    const op = name.replace(/Sync$/, "");
    const wrapped = (...args) => {
      if (name === "mkdirSync") {
        const r = f(...args);
        if (!inRegion && !args[1]?.recursive && String(args[0]).startsWith(entry + "/")) inRegion = true;   // the attempt dir was just created
        else hit(op, args);
        return r;
      }
      hit(op, args);
      return f(...args);
    };
    fs[name] = Object.assign(wrapped, f);
  }
  fs.appendFileSync = orig.append;
  const spawnSync = cp.spawnSync;
  cp.spawnSync = (cmd, args, opts, ...more) => {
    if (cmd === "sh" && String(args?.[0]).endsWith("tlc-check.sh")) {
      const pin = args[1];
      const dir = opts.env.TLC_EVIDENCE_DIR;
      orig.write(dir + "/" + pin + ".normal.out", "Error: Invariant AtMostOneCharge is violated.\\n");
      orig.write(dir + "/" + pin + ".normal.rc", "12\\n");
      const lines = [
        "tlc-check: checker mode local",
        "tlc-check: checker jar sha256 " + "a".repeat(64) + " pinned yes tla2tools 1.7.4",
        "tlc-check: checker runtime openjdk version \\"21.0.1\\"",
        pin + ": VIOLATED",
      ];
      return { status: 1, signal: null, stdout: Buffer.from(lines.join("\\n") + "\\n"), stderr: Buffer.alloc(0), pid: 0, output: [], error: undefined };
    }
    return spawnSync(cmd, args, opts, ...more);
  };
  syncBuiltinESMExports();
}
`);
  return out;
}

// every file under dir: relative path -> bytes
const snapshot = (dir) => {
  const out = new Map();
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r); else out.set(r, fs.readFileSync(path.join(dir, r)));
    }
  };
  walk("");
  return out;
};

test("P-8.7 every fs call in the guarded region, failed with EIO one at a time, saves this attempt's result.json as blocked with the error and shows no pass", () => {
  // the clean run: a replayed violation over an earlier credited pass, recording the ordered fs calls made once the attempt dir exists
  const clean = sandbox();
  let trace;
  try {
    plantGuarded(clean);
    const file = path.join(clean.outside, "region.trace");
    const r = clean.record("KI-1", clean.model("KI-1"), { node: ["--import", pathToFileURL(regionPreload(clean, { mode: "trace", file })).href] });
    assert.equal(r.rc, 1, r.err);
    assert.equal(clean.result("KI-1").outcome, "failed", "the clean run publishes the replayed violation whole");
    assert.match(clean.status("KI-1"), /^guard failed /);
    trace = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  } finally { clean.done(); }

  // the region covers at least these calls
  const must = {
    "a statSync": /^stat /,
    "the known-issues read": /^readFile \$SPECS\/demo\.known-issues\.md$/,
    "the guards read": /^readFile \$SPECS\/demo\.guards\.md$/,
    "the history enumeration": /^readdir \$SPECS\/demo\.guards\.evidence\/KI-1$/,
    "the history read of the earlier attempt": /^readFile \$SPECS\/demo\.guards\.evidence\/KI-1\/20261101T000000Z-001\/result\.json$/,
    "the history read of this attempt": /^readFile \$SPECS\/demo\.guards\.evidence\/KI-1\/<attempt>\/result\.json$/,
    "the result.json write": /^writeFile \$SPECS\/demo\.guards\.evidence\/KI-1\/<attempt>\/result\.json$/,
    "the Status write": /^rename \$SPECS\/demo\.known-issues\.md\.tmp\.PID -> \$SPECS\/demo\.known-issues\.md$/,
    "the guards section write": /^rename \$SPECS\/demo\.guards\.md\.tmp\.PID -> \$SPECS\/demo\.guards\.md$/,
  };
  for (const [what, re] of Object.entries(must)) assert.ok(trace.some((l) => re.test(l)), `${what} is among the region's fs calls:\n${trace.join("\n")}`);
  const at = (re) => trace.findIndex((l) => re.test(l));
  assert.ok(at(must["the known-issues read"]) < at(must["the result.json write"]), "the known-issues read is before result.json is saved");
  assert.ok(at(must["the result.json write"]) < at(must["the history enumeration"]), "the history is read after result.json is saved");
  assert.ok(at(must["the history enumeration"]) < at(must["the Status write"]) && at(must["the Status write"]) < at(must["the guards section write"]), "the Status goes before the section");

  // one run per call, EIO into exactly that call
  trace.forEach((desc, i) => {
    const s = sandbox();
    try {
      plantGuarded(s);
      const planted = path.join(s.evidenceRoot("KI-1"), "20261101T000000Z-001");
      const plantedBefore = snapshot(planted);
      const marker = path.join(s.outside, "region.marker");
      const r = s.record("KI-1", s.model("KI-1"), { node: ["--import", pathToFileURL(regionPreload(s, { mode: "inject", file: marker, index: i, expect: desc })).href] });
      const why = `call ${i} (${desc}); stderr: ${r.err}`;
      assert.equal(fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : "", `fired ${desc}\n`, `the fault fired at ${why}`);
      const names = s.attempts("KI-1");
      assert.equal(names.length, 2, `one new attempt at ${why}`);
      assert.ok(fs.existsSync(path.join(s.evidenceRoot("KI-1"), names.at(-1), "result.json")), `this attempt's result.json exists at ${why}`);
      const res = s.result("KI-1");
      assert.equal(res.outcome, "blocked", `this attempt's result.json is blocked at ${why}`);
      assert.match(res.reason, new RegExp(`injected i/o error at call ${i} `), `its reason names the injected error at ${why}`);
      assert.ok(!s.status("KI-1").startsWith("guarded "), `Status ${s.status("KI-1")} at ${why}`);
      assert.doesNotMatch(s.section("KI-1"), /^- Current result: pass$/m, `the guards section shows no pass at ${why}`);
      assert.deepEqual(snapshot(planted), plantedBefore, `the earlier attempt's files are byte-identical at ${why}`);
      assert.equal(r.rc, 2, `exit code at ${why}`);
      assert.equal(fs.existsSync(path.join(s.specs, "demo.guards.lock")), false, `the lock was released at ${why}`);
    } finally { s.done(); }
  });
});

// ---- P-8.6, a crash at every write of a credited pass ----
// The test-only preload of the CLI test seam (honoured only when TLC_CMD is set). It stubs the runner with a replayed, pinned-identity
// `holds` (the evidence files the runner would have left included), proxies every fs function that writes, and numbers those writes in
// order from the start of the process (calls that name the publication lock file are not counted: taking and releasing it frames the recording).
// mode `trace` appends one descriptor per write to `file`; mode `crash` ends the process with exit 137, as a kill would, immediately
// before (`when` "before") or after (`when` "after") the write at `index`, leaving a line in `file` first.
function crashPreload(s, { mode, file, index = -1, when = "before", expect = "" }) {
  const out = path.join(s.outside, `crash-${mode}-${index}-${when}.mjs`);
  fs.writeFileSync(out, `import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
if (process.env.TLC_CMD) {
  const mode = ${JSON.stringify(mode)};
  const file = ${JSON.stringify(file)};
  const INDEX = ${JSON.stringify(index)};
  const WHEN = ${JSON.stringify(when)};
  const EXPECT = ${JSON.stringify(expect)};
  const specs = ${JSON.stringify(s.specs)};
  const append = fs.appendFileSync;
  const write = fs.writeFileSync;
  let busy = false;   // appendFileSync calls writeFileSync inside Node
  let calls = 0;
  const norm = (p) => String(p).replace(specs, "$SPECS").replace(/^.*?\\/outside\\/tmp(?=\\/)/, "$TMP").replace(/guard-model-[A-Za-z0-9]{6}/, "guard-model-COPY").replace(/\\d{8}T\\d{6}Z-\\d{3,}/g, (m) => (m === "20261101T000000Z-001" ? m : "<attempt>")).replace(/\\.tmp\\.\\d+$/, ".tmp.PID");
  // the fs functions that write, found by enumerating the module (never by a list of the recorder's calls)
  const WRITES = /^(writeFile|rename|mkdir|open|write|writev|unlink|rm|rmdir|appendFile|copyFile|cp|truncate|ftruncate|symlink|link|mkdtemp)Sync$/;
  const writes = (name, args) => {
    if (name !== "openSync") return true;
    const flags = args[1];
    return typeof flags === "string" ? /[wa+]/.test(flags) : typeof flags === "number" && (flags & 3) !== 0;
  };
  for (const name of Object.keys(fs)) {
    const f = fs[name];
    if (typeof f !== "function" || !WRITES.test(name)) continue;
    const op = name.replace(/Sync$/, "");
    const wrapped = (...args) => {
      const paths = args.filter((a) => typeof a === "string" && a.startsWith("/"));
      if (busy || !writes(name, args) || paths.some((p) => /\\.guards\\.lock$/.test(p))) return f(...args);
      const desc = op + " " + paths.map(norm).join(" -> ");
      const n = calls++;
      busy = true;
      try {
        if (mode === "trace") { append(file, desc + "\\n"); }
        else if (n === INDEX) {
          if (desc !== EXPECT) append(file, "mismatch " + desc + "\\n");
          else if (WHEN === "before") { append(file, "crashed before " + desc + "\\n"); process.exit(137); }
        }
      } finally { busy = false; }
      const r = f(...args);
      if (mode === "crash" && n === INDEX && WHEN === "after" && desc === EXPECT) { append(file, "crashed after " + desc + "\\n"); process.exit(137); }
      return r;
    };
    fs[name] = Object.assign(wrapped, f);
  }
  const spawnSync = cp.spawnSync;
  cp.spawnSync = (cmd, args, opts, ...more) => {
    if (cmd === "sh" && String(args?.[0]).endsWith("tlc-check.sh")) {
      const pin = args[1];
      const dir = opts.env.TLC_EVIDENCE_DIR;
      for (const run of ["normal", "witness", "broken"]) {
        write(dir + "/" + pin + "." + run + ".out", "stubbed " + run + " output\\n");
        write(dir + "/" + pin + "." + run + ".rc", "0\\n");
      }
      const lines = [
        "tlc-check: checker mode local",
        "tlc-check: checker jar sha256 " + "a".repeat(64) + " pinned yes tla2tools 1.7.4",
        "tlc-check: checker runtime openjdk version \\"21.0.1\\"",
        pin + ": evidence normal",
        pin + ": evidence witness",
        pin + ": evidence broken",
        pin + ": negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)",
        pin + ": holds",
      ];
      return { status: 0, signal: null, stdout: Buffer.from(lines.join("\\n") + "\\n"), stderr: Buffer.alloc(0), pid: 0, output: [], error: undefined };
    }
    return spawnSync(cmd, args, opts, ...more);
  };
  syncBuiltinESMExports();
}
`);
  return out;
}

// an entry whose earlier attempt is a failure (not a pass), the Status that attempt left, and no guards file
function plantFailed(s) {
  s.plant("KI-1", { over: { outcome: "failed", reason: "P-1.1: VIOLATED", trace: "State 1: <Init>\ncharges = 0" } });
  s.setStatus("KI-1", "guard failed 2026-11-01: demo-ki-1");
}

test("P-8.6 a crash at every write of a credited pass never leaves guarded over a non-pass, and the guarded write is the last write", () => {
  // the clean run: a credited pass over an entry with an earlier non-pass, recording the ordered fs writes
  const clean = sandbox();
  let trace;
  try {
    plantFailed(clean);
    const file = path.join(clean.outside, "writes.trace");
    const r = clean.record("KI-1", clean.model("KI-1"), { node: ["--import", pathToFileURL(crashPreload(clean, { mode: "trace", file })).href] });
    assert.equal(r.rc, 0, r.err);
    assert.equal(clean.result("KI-1").outcome, "pass", "the clean run is a credited pass");
    assert.equal(clean.status("KI-1"), `guarded ${today()}`);
    trace = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  } finally { clean.done(); }

  const STATUS_RENAME = "rename $SPECS/demo.known-issues.md.tmp.PID -> $SPECS/demo.known-issues.md";
  const GUARDS_RENAME = "rename $SPECS/demo.guards.md.tmp.PID -> $SPECS/demo.guards.md";
  const RESULT_WRITE = /^writeFile \$SPECS\/demo\.guards\.evidence\/KI-1\/<attempt>\/result\.json$/;
  assert.ok(trace.length >= 8, `the trace lists the writes of the recording:\n${trace.join("\n")}`);
  assert.equal(trace.at(-1), STATUS_RENAME, `the guarded Status write is the last write:\n${trace.join("\n")}`);
  assert.ok(trace.slice(0, -1).includes(GUARDS_RENAME), "the guards section is written before the Status");
  assert.ok(trace.findIndex((l) => RESULT_WRITE.test(l)) < trace.lastIndexOf(GUARDS_RENAME), "result.json is saved before the section");
  assert.ok(trace.some((l) => RESULT_WRITE.test(l)), "result.json is among the writes");

  // one run per write and per side of it: the process ends before the write, and again after it
  const guardedAt = [];
  trace.forEach((desc, i) => {
    for (const when of ["before", "after"]) {
      const s = sandbox();
      try {
        plantFailed(s);
        const marker = path.join(s.outside, "crash.marker");
        const r = s.record("KI-1", s.model("KI-1"), { node: ["--import", pathToFileURL(crashPreload(s, { mode: "crash", file: marker, index: i, when, expect: desc })).href] });
        const why = `a crash ${when} write ${i} (${desc}); stderr: ${r.err}`;
        assert.equal(fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : "", `crashed ${when} ${desc}\n`, `the crash fired at ${why}`);
        assert.equal(r.rc, 137, `the process ended at ${why}`);
        const status = s.status("KI-1");
        if (!status.startsWith("guarded ")) continue;
        guardedAt.push(`${when} ${i}`);
        const names = s.attempts("KI-1");
        const latest = names.at(-1);
        assert.notEqual(latest, "20261101T000000Z-001", `Status ${status} names an attempt at ${why}`);
        assert.ok(fs.existsSync(path.join(s.evidenceRoot("KI-1"), latest, "result.json")), `this attempt's result.json exists under ${status} at ${why}`);
        assert.equal(s.result("KI-1").outcome, "pass", `this attempt's result.json is a pass under ${status} at ${why}`);
        const sec = s.section("KI-1");
        assert.match(sec, /^- Current result: pass$/m, `the guards section shows the pass under ${status} at ${why}`);
        assert.ok(sec.split("\n").includes(`- Evidence: demo.guards.evidence/KI-1/${latest}`), `the section names this attempt under ${status} at ${why}`);
      } finally { s.done(); }
    }
  });
  // not vacuous: the guarded Status is reachable only once its own write has happened
  assert.deepEqual(guardedAt, [`after ${trace.length - 1}`], "guarded shows only after the last write");
});

// ---- P-8.6, a throw after the guarded write ----
// The test-only preload of the CLI test seam (honoured only when TLC_CMD is set). It stubs the runner as crashPreload does and wraps every
// fs function. Once the guarded Status write has happened (a rename onto the known-issues file whose text then reads `guarded`), it counts
// every later fs call (reads included) and every named step the recorder reports through its test seam. mode `trace` lists them in `file`.
// mode `inject` throws one error: `at` is "write" (right after the guarded rename returned), "fs:<n>" (instead of the n-th later fs call) or
// "step:<name>" (at that step). With `faultDemotion`, every later write that names the known-issues file also fails with EIO, so the
// recorder cannot demote. Each throw leaves a line starting "fired" in `file`.
function throwPreload(s, { mode, file, at = "", faultDemotion = false, reportThrow = false }) {
  const out = path.join(s.outside, `throw-${mode}-${at.replace(/\W/g, "_")}-${faultDemotion}-${reportThrow}.mjs`);
  fs.writeFileSync(out, `import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
if (process.env.TLC_CMD) {
  const mode = ${JSON.stringify(mode)};
  const file = ${JSON.stringify(file)};
  const AT = ${JSON.stringify(at)};
  const FAULT_DEMOTION = ${JSON.stringify(faultDemotion)};
  const REPORT_THROW = ${JSON.stringify(reportThrow)};
  const specs = ${JSON.stringify(s.specs)};
  const kiFile = specs + "/demo.known-issues.md";
  const append = fs.appendFileSync;
  const read = fs.readFileSync;
  const write = fs.writeFileSync;
  let busy = false;
  let armed = false;
  let fired = false;
  let calls = 0;
  const note = (line) => { busy = true; try { append(file, line + "\\n"); } finally { busy = false; } };
  const norm = (p) => String(p).replace(specs, "$SPECS").replace(/^.*?\\/outside\\/tmp(?=\\/)/, "$TMP").replace(/guard-model-[A-Za-z0-9]{6}/, "guard-model-COPY").replace(/\\d{8}T\\d{6}Z-\\d{3,}/g, (m) => (m === "20261101T000000Z-001" ? m : "<attempt>")).replace(/\\.tmp\\.\\d+$/, ".tmp.PID");
  const eio = () => Object.assign(new Error("EIO: injected after the guarded write"), { code: "EIO" });
  const fire = (what) => { fired = true; note("fired " + what); throw eio(); };
  const writes = /^(writeFile|rename|open|write|writev|unlink|rm|appendFile|copyFile|truncate)Sync$/;
  for (const name of Object.keys(fs)) {
    const f = fs[name];
    if (typeof f !== "function" || !/Sync$/.test(name)) continue;
    const wrapped = (...args) => {
      if (busy) return f(...args);
      const paths = args.filter((a) => typeof a === "string" && a.startsWith("/"));
      const desc = name.replace(/Sync$/, "") + " " + paths.map(norm).join(" -> ");
      if (armed) {
        if (FAULT_DEMOTION && fired && writes.test(name) && paths.some((p) => p.startsWith(kiFile))) { note("demotion fault " + desc); throw Object.assign(new Error("EIO: injected demotion fault"), { code: "EIO" }); }
        const n = calls++;
        if (mode === "trace") note("fs " + desc);
        else if (!fired && AT === "fs:" + n) { note("fs call " + desc); fire(AT); }
      }
      const r = f(...args);
      if (!armed && name === "renameSync" && String(args[1]) === kiFile) {
        busy = true;
        let text = "";
        try { text = read(kiFile, "utf8"); } finally { busy = false; }
        if (/\\| guarded \\d{4}-\\d{2}-\\d{2}/.test(text)) {
          armed = true;
          if (mode === "trace") note("write " + desc);
          else if (AT === "write") fire(AT);
        }
      }
      return r;
    };
    fs[name] = Object.assign(wrapped, f);
  }
  if (REPORT_THROW) {
    // the success report itself throws (a closed stdout, say): only the recorder's own pass line, printed after the guarded write
    const log = console.log;
    console.log = (...a) => {
      if (/^guard-record: KI-\\d+ pass; Status: guarded /.test(String(a[0]))) { note("fired report"); throw Object.assign(new Error("EPIPE: injected success report failure"), { code: "EPIPE" }); }
      return log(...a);
    };
  }
  globalThis[Symbol.for("spec-guard.record.step")] = (step) => {
    if (!armed) return;
    if (mode === "trace") note("step " + step);
    else if (!fired && AT === "step:" + step) fire(AT);
  };
  const spawnSync = cp.spawnSync;
  cp.spawnSync = (cmd, args, opts, ...more) => {
    if (cmd === "sh" && String(args?.[0]).endsWith("tlc-check.sh")) {
      const pin = args[1];
      const dir = opts.env.TLC_EVIDENCE_DIR;
      for (const run of ["normal", "witness", "broken"]) {
        write(dir + "/" + pin + "." + run + ".out", "stubbed " + run + " output\\n");
        write(dir + "/" + pin + "." + run + ".rc", "0\\n");
      }
      const lines = [
        "tlc-check: checker mode local",
        "tlc-check: checker jar sha256 " + "a".repeat(64) + " pinned yes tla2tools 1.7.4",
        "tlc-check: checker runtime openjdk version \\"21.0.1\\"",
        pin + ": evidence normal",
        pin + ": evidence witness",
        pin + ": evidence broken",
        pin + ": negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)",
        pin + ": holds",
      ];
      return { status: 0, signal: null, stdout: Buffer.from(lines.join("\\n") + "\\n"), stderr: Buffer.alloc(0), pid: 0, output: [], error: undefined };
    }
    return spawnSync(cmd, args, opts, ...more);
  };
  syncBuiltinESMExports();
}
`);
  return out;
}

test("P-8.6 a throw at every statement after the guarded write never leaves guarded over a non-pass, and a failed demotion leaves result.json alone", () => {
  // the clean run: the steps after the guarded write, found by tracing, never by a list of the recorder's statements
  const clean = sandbox();
  let trace;
  try {
    plantFailed(clean);
    const file = path.join(clean.outside, "after.trace");
    const r = clean.record("KI-1", clean.model("KI-1"), { node: ["--import", pathToFileURL(throwPreload(clean, { mode: "trace", file })).href] });
    assert.equal(r.rc, 0, r.err);
    assert.equal(clean.status("KI-1"), `guarded ${today()}`);
    trace = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  } finally { clean.done(); }
  assert.match(trace[0], /^write rename \$SPECS\/demo\.known-issues\.md\.tmp\.PID -> \$SPECS\/demo\.known-issues\.md$/, `the trace starts at the guarded write:\n${trace.join("\n")}`);
  const steps = trace.filter((l) => l.startsWith("step ")).map((l) => `step:${l.slice(5)}`);
  const fsCalls = trace.filter((l) => l.startsWith("fs "));
  assert.ok(steps.length >= 3, `the recorder reports its statements after the guarded write:\n${trace.join("\n")}`);
  const points = ["write", ...steps, ...fsCalls.map((_, n) => `fs:${n}`)];

  const outcomes = [];
  for (const at of points) {
    const s = sandbox();
    try {
      plantFailed(s);
      const marker = path.join(s.outside, "throw.marker");
      const r = s.record("KI-1", s.model("KI-1"), { node: ["--import", pathToFileURL(throwPreload(s, { mode: "inject", file: marker, at })).href] });
      const fired = fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : "";
      assert.match(fired, new RegExp(`fired ${at}\\n`), `the throw fired at ${at}; stderr: ${r.err}`);
      const status = s.status("KI-1");
      const result = s.result("KI-1");
      assert.notEqual(result.attempt, "20261101T000000Z-001", `this recording's attempt is the latest at ${at}`);
      assert.ok(!(status.startsWith("guarded ") && result.outcome !== "pass"), `Status ${status} over a ${result.outcome} result at ${at}; stderr: ${r.err}`);
      outcomes.push(`${at}: ${status} / ${result.outcome}`);
    } finally { s.done(); }
  }
  // not vacuous: a throw inside the recording (not in a swallowed lock release) really took the recovery path
  assert.ok(outcomes.some((o) => /^write: guard blocked .* \/ blocked$/.test(o)), `a throw right after the guarded write demotes first, then blocks result.json:\n${outcomes.join("\n")}`);
  // the steps after the guarded region has closed (the publication is done): a throw there leaves the committed credited pass alone
  for (const at of ["step:after-publication", "step:after-report"]) {
    assert.ok(outcomes.some((o) => o === `${at}: guarded ${today()} / pass`), `a throw at ${at}, outside the guarded region, leaves the pass:\n${outcomes.join("\n")}`);
  }

  // the demotion write itself fails: result.json is not rewritten to a non-pass, both errors are printed, the exit is nonzero
  for (const at of ["write", "step:after-guarded-write"]) {
    const s = sandbox();
    try {
      plantFailed(s);
      const marker = path.join(s.outside, "throw.marker");
      const r = s.record("KI-1", s.model("KI-1"), { node: ["--import", pathToFileURL(throwPreload(s, { mode: "inject", file: marker, at, faultDemotion: true })).href] });
      const fired = fs.readFileSync(marker, "utf8");
      assert.match(fired, new RegExp(`fired ${at}\\n`), `the throw fired at ${at}`);
      assert.match(fired, /demotion fault write|demotion fault rename/, `the demotion write was attempted and faulted at ${at}:\n${fired}`);
      assert.notEqual(r.rc, 0, `a nonzero exit at ${at}`);
      assert.match(r.err, /injected after the guarded write/, `the original error is printed at ${at}: ${r.err}`);
      assert.match(r.err, /injected demotion fault/, `the demotion error is printed at ${at}: ${r.err}`);
      assert.equal(s.result("KI-1").outcome, "pass", `result.json is still the credited pass at ${at}`);
      assert.equal(s.status("KI-1"), `guarded ${today()}`, `the Status still agrees with it at ${at}`);
    } finally { s.done(); }
  }
});

test("P-8.6 a throw from the success report, after the guarded write, leaves the credited pass: result.json, the section and the Status", () => {
  const s = sandbox();
  try {
    plantFailed(s);
    const marker = path.join(s.outside, "report.marker");
    const r = s.record("KI-1", s.model("KI-1"), { node: ["--import", pathToFileURL(throwPreload(s, { mode: "inject", file: marker, reportThrow: true })).href] });
    assert.equal(fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : "", "fired report\n", `the report throw fired; stderr: ${r.err}`);
    assert.notEqual(r.rc, 0, "a nonzero exit");
    assert.match(r.err, /injected success report failure/, `the error is printed: ${r.err}`);
    assert.doesNotMatch(r.err, /blocked|not rewritten|publication failed/, `no recovery ran: ${r.err}`);
    const result = s.result("KI-1");
    assert.notEqual(result.attempt, "20261101T000000Z-001", "this recording's attempt is the latest");
    assert.equal(result.outcome, "pass", "result.json keeps outcome pass");
    assert.equal(result.reason, "", "result.json keeps no reason");
    assert.equal(s.status("KI-1"), `guarded ${today()}`);
    assert.match(fs.readFileSync(path.join(s.specs, "demo.guards.md"), "utf8"), /- Current result: pass/, "the section reads pass");
    assert.doesNotMatch(fs.readFileSync(path.join(s.specs, "demo.guards.md"), "utf8"), /Current result: blocked/);
  } finally { s.done(); }
});

// ---- P-12.3, a stat or read fault on an existing guards.md ----
// Test-only preload (CLI seam, honoured only when TLC_CMD is set). It stubs nothing but the guards file's access: a stat error makes
// fs.existsSync answer false (what Node does with any stat error), and the one read of the file throws EACCES. A recorder that gates its
// read on existsSync never sees the read fault and replaces the file; one that reads directly and treats only ENOENT as absent reports it.
function guardsFaultPreload(s, marker) {
  const out = path.join(s.outside, "guards-fault.mjs");
  fs.writeFileSync(out, `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
if (process.env.TLC_CMD) {
  const guards = ${JSON.stringify(s.guardsFile)};
  const exists = fs.existsSync;
  const read = fs.readFileSync;
  let fired = false;
  fs.existsSync = (f) => (String(f) === guards ? false : exists(f));
  fs.readFileSync = (f, ...args) => {
    if (!fired && String(f) === guards) {
      fired = true;
      fs.appendFileSync(${JSON.stringify(marker)}, "read " + f + "\\n");
      throw Object.assign(new Error("EACCES: injected guards.md access fault"), { code: "EACCES" });
    }
    return read(f, ...args);
  };
  syncBuiltinESMExports();
}
`);
  return out;
}

test("P-12.3 a stat or read fault on an existing guards.md never replaces it with only the picked section", () => {
  const s = sandbox();
  try {
    s.guarded("KI-1");
    const neighbour = `${begin("KI-2")}\n## KI-2\n- Current result: pass\n${end("KI-2")}\n\n`;
    const before = `# Guards: demo\n\nA manual note the operator wrote.\n\n${neighbour}${PLANTED_SECTION("KI-1").replace("# Guards: demo\n\n", "")}`;
    fs.writeFileSync(s.guardsFile, before);
    const marker = path.join(s.outside, "guards-fault.marker");
    const r = s.record("KI-1", s.model("KI-1"), { node: ["--import", pathToFileURL(guardsFaultPreload(s, marker)).href] });
    assert.equal(fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : "", `read ${s.guardsFile}\n`, `the read fault fired; stderr: ${r.err}`);
    assert.equal(fs.readFileSync(s.guardsFile, "utf8"), before, "guards.md is byte-identical");
    assert.equal(r.rc, 2, r.err);
    assert.ok(r.err.includes("guard-record: not recorded: guards.md cannot be read: EACCES: injected guards.md access fault"), r.err);
    assert.deepEqual(s.attempts("KI-1"), ["20261101T000000Z-001"], "no attempt was recorded");
    assert.equal(s.status("KI-1"), BLOCKED_GUARDED(), "a guarded Status is still demoted");
  } finally { s.done(); }
});

// ---- P-8.6, recovery after a failed `guarded` rename ----
// Test-only preload (CLI seam). It stubs the runner as crashPreload does (a credited pass), fails the `guarded` Status rename once with
// EIO (the first rename onto the known-issues file whose temp text reads `guarded`), then numbers every later write. mode `trace` lists
// them in `file`; mode `crash` ends the process (137) before or after the write at `index`. With `failWithdrawal`, the first later
// rename onto the guards file also fails with EIO.
function recoveryPreload(s, { mode, file, index = -1, when = "before", expect = "", failWithdrawal = false }) {
  const out = path.join(s.outside, `recovery-${mode}-${index}-${when}-${failWithdrawal}.mjs`);
  fs.writeFileSync(out, `import cp from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
if (process.env.TLC_CMD) {
  const mode = ${JSON.stringify(mode)};
  const file = ${JSON.stringify(file)};
  const INDEX = ${JSON.stringify(index)};
  const WHEN = ${JSON.stringify(when)};
  const EXPECT = ${JSON.stringify(expect)};
  const FAIL_WITHDRAWAL = ${JSON.stringify(failWithdrawal)};
  const specs = ${JSON.stringify(s.specs)};
  const ki = ${JSON.stringify(s.kiFile)};
  const guards = ${JSON.stringify(s.guardsFile)};
  const append = fs.appendFileSync;
  const write = fs.writeFileSync;
  const read = fs.readFileSync;
  let busy = false;
  let failed = false;      // the guarded rename has failed
  let withdrawalFailed = false;
  let calls = 0;
  const norm = (p) => String(p).replace(specs, "$SPECS").replace(/^.*?\\/outside\\/tmp(?=\\/)/, "$TMP").replace(/guard-model-[A-Za-z0-9]{6}/, "guard-model-COPY").replace(/\\d{8}T\\d{6}Z-\\d{3,}/g, (m) => (m === "20261101T000000Z-001" ? m : "<attempt>")).replace(/\\.tmp\\.\\d+$/, ".tmp.PID");
  const WRITES = /^(writeFile|rename|mkdir|open|write|writev|unlink|rm|rmdir|appendFile|copyFile|cp|truncate|ftruncate|symlink|link|mkdtemp)Sync$/;
  const writes = (name, args) => {
    if (name !== "openSync") return true;
    const flags = args[1];
    return typeof flags === "string" ? /[wa+]/.test(flags) : typeof flags === "number" && (flags & 3) !== 0;
  };
  for (const name of Object.keys(fs)) {
    const f = fs[name];
    if (typeof f !== "function" || !WRITES.test(name)) continue;
    const op = name.replace(/Sync$/, "");
    const wrapped = (...args) => {
      const paths = args.filter((a) => typeof a === "string" && a.startsWith("/"));
      if (busy || !writes(name, args) || paths.some((p) => /\\.guards\\.lock$/.test(p))) return f(...args);
      if (!failed) {
        if (name === "renameSync" && String(args[1]) === ki && /\\| guarded /.test(read(args[0], "utf8"))) {
          failed = true;
          busy = true;
          try { append(file, "failed the guarded rename\\n"); } finally { busy = false; }
          throw Object.assign(new Error("EIO: injected guarded rename failure"), { code: "EIO" });
        }
        return f(...args);
      }
      if (FAIL_WITHDRAWAL && !withdrawalFailed && name === "renameSync" && String(args[1]) === guards) {
        withdrawalFailed = true;
        throw Object.assign(new Error("EIO: injected withdrawal failure"), { code: "EIO" });
      }
      const desc = op + " " + paths.map(norm).join(" -> ");
      const n = calls++;
      busy = true;
      try {
        if (mode === "trace") append(file, desc + "\\n");
        else if (n === INDEX) {
          if (desc !== EXPECT) append(file, "mismatch " + desc + "\\n");
          else if (WHEN === "before") { append(file, "crashed before " + desc + "\\n"); process.exit(137); }
        }
      } finally { busy = false; }
      const r = f(...args);
      if (mode === "crash" && n === INDEX && WHEN === "after" && desc === EXPECT) { append(file, "crashed after " + desc + "\\n"); process.exit(137); }
      return r;
    };
    fs[name] = Object.assign(wrapped, f);
  }
  const spawnSync = cp.spawnSync;
  cp.spawnSync = (cmd, args, opts, ...more) => {
    if (cmd === "sh" && String(args?.[0]).endsWith("tlc-check.sh")) {
      const pin = args[1];
      const dir = opts.env.TLC_EVIDENCE_DIR;
      for (const run of ["normal", "witness", "broken"]) {
        write(dir + "/" + pin + "." + run + ".out", "stubbed " + run + " output\\n");
        write(dir + "/" + pin + "." + run + ".rc", "0\\n");
      }
      const lines = [
        "tlc-check: checker mode local",
        "tlc-check: checker jar sha256 " + "a".repeat(64) + " pinned yes tla2tools 1.7.4",
        "tlc-check: checker runtime openjdk version \\"21.0.1\\"",
        pin + ": evidence normal",
        pin + ": evidence witness",
        pin + ": evidence broken",
        pin + ": negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)",
        pin + ": holds",
      ];
      return { status: 0, signal: null, stdout: Buffer.from(lines.join("\\n") + "\\n"), stderr: Buffer.alloc(0), pid: 0, output: [], error: undefined };
    }
    return spawnSync(cmd, args, opts, ...more);
  };
  syncBuiltinESMExports();
}
`);
  return out;
}

test("P-8.6 recovery withdraws the pass section before rewriting result.json, so a kill at any later write never shows pass over a non-pass attempt", () => {
  const RESULT_RENAME = /^rename \$SPECS\/demo\.guards\.evidence\/KI-1\/<attempt>\/result\.json\.tmp\.PID -> \$SPECS\/demo\.guards\.evidence\/KI-1\/<attempt>\/result\.json$/;
  const GUARDS_RENAME = "rename $SPECS/demo.guards.md.tmp.PID -> $SPECS/demo.guards.md";
  const preload = (s, opts) => ["--import", pathToFileURL(recoveryPreload(s, opts)).href];
  // the clean recovery: the trace of every write after the failed `guarded` rename
  const clean = sandbox();
  let trace;
  try {
    plantFailed(clean);
    const file = path.join(clean.outside, "recovery.trace");
    const r = clean.record("KI-1", clean.model("KI-1"), { node: preload(clean, { mode: "trace", file }) });
    assert.equal(r.rc, 2, r.err);
    assert.equal(clean.result("KI-1").outcome, "blocked", "the recovery saved this attempt as blocked");
    assert.doesNotMatch(clean.section("KI-1"), /^- Current result: pass$/m);
    trace = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    assert.equal(trace[0], "failed the guarded rename");
    trace = trace.slice(1);
  } finally { clean.done(); }
  const guardsAt = trace.indexOf(GUARDS_RENAME);
  const resultAt = trace.findIndex((l) => RESULT_RENAME.test(l));
  assert.ok(guardsAt >= 0 && resultAt >= 0, `the recovery writes both the section and result.json:\n${trace.join("\n")}`);
  assert.ok(guardsAt < resultAt, `the section is withdrawn before result.json is rewritten:\n${trace.join("\n")}`);

  // a kill before and after every write of the recovery; the section is checked on its own, whatever the Status says
  trace.forEach((desc, i) => {
    for (const when of ["before", "after"]) {
      const s = sandbox();
      try {
        plantFailed(s);
        const marker = path.join(s.outside, "recovery.marker");
        const r = s.record("KI-1", s.model("KI-1"), { node: preload(s, { mode: "crash", file: marker, index: i, when, expect: desc }) });
        const why = `a kill ${when} recovery write ${i} (${desc}); stderr: ${r.err}`;
        assert.equal(fs.readFileSync(marker, "utf8"), `failed the guarded rename\ncrashed ${when} ${desc}\n`, `the kill fired at ${why}`);
        assert.equal(r.rc, 137, `the process ended at ${why}`);
        const latest = s.attempts("KI-1").at(-1);
        const resultFile = path.join(s.evidenceRoot("KI-1"), latest, "result.json");
        assert.ok(fs.existsSync(resultFile), `result.json exists at ${why}`);
        const outcome = s.result("KI-1").outcome;
        if (outcome !== "pass") assert.doesNotMatch(s.section("KI-1"), /^- Current result: pass$/m, `the section shows pass over a ${outcome} latest attempt at ${why}`);
        assert.ok(!s.status("KI-1").startsWith("guarded "), `Status ${s.status("KI-1")} at ${why}`);
      } finally { s.done(); }
    }
  });
});

test("P-8.6 recovery whose section withdrawal fails leaves result.json as the credited pass, not rewritten as blocked", () => {
  const s = sandbox();
  try {
    plantFailed(s);
    const file = path.join(s.outside, "recovery.trace");
    const r = s.record("KI-1", s.model("KI-1"), { node: ["--import", pathToFileURL(recoveryPreload(s, { mode: "trace", file, failWithdrawal: true })).href] });
    assert.equal(r.rc, 2, r.err);
    assert.equal(s.result("KI-1").outcome, "pass", "result.json still holds the credited pass, consistent with the section");
    assert.match(s.section("KI-1"), /^- Current result: pass$/m);
    assert.ok(!s.status("KI-1").startsWith("guarded "), s.status("KI-1"));
    assert.match(r.err, /result\.json not rewritten: the pass section cannot be withdrawn first/);
  } finally { s.done(); }
});
