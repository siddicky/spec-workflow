// guard-record.mjs, revision vectors (guard-lifecycle step 4, AC-3, pins P-3.1 to P-3.4): a guard covering two repos of a workspace
// records the synced revision, the HEAD and the covered hashes per repo alias, commit-bound (`--commit <alias>=<sha>`) and
// tracker-bound (the tracker's final heads) alike; a change to covered code in one repo makes the guard `stale` and the section
// names that repo, and shows both revisions.
//
// Sandbox (under os.tmpdir()): <root>/ws is a workspace (.spec-workspace.json) whose children <root>/ws/api and <root>/ws/web are git
// repositories, discovered as the aliases api and web. api holds src/pay.js (function charge, lines 2-4) and .claude/specs (the
// approved spec and the known-issues file), committed as A; web holds src/ui.js (function render, lines 3-5), committed as W. The two
// covered bodies differ, so a swapped alias fails. The model dir (a copy of fixtures/tlc/checkout plus Coverage.json synced at A and W)
// stays uncommitted under api/.claude/specs. <root>/outside holds the tracker, the fake checker wrapper (calls.log) and TMPDIR.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { orderAttempts } from "../../skills/spec-guard/scripts/guard-record.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
const FX = path.join(TD, "fixtures/tlc");
const CAPTURED = path.join(FX, "captured");
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];

const PAY = ["// pay", "function charge(amount) {", "  return amount * 2;", "}", ""].join("\n");
const UI = ["// ui", "// view", "function render(view) {", "  return \"<\" + view + \">\";", "}", ""].join("\n");
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
const CHARGE_SHA = sha(PAY.split("\n").slice(1, 4).join("\n"));
const RENDER_SHA = sha(UI.split("\n").slice(2, 5).join("\n"));

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-1 | plan F-011 | a retry after a timeout | two charges | send the same key | open |",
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

function initRepo(dir, files) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "initial");
  return git(dir, "rev-parse", "HEAD");
}

function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-revision-vectors-")));
  const ws = path.join(root, "ws");
  const api = path.join(ws, "api");
  const web = path.join(ws, "web");
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(outside, "tmp"), { recursive: true });
  fs.mkdirSync(api, { recursive: true });
  fs.mkdirSync(web, { recursive: true });
  fs.writeFileSync(path.join(ws, ".spec-workspace.json"), JSON.stringify({ id: "demo", repos: {} }));
  const A = initRepo(api, {
    "src/pay.js": PAY,
    ".claude/specs/demo.md": "# Spec: demo\n> Status: APPROVED by user on 2026-12-01\n\nBody.\n",
    ".claude/specs/demo.known-issues.md": KI_FILE,
  });
  const W = initRepo(web, { "src/ui.js": UI });
  const specs = path.join(api, ".claude/specs");
  const model = path.join(specs, "demo.guards/KI-1");
  const coverage = (over = {}) => ({
    schema_version: 1,
    repos: { api: { synced: A }, web: { synced: W } },
    items: [
      { repo: "api", path: "src/pay.js", symbol: "charge", definition: "^function charge\\(", lines: [2, 4] },
      { repo: "web", path: "src/ui.js", symbol: "render", definition: "^function render\\(", lines: [3, 5] },
    ],
    ...over,
  });
  const writeModel = (cov = coverage()) => {
    fs.rmSync(model, { recursive: true, force: true });
    fs.mkdirSync(model, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(model, f));
    fs.writeFileSync(path.join(model, "Coverage.json"), `${JSON.stringify(cov, null, 2)}\n`);
  };
  writeModel();
  const log = path.join(outside, "calls.log");
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(wrapper, WRAPPER(log), { mode: 0o755 });
  const map = path.join(outside, "replay.map");
  fs.writeFileSync(map, `${PASS.join("\n")}\n`);
  const env = () => {
    const e = { ...process.env, TMPDIR: path.join(outside, "tmp"), TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, REPLAY_MAP: map };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
    return e;
  };
  const record = (args) => {
    const r = spawnSync("node", [RECORD, specs, "demo", "KI-1", model, ...args], { encoding: "utf8", env: env(), cwd: outside });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const commit = (repo, file, text) => {
    fs.writeFileSync(path.join(repo, file), text);
    git(repo, "add", "-A", "src");
    git(repo, "commit", "-q", "-m", `edit ${file}`);
    return git(repo, "rev-parse", "HEAD");
  };
  const head = (repo) => git(repo, "rev-parse", "HEAD");
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  const evidenceRoot = path.join(specs, "demo.guards.evidence", "KI-1");
  const attempts = () => (fs.existsSync(evidenceRoot) ? orderAttempts(fs.readdirSync(evidenceRoot)) : []);
  const result = (a = attempts().at(-1)) => JSON.parse(fs.readFileSync(path.join(evidenceRoot, a, "result.json"), "utf8"));
  const kiFile = path.join(specs, "demo.known-issues.md");
  const status = () => /\| ([^|]*) \|$/.exec(fs.readFileSync(kiFile, "utf8").split("\n").find((l) => l.startsWith("| KI-1 |")))[1];
  const setStatus = (text) => fs.writeFileSync(kiFile, fs.readFileSync(kiFile, "utf8").replace(/^(\| KI-1 \|.*\| )[^|]*( \|)$/m, `$1${text}$2`));
  const section = () => fs.readFileSync(path.join(specs, "demo.guards.md"), "utf8").split("\n");
  return { root, ws, api, web, outside, specs, model, A, W, coverage, writeModel, record, commit, head, calls, evidenceRoot, attempts, result, status, setStatus, section, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// the per-alias coverage of a recording with nothing drifted: synced and head per repo, each item's hashes the test's own
function assertVector(s, res, { apiHead, webHead }) {
  assert.deepEqual(res.coverage.repos, { api: { synced: s.A, head: apiHead }, web: { synced: s.W, head: webHead } });
  assert.deepEqual(res.coverage.items, [
    { repo: "api", path: "src/pay.js", symbol: "charge", synced_sha256: CHARGE_SHA, head_sha256: CHARGE_SHA, head_path: "src/pay.js", head_line: 2, drift: null },
    { repo: "web", path: "src/ui.js", symbol: "render", synced_sha256: RENDER_SHA, head_sha256: RENDER_SHA, head_path: "src/ui.js", head_line: 3, drift: null },
  ]);
  assert.notEqual(CHARGE_SHA, RENDER_SHA);
  assert.deepEqual(res.coverage.report, []);
  const sec = s.section();
  const at = sec.indexOf("- Coverage:");
  assert.deepEqual(sec.slice(at, at + 5), [
    "- Coverage:",
    `  - api synced ${s.A.slice(0, 8)} HEAD ${apiHead.slice(0, 8)}`,
    `  - web synced ${s.W.slice(0, 8)} HEAD ${webHead.slice(0, 8)}`,
    "  - api src/pay.js:2 charge current",
    "  - web src/ui.js:3 render current",
  ]);
}

test("P-3.1 a commit-bound recording of two repos records the synced revision, HEAD and covered hashes per alias", (t) => {
  const s = sandbox();
  t.after(s.done);
  const r = s.record(["--commit", `api=${s.A}`, "--commit", `web=${s.W}`]);
  assert.equal(r.rc, 2, r.err);   // the fake checker is never credited
  assert.match(r.err, /^guard-record: KI-1 blocked: unpinned checker$/m);
  assert.equal(s.calls().length, 3, "no drift: the checker ran");
  const res = s.result();
  assert.equal(res.bound_by, "commit");
  assertVector(s, res, { apiHead: s.A, webHead: s.W });
});

test("P-3.2 after a pass, a change to web's covered function only: --check is stale, naming the web item, with api current", (t) => {
  const s = sandbox();
  t.after(s.done);
  // a credited pass of both repos, planted as a result.json fixture (no test can run the pinned jar)
  const planted = "20261101T000000Z-001";
  fs.mkdirSync(path.join(s.evidenceRoot, planted), { recursive: true });
  fs.writeFileSync(path.join(s.evidenceRoot, planted, "result.json"), JSON.stringify({
    schema_version: 1, entry: "KI-1", slug: "demo", attempt: planted, date: "2026-11-01", outcome: "pass", reason: "", fix_slug: "demo-ki-1", bound_by: "commit",
    repos: [
      { alias: "api", path: s.api, build_head: s.A, head: s.A, specs_changes: [], dirty_outside_specs: false },
      { alias: "web", path: s.web, build_head: s.W, head: s.W, specs_changes: [], dirty_outside_specs: false },
    ],
    model_digest: "ccc", configs: { "Normal.cfg": "ddd" },
    coverage: {
      repos: { api: { synced: s.A, head: s.A }, web: { synced: s.W, head: s.W } },
      items: [
        { repo: "api", path: "src/pay.js", symbol: "charge", synced_sha256: CHARGE_SHA, head_sha256: CHARGE_SHA, head_path: "src/pay.js", head_line: 2, drift: null },
        { repo: "web", path: "src/ui.js", symbol: "render", synced_sha256: RENDER_SHA, head_sha256: RENDER_SHA, head_path: "src/ui.js", head_line: 3, drift: null },
      ],
      report: [], new_writers: [],
    },
    checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" },
    property: { sha256: "fff", sentence: "One charge at most.", rules: [] },
  }, null, 2));
  s.setStatus("guarded 2026-11-01");
  const W2 = s.commit(s.web, "src/ui.js", UI.replace("\"<\" + view + \">\"", "\"[\" + view + \"]\""));
  const r = s.record(["--check", "--commit", `api=${s.A}`, "--commit", `web=${s.W}`]);
  assert.equal(r.rc, 4, r.err);
  assert.match(r.out, /^guard-record: KI-1 stale; /m);
  assert.deepEqual(s.calls(), [], "the checker was not run");
  const res = s.result();
  assert.equal(res.outcome, "stale");
  assert.equal(res.reason, "covered code changed: changed render src/ui.js:3");
  assert.deepEqual(res.coverage.items.map((i) => [i.repo, i.drift]), [["api", null], ["web", "changed"]]);
  assert.deepEqual(res.coverage.repos, { api: { synced: s.A, head: s.A }, web: { synced: s.W, head: W2 } });
  assert.equal(s.status(), `guard stale ${today()} (last pass 2026-11-01)`);
  const sec = s.section();
  assert.ok(sec.includes("- Current result: stale"));
  assert.ok(sec.includes("  - web src/ui.js:3 render changed"), sec.join("\n"));
  assert.ok(sec.includes("  - api src/pay.js:2 charge current"));
  assert.ok(sec.includes(`  - api synced ${s.A.slice(0, 8)} HEAD ${s.A.slice(0, 8)}`));
  assert.ok(sec.includes(`  - web synced ${s.W.slice(0, 8)} HEAD ${W2.slice(0, 8)}`));
  assert.ok(sec.includes(`  - ${planted} pass stale`));
});

test("P-3.3 the same two repos recorded tracker-bound: synced at A and W, HEAD each repo's HEAD, build heads the tracker's final heads", (t) => {
  const s = sandbox();
  t.after(s.done);
  // later commits that leave the covered functions as they are: the build's final heads, then one more commit each (HEAD)
  const A2 = s.commit(s.api, "src/other.js", "// other\n");
  const W2 = s.commit(s.web, "src/other.js", "// other\n");
  const A3 = s.commit(s.api, "src/more.js", "// more\n");
  const W3 = s.commit(s.web, "src/more.js", "// more\n");
  const tracker = path.join(s.outside, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement", slug: "demo", status: "closed", outcome: "complete",
    repos: { api: { path: s.api }, web: { path: s.web } }, final_heads: { api: A2, web: W2 },
  }));
  const r = s.record([tracker]);
  assert.equal(r.rc, 2, r.err);
  assert.match(r.err, /^guard-record: KI-1 blocked: unpinned checker$/m);
  const res = s.result();
  assert.equal(res.bound_by, "build");
  assert.deepEqual(res.repos.map((m) => [m.alias, m.build_head, m.head]), [["api", A2, A3], ["web", W2, W3]]);
  assertVector(s, res, { apiHead: A3, webHead: W3 });
});

test("P-3.4 repos.web.synced set to a commit that exists only in api: blocked, the checker not run", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.writeModel(s.coverage({ repos: { api: { synced: s.A }, web: { synced: s.A } } }));
  const r = s.record(["--commit", `api=${s.A}`, "--commit", `web=${s.W}`]);
  assert.equal(r.rc, 2, r.err);
  const res = s.result();
  assert.equal(res.outcome, "blocked");
  assert.equal(res.reason, `Coverage.json repos.web.synced ${s.A.slice(0, 8)} is not a commit of web`);
  assert.deepEqual(s.calls(), []);
  assert.deepEqual(fs.readdirSync(path.join(s.evidenceRoot, s.attempts().at(-1))), ["result.json"]);
});
