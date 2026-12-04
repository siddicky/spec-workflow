// guard-record.mjs, the earliest credited pass is the property baseline (guard-lifecycle step 3, AC-3, pins P-3.1 to P-3.3).
// A guard credited twice before it had coverage, under property P1 and then under P2, that now holds Coverage.json and the P2
// files, is blocked `property changed; not approved (approve with --approve-property <token>)` without running the checker: the
// baseline is the EARLIEST credited pass (P1), not the latest (P2), whether the passes carry legacy hashes only (P-3.1) or full
// definition hashes (P-3.2). P-3.3 is the control: the model dir holds the P1 files, so nothing is blocked for the property.
//
// Sandbox (under os.tmpdir()): <root>/repo is a git repository with commit S (src/a.js, the spec, the known-issues file) and a
// later HEAD; <root>/outside holds the tracker, the checker wrapper (fake TLC, one `call` line per run in calls.log) and TMPDIR.
// The fake checker is never credited; the credited passes are planted result.json fixtures. The helpers are copied from
// guard-record-property-approval.test.mjs.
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

const A_JS = ["// module a", "// helpers below", "function f() {", "  state.status = 1;", "}", ""].join("\n");
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-1 | plan F-011 | a retry after a timeout | two charges | send the same key | open |",
  "",
].join("\n");

// P1 is the checkout fixture's own Property.md; P2 differs from it (a different Property.md sha256)
const P1 = fs.readFileSync(path.join(FX, "checkout/Property.md"), "utf8");
const P2 = P1.replace(
  "For one purchase, the provider records at most one charge across all attempts.",
  "For one purchase, the provider records at most one charge, whatever the client retries.",
);
const RULE = "AtMostOneCharge == charges <= 1";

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
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-record-property-baseline-")));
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
  // a model dir: the checkout fixture with Coverage.json over f, Property.md replaced by the given text
  const model = (id, property) => {
    const dir = modelDir(id);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, "Coverage.json"), `${JSON.stringify(coverageAt(S), null, 2)}\n`);
    fs.writeFileSync(path.join(dir, "Property.md"), property);
    return dir;
  };
  const env = () => {
    const e = { ...process.env, TMPDIR: path.join(outside, "tmp"), TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, REPLAY_MAP: map };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
    return e;
  };
  const record = (id, args = []) => {
    const r = spawnSync("node", [RECORD, specs, "demo", id, modelDir(id), tracker, ...args], { encoding: "utf8", env: env() });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const head = () => git(repo, "rev-parse", "HEAD");
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  const evidenceRoot = (id) => path.join(specs, "demo.guards.evidence", id);
  const attempts = (id) => (fs.existsSync(evidenceRoot(id)) ? orderAttempts(fs.readdirSync(evidenceRoot(id))) : []);
  const result = (id, a = attempts(id).at(-1)) => JSON.parse(fs.readFileSync(path.join(evidenceRoot(id), a, "result.json"), "utf8"));
  // a credited pass planted as a result.json fixture, from before the guard had coverage. property: the Property.md text it
  // checked; full: whether its rules carry full_definition_sha256 (else legacy hashes only)
  const plant = (id, { name, property, full }) => {
    const dir = path.join(evidenceRoot(id), name);
    fs.mkdirSync(dir, { recursive: true });
    const res = {
      schema_version: 1, entry: id, slug: "demo", attempt: name, date: `${name.slice(0, 4)}-${name.slice(4, 6)}-${name.slice(6, 8)}`,
      outcome: "pass", reason: "", fix_slug: `demo-ki-${id.slice(3)}`, bound_by: "build",
      repos: [{ alias: null, path: repo, build_head: S, head: head(), specs_changes: [], dirty_outside_specs: false }],
      model_digest: "ccc", configs: { "Normal.cfg": "ddd", "Broken.cfg": "ggg" },
      coverage: null,
      checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" },
      property: {
        sha256: sha(property),
        sentence: "planted",
        rules: [{ name: "AtMostOneCharge", definition: RULE, definition_sha256: sha(RULE), ...(full ? { full_definition_sha256: sha(RULE) } : {}) }],
      },
      rule_text: [`AtMostOneCharge: ${RULE}`], bounds: ["CONSTANTS"], negative_controls: [], trace: null,
    };
    fs.writeFileSync(path.join(dir, "result.json"), `${JSON.stringify(res, null, 2)}\n`);
    return name;
  };
  // the two credited passes, in order: the first under P1, the second under P2
  const plantBoth = (id, full) => {
    plant(id, { name: "20261101T000000Z-001", property: P1, full });
    plant(id, { name: "20261102T000000Z-001", property: P2, full });
  };
  return { model, record, calls, attempts, result, plantBoth, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const BLOCKED_PREFIX = "property changed; not approved (approve with --approve-property ";

// the recording of the P2 files over the two planted passes is blocked for the property (the baseline is P1) and the checker
// was not run; the first assertion is the one a latest-pass baseline fails
function assertBlockedByEarliest(s, n, r) {
  const res = s.result("KI-1");
  assert.equal(`${res.outcome}: ${String(res.reason).slice(0, BLOCKED_PREFIX.length)}`, `blocked: ${BLOCKED_PREFIX}`, `P-3.${n} baseline blocks the later property`);
  assert.equal(r.rc, 2, r.err);
  assert.deepEqual(s.calls(), [], "the checker was not called");
  assert.equal(s.attempts("KI-1").length, 3, "a blocked attempt was recorded after the two passes");
}

test("P-3.1 two legacy credited passes under P1 then P2: the P2 files are blocked against the earliest pass", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", P2);
  s.plantBoth("KI-1", false);
  assertBlockedByEarliest(s, 1, s.record("KI-1"));
});

test("P-3.2 two credited passes with full definition hashes under P1 then P2: the P2 files are blocked against the earliest pass", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", P2);
  s.plantBoth("KI-1", true);
  assertBlockedByEarliest(s, 2, s.record("KI-1"));
});

test("P-3.3 control: the same two passes and the P1 files are not blocked for the property, the checker runs", (t) => {
  const s = sandbox();
  t.after(s.done);
  s.model("KI-1", P1);
  s.plantBoth("KI-1", false);
  const r = s.record("KI-1");
  assert.equal(r.rc, 2, r.err);
  assert.equal(s.calls().length, 3, "the checker ran its three runs");
  assert.equal(s.result("KI-1").reason, "unpinned checker");
  assert.doesNotMatch(r.err, /property changed/);
});
