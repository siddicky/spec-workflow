// guard-record.mjs, the publication lock (guard-integrity step 7, KI-27): a lock whose holder process is gone is removed, and only that.
// The rule under test:
//   - a lock is removed only when its recorded holder pid is gone (kill(pid, 0) fails with ESRCH), never because of its age;
//   - the removal happens only while holding the second exclusive lock `<lock>.reclaim` (O_EXCL, holding the remover's own holder
//     record): under it the canonical lock is re-read as raw bytes and unlinked only if those bytes are byte-for-byte equal to the
//     dead holder's record read before; then `.reclaim` is released and the acquisition is retried; no rename;
//   - a record that is not EXACTLY what a recorder writes (the whole file: one line `<pid> <start> <12 hex>\n`, no sign, no leading
//     zero, no extra field or whitespace, nothing after the newline) is never removed, on every pass that reads the lock (the first
//     read, the re-read under `.reclaim`, every retry): `not recorded`, naming the lock file, lock bytes unchanged after the run;
//     a live holder and an existing `.reclaim` are also `not recorded`, naming the file.
// Pins P-8.11 to P-8.14. The test hook (`globalThis[Symbol.for("spec-guard.record.step")]`, a --import preload) is honoured only
// when TLC_CMD is set (custom mode, never credited); the steps used here are `reclaim-held` (the reclaim lock is taken, the canonical
// lock not yet re-read), `reclaim-reread` (re-read, not yet unlinked) and `reclaim-released` (the reclaim lock is released, the
// acquisition not yet retried).
import { test } from "node:test";
import assert from "node:assert/strict";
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

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const BLOCKED_GUARDED = () => `guard blocked ${today()} (last pass 2026-11-01)`;
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-2 | plan F-009 | a crash | stale card | re-send | open |",
  "| KI-1 | plan F-011 | a retry after a timeout | two charges | send the same key | open |",
  "",
].join("\n");
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const PLANTED_SECTION = "# Guards: demo\n\n<!-- guard:KI-1:begin -->\n## KI-1\n- Current result: pass\n<!-- guard:KI-1:end -->\n\n";

const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

// the sandbox of guard-record-history.test.mjs: repo/ (commit A the build head, commit B the checkout HEAD) and outside/, with the
// fake checker; one entry, KI-1, planted `guarded 2026-11-01` with a credited pass as a result.json fixture
function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-stale-lock-")));
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(outside, "tmp"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".claude/specs"), { recursive: true });
  fs.writeFileSync(path.join(repo, "src/app.txt"), "one\n");
  fs.writeFileSync(path.join(repo, ".claude/specs/demo.known-issues.md"), KI_FILE);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "A");
  const A = git(repo, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(repo, "src/app.txt"), "two\n");
  git(repo, "commit", "-q", "-am", "B");
  const B = git(repo, "rev-parse", "HEAD");
  const specs = path.join(repo, ".claude/specs");
  const tracker = path.join(outside, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({ kind: "implement", slug: "demo", status: "closed", outcome: "complete", repo, final_head: A }));
  const log = path.join(outside, "calls.log");
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(wrapper, `#!/bin/sh
printf 'call %s\\n' "$*" >> ${JSON.stringify(log)}
cp "$REPLAY_MAP" replay.map
exec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"
`, { mode: 0o755 });
  const kiFile = path.join(specs, "demo.known-issues.md");
  const guardsFile = path.join(specs, "demo.guards.md");
  const lock = path.join(specs, "demo.guards.lock");
  const dir = path.join(specs, "demo.guards", "KI-1");
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
  const map = path.join(outside, "replay.map");
  fs.writeFileSync(map, PASS.join("\n") + "\n");
  const env = (extra = {}) => {
    const e = { ...process.env, TMPDIR: path.join(outside, "tmp"), TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, REPLAY_MAP: map };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
    return { ...e, ...extra };
  };
  const args = [RECORD, specs, "demo", "KI-1", dir, tracker];
  const record = ({ extra = {}, node = [] } = {}) => {
    const r = spawnSync("node", [...node, ...args], { encoding: "utf8", env: env(extra) });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const evidenceRoot = path.join(specs, "demo.guards.evidence", "KI-1");
  const attempts = () => (fs.existsSync(evidenceRoot) ? orderAttempts(fs.readdirSync(evidenceRoot)) : []);
  const ki = () => fs.readFileSync(kiFile, "utf8");
  const status = () => /\| ([^|]*) \|$/.exec(ki().split("\n").find((l) => l.startsWith("| KI-1 |")))[1];
  // the earlier credited attempt (no test can run the pinned jar), the `guarded` Status and the old pass section
  const name = "20261101T000000Z-001";
  fs.mkdirSync(path.join(evidenceRoot, name), { recursive: true });
  fs.writeFileSync(path.join(evidenceRoot, name, "result.json"), `${JSON.stringify({
    schema_version: 1, entry: "KI-1", slug: "demo", attempt: name, date: "2026-11-01", outcome: "pass", reason: "",
    repos: [{ alias: null, path: repo, build_head: A, head: B, specs_changes: [], dirty_outside_specs: false }],
    model_digest: "ccc", configs: { "Normal.cfg": "ddd", "Broken.cfg": "ggg" },
    checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" },
    property: { sha256: "fff", sentence: "One charge at most.", rules: [] },
    rule_text: ["AtMostOneCharge: AtMostOneCharge == charges <= 1"], bounds: ["CONSTANTS", "UseKey = TRUE"],
    negative_controls: [{ rule: "AtMostOneCharge", config: "Broken.cfg", constant: "UseKey" }], trace: null,
  }, null, 2)}\n`);
  fs.writeFileSync(kiFile, ki().replace(/^(\| KI-1 \|.*\| )[^|]*( \|)$/m, "$1guarded 2026-11-01$2"));
  fs.writeFileSync(guardsFile, PLANTED_SECTION);
  const frozen = () => ({ ki: fs.readFileSync(kiFile), guards: fs.readFileSync(guardsFile) });
  return { root, outside, specs, lock, reclaim: `${lock}.reclaim`, dir, kiFile, guardsFile, tracker, wrapper, env, args, record, attempts, ki, status, frozen, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// the pid of a child that has exited and been reaped: no running process has it
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;
const token = () => "0123456789ab";   // the shape a recorder writes: 12 hex digits
const holderRecord = (pid, ms = Date.now()) => `${pid} ${ms} ${token()}\n`;

// a --import preload that installs the test hook; `handler` is the body of (name) => {...}; it sees `fs` and a shared `state` object
function hook(s, file, handler) {
  const p = path.join(s.outside, file);
  fs.writeFileSync(p, `import fs from "node:fs";
if (process.env.TLC_CMD) {
  const state = { n: 0 };
  globalThis[Symbol.for("spec-guard.record.step")] = (name) => {
${handler}
  };
}
`);
  return pathToFileURL(p).href;
}

// nothing was recorded or published: no new attempt dir, both files byte-identical
function assertUntouched(s, before) {
  assert.deepEqual(s.attempts(), ["20261101T000000Z-001"], "no new attempt dir");
  assert.ok(fs.readFileSync(s.kiFile).equals(before.ki), "the known-issues file is byte-identical");
  assert.ok(fs.readFileSync(s.guardsFile).equals(before.guards), "the guards file is byte-identical");
}

// ===================================================================================================================
// P-8.11: a dead holder's lock is removed, and the recording proceeds
// ===================================================================================================================

test("P-8.11 a lock naming the pid of a reaped child is removed under the reclaim lock, logged, and the recording publishes and leaves no lock", () => {
  const s = sandbox();
  try {
    const pid = deadPid();
    fs.writeFileSync(s.lock, holderRecord(pid));
    const r = s.record();
    assert.equal(r.rc, 2, r.err);
    assert.match(r.err, new RegExp(`^guard-record: removed stale publication lock of pid ${pid} \\(not running\\)$`, "m"));
    assert.equal(r.err.match(/removed stale publication lock/g).length, 1);
    assert.doesNotMatch(r.err, /not recorded/);
    assert.equal(s.attempts().length, 2, "one attempt recorded beside the planted pass");
    assert.equal(s.status(), BLOCKED_GUARDED());
    assert.match(fs.readFileSync(s.guardsFile, "utf8"), /^- Current result: blocked$/m);
    assert.equal(fs.existsSync(s.lock), false, "no lock is left behind");
    assert.equal(fs.existsSync(s.reclaim), false, "no reclaim lock is left behind");
  } finally { s.done(); }
});

test("P-8.11 the removal is serialized: the reclaim lock holds the remover's own holder record while the dead holder's lock is removed, and is gone before the retry", () => {
  const s = sandbox();
  try {
    const pid = deadPid();
    const stale = holderRecord(pid);
    fs.writeFileSync(s.lock, stale);
    const seen = path.join(s.outside, "seen.json");
    const preload = hook(s, "observe.mjs", `
    if (name === "reclaim-reread") fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ reclaim: fs.readFileSync(${JSON.stringify(s.reclaim)}, "utf8"), canonical: fs.readFileSync(${JSON.stringify(s.lock)}, "utf8") }));
    if (name === "reclaim-released") fs.appendFileSync(${JSON.stringify(seen)}, "\\n" + JSON.stringify({ reclaimThere: fs.existsSync(${JSON.stringify(s.reclaim)}), canonicalThere: fs.existsSync(${JSON.stringify(s.lock)}) }));`);
    const r = s.record({ node: ["--import", preload] });
    assert.ok(fs.existsSync(seen), `the removal ran under the reclaim lock: ${r.err}`);
    const [reread, released] = fs.readFileSync(seen, "utf8").split("\n").map((l) => JSON.parse(l));
    assert.match(reread.reclaim, /^\d+ \d+ [0-9a-f]+\n$/, "the reclaim lock holds a holder record");
    assert.notEqual(reread.reclaim, stale, "...the remover's own, not the dead holder's");
    assert.equal(reread.canonical, stale, "the stale lock was the canonical lock while the reclaim lock was held");
    assert.deepEqual(released, { reclaimThere: false, canonicalThere: false }, "when the reclaim lock is released the stale lock is gone");
    assert.equal(s.attempts().length, 2, r.err);
  } finally { s.done(); }
});

// ===================================================================================================================
// P-8.12: a live holder's lock is never removed, whatever its recorded start time
// ===================================================================================================================

test("P-8.12 a lock naming a live pid other than the recorder, with start time 0, is never removed: not recorded, lock bytes unchanged", async () => {
  const s = sandbox();
  const holder = spawn("sleep", ["120"], { stdio: "ignore" });
  try {
    const bytes = `${holder.pid} 0 ${token()}\n`;
    fs.writeFileSync(s.lock, bytes);
    const before = s.frozen();
    const r = await new Promise((resolve) => {
      const c = spawn("node", s.args, { env: s.env(), stdio: ["ignore", "pipe", "pipe"] });
      let err = "";
      c.stderr.on("data", (d) => { err += d; });
      c.once("close", (rc) => resolve({ rc, err }));
    });
    assert.equal(r.rc, 2, r.err);
    assert.match(r.err, new RegExp(`^guard-record: not recorded: publication lock held by ${holder.pid} since 1970-01-01T00:00:00\\.000Z; delete ${escapeRe(s.lock)} if that recorder is gone; no attempt was recorded$`, "m"));
    assert.doesNotMatch(r.err, /removed stale/);
    assertUntouched(s, before);
    assert.equal(fs.readFileSync(s.lock, "utf8"), bytes, "the lock bytes are unchanged");
    assert.equal(fs.existsSync(s.reclaim), false, "a live holder never starts a removal");
  } finally {
    holder.kill("SIGKILL");
    s.done();
  }
});

// ===================================================================================================================
// P-8.13: a record that is not a complete holder record is never removed
// ===================================================================================================================

const INCOMPLETE = () => {
  const dead = deadPid();
  const ms = Date.now();
  return [
    ["empty", ""],
    ["a dead pid and no start time or token", `${dead}\n`],
    ["a dead pid and a start time, no token, newline written", `${dead} ${ms}\n`],
    ["a dead pid and a start time, no token, no newline", `${dead} ${ms}`],
    ["a dead pid and a token cut short", `${dead} ${ms} 0123456789a`],
    ["a dead pid and a whole token, the newline never written", `${dead} ${ms} ${token()}`],
    ["no pid", `${ms} ${token()}\n`],
    ["not a holder record at all", "garbage\n"],
  ];
};
for (const [label, bytes] of INCOMPLETE()) {
  test(`P-8.13 a lock whose record is ${label} is never removed: not recorded naming the lock, no attempt, lock and files unchanged`, () => {
    const s = sandbox();
    try {
      fs.writeFileSync(s.lock, bytes);
      const before = s.frozen();
      const r = s.record();
      assert.equal(r.rc, 2, r.err);
      assert.match(r.err, new RegExp(`^guard-record: not recorded: publication lock unreadable: ${escapeRe(s.lock)}; delete it if no recorder is running; no attempt was recorded$`, "m"));
      assert.doesNotMatch(r.err, /removed stale/);
      assertUntouched(s, before);
      assert.ok(fs.readFileSync(s.lock).equals(Buffer.from(bytes)), "the lock is unchanged");
      assert.equal(fs.existsSync(s.reclaim), false, "no removal was started");
    } finally { s.done(); }
  });
}

// a dead holder's line that is not the whole file, or not exactly the canonical bytes: never reclaimed (KI-57)
const NOT_CANONICAL = () => {
  const dead = deadPid();
  const ms = Date.now();
  const line = `${dead} ${ms} ${token()}`;
  return [
    ["followed by trailing bytes", Buffer.from(`${line}\njunk`)],
    ["followed by invalid UTF-8 bytes", Buffer.concat([Buffer.from(`${line}\n`), Buffer.from([0xff, 0xfe])])],
    ["followed by a trailing space after the newline", Buffer.from(`${line}\n `)],
    ["with a trailing space before the newline", Buffer.from(`${line} \n`)],
    ["followed by a second line", Buffer.from(`${line}\n${line}\n`)],
    ["followed by a blank line", Buffer.from(`${line}\n\n`)],
    ["ended by CRLF", Buffer.from(`${line}\r\n`)],
    ["with leading zeros on the pid", Buffer.from(`00${dead} ${ms} ${token()}\n`)],
    ["with leading zeros on the start time", Buffer.from(`${dead} 0${ms} ${token()}\n`)],
    ["with a sign on the start time", Buffer.from(`${dead} +${ms} ${token()}\n`)],
    ["with an extra field", Buffer.from(`${line} extra\n`)],
    ["with a leading space", Buffer.from(` ${line}\n`)],
    ["with two spaces between the fields", Buffer.from(`${dead}  ${ms} ${token()}\n`)],
    ["with an upper-case token", Buffer.from(`${dead} ${ms} ${token().toUpperCase().replace(/[0-9]/g, "A")}\n`)],
    ["with a token one digit too long", Buffer.from(`${dead} ${ms} ${token()}0\n`)],
  ];
};
for (const [label, bytes] of NOT_CANONICAL()) {
  test(`P-8.13 a dead holder's line ${label} is never reclaimed: not recorded naming the lock, no attempt, lock bytes unchanged after the run`, () => {
    const s = sandbox();
    try {
      fs.writeFileSync(s.lock, bytes);
      const before = s.frozen();
      const r = s.record();
      assert.equal(r.rc, 2, r.err);
      assert.match(r.err, new RegExp(`^guard-record: not recorded: publication lock unreadable: ${escapeRe(s.lock)}; delete it if no recorder is running; no attempt was recorded$`, "m"));
      assert.doesNotMatch(r.err, /removed stale/);
      assertUntouched(s, before);
      assert.ok(fs.readFileSync(s.lock).equals(bytes), "the lock bytes are unchanged after the run");
      assert.equal(fs.existsSync(s.reclaim), false, "no removal was started");
    } finally { s.done(); }
  });
}

// ===================================================================================================================
// P-8.14: the removal is serialized under `<lock>.reclaim`; a lock that changed is never removed; two removers race to one winner
// ===================================================================================================================

test("P-8.14 a reclaim lock that already exists (left by a crash) is not recorded naming the reclaim lock; nothing is touched", () => {
  const s = sandbox();
  try {
    const stale = holderRecord(deadPid());
    const crashed = holderRecord(deadPid());
    fs.writeFileSync(s.lock, stale);
    fs.writeFileSync(s.reclaim, crashed);
    const before = s.frozen();
    const r = s.record();
    assert.equal(r.rc, 2, r.err);
    assert.match(r.err, new RegExp(`^guard-record: not recorded: .*${escapeRe(s.reclaim)}.*; no attempt was recorded$`, "m"));
    assert.doesNotMatch(r.err, /removed stale/);
    assertUntouched(s, before);
    assert.equal(fs.readFileSync(s.lock, "utf8"), stale, "the stale lock is not removed without the reclaim lock");
    assert.equal(fs.readFileSync(s.reclaim, "utf8"), crashed, "the reclaim lock is left for the operator");
  } finally { s.done(); }
});

test("P-8.14 a record that is byte-different from the canonical one the dead holder left, though it decodes to the same string, is never unlinked under the reclaim lock", () => {
  const s = sandbox();
  try {
    const pid = deadPid();
    const head = Buffer.from(holderRecord(pid));
    // the dead holder's canonical record, then a replacement that decodes (utf8) like another byte-different one but is not canonical
    const first = head;
    const second = Buffer.concat([head, Buffer.from([0xfe])]);
    assert.equal(Buffer.concat([head, Buffer.from([0xff])]).toString("utf8"), second.toString("utf8"), "invalid bytes decode to one string");
    assert.ok(!first.equals(second), "...and the records differ in bytes");
    fs.writeFileSync(s.lock, first);
    const seen = path.join(s.outside, "released.json");
    // between the first read and the re-read under the reclaim lock the canonical record is replaced by the byte-different one;
    // at the release of the reclaim lock (before any retry) the test observes whether that record was left in place
    const preload = hook(s, "swap.mjs", `
    if (name === "reclaim-held" && state.n === 0) { state.n = 1; fs.writeFileSync(${JSON.stringify(s.lock)}, Buffer.from(${JSON.stringify(second.toString("hex"))}, "hex")); }
    if (name === "reclaim-released" && !fs.existsSync(${JSON.stringify(seen)})) fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ there: fs.existsSync(${JSON.stringify(s.lock)}), hex: fs.existsSync(${JSON.stringify(s.lock)}) ? fs.readFileSync(${JSON.stringify(s.lock)}).toString("hex") : null }));`);
    const r = s.record({ node: ["--import", preload] });
    assert.ok(fs.existsSync(seen), `the removal ran and released the reclaim lock: ${r.err}`);
    assert.deepEqual(JSON.parse(fs.readFileSync(seen, "utf8")), { there: true, hex: second.toString("hex") },
      "the reclaim pass left the changed record in place: it is not the record that was read before");
    // ...and after the whole run, retry included: the replacement is not exactly a recorder's record, so it is unreadable
    assert.equal(r.rc, 2, r.err);
    assert.match(r.err, new RegExp(`^guard-record: not recorded: publication lock unreadable: ${escapeRe(s.lock)}; delete it if no recorder is running; no attempt was recorded$`, "m"));
    assert.doesNotMatch(r.err, /removed stale/);
    assert.ok(fs.readFileSync(s.lock).equals(second), "the replacement's bytes are unchanged after the run");
    assert.equal(fs.existsSync(s.reclaim), false, "the reclaim lock was released");
  } finally { s.done(); }
});

// the attestation's case: between the first read and the retry a malformed replacement appears (a dead holder's line followed by
// bytes that are not a holder record); it is not unlinked by the reclaim pass, not by the retry, and not by the release
for (const [label, tail] of [["invalid bytes", Buffer.from([0xff, 0xfe])], ["trailing text", Buffer.from("junk")], ["a second line", null]]) {
  test(`P-8.14 a malformed replacement (a dead holder's line followed by ${label}) that appears after the first read is unchanged after the run, retry included`, () => {
    const s = sandbox();
    try {
      const head = Buffer.from(holderRecord(deadPid()));
      const replacement = Buffer.concat([head, tail ?? head]);
      fs.writeFileSync(s.lock, head);
      const before = s.frozen();
      const preload = hook(s, "malformed.mjs", `
    if (name === "reclaim-held" && state.n === 0) { state.n = 1; fs.writeFileSync(${JSON.stringify(s.lock)}, Buffer.from(${JSON.stringify(replacement.toString("hex"))}, "hex")); }`);
      const r = s.record({ node: ["--import", preload] });
      assert.equal(r.rc, 2, r.err);
      assert.match(r.err, new RegExp(`^guard-record: not recorded: publication lock unreadable: ${escapeRe(s.lock)}; delete it if no recorder is running; no attempt was recorded$`, "m"));
      assert.doesNotMatch(r.err, /removed stale/);
      assertUntouched(s, before);
      assert.ok(fs.readFileSync(s.lock).equals(replacement), "the replacement's bytes are unchanged after the run");
      assert.equal(fs.existsSync(s.reclaim), false, "the reclaim lock was released");
    } finally { s.done(); }
  });
}

for (const [label, replacement, expectErr] of [
  ["a live holder's record", (live) => `${live} ${Date.now()} ${token()}\n`, (live, lock) => new RegExp(`^guard-record: not recorded: publication lock held by ${live} since .*; no attempt was recorded$`, "m")],
  ["a truncated record with no holder token", () => `${deadPid()} ${Date.now()}`, (live, lock) => new RegExp(`^guard-record: not recorded: publication lock unreadable: ${escapeRe(lock)}; delete it if no recorder is running; no attempt was recorded$`, "m")],
  ["an empty record", () => "", (live, lock) => new RegExp(`^guard-record: not recorded: publication lock unreadable: ${escapeRe(lock)}; delete it if no recorder is running; no attempt was recorded$`, "m")],
]) {
  test(`P-8.14 a canonical record that changed to ${label} between the first read and the re-read under the reclaim lock is never removed`, () => {
    const s = sandbox();
    const live = spawn("sleep", ["120"], { stdio: "ignore" });
    try {
      fs.writeFileSync(s.lock, holderRecord(deadPid()));
      const next = replacement(live.pid);
      const before = s.frozen();
      const preload = hook(s, "change.mjs", `
    if (name === "reclaim-held" && state.n === 0) { state.n = 1; fs.writeFileSync(${JSON.stringify(s.lock)}, ${JSON.stringify(next)}); }`);
      const r = s.record({ node: ["--import", preload] });
      assert.equal(r.rc, 2, r.err);
      assert.match(r.err, expectErr(live.pid, s.lock));
      assert.doesNotMatch(r.err, /removed stale/);
      assertUntouched(s, before);
      assert.equal(fs.readFileSync(s.lock, "utf8"), next, "the changed record is untouched");
      assert.equal(fs.existsSync(s.reclaim), false, "the reclaim lock was released");
    } finally {
      live.kill("SIGKILL");
      s.done();
    }
  });
}

test("P-8.14 two recorders race to remove one stale lock: the second is not recorded naming the reclaim lock, and never removes the first's new lock", async () => {
  const s = sandbox();
  let first = null;
  try {
    const staleBytes = holderRecord(deadPid());
    fs.writeFileSync(s.lock, staleBytes);
    // the first remover pauses (test hook) right after it re-read the lock under the reclaim lock
    const reached = path.join(s.outside, "reclaim-reread-reached");
    const go = path.join(s.outside, "reclaim-go");
    const preload = hook(s, "pause-reclaim.mjs", `
    if (name !== "reclaim-reread") return;
    fs.writeFileSync(${JSON.stringify(reached)}, "x");
    const wait = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync(${JSON.stringify(go)})) Atomics.wait(wait, 0, 0, 20);`);
    // the first recorder's checker holds the lock it takes after the removal, until it is killed
    const started = path.join(s.outside, "runner-started");
    const slow = path.join(s.outside, "slow-checker.sh");
    fs.writeFileSync(slow, `#!/bin/sh\nprintf x > ${JSON.stringify(started)}\nexec sleep 60\n`, { mode: 0o755 });
    first = spawn("node", ["--import", preload, ...s.args], { env: s.env({ TLC_CMD: slow }), stdio: ["ignore", "pipe", "pipe"], detached: true });
    let firstErr = "";
    first.stderr.on("data", (d) => { firstErr += d; });
    let deadline = Date.now() + 15000;
    while (!fs.existsSync(reached) && Date.now() < deadline) await delay(20);
    assert.ok(fs.existsSync(reached), `the first remover paused under the reclaim lock: ${firstErr}`);
    assert.equal(fs.readFileSync(s.lock, "utf8"), staleBytes, "the stale lock is still the canonical lock while the first remover is paused");
    assert.match(fs.readFileSync(s.reclaim, "utf8"), new RegExp(`^${first.pid} \\d+ [0-9a-f]+\\n$`), "the reclaim lock holds the first remover's holder record");

    // the second remover finds the reclaim lock
    const second = s.record();
    assert.equal(second.rc, 2, second.err);
    assert.match(second.err, new RegExp(`^guard-record: not recorded: .*${escapeRe(s.reclaim)}.*; no attempt was recorded$`, "m"));
    assert.doesNotMatch(second.err, /removed stale/);
    assert.equal(fs.readFileSync(s.lock, "utf8"), staleBytes, "the second remover did not touch the stale lock");
    assert.ok(fs.existsSync(s.reclaim), "the second remover did not touch the reclaim lock");
    assert.deepEqual(s.attempts(), ["20261101T000000Z-001"], "the second remover recorded nothing");

    // the first resumes: it removes the stale lock, takes the canonical lock and records
    fs.writeFileSync(go, "x");
    deadline = Date.now() + 15000;
    while (!fs.existsSync(started) && Date.now() < deadline) await delay(20);
    assert.ok(fs.existsSync(started), `the first recorder resumed and took the lock: ${firstErr}`);
    assert.match(fs.readFileSync(s.lock, "utf8"), new RegExp(`^${first.pid} \\d+ [0-9a-f]+\\n$`), "exactly one holder record, the first recorder's, is in the canonical lock");
    assert.equal(fs.existsSync(s.reclaim), false, "the reclaim lock was released before the retry");
    const mine = fs.readFileSync(s.lock, "utf8");

    // a recorder arriving now meets a live holder: its lock is never displaced
    const third = s.record();
    assert.equal(third.rc, 2, third.err);
    assert.match(third.err, new RegExp(`^guard-record: not recorded: publication lock held by ${first.pid} since .*; no attempt was recorded$`, "m"));
    assert.doesNotMatch(third.err, /removed stale/);
    assert.equal(fs.readFileSync(s.lock, "utf8"), mine, "the first recorder's new lock is unchanged");
    assert.equal(firstErr.match(/removed stale publication lock/g)?.length, 1, "the stale lock was removed exactly once");
  } finally {
    if (first) { try { process.kill(-first.pid, "SIGKILL"); } catch { /* gone already */ } }
    s.done();
  }
});
