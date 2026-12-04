// guard-record.mjs, the evidence classes of an entry's section (guard-lifecycle-2 step 5): `- Evidence classes:` with a model checker
// class that follows the outcome (a stale or drifted attempt is never `model checked`), a counterexample replay class read from
// result.json.replay, and an implementation verifier that is always unavailable.
//
// Sandboxes are built inside each test in a fresh temp dir; the recorder runs on the fake checker, which is never pinned.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { renderSection } from "../../skills/spec-guard/scripts/guard-record.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
const FX = path.join(TD, "fixtures/tlc");
const CAPTURED = path.join(FX, "captured");
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");

const A_JS = ["// module a", "// helpers below", "function f() {", "  state.status = 1;", "}", ""].join("\n");
const F_SHA = sha(A_JS.split("\n").slice(2, 5).join("\n"));
const PLANTED = "20261101T000000Z-001";
const VERIFIER = "  - implementation verifier: unavailable (no implementation verifier configured)";
const COMMIT = "abcdef12".padEnd(40, "0");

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

const attemptOf = (outcome, extra = {}) => ({
  entry: "KI-1", slug: "demo", attempt: PLANTED, date: "2026-11-20", outcome, reason: "", rule_text: ["P-1.1"], bounds: ["MaxAttempts = 2"], ...extra,
});
const COVERAGE = { repos: {}, items: [{ repo: "repo", path: "src/a.js", symbol: "f", drift: null }], report: [], new_writers: [] };

// the lines of the section after `- Evidence classes:` up to the next top-level line
const classLines = (text) => {
  const ls = text.split("\n");
  const at = ls.indexOf("- Evidence classes:");
  assert.ok(at >= 0, `no Evidence classes line in:\n${text}`);
  const out = [];
  for (let i = at + 1; i < ls.length && ls[i].startsWith("  - "); i++) out.push(ls[i]);
  return out;
};
const checkerLine = (text) => classLines(text)[0];
const replayLine = (text) => classLines(text)[1];

test("P-5.1 the model checker class follows the outcome and every section names the implementation verifier as unavailable", () => {
  const cases = [
    [attemptOf("pass", { coverage: COVERAGE }), "model checked"],
    [attemptOf("pass"), "model checked (coverage: none declared; drift not detected)"],
    [attemptOf("pass", { coverage: null }), "model checked (coverage: none declared; drift not detected)"],
    // a recorded pass whose coverage shows drift is stale, each drift signal on its own
    [attemptOf("pass", { coverage: { ...COVERAGE, report: ["src/a.js changed since the model was synced"] } }), "stale"],
    [attemptOf("pass", { coverage: { ...COVERAGE, new_writers: [{ repo: "repo", path: "src/b.js", symbol: "g" }] } }), "stale"],
    [attemptOf("pass", { coverage: { ...COVERAGE, items: [{ ...COVERAGE.items[0], drift: "changed" }] } }), "stale"],
    [attemptOf("failed", { trace: "State 1" }), "violated"],
    [attemptOf("blocked", { reason: "unpinned checker" }), "blocked"],
    [attemptOf("stale", { reason: "covered code changed" }), "stale"],
  ];
  for (const [attempt, cls] of cases) {
    const section = renderSection("KI-1", [attempt], "demo-ki-1");
    assert.equal(checkerLine(section), `  - model checker: ${cls}`, attempt.outcome);
    assert.equal(classLines(section).length, 3, attempt.outcome);
    assert.equal(classLines(section)[2], VERIFIER, attempt.outcome);
    assert.doesNotMatch(section, /implementation verified/, attempt.outcome);
    if (cls === "stale") assert.doesNotMatch(section, /model checked/, attempt.outcome);
    assert.equal(section.split("\n").filter((l) => l === "- Evidence classes:").length, 1, attempt.outcome);
    // the classes sit right after the disposition
    const ls = section.split("\n");
    assert.ok(ls[ls.findIndex((l) => l.startsWith("- Disposition:")) + 1] === "- Evidence classes:", attempt.outcome);
  }
});

test("P-5.2 the counterexample replay class is read from the recorded replay", () => {
  const rep = (extra) => renderSection("KI-1", [attemptOf("failed", { trace: "State 1", replay: extra })], "demo-ki-1");
  assert.equal(replayLine(renderSection("KI-1", [attemptOf("failed", { trace: "State 1" })], "demo-ki-1")), "  - counterexample replay: not run");
  assert.equal(replayLine(rep({ verdict: "not reproduced", commit: COMMIT })), "  - counterexample replay: empirically tested (no violation reproduced at abcdef12)");
  assert.equal(replayLine(rep({ verdict: "reproduced", commit: COMMIT })), "  - counterexample replay: violated (reproduced at abcdef12)");
  assert.equal(replayLine(rep({ verdict: "inconclusive", commit: COMMIT, why: "exit 127" })), "  - counterexample replay: inconclusive (exit 127)");
  // read defensively: a malformed replay does not throw and claims nothing
  assert.equal(replayLine(rep(null)), "  - counterexample replay: not run");
  assert.equal(replayLine(rep("junk")), "  - counterexample replay: not run");
  assert.equal(replayLine(rep({})), "  - counterexample replay: not run");
});

test("P-5.3 a stale attempt whose recorded coverage items are all current is still stale, never model checked", () => {
  const stale = attemptOf("stale", { reason: "covered code changed", coverage: COVERAGE, replay: { verdict: "not reproduced", commit: COMMIT } });
  const section = renderSection("KI-1", [attemptOf("pass", { coverage: COVERAGE }), stale], "demo-ki-1");
  assert.equal(checkerLine(section), "  - model checker: stale");
  assert.doesNotMatch(section, /model checker: model checked/);
  // a section never says `model checked` for a latest attempt that is not a pass
  for (const outcome of ["stale", "failed", "blocked"]) {
    assert.doesNotMatch(renderSection("KI-1", [attemptOf(outcome, { coverage: COVERAGE })], "demo-ki-1"), /model checked/, outcome);
  }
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

test("P-5.4 a CLI drift recheck writes the stale class, no replay and the unavailable verifier, and never model checked", (t) => {
  const s = driftSandbox({ drift: true });
  t.after(s.done);
  const r = s.run("--check");
  assert.equal(r.rc, 4, r.err);
  const guards = s.guards();
  assert.match(guards, /^- Current result: stale$/m);
  assert.deepEqual(classLines(guards), ["  - model checker: stale", "  - counterexample replay: not run", VERIFIER]);
  assert.equal(guards.split("\n").filter((l) => l === "- Evidence classes:").length, 1);
  assert.doesNotMatch(guards, /model checked/);
});

test("P-5.5 the stage-4 live receipt checks the counterexample replay labels and no bare replay label", () => {
  const live = fs.readFileSync(path.join(TD, "guard-lifecycle-live.sh"), "utf8");
  // only active lines count: a commented-out check proves nothing
  const active = live.split("\n").filter((l) => !/^\s*#/.test(l));
  const activeCheck = (id) => active.filter((l) => new RegExp(`^\\s*check "${id}:`).test(l));
  const requireCheck = (id, label) => {
    const hits = activeCheck(id).filter((l) => l.includes(label) && l.includes('"$(section KI-2)"'));
    assert.ok(hits.length >= 1, `no active check "${id}: ..." comparing ${label} against $(section KI-2)`);
  };
  requireCheck("L10", '"  - counterexample replay: violated (reproduced at ');
  requireCheck("L11", '"  - counterexample replay: empirically tested (no violation reproduced at ');
  assert.ok(!live.split("\n").some((l) => l.includes('"  - replay:')));
});
