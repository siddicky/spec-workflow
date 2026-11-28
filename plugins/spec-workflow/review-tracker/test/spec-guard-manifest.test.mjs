// guard-manifest.mjs (skills/spec-guard/scripts): list, show and affected over the guard manifests. The guards are recorded by
// the real guard-record.mjs with the fake checker the other guard tests use (fixtures/tlc/fake-tlc.sh replaying captured TLC
// output). The sandbox is a copy of the one in spec-guard.test.mjs: a git repo with a committed src/checkout.ts that the
// tracker file names as `repo`. Temp directories are under os.tmpdir().
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(TD, "../../skills/spec-guard/scripts");
const RECORD = path.join(SCRIPTS, "guard-record.mjs");
const MANIFEST = path.join(SCRIPTS, "guard-manifest.mjs");
const FX = path.join(TD, "fixtures/tlc");

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-1 | plan F-009 | process dies between the row write and the Slack call | card still shows buttons | re-send the update | open |",
  "| KI-2 | plan F-011 | a retry after a timeout | two charges | send the same key | hit 2026-11-01: seen once |",
  "| KI-3 | wave 2 gate | a late response | stale total | recompute | open |",
  "",
].join("\n");
const COMPLETE = { kind: "implement", slug: "demo", status: "closed", outcome: "complete" };
const COVERED = "src/checkout.ts";
const SOURCE = "export function retryCharge(key) {\n  return provider.charge({ key });\n}\n";
const guardOf = (file, symbol, property = "A retry never charges twice") => ({
  property,
  kind: "safety",
  coverage: [{ path: file, symbols: [symbol] }],
  negative_control: { correspondence: "unverified" },
});
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const VIOLATED = ["Normal.cfg normal-violated", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];

// a plan of the shape spec-ralplan writes: numbered steps with Depends on, Builds on and Files lines, and an AC trace table
const PLAN = [
  "# Demo plan",
  "",
  "## Steps",
  "",
  "1. **Cap the retries.** Retries stop after the third attempt.",
  "   Depends on: none",
  "   Builds on: nothing (new)",
  "   Files: `src/checkout.ts`, `src/checkout.test.ts`",
  "",
  "2. **Document it.** Describe the cap.",
  "   Depends on: step 1",
  "   Builds on: nothing (new)",
  "   Files: `docs/retries.md`",
  "",
  "## AC trace",
  "",
  "| AC | Delivering step | Verified by |",
  "|---|---|---|",
  "| AC-1 | 1 | [behavioral_test] `node --test src/checkout.test.ts` |",
  "| AC-2 | 2 | [static_assertion] `grep -q cap docs/retries.md` |",
  "",
].join("\n");

const gitIn = (cwd, ...args) => {
  const r = spawnSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "spec-guard-manifest-"));
  const specs = path.join(root, "specs");
  fs.mkdirSync(specs);
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), KI_FILE);
  const repo = path.join(root, "repo");
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.writeFileSync(path.join(repo, COVERED), SOURCE);
  gitIn(repo, "init", "-q");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-qm", "base");
  const tracker = path.join(root, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({ ...COMPLETE, repo }));
  const wrapper = path.join(root, "checker.sh");
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"\n`, { mode: 0o755 });
  const env = { ...process.env, TLC_CMD: wrapper, FAKE_FIXTURES: path.join(FX, "captured"), TMPDIR: root };
  // record a guard for the KI over the given covered file and symbol
  const guard = (id, replay, { file = COVERED, symbol = "retryCharge", property } = {}) => {
    const dir = path.join(specs, "demo.guards", id);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, "replay.map"), replay.join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "guard.json"), JSON.stringify(guardOf(file, symbol, property)));
    const r = spawnSync("node", [RECORD, specs, "demo", id, dir, tracker], { encoding: "utf8", env });
    assert.ok(r.status === 0 || r.status === 1, `recording ${id}: exit ${r.status}: ${r.stderr}`);
    return r.status;
  };
  const manifest = (...args) => {
    const r = spawnSync("node", [MANIFEST, ...args], { encoding: "utf8", timeout: 60000 });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const commit = (files, msg = "change") => {
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.writeFileSync(path.join(repo, f), text);
    }
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-qm", msg);
  };
  const doc = () => JSON.parse(fs.readFileSync(path.join(specs, "demo.guards.json"), "utf8"));
  return { root, specs, repo, guard, manifest, commit, doc, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("P-32.1 list prints one line per guard (slug, KI, status, date, property), over every manifest or one slug, and says so when there are none", () => {
  const s = sandbox();
  try {
    let r = s.manifest("list", s.specs);
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out.trim(), "no guards recorded");
    assert.equal(s.guard("KI-3", PASS, { file: COVERED, symbol: "retryCharge", property: "A late response never shows a stale total" }), 0);
    assert.equal(s.guard("KI-2", VIOLATED), 1);
    r = s.manifest("list", s.specs);
    assert.equal(r.rc, 0, r.err);
    const lines = r.out.trim().split("\n");
    assert.equal(lines.length, 2, r.out);
    assert.match(lines[0], /^demo KI-2 violated \d{4}-\d{2}-\d{2} A retry never charges twice$/, "sorted by KI number");
    assert.match(lines[1], /^demo KI-3 model_checked \d{4}-\d{2}-\d{2} A late response never shows a stale total$/);
    // one slug; a slug with no manifest has none
    assert.equal(s.manifest("list", s.specs, "demo").out, r.out);
    assert.equal(s.manifest("list", s.specs, "other").out.trim(), "no guards recorded");
  } finally { s.done(); }
});

test("P-32.2 list shows why a stale guard is stale", () => {
  const s = sandbox();
  try {
    assert.equal(s.guard("KI-2", PASS), 0);
    s.commit({ [COVERED]: `${SOURCE}// capped\n` });
    const maintain = spawnSync("node", [path.join(SCRIPTS, "guard-maintain.mjs"), "drift", s.specs, "demo", path.join(s.root, "tracker.json"), "--write"], { encoding: "utf8" });
    assert.equal(maintain.status, 2, maintain.stdout + maintain.stderr);
    const r = s.manifest("list", s.specs);
    assert.match(r.out, /^demo KI-2 stale \d{4}-\d{2}-\d{2} A retry never charges twice \(drift: src\/checkout\.ts changed\)$/m);
  } finally { s.done(); }
});

test("P-32.3 show prints the manifest entry as JSON; an unknown KI, or no KI at all, exits 2", () => {
  const s = sandbox();
  try {
    assert.equal(s.guard("KI-2", PASS), 0);
    const r = s.manifest("show", s.specs, "demo", "KI-2");
    assert.equal(r.rc, 0, r.err);
    const g = JSON.parse(r.out);
    assert.deepEqual(g, s.doc().guards[0]);
    assert.equal(g.known_issue, "KI-2");
    assert.equal(g.status, "model_checked");
    assert.equal(g.coverage[0].path, COVERED);
    let bad = s.manifest("show", s.specs, "demo", "KI-9");
    assert.equal(bad.rc, 2);
    assert.match(bad.err, /demo has no guard for KI-9/);
    bad = s.manifest("show", s.specs, "demo");
    assert.equal(bad.rc, 2);
    assert.match(bad.err, /usage: guard-manifest\.mjs/);
  } finally { s.done(); }
});

test("P-32.4 affected --diff lists the guard after a commit that touches its covered file, and prints the none-line after a commit that does not", () => {
  const s = sandbox();
  try {
    assert.equal(s.guard("KI-2", PASS), 0);
    s.commit({ [COVERED]: `${SOURCE}// capped\n` }, "touches the covered file");
    let r = s.manifest("affected", s.specs, "--diff", s.repo, "HEAD~1");
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out.trim(), "demo KI-2 [model_checked] A retry never charges twice — src/checkout.ts");
    s.commit({ "README.md": "# demo\n" }, "touches another file");
    r = s.manifest("affected", s.specs, "--diff", s.repo, "HEAD~1");
    assert.equal(r.rc, 0, "exit 0 also when nothing is affected");
    assert.equal(r.out.trim(), "no registered guard covers these files");
    // the range from the recording's commit takes in both commits, so the guard is listed again; `to` defaults to HEAD
    r = s.manifest("affected", s.specs, "--diff", s.repo, "HEAD~2", "HEAD");
    assert.match(r.out, /^demo KI-2 \[model_checked\] /m);
    // another repo alias does not match a single-repo guard
    r = s.manifest("affected", s.specs, "--diff", s.repo, "HEAD~2", "--alias", "web");
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out.trim(), "no registered guard covers these files");
  } finally { s.done(); }
});

test("P-32.5 affected --diff with a commit git cannot resolve exits 2", () => {
  const s = sandbox();
  try {
    assert.equal(s.guard("KI-2", PASS), 0);
    const r = s.manifest("affected", s.specs, "--diff", s.repo, "no-such-commit");
    assert.equal(r.rc, 2);
    assert.match(r.err, /git cannot diff no-such-commit\.\.HEAD/);
  } finally { s.done(); }
});

test("P-32.6 affected --plan lists the guard and the task whose step declares its covered file, and the none-line when no step does", () => {
  const s = sandbox();
  try {
    assert.equal(s.guard("KI-2", PASS), 0);
    const plan = path.join(s.root, "plan.md");
    fs.writeFileSync(plan, PLAN);
    let r = s.manifest("affected", s.specs, "--plan", plan, s.repo);
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out.trim(), "demo KI-2 [model_checked] A retry never charges twice — src/checkout.ts (T-1)");
    // a plan whose steps declare other files only
    fs.writeFileSync(plan, PLAN.replace("`src/checkout.ts`, ", ""));
    r = s.manifest("affected", s.specs, "--plan", plan, s.repo);
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out.trim(), "no registered guard covers these files");
    // a plan that is not there
    r = s.manifest("affected", s.specs, "--plan", path.join(s.root, "missing.md"), s.repo);
    assert.equal(r.rc, 2);
    assert.match(r.err, /cannot read /);
  } finally { s.done(); }
});

test("P-32.7 affected --plan with no repo argument takes the git repo the plan is in", () => {
  const s = sandbox();
  try {
    assert.equal(s.guard("KI-2", PASS), 0);
    const plan = path.join(s.repo, "plan.md");
    fs.writeFileSync(plan, PLAN);
    const r = s.manifest("affected", s.specs, "--plan", plan);
    assert.equal(r.rc, 0, r.err);
    assert.match(r.out, /^demo KI-2 \[model_checked\] .* — src\/checkout\.ts \(T-1\)$/m);
  } finally { s.done(); }
});

test("P-32.8 --json prints a JSON array: the guard, its files and, for a plan, its task ids", () => {
  const s = sandbox();
  try {
    assert.equal(s.guard("KI-2", PASS), 0);
    s.commit({ [COVERED]: `${SOURCE}// capped\n` });
    let r = s.manifest("affected", s.specs, "--diff", s.repo, "HEAD~1", "--json");
    assert.equal(r.rc, 0, r.err);
    let hits = JSON.parse(r.out);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].slug, "demo");
    assert.equal(hits[0].known_issue, "KI-2");
    assert.equal(hits[0].guard_id, "G-2");
    assert.equal(hits[0].status, "model_checked");
    assert.equal(hits[0].property, "A retry never charges twice");
    assert.deepEqual(hits[0].files, ["src/checkout.ts"]);
    assert.equal(hits[0].tasks, undefined, "a diff has no tasks");
    // none affected: an empty array
    s.commit({ "README.md": "# demo\n" });
    r = s.manifest("affected", s.specs, "--diff", s.repo, "HEAD~1", "--json");
    assert.deepEqual(JSON.parse(r.out), []);
    // a plan: the task ids
    const plan = path.join(s.root, "plan.md");
    fs.writeFileSync(plan, PLAN);
    r = s.manifest("affected", s.specs, "--plan", plan, s.repo, "--json");
    assert.equal(r.rc, 0, r.err);
    hits = JSON.parse(r.out);
    assert.equal(hits.length, 1);
    assert.deepEqual(hits[0].tasks, ["T-1"]);
    assert.deepEqual(hits[0].files, ["src/checkout.ts"]);
  } finally { s.done(); }
});

test("P-32.9 a manifest that is not a guard manifest is reported, not read as empty", () => {
  const s = sandbox();
  try {
    fs.writeFileSync(path.join(s.specs, "demo.guards.json"), JSON.stringify({ schema_version: 99, guards: [] }));
    let r = s.manifest("list", s.specs, "demo");
    assert.equal(r.rc, 2);
    assert.match(r.err, /is not a guard manifest/);
    // over every manifest of a directory it is skipped with a message, and the others are still listed
    r = s.manifest("list", s.specs);
    assert.equal(r.rc, 0);
    assert.match(r.err, /skipped: .*is not a guard manifest/);
    assert.equal(r.out.trim(), "no guards recorded");
    r = s.manifest("bogus", s.specs);
    assert.equal(r.rc, 2);
    assert.match(r.err, /usage: guard-manifest\.mjs/);
  } finally { s.done(); }
});
