// guard-record.mjs, commit-bound recording (guard-lifecycle step 3): `--commit <sha>` or `--commit <alias>=<sha>` in place of the
// tracker file. No tracker file is read; the spec must be approved and each commit an ancestor of its repo's HEAD. Every refusal
// exits 3 and writes nothing. The checker is the fake TLC of the runner's contract suite, behind a wrapper (as in
// guard-record-evidence.test.mjs).
//
// Sandbox layout: <root>/ws is a workspace (.spec-workspace.json) whose child <root>/ws/repo is a git repository (commit A, then
// commit B, HEAD), holding .claude/specs with the spec, the known-issues file and demo.guards/KI-1; <root>/outside holds the
// tracker JSON (unless the case runs without one), the checker wrapper and TMPDIR.
// The two-repo cases add a sibling repository <root>/ws/web (commit A, then B) that the workspace resolver discovers as alias web.
// Every refusal case first plants a published demo.guards.md (a KI-1 section) and checks it stays byte-identical.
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

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-1 | plan F-011 | a retry after a timeout | two charges | send the same key | open |",
  "",
].join("\n");
const SPEC = (status) => `# Spec: demo\n> Status: ${status}\n\nBody.\n`;
const APPROVED = "APPROVED by user on 2026-12-01";

const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

// a repo with src/app.txt (and, when specs, the spec, known-issues file and model dir) in commit A, src/app.txt changed in B
function initRepo(dir, { specs = true, spec = SPEC(APPROVED) } = {}) {
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src/app.txt"), "one\n");
  if (specs) {
    const s = path.join(dir, ".claude/specs");
    fs.mkdirSync(path.join(s, "demo.guards/KI-1"), { recursive: true });
    fs.writeFileSync(path.join(s, "demo.known-issues.md"), KI_FILE);
    if (spec !== null) fs.writeFileSync(path.join(s, "demo.md"), spec);
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(s, "demo.guards/KI-1", f));
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "A");
  const A = git(dir, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(dir, "src/app.txt"), "two\n");
  git(dir, "commit", "-q", "-am", "B");
  return { A, B: git(dir, "rev-parse", "HEAD") };
}

const WRAPPER = `#!/bin/sh
cp "$REPLAY_MAP" replay.map
exec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"
`;

function sandbox(opts = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-commit-bound-")));
  const ws = path.join(root, "ws");
  const repo = path.join(ws, "repo");
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(outside, "tmp"), { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(ws, ".spec-workspace.json"), JSON.stringify({ id: "demo", repos: {} }));
  const { A, B } = initRepo(repo, opts);
  const specs = path.join(repo, ".claude/specs");
  const model = path.join(specs, "demo.guards/KI-1");
  const tracker = path.join(outside, "tracker.json");
  // opts.tracker === false: no tracker file anywhere in the sandbox (the bare --commit case of P-11.1)
  if (opts.tracker !== false) fs.writeFileSync(tracker, JSON.stringify({ kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: A }));
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(wrapper, WRAPPER, { mode: 0o755 });
  const map = path.join(outside, "replay.map");
  fs.writeFileSync(map, PASS.join("\n") + "\n");
  const env = () => {
    const e = { ...process.env, TMPDIR: path.join(outside, "tmp"), TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, REPLAY_MAP: map };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
    return e;
  };
  const record = (args, { specsDir = specs, cwd = outside } = {}) => {
    const r = spawnSync("node", [RECORD, specsDir, "demo", "KI-1", model, ...args], { encoding: "utf8", env: env(), cwd });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const evidenceRoot = path.join(specs, "demo.guards.evidence", "KI-1");
  const attempts = () => (fs.existsSync(evidenceRoot) ? orderAttempts(fs.readdirSync(evidenceRoot)) : []);
  const result = (a = attempts().at(-1)) => JSON.parse(fs.readFileSync(path.join(evidenceRoot, a, "result.json"), "utf8"));
  // every file under specs (and the lock's absence): what a refusal must leave byte-identical
  const snapshot = () => {
    const out = {};
    const walk = (dir, rel = "") => {
      for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
        const p = path.join(rel, e.name);
        if (e.isDirectory()) walk(dir, p);
        else out[p] = fs.readFileSync(path.join(dir, p)).toString("base64");
      }
    };
    walk(specs);
    return out;
  };
  return { root, ws, repo, outside, specs, model, A, B, tracker, record, attempts, result, snapshot, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// a recording made: the fake checker runs under TLC_CMD (custom mode), which is never credited, so every attempt here is blocked
// with the unpinned checker and exits 2; anything else (a refusal, a revision reason) fails
function assertRecorded(r) {
  assert.equal(r.rc, 2, r.err);
  assert.match(r.err, /^guard-record: KI-1 blocked: unpinned checker$/m, r.err);
}

// An existing published guards file (a KI-1 section between its markers, as the recorder renders one), planted before a refusal so
// a refusal that truncated, rewrote or deleted the published section would be seen (P-11.2: the guards file stays byte-identical).
const PLANTED_GUARDS = [
  "# Guards: demo",
  "Rules checked after the build closed complete, one section per known issue. Written by the guard stage; each re-run replaces its own section, found by the guard markers around it.",
  "",
  "<!-- guard:KI-1:begin -->",
  "## KI-1",
  "- Entry: KI-1",
  "- Property: a retried charge is charged once",
  "- Rule: Charges <= 1",
  "- Bounds:",
  "  - `Retries <= 2`",
  "- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness",
  "- Current result: blocked",
  "- Reason: unpinned checker",
  "- Date: 2026-12-01",
  "- Evidence: demo.guards.evidence/KI-1/2026-12-01T00-00-00Z-1",
  "<!-- guard:KI-1:end -->",
  "",
].join("\n");

function plantGuards(specs) {
  const guards = path.join(specs, "demo.guards.md");
  if (!fs.existsSync(guards)) fs.writeFileSync(guards, PLANTED_GUARDS);
}

// a refusal: exit 3, the given message, and nothing written (no attempt dir, every specs file byte-identical, the planted guards
// file and the known-issues file byte for byte as before, no lock)
function assertRefused(s, args, message, opts) {
  plantGuards(s.specs);
  const guards = path.join(s.specs, "demo.guards.md");
  const knownIssues = path.join(s.specs, "demo.known-issues.md");
  const guardsBefore = fs.readFileSync(guards);
  const kiBefore = fs.readFileSync(knownIssues);
  assert.ok(guardsBefore.length > 0);
  const before = s.snapshot();
  const r = s.record(args, opts);
  assert.equal(r.rc, 3, `exit ${r.rc}: ${r.err}`);
  assert.ok(r.err.includes(`guard-record: refused: ${message}`), r.err);
  assert.deepEqual(s.attempts(), []);
  assert.deepEqual(s.snapshot(), before);
  assert.ok(fs.existsSync(guards), "a refusal must not delete the guards file");
  assert.deepEqual(fs.readFileSync(guards), guardsBefore);
  assert.deepEqual(fs.readFileSync(knownIssues), kiBefore);
  assert.equal(fs.existsSync(path.join(s.specs, "demo.guards.lock")), false);
}

test("P-11.1 --commit <C> records an attempt bound to the full commit with no tracker file", (t) => {
  const s = sandbox({ tracker: false });
  t.after(s.done);
  // no tracker file anywhere under the sandbox root (the recorder's cwd, the workspace, the repo and its specs dir included)
  const trackers = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/tracker/i.test(e.name)) trackers.push(p);
    }
  };
  walk(s.root);
  assert.deepEqual(trackers, []);
  assert.equal(fs.existsSync(s.tracker), false);
  const r = s.record(["--commit", s.A.slice(0, 10)]);
  assertRecorded(r);
  assert.equal(s.attempts().length, 1);
  const res = s.result();
  assert.equal(res.outcome, "blocked");
  assert.equal(res.reason, "unpinned checker");
  assert.equal(res.bound_by, "commit");
  assert.equal(res.repos.length, 1);
  assert.equal(res.repos[0].alias, null);
  assert.equal(res.repos[0].path, s.repo);
  assert.equal(res.repos[0].build_head, s.A);
  assert.equal(res.repos[0].head, s.B);
});

test("P-11.1 a tracker-bound recording records bound_by build", (t) => {
  const s = sandbox();
  t.after(s.done);
  const r = s.record([s.tracker]);
  assertRecorded(r);
  assert.equal(s.result().bound_by, "build");
});

test("P-11.1 options may come before the commit and the fix slug; --check, --approve-property and --run-replay", (t) => {
  const s = sandbox();
  t.after(s.done);
  // --check needs coverage (P-2.4): a committed function f in src/fn.js, and a Coverage.json over it synced at that commit
  fs.writeFileSync(path.join(s.repo, "src/fn.js"), ["// fn", "function f() {", "  return 1;", "}", ""].join("\n"));
  git(s.repo, "add", "src/fn.js");
  git(s.repo, "commit", "-q", "-m", "C");
  const C = git(s.repo, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(s.model, "Coverage.json"), JSON.stringify({
    schema_version: 1,
    repos: { repo: { synced: C } },
    items: [{ repo: "repo", path: "src/fn.js", symbol: "f", definition: "^function f\\(", lines: [2, 4] }],
  }));
  // the guard is covered (Coverage.json), so --approve-property must name its current token (T0 of guard-record-property-approval)
  const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
  const T0 = sha(JSON.stringify({
    property: sha(fs.readFileSync(path.join(FX, "checkout/Property.md"), "utf8")),
    rules: [["AtMostOneCharge", sha("AtMostOneCharge == charges <= 1")]],
  }));
  const r = s.record(["--check", "--commit", s.A, "--approve-property", T0, "demo-fix", "--run-replay"]);
  assertRecorded(r);
  const res = s.result();
  assert.equal(res.outcome, "blocked");
  assert.equal(res.reason, "unpinned checker");
  assert.equal(res.fix_slug, "demo-fix");
  assert.equal(res.bound_by, "commit");
  assert.equal(res.repos[0].build_head, s.A);
  const r2 = s.record([s.tracker, "--run-replay"]);
  assertRecorded(r2);
  assert.equal(s.result().bound_by, "build");
});

test("P-11.1 --commit <alias>=<sha> binds a workspace member", (t) => {
  const s = sandbox();
  t.after(s.done);
  const r = s.record(["--commit", `repo=${s.A}`]);
  assertRecorded(r);
  const res = s.result();
  assert.equal(res.bound_by, "commit");
  assert.deepEqual(res.repos.map((m) => [m.alias, m.path, m.build_head, m.head]), [["repo", s.repo, s.A, s.B]]);
});

test("P-11.1 --commit <alias>=<sha> resolves an alias from the marker's repos map", (t) => {
  const s = sandbox();
  t.after(s.done);
  fs.writeFileSync(path.join(s.ws, ".spec-workspace.json"), JSON.stringify({ id: "demo", repos: { api: "repo" } }));
  const r = s.record(["--commit", `api=${s.A}`]);
  assertRecorded(r);
  assert.deepEqual(s.result().repos.map((m) => [m.alias, m.path, m.build_head]), [["api", s.repo, s.A]]);
});

test("P-11.2 a spec that is not approved is refused", (t) => {
  const s = sandbox({ spec: SPEC("DRAFT") });
  t.after(s.done);
  assertRefused(s, ["--commit", s.A], "the spec of demo is not approved");
});

test("P-11.2 a missing spec is refused", (t) => {
  const s = sandbox({ spec: null });
  t.after(s.done);
  assertRefused(s, ["--commit", s.A], "the spec of demo is not approved");
});

test("P-11.2 a value that is not 7-40 hex is not a commit", (t) => {
  const s = sandbox();
  t.after(s.done);
  assertRefused(s, ["--commit", "zzz"], "not a commit: zzz");
  assertRefused(s, ["--commit", "HEAD"], "not a commit: HEAD");
  assertRefused(s, ["--commit", "abc12"], "not a commit: abc12");
  assertRefused(s, ["--commit", `${s.A}0`], `not a commit: ${s.A}0`);
});

test("P-11.2 a commit on a branch not reachable from HEAD is refused", (t) => {
  const s = sandbox();
  t.after(s.done);
  git(s.repo, "checkout", "-q", "-b", "side", s.A);
  fs.writeFileSync(path.join(s.repo, "src/side.txt"), "side\n");
  git(s.repo, "add", "-A");
  git(s.repo, "commit", "-q", "-m", "side");
  const side = git(s.repo, "rev-parse", "HEAD");
  git(s.repo, "checkout", "-q", "main");
  assertRefused(s, ["--commit", side], `${side.slice(0, 8)} is not an ancestor of HEAD in ${s.repo}`);
  assertRefused(s, ["--commit", `repo=${side}`], `${side.slice(0, 8)} is not an ancestor of HEAD in repo`);
});

test("P-11.2 a tracker file and --commit together is a usage refusal", (t) => {
  const s = sandbox();
  t.after(s.done);
  // a tracker file plus a fix slug and --commit: two positionals after <model-dir>
  assertRefused(s, [s.tracker, "fix-slug", "--commit", s.A], "usage: guard-record.mjs");
  // a tracker file alone and --commit: the one positional is taken as the fix slug, and it names a file (F-023)
  assertRefused(s, [s.tracker, "--commit", s.A], `${s.tracker} is a file, not a fix slug`);
});

test("P-11.2 --commit with an unknown workspace alias is refused", (t) => {
  const s = sandbox();
  t.after(s.done);
  assertRefused(s, ["--commit", `web=${s.A}`], "unknown repo alias web");
});

test("P-11.2 F-023 --commit <C> tracker.json, where tracker.json exists, is a file, not a fix slug", (t) => {
  const s = sandbox();
  t.after(s.done);
  assertRefused(s, ["--commit", s.A, "tracker.json"], "tracker.json is a file, not a fix slug", { cwd: s.outside });
});

test("F-023 a fix slug that names a directory, not a file, is still a fix slug", (t) => {
  const s = sandbox();
  t.after(s.done);
  fs.mkdirSync(path.join(s.outside, "demo-fix"));
  const r = s.record(["--commit", s.A, "demo-fix"], { cwd: s.outside });
  assertRecorded(r);
  assert.equal(s.result().fix_slug, "demo-fix");
});

test("tracker-bound recording still refuses without a tracker file", (t) => {
  const s = sandbox();
  t.after(s.done);
  assertRefused(s, [], "usage: guard-record.mjs");
});

// Workspace input goes through the shared resolver (review-tracker/server/workspace.mjs): the recorder accepts exactly the
// markers and aliases it accepts, and turns its refusals into the recorder's (exit 3, nothing written, no lock).
const markerFile = (s) => path.join(s.ws, ".spec-workspace.json");
const marker = (s, doc) => fs.writeFileSync(path.join(s.ws, ".spec-workspace.json"), typeof doc === "string" ? doc : JSON.stringify(doc));

test("P-11.2 a workspace marker the resolver refuses is refused before anything is written", (t) => {
  const s = sandbox();
  t.after(s.done);
  marker(s, { id: 17, repos: { api: "repo" } });
  assertRefused(s, ["--commit", `api=${s.A}`], `${markerFile(s)}: "id" must be a non-empty string`);
  marker(s, { id: "", repos: { api: "repo" } });
  assertRefused(s, ["--commit", `api=${s.A}`], `${markerFile(s)}: "id" must be a non-empty string`);
  marker(s, "[1]");
  assertRefused(s, ["--commit", `api=${s.A}`], `${markerFile(s)} must hold a JSON object like {"id": "<name>"}`);
  marker(s, "{nope");
  assertRefused(s, ["--commit", `api=${s.A}`], `${markerFile(s)} is not readable JSON (`);
  marker(s, { id: "demo", repos: ["repo"] });
  assertRefused(s, ["--commit", `api=${s.A}`], `${markerFile(s)}: "repos" must be an object of alias -> path relative to the workspace`);
});

test("P-11.2 a marker alias the resolver refuses is refused, even when another alias is named", (t) => {
  const s = sandbox();
  t.after(s.done);
  marker(s, '{"id":"demo","repos":{"__proto__":"repo"}}');
  assertRefused(s, ["--commit", `repo=${s.A}`], '.spec-workspace.json: repo alias "__proto__" must be letters, digits, . _ - (starting with a letter or digit)');
  marker(s, { id: "demo", repos: { api: "repo/src" } });
  assertRefused(s, ["--commit", `repo=${s.A}`], ".spec-workspace.json: repos.api (repo/src) is not the root of a git repository");
  marker(s, { id: "demo", repos: { api: "../outside" } });
  assertRefused(s, ["--commit", `repo=${s.A}`], ".spec-workspace.json: repos.api (../outside) is outside the workspace");
});

test("P-11.2 a --commit alias outside the resolver's alias syntax is not a commit", (t) => {
  const s = sandbox();
  t.after(s.done);
  assertRefused(s, ["--commit", `__proto__=${s.A}`], `not a commit: __proto__=${s.A}`);
  assertRefused(s, ["--commit", `=${s.A}`], `not a commit: =${s.A}`);
});

test("P-11.1 an alias named like an Object.prototype member is plain data", (t) => {
  const s = sandbox();
  t.after(s.done);
  // not declared: the lookup never finds an inherited member
  assertRefused(s, ["--commit", `constructor=${s.A}`], "unknown repo alias constructor");
  assertRefused(s, ["--commit", `toString=${s.A}`], "unknown repo alias toString");
  // declared: it round-trips with its commit
  marker(s, { id: "demo", repos: { constructor: "repo" } });
  assertRecorded(s.record(["--commit", `constructor=${s.A}`]));
  assert.deepEqual(s.result().repos.map((m) => [m.alias, m.path, m.build_head]), [["constructor", s.repo, s.A]]);
});

// F-001: repeated --commit alias=sha binds every named member, each checked for ancestry in its own repo. The workspace holds the
// sandbox's repo (with the specs) and a second child repo, web, both discovered by the shared resolver.
function addWebRepo(s) {
  const web = path.join(s.ws, "web");
  fs.mkdirSync(web);
  const { A, B } = initRepo(web, { specs: false });
  return { web, webA: A, webB: B };
}

test("P-11.1 two --commit alias=sha options bind both workspace members", (t) => {
  const s = sandbox();
  t.after(s.done);
  const { web, webA, webB } = addWebRepo(s);
  const r = s.record(["--commit", `repo=${s.A.slice(0, 10)}`, "--commit", `web=${webA.slice(0, 10)}`]);
  assertRecorded(r);
  assert.equal(s.attempts().length, 1);
  const res = s.result();
  assert.equal(res.bound_by, "commit");
  const byAlias = Object.fromEntries(res.repos.map((m) => [m.alias, [m.path, m.build_head, m.head]]));
  assert.deepEqual(byAlias, { repo: [s.repo, s.A, s.B], web: [web, webA, webB] });
  assert.equal(res.repos.length, 2);
});

test("P-11.2 two --commit alias=sha options are refused when the second repo's commit is not reachable from its HEAD", (t) => {
  const s = sandbox();
  t.after(s.done);
  const { web, webA } = addWebRepo(s);
  git(web, "checkout", "-q", "-b", "side", webA);
  fs.writeFileSync(path.join(web, "src/side.txt"), "side\n");
  git(web, "add", "-A");
  git(web, "commit", "-q", "-m", "side");
  const side = git(web, "rev-parse", "HEAD");
  git(web, "checkout", "-q", "main");
  const webBefore = fs.readFileSync(path.join(web, "src/app.txt"));
  assertRefused(s, ["--commit", `repo=${s.A}`, "--commit", `web=${side}`], `${side.slice(0, 8)} is not an ancestor of HEAD in web`);
  assert.equal(fs.existsSync(path.join(s.specs, "demo.guards.evidence")), false);
  assert.deepEqual(fs.readFileSync(path.join(web, "src/app.txt")), webBefore);
});
