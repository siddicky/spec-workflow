// guard-record.mjs, the disposition line of an entry's section (guard-lifecycle step 4). Each outcome's section carries exactly one
// `- Disposition:` line: drift in the verified code points at --maintain, a counterexample at a fix spec, everything else at nothing; a
// drift-only change never writes `guard failed`.
//
// Sandboxes are built inside each test in a fresh temp dir. The recorder runs with the fake checker of the runner's contract suite
// (fixtures/tlc/fake-tlc.sh replaying captured TLC output behind a wrapper): it is never pinned, so a recording on it is never credited.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { nextStatus, publishResult, renderSection } from "../../skills/spec-guard/scripts/guard-record.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
const FX = path.join(TD, "fixtures/tlc");
const CAPTURED = path.join(FX, "captured");
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const DATE = /\d{4}-\d{2}-\d{2}/.source;

const A_JS = ["// module a", "// helpers below", "function f() {", "  state.status = 1;", "}", ""].join("\n");
const F_SHA = sha(A_JS.split("\n").slice(2, 5).join("\n"));
const PLANTED = "20261101T000000Z-001";

const KI_FILE = (status) => [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  `| KI-1 | plan F-011 | a retry after a timeout | two charges | send the same key | ${status} |`,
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

const dispositions = (text) => text.split("\n").filter((l) => l.startsWith("- Disposition:"));
const lineAfter = (text, line) => { const ls = text.split("\n"); return ls[ls.indexOf(line) + 1]; };

const attemptOf = (outcome, extra = {}) => ({
  entry: "KI-1", slug: "demo", attempt: PLANTED, date: "2026-11-20", outcome, reason: "", rule_text: ["P-1.1"], bounds: ["MaxAttempts = 2"], ...extra,
});

test("P-4.1 renderSection puts a disposition right after the result lines for every outcome (drift for stale, a fix spec for failed, none otherwise), the fix slug defaults to <slug>-ki-<n> and the drift command names the attempt's recorded slug", () => {
  const stale = renderSection("KI-1", [attemptOf("stale", { reason: "covered code changed: changed f src/a.js:3" })], "demo-ki-1");
  assert.equal(lineAfter(stale, "- Reason: covered code changed: changed f src/a.js:3"), "- Disposition: verification drift; next: /spec-guard demo --maintain");
  assert.deepEqual(dispositions(stale), ["- Disposition: verification drift; next: /spec-guard demo --maintain"]);

  const failed = renderSection("KI-1", [attemptOf("failed", { trace: "State 1\nState 2" })], "demo-ki-1");
  assert.equal(lineAfter(failed, "- Current result: failed"), "- Disposition: product defect; next: fix spec demo-ki-1 through /spec-flow");
  assert.deepEqual(dispositions(failed), ["- Disposition: product defect; next: fix spec demo-ki-1 through /spec-flow"]);

  for (const outcome of ["pass", "blocked"]) {
    const section = renderSection("KI-1", [attemptOf(outcome, { reason: "unpinned checker" })], "demo-ki-1");
    assert.deepEqual(dispositions(section), ["- Disposition: none"], outcome);
  }

  // only the latest attempt decides: a failed attempt under a later pass leaves no product-defect line
  const later = renderSection("KI-1", [attemptOf("failed"), attemptOf("pass", { attempt: "20261102T000000Z-001" })], "demo-ki-1");
  assert.deepEqual(dispositions(later), ["- Disposition: none"]);

  // the fix slug defaults to <slug>-ki-<n>; the drift command names the attempt's recorded slug, not the fix slug
  const defaultSlugFailed = renderSection("KI-7", [attemptOf("failed", { entry: "KI-7", slug: "shop" })]);
  assert.deepEqual(dispositions(defaultSlugFailed), ["- Disposition: product defect; next: fix spec shop-ki-7 through /spec-flow"]);
  const recordedSlugStale = renderSection("KI-7", [attemptOf("stale", { entry: "KI-7", slug: "shop" })], "other-fix");
  assert.deepEqual(dispositions(recordedSlugStale), ["- Disposition: verification drift; next: /spec-guard shop --maintain"]);
});

// a repo with src/a.js (function f) in commit S, the spec's known-issues file, a model dir with Coverage.json synced at S, a planted
// credited pass with coverage and no drift, and (with `drift`) a later commit that edits f
function driftSandbox({ drift }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-dispositions-")));
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  const specs = path.join(repo, ".claude/specs");
  fs.mkdirSync(path.join(outside, "tmp"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(repo, "src/a.js"), A_JS);
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), KI_FILE("guarded 2026-11-01"));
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
  const evidence = path.join(specs, "demo.guards.evidence", "KI-1", PLANTED);
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(evidence, "result.json"), JSON.stringify({
    schema_version: 1, entry: "KI-1", slug: "demo", attempt: PLANTED, date: "2026-11-01", outcome: "pass", reason: "", fix_slug: "demo-ki-1", bound_by: "build",
    repos: [{ alias: null, path: repo, build_head: S, head: S, specs_changes: [], dirty_outside_specs: false }],
    model_digest: "ccc", configs: { "Normal.cfg": "ddd" },
    coverage: {
      repos: { repo: { synced: S, head: S } },
      items: [{ repo: "repo", path: "src/a.js", symbol: "f", synced_sha256: F_SHA, head_sha256: F_SHA, head_path: "src/a.js", head_line: 3, drift: null }],
      report: [], new_writers: [],
    },
    checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" },
    property: {
      sha256: sha(fs.readFileSync(path.join(FX, "checkout/Property.md"))), sentence: "One charge at most.",
      rules: [{ name: "AtMostOneCharge", definition: "AtMostOneCharge == charges <= 1", definition_sha256: sha("AtMostOneCharge == charges <= 1") }],
    },
  }, null, 2));
  fs.writeFileSync(path.join(specs, "demo.guards.md"), "# Guards: demo\n\n<!-- guard:KI-1:begin -->\n## KI-1\n- Current result: pass\n<!-- guard:KI-1:end -->\n\n");
  if (drift) {
    fs.writeFileSync(path.join(repo, "src/a.js"), A_JS.replace("state.status = 1;", "state.status = 2;"));
    git(repo, "commit", "-q", "-am", "edit f");
  }
  const tracker = path.join(outside, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({ kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: S }));
  const log = path.join(outside, "calls.log");
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(wrapper, `#!/bin/sh\nprintf 'call %s\\n' "$*" >> ${JSON.stringify(log)}\ncp "$REPLAY_MAP" replay.map\nexec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"\n`, { mode: 0o755 });
  const map = path.join(outside, "replay.map");
  fs.writeFileSync(map, `${PASS.join("\n")}\n`);
  const env = () => {
    const e = { ...process.env, TMPDIR: path.join(outside, "tmp"), TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, REPLAY_MAP: map };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
    return e;
  };
  const run = (...extra) => {
    const r = spawnSync("node", [RECORD, specs, "demo", "KI-1", model, tracker, ...extra], { encoding: "utf8", env: env() });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const kiFile = path.join(specs, "demo.known-issues.md");
  const status = () => /\| ([^|]*) \|$/.exec(fs.readFileSync(kiFile, "utf8").split("\n").find((l) => l.startsWith("| KI-1 |")))[1];
  const guards = () => fs.readFileSync(path.join(specs, "demo.guards.md"), "utf8");
  return { root, repo, specs, model, status, guards, run, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("P-4.2 a covered edit after a credited pass, rechecked with --check, is stale with the drift disposition and never guard failed; nextStatus for a failed latest attempt over guard stale gives guard failed", (t) => {
  const s = driftSandbox({ drift: true });
  t.after(s.done);
  const r = s.run("--check");
  assert.equal(r.rc, 4, r.err);
  assert.match(s.status(), new RegExp(`^guard stale ${DATE} \\(last pass 2026-11-01\\)$`));
  assert.doesNotMatch(s.status(), /guard failed/);
  assert.match(s.guards(), /^- Current result: stale$/m);
  assert.deepEqual(dispositions(s.guards()), ["- Disposition: verification drift; next: /spec-guard demo --maintain"]);
  assert.doesNotMatch(s.guards(), /product defect/);

  // nextStatus: a failed latest attempt over guard stale gives guard failed, never guard stale
  const next = nextStatus("guard stale 2026-11-20 (last pass 2026-11-01)", [attemptOf("pass", { date: "2026-11-01" }), attemptOf("failed", { date: "2026-11-21" })], "demo-ki-1");
  assert.equal(next, "guard failed 2026-11-21: demo-ki-1");
});

test("P-4.3 the section a CLI recording leaves when the attempt is blocked has the disposition none", (t) => {
  const s = driftSandbox({ drift: false });
  t.after(s.done);
  // without --check this is a full recording on the fake checker, which is never pinned: the attempt is blocked
  const r = s.run();
  assert.equal(r.rc, 2, r.err);
  assert.match(s.guards(), /^- Current result: blocked$/m);
  assert.deepEqual(dispositions(s.guards()), ["- Disposition: none"]);
  assert.match(s.guards(), /^- Reason: unpinned checker$/m);
});

test("P-4.4 publishResult of a failed result writes the product-defect disposition naming the passed fix slug and the Status with it", (t) => {
  const specs = fs.mkdtempSync(path.join(os.tmpdir(), "guard-dispositions-seam-"));
  t.after(() => fs.rmSync(specs, { recursive: true, force: true }));
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), KI_FILE("open"));
  const result = {
    attempt: "20261120T000000Z-001", date: "2026-11-20", outcome: "failed", reason: "", trace: "State 1: charges = 2",
    checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" },
  };
  const status = publishResult({ specsDir: specs, slug: "demo", id: "KI-1", fixSlug: "other-fix", result, words: { rules: ["P-1.1"], bounds: ["MaxAttempts = 2"] } });
  assert.equal(status, "guard failed 2026-11-20: other-fix");
  const guards = fs.readFileSync(path.join(specs, "demo.guards.md"), "utf8");
  assert.deepEqual(dispositions(guards), ["- Disposition: product defect; next: fix spec other-fix through /spec-flow"]);
  assert.equal(lineAfter(guards, "- Current result: failed"), "- Disposition: product defect; next: fix spec other-fix through /spec-flow");
  assert.match(fs.readFileSync(path.join(specs, "demo.known-issues.md"), "utf8"), /\| guard failed 2026-11-20: other-fix \|/);
});
