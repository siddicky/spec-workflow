// The guard stage's recording script (skills/spec-guard/scripts/guard-record.mjs), with the fake checker the runner's
// contract suite uses (fixtures/tlc/fake-tlc.sh replaying captured TLC output). The runner starts the checker in a private
// copy of the model directory, so each model holds a marker file naming its entry and a wrapper around the fake checker
// records the marker it finds where it was started. Temp directories are under os.tmpdir().
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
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

// replay maps: config -> captured fixture, for the runner's three TLC runs
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const VIOLATED = ["Normal.cfg normal-violated", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const UNCHECKED = ["Normal.cfg pass-normal", "Witness.cfg witness-unreached", "Broken.cfg broken-violated"];

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "spec-guard-"));
  const specs = path.join(root, "specs");
  fs.mkdirSync(specs);
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), KI_FILE);
  const tracker = path.join(root, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify(COMPLETE));
  // the wrapper around the fake checker: records the marker file found where the checker was started
  const log = path.join(root, "markers.log");
  const wrapper = path.join(root, "checker.sh");
  fs.writeFileSync(
    wrapper,
    `#!/bin/sh\nprintf '%s\\n' "$(cat entry.marker 2>/dev/null || echo NO-MARKER)" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"\n`,
    { mode: 0o755 },
  );
  const model = (id, replay) => {
    const dir = path.join(specs, "demo.guards", id);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, "replay.map"), replay.join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "entry.marker"), `${id}\n`);
    return dir;
  };
  const record = (id, dir, { tracker: t = tracker, fix } = {}) => {
    const args = [RECORD, specs, "demo", id, dir, t, ...(fix ? [fix] : [])];
    const r = spawnSync("node", args, {
      encoding: "utf8",
      env: { ...process.env, TLC_CMD: wrapper, FAKE_FIXTURES: path.join(FX, "captured"), TMPDIR: root },
    });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const read = (f) => fs.readFileSync(path.join(specs, f), "utf8");
  const exists = (f) => fs.existsSync(path.join(specs, f));
  const markers = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : []);
  return { root, specs, tracker, model, record, read, exists, markers, done: () => fs.rmSync(root, { recursive: true, force: true }) };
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
  // Interim shape (guard-integrity step 1): every active rule of Normal.cfg now needs a broken config that violates it, and the
  // added invariants SameLineGhost and NestedTail have none, so the runner says NOT CHECKED at the first uncovered rule and
  // nothing is recorded. Broken.cfg carries the same added lines, so the one-constant delta check still passes and the test
  // reaches the per-rule check. That the first active ghost is named shows the runner reads an invariant beside a closed
  // comment; it does not show the commented ones are skipped (only the first uncovered rule is named). Step 2 restores that
  // with the recorder's own rule_text check.
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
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
    const r = s.record("KI-2", dir);
    assert.equal(r.rc, 2, r.err);
    assert.match(r.err, /no broken config violates SameLineGhost/, "the first active ghost is the first uncovered rule");
    assert.doesNotMatch(r.err, /MultiLineGhost|\bLineGhost\b|candidate/);
  } finally { s.done(); }
});
