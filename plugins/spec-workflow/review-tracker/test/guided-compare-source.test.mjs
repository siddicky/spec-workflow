// F-004: comparison rows run only from the tracker source assign recorded. Every test runs a copy of guided-compare.mjs
// inside a temp tracker, so no edit here touches the real tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const live = path.resolve(here, "..");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
// the plan's list, written out here rather than taken from the code under test
const ROOTS = ["server", "bin", "companions", "test/guided-seq.mjs", "test/guided-core.mjs", "test/impl-seq.mjs",
  "test/impl-invariants.mjs", "test/diagnostic-fields.mjs", "test/helpers/s08-fs-trace.mjs"];

// `path<TAB>sha256` lines, paths relative to `root`, symlinks followed.
function lines(root, entries) {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(root, rel);
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) for (const name of fs.readdirSync(abs)) walk(`${rel}/${name}`);
    else out.push(`${rel}\t${sha(fs.readFileSync(abs))}\n`);
  };
  for (const entry of entries) walk(entry);
  return out.sort();
}
const digest = (root, entries) => sha(lines(root, entries).join(""));

function freshTracker(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-source-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tracker = path.join(root, "tracker");
  for (const entry of [...ROOTS, "test"]) fs.cpSync(path.join(live, entry), path.join(tracker, entry), { recursive: true, dereference: true, force: true });
  const held = path.join(root, "held");
  fs.mkdirSync(held);
  const mutant = { ...read(path.join(here, "mutants/impl-no-pause-off.json")), set: "heldout" };
  fs.writeFileSync(path.join(held, "trial.json"), JSON.stringify(mutant));
  const driver = path.join(root, "driver.mjs");
  fs.writeFileSync(driver, `import fs from "node:fs";
const arg = (key) => process.argv[process.argv.indexOf(key) + 1];
fs.writeFileSync(arg("--out"), JSON.stringify({ spent_calls: Number(arg("--budget-calls")), detection: null }));`);
  const env = { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(root, "state") };
  const cli = path.join(tracker, "test", "guided-compare.mjs");
  const run = (out, ...parts) => spawnSync(process.execPath, [cli, ...parts, "--out", out], { encoding: "utf8", env, timeout: 300000 });
  const assign = (out = path.join(root, "out"), ...extra) => run(out, "assign", "--seeds", "1", "--budget-calls", "2", "--heldout-dir", held, ...extra);
  const execute = (out = path.join(root, "out"), ...extra) => run(out, "execute", ...extra);
  return { root, tracker, held, mutant, driver, env, out: path.join(root, "out"), assign, execute };
}

function assertRefused(h, result) {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /tracker source changed since assignment/);
  const rows = path.join(h.out, "rows.jsonl");
  assert.equal(fs.existsSync(rows) && fs.readFileSync(rows, "utf8").includes('"start"'), false);
  assert.equal(fs.existsSync(path.join(h.out, "result.json")), false);
}

// Appends one byte to `rel`, runs execute (expecting a refusal), then restores the file.
function refusesAfterEdit(h, rel) {
  const file = path.join(h.tracker, rel);
  const before = fs.readFileSync(file);
  fs.appendFileSync(file, " ");
  try { assertRefused(h, h.execute(h.out, "--driver", h.driver)); }
  finally { fs.writeFileSync(file, before); }
}

function firstFile(dir) {
  for (const name of fs.readdirSync(dir).sort()) {
    const abs = path.join(dir, name);
    const stat = fs.statSync(abs);
    if (stat.isFile()) return abs;
    if (stat.isDirectory()) { const found = firstFile(abs); if (found) return found; }
  }
  return null;
}

test("P-6.1 an edit under server/ after assign refuses execute before any row", async (t) => {
  const { SOURCE_ROOTS } = await import(path.join(here, "guided-compare.mjs"));
  assert.deepEqual([...SOURCE_ROOTS], ROOTS);
  const h = freshTracker(t);
  const assigned = h.assign();
  assert.equal(assigned.status, 0, assigned.stderr);
  refusesAfterEdit(h, "server/impl.mjs");
});

test("P-6.2 an edit under bin/ after assign refuses execute before any row", (t) => {
  const h = freshTracker(t);
  assert.equal(h.assign().status, 0);
  refusesAfterEdit(h, "bin/study.mjs");
});

test("P-6.3 with no edit, execute runs every row", (t) => {
  const h = freshTracker(t);
  assert.equal(h.assign().status, 0);
  const ran = h.execute(h.out, "--driver", h.driver);
  assert.equal(ran.status, 0, ran.stderr);
  const rows = read(path.join(h.out, "result.json")).rows;
  assert.equal(rows.length, 4);
  assert.ok(rows.every((row) => row.outcome === "survived"), JSON.stringify(rows.map((row) => row.reason)));
  assert.equal(fs.existsSync(path.join(h.out, "tmp")), false, "the private copy is removed after execute");
});

test("P-6.4 a roster without source_digest is refused", (t) => {
  const h = freshTracker(t);
  assert.equal(h.assign().status, 0);
  const file = path.join(h.out, "roster.json");
  const roster = read(file);
  delete roster.source_digest;
  fs.writeFileSync(file, JSON.stringify(roster));
  const refused = h.execute(h.out, "--driver", h.driver);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /roster has no source digest: re-run assign/);
  assert.equal(fs.existsSync(path.join(h.out, "rows.jsonl")), false);
  assert.equal(fs.existsSync(path.join(h.out, "result.json")), false);
});

test("P-6.5 every row's server/ and bin/ come from the assigned source, not later live edits", (t) => {
  const h = freshTracker(t);
  const expected = { server: lines(h.tracker, ["server"]), bin: lines(h.tracker, ["bin"]) };
  const records = path.join(h.root, "records");
  fs.mkdirSync(records);
  const driver = path.join(h.root, "trace-driver.mjs");
  fs.writeFileSync(driver, `import fs from "node:fs"; import path from "node:path"; import { createHash } from "node:crypto";
const arg = (key) => process.argv[process.argv.indexOf(key) + 1];
const sha = (b) => createHash("sha256").update(b).digest("hex");
const lines = (root, rel) => { const out = []; const walk = (r) => { const abs = path.join(root, r); const st = fs.statSync(abs);
  if (st.isDirectory()) for (const n of fs.readdirSync(abs)) walk(r + "/" + n); else out.push(r + "\\t" + sha(fs.readFileSync(abs)) + "\\n"); };
  walk(rel); return out.sort(); };
const side = (server) => ({ server: lines(path.dirname(server), "server"), bin: lines(path.dirname(server), "bin") });
const records = ${JSON.stringify(records)}, liveTracker = ${JSON.stringify(h.tracker)};
const record = { arm: arg("--arm"), work: arg("--work"), clean: side(arg("--clean-server")), candidate: side(arg("--server")) };
fs.writeFileSync(path.join(records, fs.readdirSync(records).length + ".json"), JSON.stringify(record));
if (!fs.existsSync(path.join(records, "edited"))) {
  fs.writeFileSync(path.join(records, "edited"), "");
  fs.appendFileSync(path.join(liveTracker, "server", "impl.mjs"), "\\n// live edit during execute\\n");
  fs.appendFileSync(path.join(liveTracker, "bin", "study.mjs"), "\\n// live edit during execute\\n");
}
fs.writeFileSync(arg("--out"), JSON.stringify({ spent_calls: Number(arg("--budget-calls")), detection: null }));`);
  assert.equal(h.assign().status, 0);
  const roster = read(path.join(h.out, "roster.json"));
  assert.equal(roster.server_sha256, sha(expected.server.join("")));
  assert.equal(roster.bin_sha256, sha(expected.bin.join("")));
  const ran = h.execute(h.out, "--driver", driver);
  assert.equal(ran.status, 0, ran.stderr);
  const seen = fs.readdirSync(records).filter((name) => name.endsWith(".json")).map((name) => read(path.join(records, name)));
  assert.equal(seen.length, 4);
  assert.notEqual(digest(h.tracker, ["server"]), roster.server_sha256, "the live server/ was edited during the first row");
  for (const row of seen) {
    assert.deepEqual(row.clean.server, expected.server);
    assert.deepEqual(row.clean.bin, expected.bin);
    assert.deepEqual(row.candidate.bin, expected.bin);
    if (path.basename(row.work) === "clean") assert.deepEqual(row.candidate.server, expected.server);
    else {
      const differs = row.candidate.server.filter((line) => !expected.server.includes(line)).map((line) => line.split("\t")[0]);
      assert.deepEqual(differs, [h.mutant.file]);
      assert.equal(row.candidate.server.length, expected.server.length);
    }
  }
});

test("P-6.6 the archived study names the full source digest and whether the source was dirty", (t) => {
  const h = freshTracker(t);
  const git = (...args) => {
    const r = spawnSync("git", ["-C", h.tracker, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "gc.auto=0", "-c", "maintenance.auto=false", ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  const check = (out, dirty) => {
    const assigned = h.assign(out);
    assert.equal(assigned.status, 0, assigned.stderr);
    const full = digest(h.tracker, ROOTS);
    const roster = read(path.join(out, "roster.json"));
    assert.equal(roster.source_digest, full);
    assert.equal(roster.source_dirty, dirty);
    const study = read(path.join(out, "study", "study.json"));
    const suffix = `-src${full}${dirty ? "-dirty" : ""}`;
    assert.ok(study.protocol.harness_version.endsWith(suffix), study.protocol.harness_version);
    if (!dirty) assert.ok(!study.protocol.harness_version.endsWith("-dirty"));
    assert.equal(study.episodes.length, 2);
    for (const episode of study.episodes) {
      assert.equal(episode.task_revision.source_digest, full);
      assert.equal(episode.task_revision.source_dirty, dirty);
      const manifest = read(path.join(out, "study", `${episode.episode_id}.experiment.json`));
      assert.equal(manifest.harness_version, study.protocol.harness_version);
      assert.equal(manifest.task_revision.source_digest, full);
      assert.equal(manifest.task_revision.source_dirty, dirty);
    }
  };
  check(path.join(h.root, "out-clean"), false);
  fs.appendFileSync(path.join(h.tracker, "server", "impl.mjs"), " ");
  check(path.join(h.root, "out-dirty"), true);
});

test("P-6.7 edits to vendored modules and the default driver's files refuse execute", (t) => {
  const h = freshTracker(t);
  assert.equal(h.assign().status, 0);
  const vendored = firstFile(path.join(h.tracker, "server", "node_modules"));
  assert.ok(vendored, "server/node_modules has a file");
  refusesAfterEdit(h, path.relative(h.tracker, vendored));
  refusesAfterEdit(h, "test/guided-seq.mjs");
  refusesAfterEdit(h, "test/guided-core.mjs");
  const ran = h.execute(h.out, "--driver", h.driver);
  assert.equal(ran.status, 0, ran.stderr);
});

// One default-driver campaign shared by P-6.8 and P-6.9.
let campaign = null;
function defaultDriverCampaign(t) {
  if (campaign) return campaign;
  const h = freshTracker({ after: () => {} });
  process.on("exit", () => fs.rmSync(h.root, { recursive: true, force: true }));
  const assigned = h.assign(h.out, "--initial", "1");
  assert.equal(assigned.status, 0, assigned.stderr);
  const ran = h.execute(h.out);
  campaign = { h, ran, events: fs.readFileSync(path.join(h.out, "rows.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) };
  return campaign;
}

test("P-6.8 with no --driver every row runs the private copy's guided-seq.mjs", (t) => {
  const { h, ran, events } = defaultDriverCampaign(t);
  assert.equal(ran.status, 0, ran.stderr);
  const starts = events.filter((e) => e.type === "start");
  assert.equal(starts.length, 4);
  const privateArea = path.join(fs.realpathSync(h.out), "tmp") + path.sep;
  for (const start of starts) {
    const driver = start.commands[1];
    assert.ok(driver.startsWith(privateArea), driver);
    assert.ok(driver.endsWith(path.join("test", "guided-seq.mjs")), driver);
    assert.notEqual(driver, path.join(h.tracker, "test", "guided-seq.mjs"));
    assert.notEqual(driver, path.join(live, "test", "guided-seq.mjs"));
  }
});

test("P-6.9 the default driver scores a clean row of a budget-2 campaign as survived", (t) => {
  const { h, ran } = defaultDriverCampaign(t);
  assert.equal(ran.status, 0, ran.stderr);
  const rows = read(path.join(h.out, "result.json")).rows;
  const clean = rows.filter((row) => row.mutant === "clean");
  assert.equal(clean.length, 2);
  for (const row of clean) assert.equal(row.outcome, "survived", `${row.row_id}: ${row.reason}`);
});

test("P-6.10 edits to impl-seq.mjs or companions/ refuse execute", (t) => {
  const h = freshTracker(t);
  assert.equal(h.assign().status, 0);
  refusesAfterEdit(h, "test/impl-seq.mjs");
  const companion = firstFile(path.join(h.tracker, "companions"));
  assert.ok(companion, "companions/ has a file");
  refusesAfterEdit(h, path.relative(h.tracker, companion));
});

test("assign refuses when a source root is missing", (t) => {
  const h = freshTracker(t);
  fs.rmSync(path.join(h.tracker, "test", "helpers", "s08-fs-trace.mjs"));
  const refused = h.assign();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /tracker source is missing test\/helpers\/s08-fs-trace\.mjs/);
  assert.equal(fs.existsSync(h.out), false);
});

test("study-roster rejects malformed source fields and archives tasks without them unchanged", async (t) => {
  const { assignStudyV2 } = await import(path.join(live, "bin", "study-roster.mjs"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-source-roster-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const protocolFile = path.join(root, "protocol.md");
  fs.writeFileSync(protocolFile, "protocol");
  const protocol = { study_id: "study-source", hypothesis: "h", primary_metric: "m", evaluation_protocol: "p", evaluation_protocol_file: protocolFile,
    arms: ["arm-one", "arm-two"].map((arm_id) => ({ arm_id, description: "an arm", workflow: { models: { g: "none" }, budgets: { calls: 1 } } })) };
  const tasks = (extra) => ["a", "b"].map((s) => ({ task_id: `task-${s}`, block_id: "block", base_sha: "abc", ...extra }));
  const opts = { enroll: (file) => ({ manifest_sha256: sha(fs.readFileSync(file)) }), stateDir: path.join(root, "state") };
  assert.throws(() => assignStudyV2(protocol, tasks({ source_digest: "xyz" }), path.join(root, "s1"), opts), /source_digest/);
  assert.throws(() => assignStudyV2(protocol, tasks({ source_dirty: "yes" }), path.join(root, "s2"), opts), /source_dirty/);
  const plain = assignStudyV2(protocol, tasks({}), path.join(root, "s3"), opts);
  assert.deepEqual(Object.keys(plain.episodes[0].task_revision), ["base_sha", "task_sha256"]);
  const withNull = assignStudyV2(protocol, tasks({ source_digest: "a".repeat(64), source_dirty: null }), path.join(root, "s4"), opts);
  assert.deepEqual(withNull.episodes[0].task_revision, { base_sha: "abc", task_sha256: null, source_digest: "a".repeat(64), source_dirty: null });
});

test("execute runs no live tracker module: a changed live experiment.mjs is refused without ever being loaded", (t) => {
  const h = freshTracker(t);
  const assigned = h.assign();
  assert.equal(assigned.status, 0, assigned.stderr);
  const marker = path.join(h.root, "live-module-loaded");
  fs.appendFileSync(path.join(h.tracker, "server", "experiment.mjs"),
    `\nimport { writeFileSync as __s08Mark } from "node:fs";\n__s08Mark(${JSON.stringify(marker)}, "loaded");\n`);
  assertRefused(h, h.execute(h.out, "--driver", h.driver));
  assert.equal(fs.existsSync(marker), false, "the live server/experiment.mjs ran before the source check");
});

// F-007: execute credits rows to the archived study, so the roster's source digest must be the one that study was
// enrolled for: its harness_version suffix and every enrolled episode's task_revision.
function archiveForOtherSource(h) {
  const first = h.assign();
  assert.equal(first.status, 0, first.stderr);
  const archiveA = read(path.join(h.out, "study", "study.json"));
  fs.appendFileSync(path.join(h.tracker, "server", "impl.mjs"), " ");
  const other = path.join(h.root, "out-b");
  const second = h.assign(other);
  assert.equal(second.status, 0, second.stderr);
  const rosterB = read(path.join(other, "roster.json"));
  const archiveB = read(path.join(other, "study", "study.json"));
  assert.notEqual(rosterB.source_digest, read(path.join(h.out, "roster.json")).source_digest);
  fs.copyFileSync(path.join(other, "roster.json"), path.join(h.out, "roster.json"));
  return { rosterB, archiveA, archiveB };
}

function patchStudy(h, edit) {
  const file = path.join(h.out, "study", "study.json");
  const study = read(file);
  edit(study);
  fs.writeFileSync(file, JSON.stringify(study, null, 2));
}

function assertArchiveRefused(h, pattern) {
  const refused = h.execute(h.out, "--driver", h.driver);
  assert.notEqual(refused.status, 0, "execute ran rows for a roster whose source the archived study was not enrolled for");
  assert.match(refused.stderr, pattern);
  for (const name of ["rows.jsonl", "result.json", "tmp", ".execute"]) assert.equal(fs.existsSync(path.join(h.out, name)), false, `${name} exists after the refusal`);
}

test("F-007 a roster for another source than the archived study's is refused before any row", (t) => {
  const h = freshTracker(t);
  const { rosterB, archiveA } = archiveForOtherSource(h);
  const suffix = `-src${rosterB.source_digest}`;
  assert.ok(!archiveA.protocol.harness_version.includes(suffix), "the archive was enrolled for the other source");
  assertArchiveRefused(h, /roster source digest .* differs from the archived study's harness_version/);
});

test("F-007 an archive whose harness_version names the roster's source but whose episode does not is refused naming the episode", (t) => {
  const h = freshTracker(t);
  const { rosterB, archiveB } = archiveForOtherSource(h);
  patchStudy(h, (study) => {
    study.protocol.harness_version = archiveB.protocol.harness_version;
    study.episodes[0].task_revision.source_digest = rosterB.source_digest;
  });
  const stale = read(path.join(h.out, "study", "study.json")).episodes[1];
  assert.notEqual(stale.task_revision.source_digest, rosterB.source_digest);
  assertArchiveRefused(h, new RegExp(`episode ${stale.episode_id} task_revision`));
});

test("F-007 an archive whose episodes name the roster's source but whose harness_version does not is refused", (t) => {
  const h = freshTracker(t);
  const { rosterB } = archiveForOtherSource(h);
  patchStudy(h, (study) => { for (const episode of study.episodes) episode.task_revision.source_digest = rosterB.source_digest; });
  assertArchiveRefused(h, /roster source digest .* differs from the archived study's harness_version/);
});

test("F-007 an archive that records no source digest is refused", (t) => {
  const h = freshTracker(t);
  assert.equal(h.assign().status, 0);
  patchStudy(h, (study) => { study.protocol.harness_version = study.protocol.harness_version.replace(/-src[0-9a-f]{64}(-dirty)?$/, ""); });
  assertArchiveRefused(h, /archived study's harness_version names no source digest/);
  patchStudy(h, (study) => {
    study.protocol.harness_version += `-src${read(path.join(h.out, "roster.json")).source_digest}`;
    delete study.episodes[0].task_revision.source_digest;
  });
  assertArchiveRefused(h, new RegExp(`episode ${read(path.join(h.out, "study", "study.json")).episodes[0].episode_id} task_revision`));
});

test("F-007 an archive of a dirty source whose digests match the roster still executes every row", (t) => {
  const h = freshTracker(t);
  const git = (...args) => {
    const r = spawnSync("git", ["-C", h.tracker, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "gc.auto=0", "-c", "maintenance.auto=false", ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  fs.appendFileSync(path.join(h.tracker, "server", "impl.mjs"), " ");
  const assigned = h.assign();
  assert.equal(assigned.status, 0, assigned.stderr);
  assert.ok(read(path.join(h.out, "study", "study.json")).protocol.harness_version.endsWith("-dirty"));
  const ran = h.execute(h.out, "--driver", h.driver);
  assert.equal(ran.status, 0, ran.stderr);
  const rows = read(path.join(h.out, "result.json")).rows;
  assert.equal(rows.length, 4);
  assert.ok(rows.every((row) => row.outcome === "survived"), JSON.stringify(rows.map((row) => [row.row_id, row.outcome, row.reason])));
  const events = fs.readFileSync(path.join(h.out, "rows.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  for (const row of read(path.join(h.out, "roster.json")).rows) {
    for (const type of ["start", "end"]) {
      assert.equal(events.filter((e) => e.row_id === row.row_id && e.type === type).length, 1, `${row.row_id} ${type} events`);
    }
  }
});

test("F-007 an episode manifest enrolled for another source is refused naming the episode, though study.json agrees with the roster", (t) => {
  const h = freshTracker(t);
  assert.equal(h.assign().status, 0);
  const study = read(path.join(h.out, "study", "study.json"));
  const episode = study.episodes[1];
  const file = path.join(h.out, "study", `${episode.episode_id}.experiment.json`);
  const manifest = read(file);
  assert.equal(manifest.task_revision.source_digest, read(path.join(h.out, "roster.json")).source_digest);
  manifest.task_revision.source_digest = "0".repeat(64);
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  assertArchiveRefused(h, new RegExp(`episode ${episode.episode_id} manifest task_revision`));
});
