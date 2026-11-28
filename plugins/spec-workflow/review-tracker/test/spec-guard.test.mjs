// The guard stage's recording script (skills/spec-guard/scripts/guard-record.mjs), with the fake checker the runner's
// contract suite uses (fixtures/tlc/fake-tlc.sh replaying captured TLC output). The runner starts the checker in a private
// copy of the model directory, so each model holds a marker file naming its entry and a wrapper around the fake checker
// records the marker it finds where it was started. Temp directories are under os.tmpdir().
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN = path.join(TD, "../..");
const SCRIPTS = path.join(PLUGIN, "skills/spec-guard/scripts");
const RECORD = path.join(SCRIPTS, "guard-record.mjs");
const FX = path.join(TD, "fixtures/tlc");
const LIVE = path.join(TD, "tlc-live.sh");
const DATE = /\d{4}-\d{2}-\d{2}/;

const KI_FILE = [
  "# Known issues: demo",
  "Shipped with these on purpose.",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-1 | plan F-009 | process dies between the row write and the Slack call | card still shows buttons | re-send the update | open |",
  "| KI-2 | plan F-011 | a retry after a timeout | two charges | send the same key | hit 2026-11-01: seen once |",
  "| KI-3 | wave 2 gate | a late response | stale total | recompute | open |",
  "",
].join("\n");
const COMPLETE = { kind: "implement", slug: "demo", status: "closed", outcome: "complete" };
// the code a guard covers: a committed file in a git repo the tracker file names
const COVERED = "src/checkout.ts";
const SOURCE = "export function retryCharge(key) {\n  return provider.charge({ key });\n}\n";
const GUARD = {
  property: "A retry never charges twice",
  kind: "safety",
  coverage: [{ path: COVERED, symbols: ["retryCharge"] }],
  assumptions: ["The provider honours a key it has seen"],
  negative_control: { correspondence: "unverified" },
};
const gitIn = (cwd, ...args) => {
  const r = spawnSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

// replay maps: config -> captured fixture, for the runner's three TLC runs
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const VIOLATED = ["Normal.cfg normal-violated", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const UNCHECKED = ["Normal.cfg pass-normal", "Witness.cfg witness-unreached", "Broken.cfg broken-violated"];

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "spec-guard-"));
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
  // the wrapper around the fake checker: records the marker file found where the checker was started
  const log = path.join(root, "markers.log");
  const wrapper = path.join(root, "checker.sh");
  fs.writeFileSync(
    wrapper,
    `#!/bin/sh\nprintf '%s\\n' "$(cat entry.marker 2>/dev/null || echo NO-MARKER)" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"\n`,
    { mode: 0o755 },
  );
  // guard: the guard.json the model directory holds (an object, a raw string, or null for none)
  const model = (id, replay, { guard = GUARD } = {}) => {
    const dir = path.join(specs, "demo.guards", id);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, "replay.map"), replay.join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "entry.marker"), `${id}\n`);
    if (guard !== null) fs.writeFileSync(path.join(dir, "guard.json"), typeof guard === "string" ? guard : JSON.stringify(guard, null, 2));
    return dir;
  };
  // script: the recording script to run (a copy of the plugin's, for the cases that replace the runner)
  const record = (id, dir, { tracker: t = tracker, fix, recheck = false, script = RECORD } = {}) => {
    const args = [script, ...(recheck ? ["--recheck"] : []), specs, "demo", id, dir, t, ...(fix ? [fix] : [])];
    const r = spawnSync("node", args, {
      encoding: "utf8",
      env: { ...process.env, TLC_CMD: wrapper, FAKE_FIXTURES: path.join(FX, "captured"), TMPDIR: root },
    });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  // commit a change to the covered repo: files is { relative path: text, or null to delete it }
  const commit = (files, msg = "change") => {
    for (const [f, text] of Object.entries(files)) {
      if (text === null) fs.rmSync(path.join(repo, f));
      else {
        fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
        fs.writeFileSync(path.join(repo, f), text);
      }
    }
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-qm", msg);
    return gitIn(repo, "rev-parse", "HEAD");
  };
  const head = () => gitIn(repo, "rev-parse", "HEAD");
  const manifest = () => JSON.parse(fs.readFileSync(path.join(specs, "demo.guards.json"), "utf8"));
  // the plugin's recording script and what it imports, copied into the sandbox with the layout it expects
  // (scripts/../../../review-tracker/server/guards.mjs), so a test can replace the runner beside it
  const copyPlugin = () => {
    const at = path.join(root, "plugin");
    const scripts = path.join(at, "skills/spec-guard/scripts");
    const server = path.join(at, "review-tracker/server");
    fs.mkdirSync(scripts, { recursive: true });
    fs.mkdirSync(server, { recursive: true });
    for (const f of ["guards.mjs", "workspace.mjs"]) fs.copyFileSync(path.join(PLUGIN, "review-tracker/server", f), path.join(server, f));
    for (const f of ["guard-record.mjs", "tlc-check.sh"]) fs.copyFileSync(path.join(SCRIPTS, f), path.join(scripts, f));
    return { record: path.join(scripts, "guard-record.mjs"), runner: path.join(scripts, "tlc-check.sh") };
  };
  const read = (f) => fs.readFileSync(path.join(specs, f), "utf8");
  const exists = (f) => fs.existsSync(path.join(specs, f));
  const markers = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : []);
  return { root, specs, repo, tracker, model, record, commit, head, manifest, copyPlugin, read, exists, markers, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const section = (text, id) => {
  const m = new RegExp(`^## ${id}\\n[\\s\\S]*?(?=^## |(?![\\s\\S]))`, "m").exec(text);
  return m ? m[0] : null;
};
const row = (text, id) => text.split("\n").find((l) => l.startsWith(`| ${id} |`));

test("P-15.1 a violated rule: exit 1, the section has result failed and the checker's counterexample trace", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", VIOLATED);
    const r = s.record("KI-2", dir);
    assert.equal(r.rc, 1, r.err);
    const sec = section(s.read("demo.guards.md"), "KI-2");
    assert.ok(sec, "a section for KI-2");
    assert.match(sec, /^- Result: failed$/m);
    // the captured counterexample: a double charge, as the checker printed it
    assert.match(sec, /^State 1: \[Init\] /m);
    assert.match(sec, /^State \d+: \[\w+\] .*charges = 2/m);
    assert.doesNotMatch(sec, /^- Result: pass$/m);
  } finally { s.done(); }
});

test("P-15.2 the same model with the fix: exit 0, the section has the rule, the bounds and result pass", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    const r = s.record("KI-2", dir);
    assert.equal(r.rc, 0, r.err);
    const sec = section(s.read("demo.guards.md"), "KI-2");
    assert.ok(sec, "a section for KI-2");
    assert.match(sec, /^- Result: pass$/m);
    assert.match(sec, /AtMostOneCharge/, "the rule, from the model's files");
    assert.match(sec, /charges <= 1/, "the rule's definition, from Rules.tla");
    assert.match(sec, /MaxAttempts = 2/, "the bounds, from Normal.cfg");
    assert.match(sec, /UseKey = TRUE/);
    assert.match(sec, /KI-2/);
    assert.match(sec, DATE);
    assert.doesNotMatch(sec, /State 1:/, "a pass carries no trace");
  } finally { s.done(); }
});

test("P-15.3 a build that is open, aborted or another slug's, or an entry that is not in the file: non-zero, nothing written", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    const kiBefore = s.read("demo.known-issues.md");
    const cases = [
      ["open", { ...COMPLETE, status: "open", outcome: null }, "KI-2"],
      ["aborted", { ...COMPLETE, outcome: "aborted" }, "KI-2"],
      ["wave_cap", { ...COMPLETE, outcome: "wave_cap" }, "KI-2"],
      ["another slug", { ...COMPLETE, slug: "other" }, "KI-2"],
      ["no such entry", COMPLETE, "KI-9"],
    ];
    for (const [name, doc, id] of cases) {
      const t = path.join(s.root, `tracker-${name.replace(/\W/g, "")}.json`);
      fs.writeFileSync(t, JSON.stringify(doc));
      const r = s.record(id, dir, { tracker: t });
      assert.notEqual(r.rc, 0, `${name}: exit ${r.rc}`);
      assert.equal(s.exists("demo.guards.md"), false, `${name}: no guards file`);
      assert.equal(s.read("demo.known-issues.md"), kiBefore, `${name}: known-issues file untouched`);
      assert.deepEqual(s.markers(), [], `${name}: the checker never ran`);
    }
    // a tracker file that is missing, too
    const r = s.record("KI-2", dir, { tracker: path.join(s.root, "nope.json") });
    assert.notEqual(r.rc, 0);
    assert.equal(s.exists("demo.guards.md"), false);
  } finally { s.done(); }
});

test("P-15.4 the checker reports NOT CHECKED: non-zero with the reason, no result recorded, the status unchanged", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1", UNCHECKED);
    const kiBefore = s.read("demo.known-issues.md");
    const r = s.record("KI-1", dir);
    assert.notEqual(r.rc, 0);
    assert.match(r.err, /witness never reached/, "the runner's reason is reported");
    assert.equal(s.exists("demo.guards.md"), false);
    assert.equal(s.read("demo.known-issues.md"), kiBefore);
    // with a guards file already there, a NOT CHECKED run leaves it as it was
    const ok = s.model("KI-2", PASS);
    assert.equal(s.record("KI-2", ok).rc, 0);
    const guards = s.read("demo.guards.md");
    const ki = s.read("demo.known-issues.md");
    assert.notEqual(s.record("KI-1", dir).rc, 0);
    assert.equal(s.read("demo.guards.md"), guards);
    assert.equal(s.read("demo.known-issues.md"), ki);
  } finally { s.done(); }
});

test("P-15.5 two entries, two model directories: each recording gives the checker its own entry's marker, both sections stay, a re-run replaces only its own", () => {
  const s = sandbox();
  try {
    const d1 = s.model("KI-1", VIOLATED);
    const d2 = s.model("KI-3", PASS);
    assert.equal(s.record("KI-1", d1).rc, 1);
    const first = s.markers();
    assert.ok(first.length > 0 && first.every((m) => m === "KI-1"), `first recording saw only KI-1: ${first}`);
    assert.equal(s.record("KI-3", d2).rc, 0);
    const all = s.markers();
    assert.ok(all.slice(first.length).length > 0 && all.slice(first.length).every((m) => m === "KI-3"), `second recording saw only KI-3: ${all.slice(first.length)}`);
    const file = s.read("demo.guards.md");
    assert.ok(section(file, "KI-1") && section(file, "KI-3"), "both sections are in the file");
    assert.match(section(file, "KI-1"), /^- Result: failed$/m);
    assert.match(section(file, "KI-3"), /^- Result: pass$/m);
    // re-run the first, now fixed: its section is replaced, the second is byte-identical
    const third = s.model("KI-1", PASS);
    assert.equal(s.record("KI-1", third).rc, 0);
    const after = s.read("demo.guards.md");
    assert.equal(section(after, "KI-3"), section(file, "KI-3"));
    assert.match(section(after, "KI-1"), /^- Result: pass$/m);
    assert.equal((after.match(/^## KI-1$/gm) ?? []).length, 1, "one section for KI-1");
    assert.doesNotMatch(section(after, "KI-1"), /State 1:/);
  } finally { s.done(); }
});

test("P-15.6 the live checker test has a case that runs the recording script with the real checker: failed with a trace on the broken configuration, pass on the model as it is", () => {
  const text = fs.readFileSync(LIVE, "utf8");
  const at = text.indexOf("guard-record.mjs");
  assert.ok(at >= 0, "tlc-live.sh runs guard-record.mjs");
  const live = text.slice(text.indexOf("== the recording script"));
  assert.match(live, /node \$RECORD /, "the case runs the recording script");
  assert.doesNotMatch(live, /TLC_CMD=/, "with the real checker: no TLC_CMD in the case");
  assert.match(live, /cp \$MODEL\/Broken\.cfg \$G\/broken\/Normal\.cfg/, "one model has the broken configuration as its bounds");
  assert.match(live, /cp \$MODEL\/\* \$G\/asis\//, "one model is the example as it is");
  assert.match(live, /- Result: failed/);
  assert.match(live, /State 1:/, "the failed case asserts a trace");
  assert.match(live, /- Result: pass/);
});

test("P-16.1 after a pass the entry's Status reads guarded <date> and every other row is byte-identical", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1", PASS);
    const before = s.read("demo.known-issues.md");
    assert.equal(s.record("KI-1", dir).rc, 0);
    const after = s.read("demo.known-issues.md");
    assert.match(row(after, "KI-1"), /^\| KI-1 \| plan F-009 \| process dies between the row write and the Slack call \| card still shows buttons \| re-send the update \| guarded \d{4}-\d{2}-\d{2} \|$/);
    const strip = (t) => t.split("\n").filter((l) => !l.startsWith("| KI-1 |"));
    assert.deepEqual(strip(after), strip(before), "every other line is as it was");
  } finally { s.done(); }
});

test("P-16.2 after a failure the Status reads guard failed <date>: <slug>-ki-<n>, or the fix slug passed", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", VIOLATED);
    assert.equal(s.record("KI-2", dir).rc, 1);
    assert.match(row(s.read("demo.known-issues.md"), "KI-2"), /\| guard failed \d{4}-\d{2}-\d{2}: demo-ki-2 \|$/);
    const dir3 = s.model("KI-3", VIOLATED);
    assert.equal(s.record("KI-3", dir3, { fix: "demo-late-response" }).rc, 1);
    const ki = s.read("demo.known-issues.md");
    assert.match(row(ki, "KI-3"), /\| guard failed \d{4}-\d{2}-\d{2}: demo-late-response \|$/);
    assert.match(row(ki, "KI-1"), /\| open \|$/, "an entry not chosen keeps its status");
  } finally { s.done(); }
});

test("the recorded rule skips block comments the way the checker runner does: same line, across lines, and \\* line comments", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    // the same text goes to Broken.cfg: the runner refuses a Broken.cfg that differs from Normal.cfg in anything but one constant
    const extra = [
      "",
      "(* one-line comment *) INVARIANT SameLineGhost (* trailing *)",
      "(* a candidate rule for a later check",
      "INVARIANT MultiLineGhost",
      "*)",
      "\\* INVARIANT LineGhost",
      "INVARIANT (* nested open (* still the first close *) NestedTail",
      "",
    ].join("\n");
    fs.appendFileSync(path.join(dir, "Normal.cfg"), extra);
    fs.appendFileSync(path.join(dir, "Broken.cfg"), extra);
    // The two extra rules are active, so each needs a negative control of its own: Broken.<Rule>.cfg, a copy of the new
    // Broken.cfg, that violates that rule. The captured TLC output only ever violates AtMostOneCharge, so the output for
    // these two is SYNTHETIC: broken-violated.out with the rule name replaced, exit code 12, written in the sandbox root and
    // mapped by absolute path (fake-tlc.sh takes an absolute path without the extension as the fixture).
    const synthetic = ["SameLineGhost", "NestedTail"];
    const broken = fs.readFileSync(path.join(FX, "captured/broken-violated.out"), "utf8");
    for (const rule of synthetic) {
      fs.copyFileSync(path.join(dir, "Broken.cfg"), path.join(dir, `Broken.${rule}.cfg`));
      const fixture = path.join(s.root, `synthetic-${rule}`);
      fs.writeFileSync(`${fixture}.out`, broken.replaceAll("AtMostOneCharge", rule));
      fs.writeFileSync(`${fixture}.rc`, "12\n");
      fs.appendFileSync(path.join(dir, "replay.map"), `Broken.${rule}.cfg ${fixture}\n`);
    }
    const r = s.record("KI-2", dir);
    assert.equal(r.rc, 0, r.err);
    const sec = section(s.read("demo.guards.md"), "KI-2");
    const rule = sec.match(/^- Rule: .*$/m)[0];
    assert.match(rule, /AtMostOneCharge/);
    assert.match(rule, /SameLineGhost/, "an active invariant beside a closed comment is recorded");
    assert.match(rule, /NestedTail/, "the first *) closes a comment, as in the runner");
    assert.doesNotMatch(rule, /MultiLineGhost|LineGhost: |nested|candidate/);
    assert.doesNotMatch(rule, /\bLineGhost\b/);
  } finally { s.done(); }
});

// ---- the manifest entry, the refusals, the runner's exit code, a blocked re-check and --recheck ----

const HEX64 = /^[0-9a-f]{64}$/;
const REPRODUCED = { correspondence: "reproduced", command: "npm test", mutation: "drops the idempotency key", date: "2026-11-01", detected: true };

test("P-30.1 after a pass the manifest holds one entry bound to the committed file, the repo HEAD, the model digest, the negative control and a receipt directory", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    const r = s.record("KI-2", dir);
    assert.equal(r.rc, 0, r.err);
    const doc = s.manifest();
    assert.equal(doc.schema_version, 1);
    assert.equal(doc.slug, "demo");
    assert.equal(doc.guards.length, 1, "one entry for the KI");
    const g = doc.guards[0];
    assert.equal(g.known_issue, "KI-2");
    assert.equal(g.status, "model_checked");
    assert.equal(g.property, GUARD.property);
    assert.equal(g.kind, "safety");
    // the covered file, as committed
    const committed = spawnSync("git", ["-C", s.repo, "show", `HEAD:${COVERED}`], { encoding: null }).stdout;
    assert.equal(g.coverage.length, 1);
    assert.equal(g.coverage[0].path, COVERED);
    assert.deepEqual(g.coverage[0].symbols, ["retryCharge"]);
    assert.equal(g.coverage[0].sha256, sha256(committed), "the sha256 of the committed file");
    assert.equal(g.synchronized_revisions["."], s.head(), "the repo HEAD the guard was recorded at");
    // what the checker ran
    assert.match(g.evidence.model_sha256, HEX64);
    assert.match(g.evidence.negative_controls.AtMostOneCharge, /^Broken\.cfg /, "the rule's negative control names the config that violated it");
    assert.equal(g.evidence.correspondence.correspondence, "unverified");
    assert.equal(g.evidence.witness_reached, true);
    // the receipt: a directory under the specs directory with the checker's complete output per run, and the runner's own
    const receipt = path.join(s.specs, g.evidence.receipt);
    assert.ok(fs.statSync(receipt).isDirectory(), `${g.evidence.receipt} is a directory`);
    for (const f of ["P-2.1.normal.out", "P-2.1.witness.out", "P-2.1.broken.out", "runner.out"]) assert.ok(fs.existsSync(path.join(receipt, f)), `${f} is in the receipt`);
    assert.match(fs.readFileSync(path.join(receipt, "runner.out"), "utf8"), /^P-2\.1: holds$/m);
    // the guards file, rendered from the entry
    const sec = section(s.read("demo.guards.md"), "KI-2");
    assert.match(sec, /^- Property: A retry never charges twice$/m);
    assert.match(sec, /^- Covers:$/m);
    assert.match(sec, /^ {2}- `src\/checkout\.ts` \(retryCharge\) sha256 [0-9a-f]{12}$/m);
    assert.match(sec, /^- Synced at: [0-9a-f]{12}$/m);
    assert.match(sec, /^- Negative controls: AtMostOneCharge <- Broken\.cfg /m);
    assert.match(sec, /^- Correspondence: unverified/m);
  } finally { s.done(); }
});

test("P-30.2 after a violation the entry is violated and carries the counterexample trace and the fix slug", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", VIOLATED);
    assert.equal(s.record("KI-2", dir).rc, 1);
    let g = s.manifest().guards[0];
    assert.equal(g.status, "violated");
    assert.match(g.evidence.trace, /^State 1: /m);
    assert.match(g.evidence.trace, /^State \d+: \[\w+\] .*charges = 2/m);
    assert.equal(g.fix_slug, "demo-ki-2");
    assert.deepEqual(g.evidence.negative_controls, {}, "a violation has no negative control");
    assert.ok(fs.existsSync(path.join(s.specs, g.evidence.receipt, "P-2.1.normal.out")), "the checker's output is kept");
    // the fix slug passed on the command line is the one recorded
    const dir3 = s.model("KI-3", VIOLATED);
    assert.equal(s.record("KI-3", dir3, { fix: "demo-late-response" }).rc, 1);
    g = s.manifest().guards.find((x) => x.known_issue === "KI-3");
    assert.equal(g.fix_slug, "demo-late-response");
    assert.equal(s.manifest().guards.length, 2);
    assert.match(section(s.read("demo.guards.md"), "KI-2"), /^- Trace:$/m);
  } finally { s.done(); }
});

// each case changes what the recording needs; every one is refused (exit 3) with nothing written and the checker never run
const REFUSALS = [
  ["guard.json is missing", { guard: null }, null, /no guard\.json in the model directory/],
  ["guard.json has no property", { guard: { ...GUARD, property: undefined } }, null, /property: the rule in product words is required/],
  ["guard.json has an empty property", { guard: { ...GUARD, property: "  " } }, null, /property: the rule in product words is required/],
  ["guard.json is not JSON", { guard: "{ not json" }, null, /guard\.json is not JSON/],
  ["guard.json has kind liveness", { guard: { ...GUARD, kind: "liveness" } }, null, /kind must be safety/],
  ["guard.json lists no covered file", { guard: { ...GUARD, coverage: [] } }, null, /coverage: at least one/],
  ["a covered path climbs out of its repo", { guard: { ...GUARD, coverage: [{ path: "../outside.ts", symbols: ["retryCharge"] }] } }, null, /coverage\[0\]\.path must be relative to its repo/],
  ["a covered path is absolute", { guard: { ...GUARD, coverage: [{ path: "/etc/hosts", symbols: ["retryCharge"] }] } }, null, /coverage\[0\]\.path must be relative to its repo/],
  ["a covered file has uncommitted edits", {}, (s) => fs.appendFileSync(path.join(s.repo, COVERED), "// edited\n"), /has uncommitted changes/],
  ["a covered file is untracked", { guard: { ...GUARD, coverage: [{ path: "src/new.ts", symbols: ["fresh"] }] } }, (s) => fs.writeFileSync(path.join(s.repo, "src/new.ts"), "export const fresh = 1;\n"), /src\/new\.ts has uncommitted changes \(or is not committed\)/],
  ["a covered file does not exist", { guard: { ...GUARD, coverage: [{ path: "src/nope.ts", symbols: ["retryCharge"] }] } }, null, /covered file src\/nope\.ts is not in /],
  ["a covered symbol is not in the file", { guard: { ...GUARD, coverage: [{ path: COVERED, symbols: ["retryCharge", "refundCharge"] }] } }, null, /does not name refundCharge/],
  ["a covered repo the build does not know", { guard: { ...GUARD, coverage: [{ repo: "web", path: COVERED, symbols: ["retryCharge"] }] } }, null, /covered repo web is not one the build knows/],
  ["the negative control was reproduced but did not detect the broken code", { guard: { ...GUARD, negative_control: { ...REPRODUCED, detected: false } } }, null, /negative_control\.detected must be true/],
];

test("P-30.3 a guard.json that is missing or invalid, or covered code that is missing, uncommitted or without its symbol: exit 3, nothing written, the checker never ran", () => {
  for (const [name, modelOpts, prepare, reason] of REFUSALS) {
    const s = sandbox(); // one sandbox per case: a change to the repo never reaches the next case
    try {
      const dir = s.model("KI-2", PASS, modelOpts);
      prepare?.(s);
      const kiBefore = s.read("demo.known-issues.md");
      const r = s.record("KI-2", dir);
      assert.equal(r.rc, 3, `${name}: exit ${r.rc}: ${r.err}`);
      assert.match(r.err, /guard-record: refused: /, `${name}: refused, not crashed: ${r.err}`);
      assert.match(r.err, reason, `${name}: ${r.err}`);
      assert.equal(s.exists("demo.guards.md"), false, `${name}: no guards file`);
      assert.equal(s.exists("demo.guards.json"), false, `${name}: no manifest`);
      assert.equal(s.exists("demo.guards.evidence"), false, `${name}: no evidence directory`);
      assert.equal(s.read("demo.known-issues.md"), kiBefore, `${name}: known-issues file untouched`);
      assert.deepEqual(s.markers(), [], `${name}: the checker never ran`);
    } finally { s.done(); }
  }
});

test("P-30.4 a reproduced negative control that detected the broken code is recorded as the correspondence", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS, { guard: { ...GUARD, negative_control: REPRODUCED } });
    const r = s.record("KI-2", dir);
    assert.equal(r.rc, 0, r.err);
    assert.deepEqual(s.manifest().guards[0].evidence.correspondence, REPRODUCED);
    assert.match(section(s.read("demo.guards.md"), "KI-2"), /^- Correspondence: reproduced on 2026-11-01: `npm test` detected drops the idempotency key$/m);
  } finally { s.done(); }
});

// The runner's own exit code must agree with its outcome line. The runner beside a copy of the recording script is replaced
// by a stub; the copy has the layout the script imports from (plugin/skills/spec-guard/scripts, plugin/review-tracker/server).
test("P-30.5 a runner that printed holds but exited 1, or was killed after printing it, is NOT CHECKED: exit 2, nothing written", () => {
  const cases = [
    ["exits 1 after the holds line", "#!/bin/sh\necho 'P-2.1: holds'\nexit 1\n", /printed holds but exited 1, not 0/],
    ["is killed after the holds line", "#!/bin/sh\necho 'P-2.1: holds'\nkill -TERM $$\n", /stopped by SIGTERM/],
    ["prints VIOLATED but exits 0", "#!/bin/sh\necho 'P-2.1: VIOLATED'\nexit 0\n", /printed VIOLATED but exited 0, not 1/],
    ["prints no outcome line", "#!/bin/sh\necho 'something else'\nexit 0\n", /printed no outcome line for P-2\.1/],
  ];
  for (const [name, stub, reason] of cases) {
    const s = sandbox();
    try {
      const plugin = s.copyPlugin();
      fs.writeFileSync(plugin.runner, stub, { mode: 0o755 });
      const dir = s.model("KI-2", PASS);
      const kiBefore = s.read("demo.known-issues.md");
      const r = s.record("KI-2", dir, { script: plugin.record });
      assert.equal(r.rc, 2, `${name}: exit ${r.rc}: ${r.err}`);
      assert.match(r.err, /guard-record: KI-2 NOT CHECKED: /, name);
      assert.match(r.err, reason, `${name}: ${r.err}`);
      assert.equal(s.exists("demo.guards.md"), false, `${name}: no guards file`);
      assert.equal(s.exists("demo.guards.json"), false, `${name}: no manifest`);
      assert.equal(s.exists("demo.guards.evidence"), false, `${name}: the evidence directory is removed`);
      assert.equal(s.read("demo.known-issues.md"), kiBefore, `${name}: known-issues file untouched`);
    } finally { s.done(); }
  }
});

test("P-30.6 a stub runner that agrees with its outcome line is recorded: the copy of the plugin the stub tests use is a faithful harness", () => {
  const s = sandbox();
  try {
    const plugin = s.copyPlugin();
    fs.writeFileSync(plugin.runner, "#!/bin/sh\necho 'P-2.1: holds'\nexit 0\n", { mode: 0o755 });
    const r = s.record("KI-2", s.model("KI-2", PASS), { script: plugin.record });
    assert.equal(r.rc, 0, r.err);
    assert.equal(s.manifest().guards[0].status, "model_checked");
    assert.equal(s.manifest().guards[0].evidence.witness_reached, false, "the stub printed no witness line");
  } finally { s.done(); }
});

test("P-30.7 NOT CHECKED after an earlier pass: the entry goes stale, the earlier result is kept and the synced revision does not move", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    assert.equal(s.record("KI-2", dir).rc, 0);
    const before = s.manifest().guards[0];
    assert.equal(before.status, "model_checked");
    // the repo moves on without touching the covered file, so a recording that advanced the revision would show it
    const moved = s.commit({ "README.md": "# demo\n" });
    assert.notEqual(moved, before.synchronized_revisions["."]);
    s.model("KI-2", UNCHECKED); // the same model directory, now a checker whose witness is never reached
    const r = s.record("KI-2", dir);
    assert.equal(r.rc, 2, r.err);
    assert.match(r.err, /KI-2 NOT CHECKED: witness never reached/);
    const g = s.manifest().guards[0];
    assert.equal(g.status, "stale");
    assert.match(g.stale_reason, /^check blocked: /);
    assert.match(g.stale_reason, /witness never reached/);
    assert.equal(g.last_verified.status, "model_checked", "the earlier pass is kept");
    assert.equal(g.last_verified.date, before.last_verified.date);
    assert.deepEqual(g.synchronized_revisions, before.synchronized_revisions, "the synced revisions are not advanced");
    assert.notEqual(g.synchronized_revisions["."], moved);
    assert.deepEqual(g.coverage, before.coverage);
    assert.match(g.blocked.reason, /witness never reached/);
    assert.match(row(s.read("demo.known-issues.md"), "KI-2"), /\| guard stale \d{4}-\d{2}-\d{2} \|$/);
    const sec = section(s.read("demo.guards.md"), "KI-2");
    assert.match(sec, /^- Result: stale$/m);
    assert.match(sec, /^- Stale: check blocked: /m);
    assert.match(sec, /^- Last result: pass on \d{4}-\d{2}-\d{2}$/m);
  } finally { s.done(); }
});

test("P-30.8 NOT CHECKED with no earlier pass writes nothing, also when the earlier result was a violation", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", VIOLATED);
    assert.equal(s.record("KI-2", dir).rc, 1);
    const manifest = fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8");
    const guards = s.read("demo.guards.md");
    const ki = s.read("demo.known-issues.md");
    s.model("KI-2", UNCHECKED);
    const r = s.record("KI-2", dir);
    assert.equal(r.rc, 2, r.err);
    assert.equal(fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8"), manifest, "the violated entry is as it was");
    assert.equal(s.read("demo.guards.md"), guards);
    assert.equal(s.read("demo.known-issues.md"), ki);
  } finally { s.done(); }
});

test("P-30.9 --recheck is refused (3) when nothing was recorded, and the checker does not run", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    const r = s.record("KI-2", dir, { recheck: true });
    assert.equal(r.rc, 3, r.err);
    assert.match(r.err, /KI-2 has no recorded guard to check/);
    assert.equal(s.exists("demo.guards.json"), false);
    assert.equal(s.exists("demo.guards.md"), false);
    assert.deepEqual(s.markers(), []);
  } finally { s.done(); }
});

test("P-30.10 --recheck is refused (3) after the covered file was changed and committed; the entry stays as it was", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    assert.equal(s.record("KI-2", dir).rc, 0);
    const manifest = fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8");
    const guards = s.read("demo.guards.md");
    const ki = s.read("demo.known-issues.md");
    const ran = s.markers().length;
    // still names retryCharge and committed: the drift check is what refuses, not the coverage check
    s.commit({ [COVERED]: `${SOURCE}// retries are capped at 3\n` });
    const r = s.record("KI-2", dir, { recheck: true });
    assert.equal(r.rc, 3, r.err);
    assert.match(r.err, /KI-2 drifted since it was recorded \(src\/checkout\.ts changed\)/);
    assert.equal(s.markers().length, ran, "the checker did not run again");
    assert.equal(fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8"), manifest);
    assert.equal(s.read("demo.guards.md"), guards);
    assert.equal(s.read("demo.known-issues.md"), ki);
  } finally { s.done(); }
});

test("P-30.11 --recheck is refused (3) after the model directory changed", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    assert.equal(s.record("KI-2", dir).rc, 0);
    fs.appendFileSync(path.join(dir, "Rules.tla"), "\\* a comment\n");
    const ran = s.markers().length;
    const r = s.record("KI-2", dir, { recheck: true });
    assert.equal(r.rc, 3, r.err);
    assert.match(r.err, /the model in demo\.guards\/KI-2 changed since it was checked/);
    assert.equal(s.markers().length, ran);
  } finally { s.done(); }
});

test("P-30.12 --recheck passes (0) when nothing changed, runs the checker again and keeps one entry", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    assert.equal(s.record("KI-2", dir).rc, 0);
    const first = s.manifest().guards[0];
    const ran = s.markers().length;
    const r = s.record("KI-2", dir, { recheck: true });
    assert.equal(r.rc, 0, r.err);
    assert.ok(s.markers().length > ran, "the checker ran again");
    const doc = s.manifest();
    assert.equal(doc.guards.length, 1);
    assert.equal(doc.guards[0].status, "model_checked");
    assert.deepEqual(doc.guards[0].synchronized_revisions, first.synchronized_revisions);
    assert.deepEqual(doc.guards[0].coverage, first.coverage);
    assert.equal(doc.guards[0].evidence.model_sha256, first.evidence.model_sha256);
    assert.match(row(s.read("demo.known-issues.md"), "KI-2"), /\| guarded \d{4}-\d{2}-\d{2} \|$/);
  } finally { s.done(); }
});

// ---- evidence directories are never shared, and a workspace build ----

// what each evidence directory of one entry holds: { directory name: { file: sha256 of its bytes } }
const evidenceOf = (s, id = "KI-2") => {
  const base = path.join(s.specs, "demo.guards.evidence", id);
  if (!fs.existsSync(base)) return {};
  const walk = (dir, rel = "") =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), `${rel}${e.name}/`) : [[`${rel}${e.name}`, sha256(fs.readFileSync(path.join(dir, e.name)))]]));
  return Object.fromEntries(fs.readdirSync(base).sort().map((name) => [name, Object.fromEntries(walk(path.join(base, name)).sort(([a], [b]) => (a < b ? -1 : 1)))]));
};

test("P-30.13 two records of one entry never share an evidence directory: the receipt is the latest one's, and a NOT CHECKED re-record leaves the earlier ones as they were", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    assert.equal(s.record("KI-2", dir).rc, 0);
    const firstReceipt = s.manifest().guards[0].evidence.receipt;
    const firstName = path.posix.basename(firstReceipt);
    const afterFirst = evidenceOf(s);
    assert.deepEqual(Object.keys(afterFirst), [firstName]);
    const firstOut = fs.readFileSync(path.join(s.specs, firstReceipt, "runner.out"));
    assert.match(firstOut.toString("utf8"), /^P-2\.1: holds$/m);

    // the same entry again, straight away, with a violated replay
    s.model("KI-2", VIOLATED);
    const second = s.record("KI-2", dir);
    assert.equal(second.rc, 1, second.err);
    const afterSecond = evidenceOf(s);
    const names = Object.keys(afterSecond);
    assert.equal(names.length, 2, `two evidence directories: ${names}`);
    for (const n of names) assert.match(n, /^\d{8}T\d{9}Z-\d+(-\d+)?$/, "named by UTC time to the millisecond, the pid and, when needed, a counter");
    const secondName = names.find((n) => n !== firstName);
    assert.ok(secondName, "a directory other than the first one's");
    const g = s.manifest().guards[0];
    assert.equal(g.status, "violated");
    assert.equal(g.evidence.receipt, `demo.guards.evidence/KI-2/${secondName}`, "the receipt points at the second recording");
    assert.notEqual(g.evidence.receipt, firstReceipt);
    assert.ok(fs.statSync(path.join(s.specs, g.evidence.receipt)).isDirectory(), "the second receipt exists");
    const secondOut = fs.readFileSync(path.join(s.specs, g.evidence.receipt, "runner.out"));
    assert.match(secondOut.toString("utf8"), /^P-2\.1: VIOLATED$/m, "the second receipt holds the second run's runner.out");
    assert.ok(second.out.includes(path.join(s.specs, g.evidence.receipt)), `the script names the second directory: ${second.out}`);
    assert.deepEqual(afterSecond[firstName], afterFirst[firstName], "the first receipt is as it was");
    assert.deepEqual(fs.readFileSync(path.join(s.specs, firstReceipt, "runner.out")), firstOut);
    assert.match(section(s.read("demo.guards.md"), "KI-2"), new RegExp(`^- Evidence: \`demo\\.guards\\.evidence/KI-2/${secondName}\`$`, "m"));

    // then a NOT CHECKED re-record: no earlier pass is current, so it writes nothing and takes nothing away
    const manifest = fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8");
    s.model("KI-2", UNCHECKED);
    const third = s.record("KI-2", dir);
    assert.equal(third.rc, 2, third.err);
    assert.match(third.err, /KI-2 NOT CHECKED: witness never reached/);
    assert.deepEqual(evidenceOf(s), afterSecond, "both earlier receipt directories are untouched, byte for byte, and no other is left");
    assert.deepEqual(fs.readFileSync(path.join(s.specs, firstReceipt, "runner.out")), firstOut);
    assert.deepEqual(fs.readFileSync(path.join(s.specs, g.evidence.receipt, "runner.out")), secondOut);
    assert.equal(fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8"), manifest, "the violated entry is as it was");
  } finally { s.done(); }
});

test("P-30.14 a workspace build: coverage names its repo, each repo's HEAD is recorded under its alias, and a coverage item with no repo is refused", () => {
  const s = sandbox();
  try {
    // the workspace is not the tracker file's directory: a relative repo path resolves against `workspace`
    const ws = path.join(s.root, "workspace");
    const repoAt = (name, file, text) => {
      const dir = path.join(ws, name);
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
      gitIn(dir, "init", "-q");
      gitIn(dir, "add", "-A");
      gitIn(dir, "commit", "-qm", "base");
      return dir;
    };
    const WEB_FILE = "src/cart.ts";
    const WEB_SOURCE = "export function showTotal(cart) {\n  return cart.items.reduce((n, i) => n + i.price, 0);\n}\n";
    const api = repoAt("repo-api", COVERED, SOURCE);
    const web = repoAt("repo-web", WEB_FILE, WEB_SOURCE);
    const apiHead = gitIn(api, "rev-parse", "HEAD");
    const webHead = gitIn(web, "rev-parse", "HEAD");
    assert.notEqual(apiHead, webHead, "two repos, two different HEADs, so a swapped alias would show");
    const tracker = path.join(s.root, "tracker-workspace.json");
    fs.writeFileSync(tracker, JSON.stringify({ ...COMPLETE, layout: 3, workspace: ws, repos: { api: { path: "repo-api" }, web: { path: "repo-web" } } }));

    // an item with no repo means the single-repo alias, which this build does not have: refused, nothing written, no checker run
    const bare = s.model("KI-3", PASS, { guard: { ...GUARD, coverage: [{ path: COVERED, symbols: ["retryCharge"] }] } });
    const kiBefore = s.read("demo.known-issues.md");
    const refused = s.record("KI-3", bare, { tracker });
    assert.equal(refused.rc, 3, refused.err);
    assert.match(refused.err, /guard-record: refused: covered file src\/checkout\.ts names no repo, and this build has several: add "repo" \(api, web\)/, "the repos the build does know are listed");
    assert.equal(s.exists("demo.guards.md"), false, "no guards file");
    assert.equal(s.exists("demo.guards.json"), false, "no manifest");
    assert.equal(s.exists("demo.guards.evidence"), false, "no evidence directory");
    assert.equal(s.read("demo.known-issues.md"), kiBefore, "known-issues file untouched");
    assert.deepEqual(s.markers(), [], "the checker never ran");

    // each item names its repo: recorded, with every repo's HEAD under its alias
    const coverage = [{ repo: "api", path: COVERED, symbols: ["retryCharge"] }, { repo: "web", path: WEB_FILE, symbols: ["showTotal"] }];
    const dir = s.model("KI-2", PASS, { guard: { ...GUARD, coverage } });
    const r = s.record("KI-2", dir, { tracker });
    assert.equal(r.rc, 0, r.err);
    const g = s.manifest().guards[0];
    assert.equal(g.status, "model_checked");
    assert.deepEqual(g.synchronized_revisions, { api: apiHead, web: webHead }, "keyed by alias, each repo's own HEAD, no `.`");
    assert.deepEqual(g.coverage.map((c) => ({ repo: c.repo, path: c.path, symbols: c.symbols })), coverage, "the items keep their repo");
    assert.equal(g.coverage[0].sha256, sha256(SOURCE), "api's file, hashed in api");
    assert.equal(g.coverage[1].sha256, sha256(WEB_SOURCE), "web's file, hashed in web");
    const sec = section(s.read("demo.guards.md"), "KI-2");
    assert.match(sec, /^ {2}- `api:src\/checkout\.ts` \(retryCharge\) sha256 [0-9a-f]{12}$/m);
    assert.match(sec, /^ {2}- `web:src\/cart\.ts` \(showTotal\) sha256 [0-9a-f]{12}$/m);
    assert.doesNotMatch(sec, /^ {2}- `src\//m, "no covered file is shown without its repo");
    assert.match(sec, new RegExp(`^- Synced at: api ${apiHead.slice(0, 12)}, web ${webHead.slice(0, 12)}$`, "m"));
    assert.match(row(s.read("demo.known-issues.md"), "KI-2"), /\| guarded \d{4}-\d{2}-\d{2} \|$/);
    assert.deepEqual(s.markers().filter((m) => m !== "KI-2"), [], "only the recorded entry's checker ran");
  } finally { s.done(); }
});
