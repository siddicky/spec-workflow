// guard-record.mjs, the failure sweep of a recording of a guard with coverage (guard-lifecycle step 4). The failure invariant: after an
// injected error or kill at any point of such a recording, the Status is not `guarded` unless the latest readable attempt is a
// credited pass whose drift report had no finding.
//   - a stale recording (a covered edit committed after a credited pass) makes five writes, in this order: the write-ahead Status, the
//     write-ahead section, result.json, the final Status and the final section. A test-only preload fails exactly one of them with
//     EIO, once per case, and leaves a marker file naming the write it failed, so each case proves its injection fired;
//   - a no-drift recording is killed (SIGKILL, the recorder's process group) while the fake checker runs;
//   - one uninjected control: the stale recording completes, exit 4, Status `guard stale`, and its writes are exactly the five above.
//
// Sandbox (under os.tmpdir()): <root>/repo is a git repository. Commit S holds src/a.js (function f, lines 3-5) and .claude/specs (the
// spec and the known-issues file); the model dir (fixtures/tlc/checkout plus Coverage.json synced at S) stays uncommitted. A credited
// pass that recorded the coverage of f with no drift is planted as a result.json fixture, with its pass section and the Status
// `guarded 2026-11-01`. <root>/outside holds the tracker (final head S), the fake checker wrapper and TMPDIR.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { orderAttempts } from "../../skills/spec-guard/scripts/guard-record.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
const FX = path.join(TD, "fixtures/tlc");
const CAPTURED = path.join(FX, "captured");
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];

const A_JS = ["// module a", "// helpers below", "function f() {", "  state.status = 1;", "}", ""].join("\n");
const F_SHA = crypto.createHash("sha256").update(A_JS.split("\n").slice(2, 5).join("\n")).digest("hex");
const PLANTED = "20261101T000000Z-001";
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-1 | plan F-011 | a retry after a timeout | two charges | send the same key | guarded 2026-11-01 |",
  "",
].join("\n");
const PASS_SECTION = "# Guards: demo\n\n<!-- guard:KI-1:begin -->\n## KI-1\n- Current result: pass\n<!-- guard:KI-1:end -->\n\n";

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

function sandbox({ drift }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-stale-sequences-")));
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  const specs = path.join(repo, ".claude/specs");
  fs.mkdirSync(path.join(outside, "tmp"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(repo, "src/a.js"), A_JS);
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), KI_FILE);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "S");
  const S = git(repo, "rev-parse", "HEAD");
  const model = path.join(specs, "demo.guards/KI-1");
  fs.mkdirSync(model, { recursive: true });
  for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(model, f));
  fs.writeFileSync(path.join(model, "Coverage.json"), JSON.stringify({
    schema_version: 1,
    repos: { repo: { synced: S } },
    items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5] }],
    writers: [{ repo: "repo", pattern: "state\\.status =" }],
  }, null, 2));
  const evidenceRoot = path.join(specs, "demo.guards.evidence", "KI-1");
  fs.mkdirSync(path.join(evidenceRoot, PLANTED), { recursive: true });
  fs.writeFileSync(path.join(evidenceRoot, PLANTED, "result.json"), JSON.stringify({
    schema_version: 1, entry: "KI-1", slug: "demo", attempt: PLANTED, date: "2026-11-01", outcome: "pass", reason: "", fix_slug: "demo-ki-1", bound_by: "build",
    repos: [{ alias: null, path: repo, build_head: S, head: S, specs_changes: [], dirty_outside_specs: false }],
    model_digest: "ccc", configs: { "Normal.cfg": "ddd" },
    coverage: {
      repos: { repo: { synced: S, head: S } },
      items: [{ repo: "repo", path: "src/a.js", symbol: "f", synced_sha256: F_SHA, head_sha256: F_SHA, head_path: "src/a.js", head_line: 3, drift: null }],
      report: [], new_writers: [],
    },
    checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" },
    // the checkout fixture's property as T-5's approval check reads it: Property.md's sha256 and the rule's definition hash
    property: {
      sha256: sha(fs.readFileSync(path.join(FX, "checkout/Property.md"))), sentence: "One charge at most.",
      rules: [{ name: "AtMostOneCharge", definition: "AtMostOneCharge == charges <= 1", definition_sha256: sha("AtMostOneCharge == charges <= 1") }],
    },
  }, null, 2));
  const guardsFile = path.join(specs, "demo.guards.md");
  fs.writeFileSync(guardsFile, PASS_SECTION);
  if (drift) {
    fs.writeFileSync(path.join(repo, "src/a.js"), A_JS.replace("state.status = 1;", "state.status = 2;"));
    git(repo, "commit", "-q", "-am", "edit f");
  }
  const tracker = path.join(outside, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({ kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: S }));
  const log = path.join(outside, "calls.log");
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(wrapper, WRAPPER(log), { mode: 0o755 });
  const map = path.join(outside, "replay.map");
  fs.writeFileSync(map, `${PASS.join("\n")}\n`);
  const env = (extra = {}) => {
    const e = { ...process.env, TMPDIR: path.join(outside, "tmp"), TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, REPLAY_MAP: map };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
    return { ...e, ...extra };
  };
  const args = [RECORD, specs, "demo", "KI-1", model, tracker, "--check"];
  const record = (node = []) => {
    const r = spawnSync("node", [...node, ...args], { encoding: "utf8", env: env() });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const kiFile = path.join(specs, "demo.known-issues.md");
  const status = () => /\| ([^|]*) \|$/.exec(fs.readFileSync(kiFile, "utf8").split("\n").find((l) => l.startsWith("| KI-1 |")))[1];
  const guards = () => fs.readFileSync(guardsFile, "utf8");
  const attempts = () => orderAttempts(fs.readdirSync(evidenceRoot));
  // every attempt whose result.json reads, in order
  const readable = () => attempts().flatMap((a) => {
    try { return [JSON.parse(fs.readFileSync(path.join(evidenceRoot, a, "result.json"), "utf8"))]; } catch { return []; }
  });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  return { root, repo, outside, specs, model, kiFile, guardsFile, evidenceRoot, args, env, record, status, guards, attempts, readable, calls, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// The failure invariant: the Status reads `guarded` only when the latest readable attempt is a credited pass whose drift report had no
// finding. (The planted pass is one: an injection before the first write leaves it the latest.)
function assertInvariant(s, label) {
  const latest = s.readable().at(-1);
  const credited = latest?.outcome === "pass" && latest.checker?.pinned === true && Array.isArray(latest.coverage?.report) && latest.coverage.report.length === 0;
  if (!credited) assert.ok(!s.status().startsWith("guarded"), `${label}: Status ${s.status()} over a latest attempt ${latest?.attempt} ${latest?.outcome}`);
}

// A test-only preload: classifies every fs.writeFileSync of the recording as a write of the known-issues file (its temp file), of the
// guards file (its temp file) or of this attempt's result.json, and appends each to `trace`; with `fail` = [kind, n] it throws EIO
// from the n-th write of that kind (1-based), once, after appending `fired <kind> <n>` to `marker`.
function writesPreload(s, { trace, fail = null, marker }) {
  const file = path.join(s.outside, `writes-${fail ? fail.join("-") : "trace"}.mjs`);
  fs.writeFileSync(file, `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const ki = ${JSON.stringify(s.kiFile)} + ".tmp.";
const guards = ${JSON.stringify(s.guardsFile)} + ".tmp.";
const entry = ${JSON.stringify(s.evidenceRoot)} + "/";
const fail = ${JSON.stringify(fail)};
const orig = { write: fs.writeFileSync, append: fs.appendFileSync };
const seen = {};
let busy = false;
fs.writeFileSync = (p, ...rest) => {
  if (busy) return orig.write(p, ...rest);
  const f = String(p);
  const kind = f.startsWith(ki) ? "ki" : f.startsWith(guards) ? "guards" : f.startsWith(entry) && f.endsWith("/result.json") ? "result" : null;
  if (kind) {
    seen[kind] = (seen[kind] ?? 0) + 1;
    busy = true;
    try { orig.append(${JSON.stringify(trace)}, kind + "\\n"); } finally { busy = false; }
    if (fail && fail[0] === kind && fail[1] === seen[kind]) {
      busy = true;
      try { orig.append(${JSON.stringify(marker ?? "")}, "fired " + kind + " " + seen[kind] + "\\n"); } finally { busy = false; }
      throw Object.assign(new Error("EIO: injected i/o error at " + kind + " write " + seen[kind]), { code: "EIO" });
    }
  }
  return orig.write(p, ...rest);
};
syncBuiltinESMExports();
`);
  return ["--import", pathToFileURL(file).href];
}

const STALE_REASON = "covered code changed: changed f src/a.js:3";

test("control: an uninjected stale recording writes the Status, the section, result.json, the Status and the section, and ends guard stale", (t) => {
  const s = sandbox({ drift: true });
  t.after(s.done);
  const trace = path.join(s.outside, "trace.txt");
  const r = s.record(writesPreload(s, { trace }));
  assert.equal(r.rc, 4, r.err);
  assert.deepEqual(fs.readFileSync(trace, "utf8").split("\n").filter(Boolean), ["ki", "guards", "result", "ki", "guards"]);
  const latest = s.readable().at(-1);
  assert.equal(latest.outcome, "stale");
  assert.equal(latest.reason, STALE_REASON);
  assert.deepEqual(s.calls(), [], "the checker was not run");
  assert.equal(s.status(), `guard stale ${today()} (last pass 2026-11-01)`);
  assert.match(s.guards(), /^- Current result: stale$/m);
  assert.doesNotMatch(s.guards(), /^- Current result: pass$/m);
  assertInvariant(s, "control");
});

// each write of a stale recording, failed once: [kind, n], what the Status reads afterwards, and whether an attempt was saved
const INJECTIONS = [
  ["the write-ahead Status", ["ki", 1], { status: () => "guarded 2026-11-01", attempt: false }],
  ["the write-ahead section", ["guards", 1], { status: () => `guard blocked ${today()} (last pass 2026-11-01)`, attempt: false }],
  ["result.json", ["result", 1], { status: () => `guard blocked ${today()} (last pass 2026-11-01)`, attempt: true }],
  ["the final Status", ["ki", 2], { status: () => `guard blocked ${today()} (last pass 2026-11-01)`, attempt: true }],
  ["the final section", ["guards", 2], { status: () => `guard stale ${today()} (last pass 2026-11-01)`, attempt: true }],
];

for (const [name, fail, want] of INJECTIONS) {
  test(`a failed write of ${name} in a stale recording leaves no guarded Status over a non-pass`, (t) => {
    const s = sandbox({ drift: true });
    t.after(s.done);
    const trace = path.join(s.outside, "trace.txt");
    const marker = path.join(s.outside, "fired.marker");
    const r = s.record(writesPreload(s, { trace, fail, marker }));
    assert.equal(fs.readFileSync(marker, "utf8"), `fired ${fail[0]} ${fail[1]}\n`, `the injection fired: ${r.err}`);
    assert.equal(r.rc, 2, r.err);
    assert.deepEqual(s.calls(), [], "the checker was not run");
    assertInvariant(s, name);
    assert.equal(s.status(), want.status(), r.err);
    if (want.attempt) {
      assert.equal(s.attempts().length, 2);
      const latest = s.readable().at(-1);
      assert.notEqual(latest.attempt, PLANTED, "this attempt's result.json was saved");
      assert.equal(latest.outcome, "blocked");
      assert.match(latest.reason, /injected i\/o error/);
      assert.ok(latest.reason.includes(STALE_REASON), latest.reason);
      assert.doesNotMatch(s.guards(), /^- Current result: pass$/m);
      assert.match(s.guards(), /^- Current result: blocked$/m);
    } else {
      assert.match(r.err, /guard-record: not recorded: .*injected i\/o error/);
      assert.deepEqual(s.attempts(), [PLANTED], "no attempt dir");
    }
  });
}

test("a no-drift recording killed (SIGKILL) while the checker runs leaves no guarded Status and no pass section", async (t) => {
  const s = sandbox({ drift: false });
  t.after(s.done);
  const started = path.join(s.outside, "runner-started");
  const slow = path.join(s.outside, "slow-checker.sh");
  fs.writeFileSync(slow, `#!/bin/sh\nprintf x > ${JSON.stringify(started)}\nexec sleep 60\n`, { mode: 0o755 });
  const child = spawn("node", s.args, { env: s.env({ TLC_CMD: slow }), stdio: "ignore", detached: true });
  const closed = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
  try {
    const deadline = Date.now() + 15000;
    while (!fs.existsSync(started) && Date.now() < deadline) await delay(20);
    assert.ok(fs.existsSync(started), "the checker is running: the no-drift recording reached it, so the kill lands during its run");
  } finally {
    try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone already */ }   // the recorder and its runner
  }
  assert.equal((await closed).signal, "SIGKILL");
  assertInvariant(s, "killed");
  assert.equal(s.status(), `guard blocked ${today()} (last pass 2026-11-01)`);
  assert.doesNotMatch(s.guards(), /^- Current result: pass$/m);
  assert.match(s.guards(), /^- Current result: blocked$/m);
  assert.equal(s.attempts().length, 2, "the planted pass and the interrupted attempt's dir");
});
