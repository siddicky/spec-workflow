// The guard stage's recording script (skills/spec-guard/scripts/guard-record.mjs), with the fake checker the runner's
// contract suite uses (fixtures/tlc/fake-tlc.sh replaying captured TLC output). The sandbox root holds two dirs:
//   repo/     a git repository: commit A is the build head, commit B (a child of A that changes src/app.txt) the checkout
//             HEAD. It holds .claude/specs/ with the known-issues file and demo.guards/<KI>/ (the model dirs).
//   outside/  the tracker JSON, the checker wrapper, the marker log and TMPDIR.
// The runner starts the checker in a private copy of the model directory, so each model holds a marker file naming its entry
// and the wrapper around the fake checker records the marker it finds where it was started.
// The fake checker runs under TLC_CMD, a custom checker that can never be credited: a recording through it is blocked with the
// reason "unpinned checker": its section says `- Current result: blocked`, and its Status is `open` where the entry was open (a
// blocked attempt only demotes a `guarded` Status; guard-record-history.test.mjs). The assertions that such a run wrote `guarded` or
// `guard failed` therefore moved to the pinned live checks (tlc-live.sh) and to guard-record-history.test.mjs; each keeps its
// P-id in a comment naming its destination.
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

const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spec-guard-")));
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  const specs = path.join(repo, ".claude/specs");
  fs.mkdirSync(path.join(outside, "tmp"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(repo, "src/app.txt"), "one\n");
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), KI_FILE);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "A");
  const A = git(repo, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(repo, "src/app.txt"), "two\n");
  git(repo, "commit", "-q", "-am", "B");
  const tracker = path.join(outside, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({ ...COMPLETE, repo, final_head: A }));
  // the wrapper around the fake checker: records the marker file found where the checker was started
  const log = path.join(outside, "markers.log");
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(
    wrapper,
    `#!/bin/sh\nprintf '%s\\n' "$(cat entry.marker 2>/dev/null || echo NO-MARKER)" >> ${JSON.stringify(log)}\ncp "$REPLAY_MAP" replay.map\nexec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"\n`,
    { mode: 0o755 },
  );
  const maps = new Map();
  const model = (id, replay) => {
    const dir = path.join(specs, "demo.guards", id);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, "entry.marker"), `${id}\n`);
    const map = path.join(outside, `replay-${maps.size + 1}.map`);
    fs.writeFileSync(map, replay.join("\n") + "\n");
    maps.set(dir, map);
    return dir;
  };
  const record = (id, dir, { tracker: t = tracker, fix, args } = {}) => {
    const argv = args ?? [specs, "demo", id, dir, t, ...(fix ? [fix] : [])];
    const env = { ...process.env, TLC_CMD: wrapper, FAKE_FIXTURES: path.join(FX, "captured"), TMPDIR: path.join(outside, "tmp"), REPLAY_MAP: maps.get(dir) ?? "/dev/null" };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
    const r = spawnSync("node", [RECORD, ...argv], { encoding: "utf8", env });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const read = (f) => fs.readFileSync(path.join(specs, f), "utf8");
  const exists = (f) => fs.existsSync(path.join(specs, f));
  const markers = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : []);
  const attempts = (id) => (exists(`demo.guards.evidence/${id}`) ? fs.readdirSync(path.join(specs, "demo.guards.evidence", id)).sort() : []);
  const result = (id, a = attempts(id).at(-1)) => JSON.parse(read(`demo.guards.evidence/${id}/${a}/result.json`));
  return { root, repo, specs, tracker, A, model, record, read, exists, markers, attempts, result, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const row = (text, id) => text.split("\n").find((l) => l.startsWith(`| ${id} |`));

// a recording through the fake checker is blocked as an unpinned checker: the section says so, and the Status stays as it was
function assertBlockedUnpinned(s, id, r, { ki = null } = {}) {
  assert.equal(r.rc, 2, r.err);
  assert.match(r.err, /unpinned checker/);
  const res = s.result(id);
  assert.equal(res.outcome, "blocked");
  assert.equal(res.reason, "unpinned checker");
  assert.equal(s.exists(`demo.guards.evidence/${id}/${res.attempt}/result.json`), true);
  const section = s.read("demo.guards.md").split(/^## /m).find((t) => t.startsWith(`${id}\n`));
  assert.ok(section, `the guards file has a ${id} section`);
  assert.match(section, /^- Current result: blocked$/m);
  assert.match(section, /^- Reason: unpinned checker$/m);
  if (ki !== null) assert.equal(s.read("demo.known-issues.md"), ki);
  return res;
}

test("P-15.1 a violated rule through a custom checker is blocked as unpinned: a blocked section, the Status unchanged, the evidence kept", () => {
  // P-15.1's failed section with its trace: a pinned checker only, now P-9.2 and P-9.7 (tlc-live.sh)
  const s = sandbox();
  try {
    const dir = s.model("KI-2", VIOLATED);
    const kiBefore = s.read("demo.known-issues.md");
    const r = s.record("KI-2", dir);
    assertBlockedUnpinned(s, "KI-2", r, { ki: kiBefore });
    // the runner did see the counterexample, and the attempt keeps it as TLC printed it
    const a = path.join(s.specs, "demo.guards.evidence", "KI-2", s.attempts("KI-2")[0]);
    const out = fs.readFileSync(path.join(a, "runner.stdout"), "utf8");
    assert.match(out, /^State 1: \[Init\] /m);
    assert.match(out, /^State \d+: \[\w+\] .*charges = 2/m);
    assert.match(out, /^P-2\.1: VIOLATED$/m);
  } finally { s.done(); }
});

test("P-15.2 the same model with the fix, through a custom checker: blocked as unpinned, the rule and the bounds recorded", () => {
  // P-15.2's pass section (rule, bounds, result, date): a pinned checker only, now P-9.1 (tlc-live.sh); the rule and bounds
  // text of a section is P-12.4 (guard-record-history.test.mjs)
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    const kiBefore = s.read("demo.known-issues.md");
    const res = assertBlockedUnpinned(s, "KI-2", s.record("KI-2", dir), { ki: kiBefore });
    assert.deepEqual(res.rule_text, ["AtMostOneCharge: AtMostOneCharge == charges <= 1"], "the rule and its definition, from Rules.tla");
    assert.deepEqual(res.bounds, ["CONSTANTS", "UseKey = TRUE", "MaxAttempts = 2"], "the bounds, from Normal.cfg");
    assert.equal(res.entry, "KI-2");
    assert.match(res.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(res.trace, null, "a pass carries no trace");
  } finally { s.done(); }
});

test("P-12.1 refusals (P-15.3): a build that is open, aborted or another slug's, bad arguments, an unreadable tracker, a missing entry or known-issues file: exit 3, nothing written", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-2", PASS);
    const kiBefore = s.read("demo.known-issues.md");
    // an existing guards file with a marked sentinel section: a refusal must leave its complete bytes alone
    const sentinel = "# Guards: demo\n\n<!-- guard:KI-7:begin -->\n## KI-7\n- Current result: pass\n- Note: sentinel, must survive every refusal\n<!-- guard:KI-7:end -->\n\n";
    fs.writeFileSync(path.join(s.specs, "demo.guards.md"), sentinel);
    const base = JSON.parse(fs.readFileSync(s.tracker, "utf8"));
    const cases = [
      ["open", { ...base, status: "open", outcome: null }, "KI-2"],
      ["aborted", { ...base, outcome: "aborted" }, "KI-2"],
      ["wave_cap", { ...base, outcome: "wave_cap" }, "KI-2"],
      ["another slug", { ...base, slug: "other" }, "KI-2"],
      ["no such entry", base, "KI-9"],
    ];
    const check = (name, r) => {
      assert.equal(r.rc, 3, `${name}: exit ${r.rc}: ${r.err}`);
      assert.equal(s.read("demo.guards.md"), sentinel, `${name}: the existing guards file is byte-identical to its seeded sentinel content`);
      assert.equal(s.exists("demo.guards.evidence"), false, `${name}: no attempt dir`);
      assert.equal(s.read("demo.known-issues.md"), kiBefore, `${name}: known-issues file untouched`);
      assert.deepEqual(s.markers(), [], `${name}: the checker never ran`);
    };
    for (const [name, doc, id] of cases) {
      const t = path.join(s.root, "outside", `tracker-${name.replace(/\W/g, "")}.json`);
      fs.writeFileSync(t, JSON.stringify(doc));
      check(name, s.record(id, dir, { tracker: t }));
    }
    check("tracker missing", s.record("KI-2", dir, { tracker: path.join(s.root, "outside", "nope.json") }));
    // the two cases new in P-12.1
    check("four arguments", s.record("KI-2", dir, { args: [s.specs, "demo", "KI-2", dir] }));
    check("tracker is a directory", s.record("KI-2", dir, { tracker: path.join(s.root, "outside") }));
    fs.rmSync(path.join(s.specs, "demo.known-issues.md"));
    const r = s.record("KI-2", dir);
    assert.equal(r.rc, 3, r.err);
    assert.equal(s.read("demo.guards.md"), sentinel, "missing known-issues file: the existing guards file is byte-identical");
    assert.equal(s.exists("demo.guards.evidence"), false);
    assert.deepEqual(s.markers(), []);
  } finally { s.done(); }
});

test("P-15.4 the checker reports NOT CHECKED: blocked with its reason, no result published, the status unchanged", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1", UNCHECKED);
    const kiBefore = s.read("demo.known-issues.md");
    const r = s.record("KI-1", dir);
    assert.equal(r.rc, 2, r.err);
    assert.match(r.err, /witness never reached/, "the runner's reason is reported");
    assert.match(s.result("KI-1").reason, /witness never reached/);
    assert.match(s.read("demo.guards.md"), /^- Reason: .*witness never reached/m, "the section carries the runner's reason");
    assert.equal(s.read("demo.known-issues.md"), kiBefore);
    // with another entry's section already there, a blocked run leaves that section as it was
    const other = "## KI-3\n- Result: pass\n\n";
    fs.writeFileSync(path.join(s.specs, "demo.guards.md"), `# Guards: demo\n\n${other}`);
    assert.equal(s.record("KI-1", dir).rc, 2);
    assert.ok(s.read("demo.guards.md").includes(other), "the KI-3 section is byte-identical");
    assert.equal(s.read("demo.guards.md").match(/^## KI-1$/gm).length, 1, "one KI-1 section");
    assert.equal(s.read("demo.known-issues.md"), kiBefore);
    assert.equal(s.attempts("KI-1").length, 2, "each recording adds its own attempt");
  } finally { s.done(); }
});

test("P-12.2 (P-15.5) two entries, two model directories: each recording gives the checker its own entry's marker", () => {
  // the section half of P-15.5 (both sections stay, a re-run replaces only its own, one section per entry) is
  // P-12.3 and P-12.7 in guard-record-history.test.mjs
  const s = sandbox();
  try {
    const d1 = s.model("KI-1", VIOLATED);
    const d2 = s.model("KI-3", PASS);
    assert.equal(s.record("KI-1", d1).rc, 2);
    const first = s.markers();
    assert.ok(first.length > 0 && first.every((m) => m === "KI-1"), `first recording saw only KI-1: ${first}`);
    assert.equal(s.record("KI-3", d2).rc, 2);
    const all = s.markers();
    assert.ok(all.slice(first.length).length > 0 && all.slice(first.length).every((m) => m === "KI-3"), `second recording saw only KI-3: ${all.slice(first.length)}`);
    assert.equal(s.attempts("KI-1").length, 1);
    assert.equal(s.attempts("KI-3").length, 1);
    assert.equal(s.result("KI-1").entry, "KI-1");
    assert.equal(s.result("KI-3").entry, "KI-3");
  } finally { s.done(); }
});

test("P-15.6 the live checker test runs the recording script with the real checker in eight scenarios on one git repo, prints `LIVE <id> ok` for each, and fails unless all eight print", () => {
  const text = fs.readFileSync(LIVE, "utf8");
  assert.ok(text.includes("guard-record.mjs"), "tlc-live.sh runs guard-record.mjs");
  const live = text.slice(text.indexOf("== the recording script"));
  assert.match(live, /node \$RECORD /, "the scenarios run the recording script");
  assert.doesNotMatch(live, /TLC_CMD=/, "with the real checker: no TLC_CMD in the scenarios");
  assert.match(live, /git -C \$REPO init/, "the live recording uses a git repo");
  assert.match(live, /\$W\/outside/, "the tracker lives outside the repo");
  assert.match(live, /live\.guards\/KI-/, "each entry has its own model directory under live.guards");
  assert.match(live, /fixtures\/tlc\/two-rule/, "scenario (f) uses the two-rule model");
  assert.match(live, /cp \$d\/Broken\.cfg \$d\/Normal\.cfg/, "the broken scenarios give Normal.cfg the broken configuration's content");
  assert.match(live, /- Current result: failed/);
  assert.match(live, /State 1:/, "a failed scenario asserts a trace");
  assert.match(live, /- Current result: pass/);
  assert.match(live, /- Current result: blocked/);
  for (const id of "abcdefgh") assert.ok(new RegExp(`scn_end ${id}\\b`).test(live), `scenario ${id} prints its LIVE line`);
  assert.match(live, /print "LIVE \$1 ok"/, "a scenario prints `LIVE <id> ok` when its assertions pass");
  assert.match(live, /P-9\.9: .*"a b c d e f g h" "\$\{LIVE_OK\[\*\]\}"/, "the script fails unless all eight lines printed");
  assert.match(text, /test-tlc-check\.sh --only pinned-jar/, "the pinned-jar group runs from tlc-live.sh");
});

test("P-16.1 (P-16.2) a recording through a custom checker leaves every row of the known-issues file byte-identical, with or without a fix slug", () => {
  // the Status texts `guarded <date>` and `guard failed <date>: <fix-slug>` need a pinned checker: P-9.1, P-9.2, P-9.7 and
  // P-9.11 (tlc-live.sh), and P-7.4 and P-12.5 (guard-record-history.test.mjs)
  const s = sandbox();
  try {
    const before = s.read("demo.known-issues.md");
    const idRe = /^\d{8}T\d{6}Z-001$/;
    const blocked = (id, r) => {
      const res = assertBlockedUnpinned(s, id, r, { ki: before });
      assert.match(res.attempt, idRe, "the attempt id is UTC timestamp plus counter");
      assert.deepEqual(s.attempts(id), [res.attempt], "exactly one attempt dir");
      assert.equal(res.entry, id);
      assert.equal(res.reason, "unpinned checker", "the exact block reason");
    };
    blocked("KI-1", s.record("KI-1", s.model("KI-1", PASS)));
    blocked("KI-2", s.record("KI-2", s.model("KI-2", VIOLATED)));
    blocked("KI-3", s.record("KI-3", s.model("KI-3", VIOLATED), { fix: "demo-late-response" }));
    const after = s.read("demo.known-issues.md");
    assert.equal(after, before);
    assert.match(row(after, "KI-1"), /\| open \|$/, "an entry not chosen keeps its status");
    assert.equal((s.read("demo.guards.md").match(/^- Current result: blocked$/gm) ?? []).length, 3, "each entry has its blocked section");
  } finally { s.done(); }
});

test("P-12.6 (the recorded rule skips block comments the way the checker runner does): same line, across lines, and \\* line comments", () => {
  // Normal.cfg and Broken.cfg carry the same extra lines (so the one-constant delta check passes), Rules.tla defines the two
  // rules that are active (SameLineGhost, NestedTail), and Property.md names all three, so the model content check passes. The
  // runner then says NOT CHECKED at the first rule with no broken config of its own, and the attempt is blocked by that
  // reason; the rule text recorded in result.json is what the recorder read, comments skipped.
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
    const rules = fs.readFileSync(path.join(dir, "Rules.tla"), "utf8").replace("\n\\* A timeout", "\nSameLineGhost == charges >= 0\nNestedTail == attempts >= 0\n\n\\* A timeout");
    fs.writeFileSync(path.join(dir, "Rules.tla"), rules);
    fs.writeFileSync(path.join(dir, "Property.md"), fs.readFileSync(path.join(dir, "Property.md"), "utf8").replace("Rules: AtMostOneCharge", "Rules: AtMostOneCharge, SameLineGhost, NestedTail"));
    const r = s.record("KI-2", dir);
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-2");
    assert.equal(res.outcome, "blocked");
    assert.match(res.reason, /no broken config violates SameLineGhost/, "the model content check passed; the runner blocked it");
    assert.deepEqual(res.rule_text, [
      "AtMostOneCharge: AtMostOneCharge == charges <= 1",
      "SameLineGhost: SameLineGhost == charges >= 0",
      "NestedTail: NestedTail == attempts >= 0",
    ]);
    assert.deepEqual(res.property.rules.map((x) => x.name), ["AtMostOneCharge", "SameLineGhost", "NestedTail"]);
    assert.doesNotMatch(JSON.stringify(res.rule_text), /MultiLineGhost|\bLineGhost\b|candidate/);
    assert.ok(res.bounds.includes("UseKey = TRUE"));
  } finally { s.done(); }
});
