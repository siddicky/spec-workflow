// guard-record.mjs, one model read (guard-lifecycle-2 step 2, AC-2, pins P-2.1 to P-2.9, review F-002, F-003, F-016, F-019,
// F-034, F-039, F-045, F-049, F-055). The recorder reads the model dir once, before the lock, into a snapshot; the content check, the
// approval token, the words, the digest and the config hashes come from it, and the coverage and the checker read a copy of the
// snapshot that the recorder owns (a `guard-model-*` directory under TMPDIR, removed when the recording ends).
//
// Every expected value is computed here from the model files the test wrote, never from the recorder: sha256 of the original
// bytes, the digest as sha256 of JSON.stringify of the test's own listing of the original model dir.
//
// Sandbox (under os.tmpdir()): <root>/repo is a git repository (commit S holds src/a.js with functions f and g and .claude/specs;
// HEAD changes only src/app.txt). <root>/outside holds the tracker, the checker wrapper (fake TLC, one `call` line per run in
// calls.log), the test-only preload (a `spec-guard.record.step` hook, a read and spawn log, an EACCES read) and TMPDIR. A model dir
// is a copy of fixtures/tlc/checkout, uncommitted under .claude/specs. The fake checker is never credited.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { orderAttempts } from "../../skills/spec-guard/scripts/guard-record.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
const FX = path.join(TD, "fixtures/tlc");
const CAPTURED = path.join(FX, "captured");
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const CHANGED = "the model changed during the check";

const A_JS = ["// module a", "// helpers below", "function f() {", "  state.status = 1;", "}", "", "function g() {", "  state.other = 2;", "}", ""].join("\n");
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const F_SHA = sha(["function f() {", "  state.status = 1;", "}"].join("\n"));

// the plan's approval token (F-024), over the rule definitions given as text
const token = (propertyText, rules) => sha(JSON.stringify({
  property: sha(propertyText),
  rules: Object.entries(rules).map(([n, def]) => [n, sha(def)]).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
}));

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => `| KI-${n} | plan F-01${n} | a retry ${n} | two charges | send the same key | open |`),
  "",
].join("\n");

const PROPERTY = fs.readFileSync(path.join(FX, "checkout/Property.md"), "utf8");
const RULES_TLA = fs.readFileSync(path.join(FX, "checkout/Rules.tla"), "utf8");
const NORMAL_CFG = fs.readFileSync(path.join(FX, "checkout/Normal.cfg"), "utf8");
const RULE = "AtMostOneCharge == charges <= 1";
const T0 = token(PROPERTY, { AtMostOneCharge: RULE });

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

// the test-only preload. Env switches: HOOK_EDITS (JSON [[file, text], ...], written on the `after-model-snapshot` step),
// EVENT_LOG with MODEL_DIR (one line per fs.readFileSync of a file directly in MODEL_DIR, per fs.readdirSync of MODEL_DIR itself, per spawn of the runner, per first write of
// a result.json, per removal of the recorder's model copy, a path whose basename starts guard-model-, logged "copy-rm"), UNREADABLE (a file name whose reads throw EACCES, as guard-record-unreadable-coverage.test.mjs does, never by mode)
const PRELOAD = `import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
const E = process.env;
const log = (line) => fs.appendFileSync(E.EVENT_LOG, line + "\\n");
if (E.HOOK_EDITS) {
  globalThis[Symbol.for("spec-guard.record.step")] = (name) => {
    if (name !== "after-model-snapshot") return;
    for (const [file, text] of JSON.parse(E.HOOK_EDITS)) fs.writeFileSync(file, text);
  };
}
const readFileSync = fs.readFileSync;
fs.readFileSync = function (p, ...rest) {
  if (typeof p === "string") {
    if (E.UNREADABLE && path.basename(p) === E.UNREADABLE) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    if (E.EVENT_LOG && path.dirname(p) === E.MODEL_DIR) log("read " + path.basename(p));
  }
  return readFileSync.call(this, p, ...rest);
};
const writeFileSync = fs.writeFileSync;
fs.writeFileSync = function (p, ...rest) {
  if (E.EVENT_LOG && typeof p === "string" && p.endsWith("/result.json")) log("result");
  return writeFileSync.call(this, p, ...rest);
};
const readdirSync = fs.readdirSync;
fs.readdirSync = function (p, ...rest) {
  if (E.EVENT_LOG && typeof p === "string" && p === E.MODEL_DIR) log("list");
  return readdirSync.call(this, p, ...rest);
};
const rmSync = fs.rmSync;
fs.rmSync = function (p, ...rest) {
  if (E.EVENT_LOG && typeof p === "string" && path.basename(p).startsWith("guard-model-")) log("copy-rm");
  return rmSync.call(this, p, ...rest);
};
const spawnSync = cp.spawnSync;
cp.spawnSync = (cmd, args, ...more) => {
  if (E.EVENT_LOG && cmd === "sh" && String(args?.[0]).endsWith("tlc-check.sh")) log("spawn " + JSON.stringify(args));
  return spawnSync(cmd, args, ...more);
};
syncBuiltinESMExports();
`;

function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-record-model-snapshot-")));
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  const specs = path.join(repo, ".claude/specs");
  const tmp = path.join(outside, "tmp");
  fs.mkdirSync(tmp, { recursive: true });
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
  const events = path.join(outside, "events.log");
  const wrapper = path.join(outside, "checker.sh");
  fs.writeFileSync(wrapper, WRAPPER(log), { mode: 0o755 });
  const map = path.join(outside, "replay.map");
  fs.writeFileSync(map, `${PASS.join("\n")}\n`);
  const preloadFile = path.join(outside, "preload.mjs");
  fs.writeFileSync(preloadFile, PRELOAD);
  const preload = ["--import", pathToFileURL(preloadFile).href];

  const coverageDoc = (extra = []) => ({
    schema_version: 1,
    repos: { repo: { synced: S } },
    items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5] }, ...extra],
  });
  const modelDir = (id) => path.join(specs, "demo.guards", id);
  const model = (id, { coverage = true, files = {} } = {}) => {
    const dir = modelDir(id);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
    if (coverage) fs.writeFileSync(path.join(dir, "Coverage.json"), `${JSON.stringify(coverageDoc(), null, 2)}\n`);
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
    return dir;
  };
  const baseEnv = () => {
    const e = { ...process.env, TMPDIR: tmp, TLC_CMD: wrapper, FAKE_FIXTURES: CAPTURED, REPLAY_MAP: map };
    for (const k of ["GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
      "HOOK_EDITS", "EVENT_LOG", "MODEL_DIR", "UNREADABLE"]) delete e[k];
    return e;
  };
  // P-2.9: after every recording, blocked ones included, no recorder-owned copy is left under TMPDIR
  const leftovers = () => fs.readdirSync(tmp).filter((n) => n.startsWith("guard-model-"));
  const record = (id, { args = [], env = {}, node = [] } = {}) => {
    const r = spawnSync("node", [...node, RECORD, specs, "demo", id, modelDir(id), tracker, ...args], { encoding: "utf8", env: { ...baseEnv(), ...env } });
    assert.deepEqual(leftovers(), [], `a guard-model-* directory is left under TMPDIR after ${id}`);
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  // a covered guard, approved with the original property's token T0, with the hook's edits applied right after the snapshot
  const hooked = (id, edits, extra = {}) => record(id, { args: ["--approve-property", T0], node: preload, env: { HOOK_EDITS: JSON.stringify(edits), ...extra } });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  const evidenceRoot = (id) => path.join(specs, "demo.guards.evidence", id);
  const attempts = (id) => (fs.existsSync(evidenceRoot(id)) ? orderAttempts(fs.readdirSync(evidenceRoot(id))) : []);
  const attemptDir = (id, a = attempts(id).at(-1)) => path.join(evidenceRoot(id), a);
  const result = (id, a) => JSON.parse(fs.readFileSync(path.join(attemptDir(id, a), "result.json"), "utf8"));
  // a credited pass planted as a result.json fixture (the baseline of the property approval), over the checkout fixture's property
  const plant = (id) => {
    const name = "20261101T000000Z-001";
    const dir = path.join(evidenceRoot(id), name);
    fs.mkdirSync(dir, { recursive: true });
    const res = {
      schema_version: 1, entry: id, slug: "demo", attempt: name, date: "2026-11-01",
      outcome: "pass", reason: "", fix_slug: `demo-ki-${id.slice(3)}`, bound_by: "build",
      repos: [{ alias: null, path: repo, build_head: S, head: git(repo, "rev-parse", "HEAD"), specs_changes: [], dirty_outside_specs: false }],
      model_digest: "ccc", configs: { "Normal.cfg": "ddd", "Broken.cfg": "ggg" },
      coverage: {
        repos: { repo: { synced: S, head: git(repo, "rev-parse", "HEAD") } },
        items: [{ repo: "repo", path: "src/a.js", symbol: "f", synced_sha256: F_SHA, head_sha256: F_SHA, head_path: "src/a.js", head_line: 3, drift: null }],
        report: [], new_writers: [],
      },
      checker: { mode: "local", jar_sha256: "eee", pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" },
      property: { sha256: sha(PROPERTY), sentence: "planted", rules: [{ name: "AtMostOneCharge", definition: RULE, definition_sha256: sha(RULE), full_definition_sha256: sha(RULE) }] },
      rule_text: [`AtMostOneCharge: ${RULE}`], bounds: ["CONSTANTS"], negative_controls: [], trace: null,
    };
    fs.writeFileSync(path.join(dir, "result.json"), `${JSON.stringify(res, null, 2)}\n`);
  };
  return { root, outside, tmp, preload, S, coverageDoc, model, modelDir, record, hooked, calls, attempts, attemptDir, result, plant, events, wrapper, baseEnv, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// the test's own listing of a flat model dir, as digestDir lists it: [{path, sha256}] by path, a symlink to a regular file with its
// link text and its target's sha256
const listing = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .map((e) => {
    const full = path.join(dir, e.name);
    return e.isSymbolicLink()
      ? { path: e.name, sha256: sha(fs.readFileSync(full)), link: fs.readlinkSync(full) }
      : { path: e.name, sha256: sha(fs.readFileSync(full)) };
  })
  .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
const digestOf = (entries) => sha(JSON.stringify(entries));

// ===================================================================================================================
// P-2.1 to P-2.4: the live dir is edited after the snapshot; every output reads the original bytes
// ===================================================================================================================

test("P-2.1 Property.md edited after the snapshot: blocked, and the property, the model entry and the digest are the original's", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    s.plant("KI-1");
    const before = listing(dir);
    const edited = PROPERTY.replace("at most one charge across all attempts.", "at most one charge, whatever the client retries.");
    const r = s.hooked("KI-1", [[path.join(dir, "Property.md"), edited]], { TLC_CMD: s.wrapper });
    // the token came from the snapshot: the original token is the current one, so it is not refused
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, CHANGED);
    assert.equal(res.property.sha256, sha(PROPERTY));
    assert.equal(res.model.find((e) => e.path === "Property.md").sha256, sha(PROPERTY));
    assert.equal(res.model_digest, digestOf(before));
    assert.notEqual(fs.readFileSync(path.join(dir, "Property.md"), "utf8"), PROPERTY, "the hook did edit the live dir");
  } finally { s.done(); }
});

test("P-2.2 Rules.tla's rule body edited after the snapshot: blocked, and the recorded definition hash is the original body's", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    s.plant("KI-1");
    const r = s.hooked("KI-1", [[path.join(dir, "Rules.tla"), RULES_TLA.replace(RULE, "AtMostOneCharge == charges <= 2")]]);
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, CHANGED);
    assert.equal(res.property.rules[0].definition_sha256, sha(RULE));
    assert.equal(res.property.rules[0].definition, RULE);
    assert.deepEqual(res.rule_text, [`AtMostOneCharge: ${RULE}`]);
  } finally { s.done(); }
});

test("P-2.3 Coverage.json edited after the snapshot: the coverage is the original's, the checker still ran, the attempt is blocked", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    s.plant("KI-1");
    // a second valid, undrifted item: g, committed at the synced commit, its exact range
    const second = { repo: "repo", path: "src/a.js", symbol: "g", definition: "^function g\\(", lines: [7, 9] };
    const r = s.hooked("KI-1", [[path.join(dir, "Coverage.json"), `${JSON.stringify(s.coverageDoc([second]), null, 2)}\n`]]);
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.deepEqual(res.coverage.items.map((i) => i.symbol), ["f"]);
    assert.equal(res.coverage.items[0].drift, null);
    assert.equal(res.coverage.reason, undefined);
    assert.equal(s.calls().length, 3, "the runner was called (its three runs)");
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, CHANGED);
  } finally { s.done(); }
});

test("P-2.4 control: a hook that changes nothing leaves the fake checker's own reason, and the digest is the listing's", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    s.plant("KI-1");
    const before = listing(dir);
    const r = s.hooked("KI-1", []);
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.equal(res.reason, "unpinned checker");
    assert.notEqual(res.reason, CHANGED);
    assert.equal(res.model_digest, digestOf(before));
    assert.deepEqual(res.model, before);
    assert.equal(s.calls().length, 3);
  } finally { s.done(); }
});

// ===================================================================================================================
// P-2.5: each model file is read once before the runner, and not again but by the end-of-run strict digest
// ===================================================================================================================

// P-2.5 identifies the end-of-run strict digest by explicit boundaries, never by directory order: the digest's walk lists the model
// dir (one readdirSync of MODEL_DIR, logged "list") and then reads each file, and the recorder removes its model copy (logged
// "copy-rm") immediately after the digest. Inside = reads strictly between that "list" and "copy-rm"; reads between "copy-rm" and
// the first result.json write ("result"), and after it, are outside. The listing before the spawn is the snapshot's own.
// One top-level test holds both guard variants as required parts, so the pin cannot stay credited with either one removed.
test("P-2.5 Property.md, Rules.tla, Normal.cfg and Broken.cfg are each read once before the runner spawn and once in the strict digest after it (uncovered and covered guard)", () => {
  for (const covered of [false, true]) {
    const s = sandbox();
    try {
      const dir = s.model("KI-1", { coverage: covered });
      if (covered) s.plant("KI-1");
      const r = s.record("KI-1", { args: covered ? ["--approve-property", T0] : [], node: s.preload, env: { EVENT_LOG: s.events, MODEL_DIR: dir } });
      assert.equal(r.rc, 2, r.err);
      if (covered) assert.equal(s.result("KI-1").coverage.items.length, 1, "the covered path ran");
      else assert.equal(s.result("KI-1").coverage, null, "the uncovered path ran");
      const lines = fs.readFileSync(s.events, "utf8").split("\n").filter(Boolean);
      const spawnAt = lines.findIndex((l) => l.startsWith("spawn "));
      const resultAt = lines.indexOf("result");
      assert.ok(spawnAt >= 0, "the runner was spawned");
      assert.ok(resultAt > spawnAt, "result.json is written after the runner");
      // the strict digest's start: the one listing of the model dir after the spawn
      const listsAfter = lines.flatMap((l, i) => (l === "list" && i > spawnAt ? [i] : []));
      assert.equal(listsAfter.length, 1, `the model dir is listed exactly once after the spawn (the strict digest): ${lines.join(" | ")}`);
      const digestAt = listsAfter[0];
      // its end: the one removal of the recorder's model copy after the listing and before result.json
      const copyRms = lines.flatMap((l, i) => (l === "copy-rm" && i > digestAt && i < resultAt ? [i] : []));
      assert.equal(copyRms.length, 1, `the model copy is removed exactly once between the strict digest's listing and result.json: ${lines.join(" | ")}`);
      const endAt = copyRms[0];
      const four = ["Property.md", "Rules.tla", "Normal.cfg", "Broken.cfg"];
      const reads = (from, to) => lines.slice(from, to).filter((l) => l.startsWith("read ")).map((l) => l.slice(5));
      const count = (names, f) => names.filter((n) => n === f).length;
      const before = reads(0, spawnAt);
      const inside = reads(digestAt + 1, endAt);
      const outside = [...reads(spawnAt + 1, digestAt + 1), ...reads(endAt + 1, lines.length)];
      for (const f of four) {
        assert.equal(count(before, f), 1, `${f} read once before the spawn: ${before.join()}`);
        assert.equal(count(inside, f), 1, `${f} read exactly once inside the strict digest: ${inside.join()}`);
        assert.equal(count(outside, f), 0, `${f} not read after the spawn outside the strict digest: ${outside.join()}`);
      }
    } finally { s.done(); }
  }
});

// ===================================================================================================================
// P-2.6: the config hashes come from the snapshot
// ===================================================================================================================

test("P-2.6 Normal.cfg edited after the snapshot: blocked, and its recorded hash is the original bytes'", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    s.plant("KI-1");
    const brokenSha = sha(fs.readFileSync(path.join(dir, "Broken.cfg")));
    const r = s.hooked("KI-1", [[path.join(dir, "Normal.cfg"), `${NORMAL_CFG}\\* a comment line\n`]]);
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, CHANGED);
    assert.equal(res.configs["Normal.cfg"], sha(NORMAL_CFG));
    assert.equal(res.configs["Broken.cfg"], brokenSha);
  } finally { s.done(); }
});

// ===================================================================================================================
// P-2.7: the listing, unreadable and irregular entries, linked inputs, the runner's output
// ===================================================================================================================

test("P-2.7 a symlink to a regular file is listed with its link text and its target's hash", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1", { coverage: false });
    fs.symlinkSync("Property.md", path.join(dir, "Notes.md"));
    const expected = listing(dir);
    assert.deepEqual(expected.find((e) => e.path === "Notes.md"), { path: "Notes.md", sha256: sha(PROPERTY), link: "Property.md" });
    s.record("KI-1");
    const res = s.result("KI-1");
    assert.deepEqual(res.model, expected);
    assert.equal(res.model_digest, digestOf(expected));
  } finally { s.done(); }
});

test("P-2.7 an entry whose read throws EACCES is listed unreadable and blocks the attempt with the read reason", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1", { coverage: false, files: { "Extra.txt": "extra\n" } });
    const r = s.record("KI-1", { node: s.preload, env: { UNREADABLE: "Extra.txt", EVENT_LOG: s.events, MODEL_DIR: dir } });
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.deepEqual(res.model.find((e) => e.path === "Extra.txt"), { path: "Extra.txt", sha256: null, unreadable: "EACCES" });
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, "Extra.txt cannot be read: EACCES");
    assert.deepEqual(s.calls(), [], "the checker was not called");
  } finally { s.done(); }
});

test("P-2.7 a fifo in the model dir blocks the attempt before the runner", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1", { coverage: false });
    const made = spawnSync("mkfifo", [path.join(dir, "Pipe.fifo")]);
    assert.equal(made.status, 0, String(made.stderr));
    const r = s.record("KI-1");
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.equal(res.reason, "model entry Pipe.fifo is not a regular file");
    assert.deepEqual(s.calls(), [], "the checker was not called");
  } finally { s.done(); }
});

for (const name of ["Coverage.json", "Review.md"]) {
  test(`P-2.7 a ${name} that is a symlink to a readable file outside the model dir blocks the attempt; nothing is imported`, () => {
    const s = sandbox();
    try {
      const dir = s.model("KI-1", { coverage: false });
      const outsideFile = path.join(s.outside, `outside-${name}`);
      fs.writeFileSync(outsideFile, name === "Coverage.json" ? `${JSON.stringify(s.coverageDoc(), null, 2)}\n` : "Review: none\n");
      fs.symlinkSync(outsideFile, path.join(dir, name));
      const r = s.record("KI-1");
      assert.equal(r.rc, 2, r.err);
      const res = s.result("KI-1");
      assert.equal(res.outcome, "blocked");
      assert.equal(res.reason, `${name} is a symlink`);
      assert.equal(res.coverage, null, "nothing was imported");
      assert.deepEqual(s.calls(), [], "the checker was not called");
    } finally { s.done(); }
  });
}

test("P-2.7 a resolving symlink Extra.tla reaches the runner, which refuses it; the reason names the live dir, never the copy", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1", { coverage: false, files: { "Publication.tla": "---- MODULE Publication ----\n====\n" } });
    fs.symlinkSync("Publication.tla", path.join(dir, "Extra.tla"));
    const r = s.record("KI-1");
    assert.equal(r.rc, 2, r.err);
    const res = s.result("KI-1");
    assert.equal(res.outcome, "blocked");
    assert.ok(res.reason.includes(dir), res.reason);
    assert.ok(res.reason.includes("Extra.tla"), res.reason);
    assert.ok(!res.reason.includes("guard-model-"), res.reason);
    const a = s.attemptDir("KI-1");
    for (const f of ["runner.stdout", "runner.stderr"]) assert.ok(!fs.readFileSync(path.join(a, f), "utf8").includes("guard-model-"), f);
  } finally { s.done(); }
});

test("P-2.7 on a healthy run, runner.stdout names the model-dir argument as passed and never the copy", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1", { coverage: false });
    s.record("KI-1");
    const out = fs.readFileSync(path.join(s.attemptDir("KI-1"), "runner.stdout"), "utf8");
    assert.ok(!out.includes("guard-model-"), out);
    assert.ok(out.split("\n").some((l) => l.startsWith(`P-1.1: model in ${dir}, rule:`)), out);
    assert.ok(!fs.readFileSync(path.join(s.attemptDir("KI-1"), "runner.stderr"), "utf8").includes("guard-model-"));
  } finally { s.done(); }
});

// ===================================================================================================================
// P-2.8: edit then revert: the checker checked the snapshot
// ===================================================================================================================

test("P-2.8 Rules.tla edited and restored around the checker: TLC sees the original, from a copy that is not the live dir", () => {
  const s = sandbox();
  try {
    const dir = s.model("KI-1");
    s.plant("KI-1");
    const live = path.join(dir, "Rules.tla");
    const original = path.join(s.outside, "Rules.original");
    fs.copyFileSync(live, original);
    const seen = path.join(s.outside, "rules-seen.log");
    // the checker: log the sha256 of the Rules.tla it is given, restore the live one, then run the fake checker
    const wrapper = path.join(s.outside, "restoring.sh");
    fs.writeFileSync(wrapper, `#!/bin/sh
printf 'call %s\\n' "$*" >> ${JSON.stringify(path.join(s.outside, "calls.log"))}
node -e 'process.stdout.write(require("crypto").createHash("sha256").update(require("fs").readFileSync("Rules.tla")).digest("hex") + "\\n")' >> ${JSON.stringify(seen)}
cp ${JSON.stringify(original)} ${JSON.stringify(live)}
cp "$REPLAY_MAP" replay.map
exec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"
`, { mode: 0o755 });
    const before = listing(dir);
    const r = s.hooked("KI-1", [[live, RULES_TLA.replace(RULE, "AtMostOneCharge == charges <= 2")]], { TLC_CMD: wrapper, EVENT_LOG: s.events, MODEL_DIR: dir });
    assert.equal(r.rc, 2, r.err);
    const logged = fs.readFileSync(seen, "utf8").split("\n").filter(Boolean);
    assert.ok(logged.length >= 1);
    assert.deepEqual([...new Set(logged)], [sha(RULES_TLA)], "TLC checked the original Rules.tla");
    const spawns = fs.readFileSync(s.events, "utf8").split("\n").filter((l) => l.startsWith("spawn ")).map((l) => JSON.parse(l.slice(6)));
    assert.equal(spawns.length, 1, "one runner call");
    const [script, pin, given] = spawns[0];
    assert.ok(script.endsWith("tlc-check.sh"));
    assert.equal(pin, "P-1.1");
    assert.equal(path.dirname(given), s.tmp, "the runner's dir is under TMPDIR");
    assert.ok(path.basename(given).startsWith("guard-model-"), given);
    assert.notEqual(given, dir, "and not the live model dir");
    const res = s.result("KI-1");
    assert.equal(fs.readFileSync(live, "utf8"), RULES_TLA, "the live dir was restored");
    assert.equal(res.reason, "unpinned checker", "restored before the end check: not reported as changed");
    assert.equal(res.property.rules[0].definition_sha256, sha(RULE));
    assert.equal(res.model_digest, digestOf(before));
  } finally { s.done(); }
});

// ===================================================================================================================
// P-2.9: the copy never outlives the recording
// ===================================================================================================================

test("P-2.9 no guard-model-* directory is left after a recording of any outcome", () => {
  const s = sandbox();
  try {
    // (the sandbox's record() asserts it after each run)
    const healthy = s.model("KI-1", { coverage: false });
    assert.equal(s.record("KI-1").rc, 2);
    // blocked on the model's content
    const bad = s.model("KI-2", { coverage: false });
    fs.rmSync(path.join(bad, "Property.md"));
    assert.equal(s.record("KI-2").rc, 2);
    assert.equal(s.result("KI-2").reason, "Property.md not found in the model directory");
    // blocked: the model changed during the check
    const dir = s.model("KI-3");
    s.plant("KI-3");
    assert.equal(s.hooked("KI-3", [[path.join(dir, "Rules.tla"), RULES_TLA.replace(RULE, "AtMostOneCharge == charges <= 2")]]).rc, 2);
    // refused: a wrong approval token on a covered guard (nothing is written, the copy is still removed)
    s.model("KI-4");
    assert.equal(s.record("KI-4", { args: ["--approve-property", "0".repeat(64)] }).rc, 3);
    // a model dir that is not there
    fs.rmSync(healthy, { recursive: true, force: true });
    assert.equal(s.record("KI-1").rc, 2);
    assert.match(s.result("KI-1").reason, /not found/);
  } finally { s.done(); }
});

// the T0 of the planted baseline is the current token of the fixture (what a covered recording is approved with)
test("control: the planted baseline's token is the original property's, and approving it records", () => {
  const s = sandbox();
  try {
    s.model("KI-1");
    s.plant("KI-1");
    const r = s.record("KI-1", { args: ["--approve-property", T0] });
    assert.equal(r.rc, 2, r.err);
    assert.equal(s.result("KI-1").property_approval.token, T0);
  } finally { s.done(); }
});
