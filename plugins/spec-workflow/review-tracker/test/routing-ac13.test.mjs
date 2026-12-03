// AC-13 (model-routing plan, step 10): the routing calibration. The committed fixture of real lane calls, the generator that
// makes it, and `jev-calibrate.mjs --qset routing` over it.
// Run it through `node test/routing-pins.mjs AC-13`. Expected values are written out here (from the plan's pins), not read from
// the generator or the command. The tests read only the committed fixture: the two program builds it came from are not touched.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server");
const CAL = path.join(SERVER, "calibration");
const FIXTURE = path.join(CAL, "routing-fixture.json");
const CLI = path.join(SERVER, "jev-calibrate.mjs");
const MAKE = path.join(CAL, "make-routing-fixture.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac13-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

// The local HTTP client of P-13.8 needs the SDK's zstd request body decoded.
const SKIP_HTTP = typeof zlib.zstdDecompressSync === "function" ? false : "the local HTTP client decodes a zstd request body (Node 22.15 or later)";

const EXECUTOR_KEYS = ["point", "task_id", "title", "step_text", "files", "stakes", "role", "iteration", "reviews", "streak", "integrity_flags"];
const TIERS = ["quick", "standard", "high"];
const S01 = "4a5e1b407a3e99312d626d6c4947ecba213ba7140c8a5f26f59bbf21c28e0716";
const S02 = "4860dd038689e892ca39baa9b07951021f428d8cc831b483815d753fac1f8579";
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

// ---- running the command ----

function run(cmd, args, env, cwd = os.tmpdir()) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cmd, ...args], { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}
const cleanEnv = () => {
  const env = { ...process.env };
  for (const k of ["TYPESAFE_API_KEY", "REVIEW_TRACKER_JEV_FAKE", "REVIEW_TRACKER_JEV_TEST", "REVIEW_TRACKER_JEV_BASE_URL", "REVIEW_TRACKER_ROUTING_FAKE", "REVIEW_TRACKER_ROUTING_FAKE_LOG", "REVIEW_TRACKER_ROUTING_SDK_MODULE", "NODE_TEST_CONTEXT", "NODE_OPTIONS"]) delete env[k];
  return env;
};
// the fake on
const fakeEnv = () => ({ ...cleanEnv(), REVIEW_TRACKER_JEV_FAKE: "1" });
// a key, the fake off, the child's base URL pointing at the local server
const httpEnv = (baseUrl) => ({ ...cleanEnv(), TYPESAFE_API_KEY: "synthetic-local-test", REVIEW_TRACKER_JEV_TEST: "1", REVIEW_TRACKER_JEV_BASE_URL: baseUrl });
// no key anywhere: HOME is an empty directory, the fake is off
const noKeyEnv = () => ({ ...cleanEnv(), HOME: fs.mkdtempSync(path.join(tmp, "nokey-home-")) });
const reportIn = (dir) => {
  const names = fs.readdirSync(dir).filter((f) => /^report-.*-routing\.json$/.test(f));
  assert.equal(names.length, 1, `one routing report in ${dir}: ${names}`);
  return { json: readJson(path.join(dir, names[0])), md: fs.readFileSync(path.join(dir, names[0].replace(/\.json$/, ".md")), "utf8") };
};

// ---- the local HTTP client: answers each request with a tier chosen from the state it carries ----

const AT = { quick: 0, standard: 2, high: 4 }; // complexity = capability = AT: demand 0, 0.5, 1.0 against the cuts 0.30 and 0.65
function answersFor(tier, questions) {
  const at = AT[tier];
  const score = (q) => {
    const probabilities = {};
    const legend = {};
    for (let i = 0; i < 5; i++) {
      probabilities[i] = i === at ? 0.9 : 0.025;
      legend[i] = q.criteria[i];
    }
    return { type: "score", score: at, confidence: 0.9, legend, probabilities };
  };
  return {
    complexity: score(questions.complexity),
    capability_deserved: score(questions.capability_deserved),
    needs_deep_reasoning: { type: "noul", noul: 0.1 },
    touches_stakes: { type: "noul", noul: 0 },
  };
}
const SIX_TIERS = { "X-1": "quick", "X-2": "standard", "X-3": "standard", "X-4": "high", "X-5": "high", "X-6": "quick" };
// the second case (SEVEN below): the routed tier each item gets
const SEVEN_TIERS = { "Y-1": "quick", "Y-2": "quick", "Y-3": "quick", "Y-4": "standard", "Y-5": "high", "Y-6": "high", "Y-7": "standard" };
const tierOfState = (state) => SIX_TIERS[state.task_id] ?? SEVEN_TIERS[state.task_id] ?? TIERS[(crypto.createHash("sha256").update(`${state.task_id}/${state.iteration}`).digest()[0]) % 3];
let httpServer = null;
async function startServer() {
  if (httpServer) return httpServer;
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = Buffer.concat(chunks);
      const enc = req.headers["content-encoding"];
      if (enc === "zstd") body = zlib.zstdDecompressSync(body);
      else if (enc === "gzip") body = zlib.gunzipSync(body);
      const sent = JSON.parse(body.toString("utf8"));
      requests.push(sent.state.task_id);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ model: "local-test", usage: { input_tokens: 10, output_tokens: 2 }, answers: answersFor(tierOfState(sent.state), sent.questions) }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  httpServer = { baseUrl: `http://127.0.0.1:${server.address().port}`, count: () => requests.length };
  return httpServer;
}

// ---- the 6-item fixture of P-13.3 ----

const sixItem = (n, label, verdict, prefix = "X") => ({
  tracker_sha256: "a".repeat(64),
  task_id: `${prefix}-${n}`,
  lane: "L-1",
  iter: n,
  state: { point: "executor", task_id: `${prefix}-${n}`, title: `Task ${n}`, step_text: `Do step ${n}.`, files: [`src/f${n}.mjs`], stakes: "", role: "executor", iteration: n, reviews: 0, streak: 0, integrity_flags: 0 },
  diffstat: [{ path: `src/f${n}.mjs`, added: n, removed: 0 }],
  verdict,
  label,
  label_source: "derived",
});
const SIX = {
  qset: "routing-v1",
  source: [],
  items: [sixItem(1, "quick", "FIXED"), sixItem(2, "quick", "PARTIAL"), sixItem(3, "standard", "FIXED"), sixItem(4, "standard", "FIXED"), sixItem(5, "high", "FIXED"), sixItem(6, "high", "NOT-FIXED")],
};
const SIX_FILE = path.join(tmp, "six-fixture.json");
fs.writeFileSync(SIX_FILE, JSON.stringify(SIX));
const SIX_CACHE = path.join(tmp, "six-cache.json");
const SIX_CONFUSION = {
  quick: { quick: 1, standard: 1, high: 0 },
  standard: { quick: 0, standard: 1, high: 1 },
  high: { quick: 1, standard: 0, high: 1 },
};
// The second deterministic case, 7 items, written out by hand (label / verdict -> routed tier):
//   Y-1 quick/FIXED -> quick      Y-2 high/PARTIAL -> quick     Y-3 high/NOT-FIXED -> quick  Y-4 standard/FIXED -> standard
//   Y-5 high/PARTIAL -> high      Y-6 standard/FIXED -> high    Y-7 standard/FIXED -> standard
// agreement: Y-1, Y-4, Y-5, Y-7 = 4/7. Routed quick with a verdict that is not FIXED: Y-2 (PARTIAL), Y-3 (NOT-FIXED) = 2.
const SEVEN = {
  qset: "routing-v1",
  source: [],
  items: [
    sixItem(1, "quick", "FIXED", "Y"),
    sixItem(2, "high", "PARTIAL", "Y"),
    sixItem(3, "high", "NOT-FIXED", "Y"),
    sixItem(4, "standard", "FIXED", "Y"),
    sixItem(5, "high", "PARTIAL", "Y"),
    sixItem(6, "standard", "FIXED", "Y"),
    sixItem(7, "standard", "FIXED", "Y"),
  ],
};
const SEVEN_FILE = path.join(tmp, "seven-fixture.json");
fs.writeFileSync(SEVEN_FILE, JSON.stringify(SEVEN));
const SEVEN_CACHE = path.join(tmp, "seven-cache.json");
const SEVEN_CONFUSION = {
  quick: { quick: 1, standard: 0, high: 0 },
  standard: { quick: 0, standard: 2, high: 1 },
  high: { quick: 2, standard: 0, high: 1 },
};
let sevenRun = null; // the P-13.3 run of the second case, shared with P-13.4
async function runSeven() {
  if (sevenRun) return sevenRun;
  const server = await startServer();
  fs.writeFileSync(SEVEN_CACHE, "");
  const out = fs.mkdtempSync(path.join(tmp, "seven-out-"));
  const before = server.count();
  const r = await run(CLI, ["--qset", "routing", "--fixture", SEVEN_FILE, "--cache", SEVEN_CACHE, "--out-dir", out], httpEnv(server.baseUrl));
  sevenRun = { r, out, requests: server.count() - before };
  return sevenRun;
}
let sixRun = null; // the P-13.3 run, shared with P-13.4
async function runSix() {
  if (sixRun) return sixRun;
  const server = await startServer();
  fs.writeFileSync(SIX_CACHE, "");
  const out = fs.mkdtempSync(path.join(tmp, "six-out-"));
  const before = server.count();
  const r = await run(CLI, ["--qset", "routing", "--fixture", SIX_FILE, "--cache", SIX_CACHE, "--out-dir", out], httpEnv(server.baseUrl));
  sixRun = { r, out, requests: server.count() - before };
  return sixRun;
}

// ---- P-13.1 ----

test("P-13.1 the committed fixture holds real lane calls of the two closed builds", (t) => {
  const fx = readJson(FIXTURE);
  assert.equal(fx.qset, "routing-v1");
  assert.equal(fx.source.length, 2);
  assert.deepEqual(fx.source.map((s) => [s.tracker_sha256, s.iterations]), [[S01, 23], [S02, 14]]);
  for (const s of fx.source) {
    assert.match(s.repo_head, /^[0-9a-f]{40}$/);
    for (const k of ["included", "unattested", "missing_commits"]) assert.ok(Number.isInteger(s[k]) && s[k] >= 0, `${s.tracker_sha256} ${k}`);
    assert.equal(s.included + s.unattested + s.missing_commits, s.iterations);
  }
  const included = fx.source.reduce((n, s) => n + s.included, 0);
  assert.ok(fx.items.length >= 30, `${fx.items.length} items`);
  assert.equal(fx.items.length, included);
  const triples = new Set();
  for (const [i, it] of fx.items.entries()) {
    assert.ok(fx.source.some((s) => s.tracker_sha256 === it.tracker_sha256), `item ${i} names a source`);
    assert.equal(typeof it.lane, "string");
    assert.ok(Number.isInteger(it.iter) && it.iter >= 1);
    triples.add(`${it.tracker_sha256}/${it.lane}/${it.iter}`);
    assert.deepEqual(Object.keys(it.state).sort(), [...EXECUTOR_KEYS].sort(), `item ${i} state keys`);
    assert.equal(it.state.point, "executor");
    assert.equal(it.state.role, "executor");
    assert.equal(it.state.iteration, it.iter);
    assert.equal(it.state.task_id, it.task_id);
    assert.ok(Array.isArray(it.diffstat));
    for (const row of it.diffstat) assert.deepEqual(Object.keys(row).sort(), ["added", "path", "removed"]);
    assert.ok(["FIXED", "PARTIAL", "NOT-FIXED"].includes(it.verdict), `item ${i} verdict`);
    assert.ok(TIERS.includes(it.label), `item ${i} label`);
    if (it.verdict !== "FIXED") assert.equal(it.label, "high", `item ${i}: a PARTIAL or NOT-FIXED item is high`);
    else assert.notEqual(it.label, "high", `item ${i}: a FIXED item is never high`);
    if (it.label === "quick") {
      // FIXED on the lane's first attested iteration, with a tests/docs-only or at most 50-line diff
      const lines = it.diffstat.reduce((n, r) => n + (r.added ?? 0) + (r.removed ?? 0), 0);
      const docsOrTests = it.diffstat.length > 0 && it.diffstat.every((r) => /(^|\/)(tests?|__tests__|docs?)\/|\.test\.|\.(md|txt)$/i.test(r.path));
      assert.ok(docsOrTests || lines <= 50, `item ${i}: quick needs a small or tests/docs diff`);
      const earlier = fx.items.filter((o) => o.tracker_sha256 === it.tracker_sha256 && o.lane === it.lane && o.iter < it.iter);
      assert.equal(earlier.length, 0, `item ${i}: quick only on the lane's first attested iteration`);
    }
    assert.equal(it.label_source, "derived");
  }
  assert.equal(triples.size, fx.items.length, "no two items share a (tracker, lane, iter) triple");
  assert.ok(new Set(fx.items.map((it) => `${it.tracker_sha256}/${it.task_id}`)).size >= 10);
  assert.ok(new Set(fx.items.map((it) => it.label)).size >= 2);
  pinRan(t, "P-13.1");
});

// ---- P-13.2 ----

test("P-13.2 the command under the fake writes a derived-labels report and leaves cache.json alone", async (t) => {
  const cache = path.join(CAL, "cache.json");
  const before = sha256(fs.readFileSync(cache));
  const reportsBefore = fs.readdirSync(CAL).filter((f) => /^report-.*-routing\./.test(f));
  const out = fs.mkdtempSync(path.join(tmp, "fake-out-"));
  const r = await run(CLI, ["--qset", "routing", "--out-dir", out], fakeEnv());
  assert.equal(r.status, 0, r.stderr);
  const { json, md } = reportIn(out);
  assert.ok(json.items >= 30, `${json.items} items`);
  assert.equal(json.labels, "derived");
  assert.ok(md.includes("not operator labels"));
  assert.equal(sha256(fs.readFileSync(cache)), before, "cache.json is byte-identical");
  assert.deepEqual(fs.readdirSync(CAL).filter((f) => /^report-.*-routing\./.test(f)), reportsBefore, "no report landed in calibration/");
  pinRan(t, "P-13.2");
});

// ---- P-13.3 ----

test("P-13.3 agreement, the confusion table and quick_before_defect over known answers", { skip: SKIP_HTTP }, async (t) => {
  const { r, out, requests } = await runSix();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(requests, 6, "one request per item");
  const { json } = reportIn(out);
  assert.equal(json.tier_agreement, "3/6");
  for (const label of TIERS) for (const tier of TIERS) assert.equal(json.confusion[label][tier], SIX_CONFUSION[label][tier], `${label} -> ${tier}`);
  assert.deepEqual(Object.keys(json.confusion).sort(), [...TIERS].sort());
  for (const label of TIERS) assert.deepEqual(Object.keys(json.confusion[label]).sort(), [...TIERS].sort());
  assert.equal(json.quick_before_defect, 1);
  assert.equal(json.labels, "derived");

  // a second case with another numerator and denominator, so a constant tier_agreement fails; it holds a routed-quick
  // PARTIAL and a routed-quick NOT-FIXED, so a count of NOT-FIXED alone fails
  const seven = await runSeven();
  assert.equal(seven.r.status, 0, seven.r.stderr);
  assert.equal(seven.requests, 7, "one request per item");
  const second = reportIn(seven.out).json;
  assert.equal(second.tier_agreement, "4/7");
  for (const label of TIERS) for (const tier of TIERS) assert.equal(second.confusion[label][tier], SEVEN_CONFUSION[label][tier], `seven: ${label} -> ${tier}`);
  assert.equal(second.quick_before_defect, 2);
  assert.equal(second.labels, "derived");
  pinRan(t, "P-13.3");
});

// ---- P-13.4 ----

test("P-13.4 a cached run needs no key; an empty cache names the missing key", { skip: SKIP_HTTP }, async (t) => {
  const first = await runSix();
  assert.equal(first.r.status, 0, first.r.stderr);
  const server = await startServer();
  const sent = server.count();
  const out = fs.mkdtempSync(path.join(tmp, "cached-out-"));
  const r = await run(CLI, ["--qset", "routing", "--fixture", SIX_FILE, "--cache", SIX_CACHE, "--out-dir", out], noKeyEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.equal(server.count(), sent);
  const { json } = reportIn(out);
  assert.equal(json.tier_agreement, "3/6");
  for (const label of TIERS) for (const tier of TIERS) assert.equal(json.confusion[label][tier], SIX_CONFUSION[label][tier], `${label} -> ${tier}`);
  assert.equal(json.quick_before_defect, 1);

  // the second case again, from the cache the first run of P-13.3 filled, with no key
  const seven = await runSeven();
  assert.equal(seven.r.status, 0, seven.r.stderr);
  const sentSeven = server.count();
  const outSeven = fs.mkdtempSync(path.join(tmp, "seven-cached-out-"));
  const rSeven = await run(CLI, ["--qset", "routing", "--fixture", SEVEN_FILE, "--cache", SEVEN_CACHE, "--out-dir", outSeven], noKeyEnv());
  assert.equal(rSeven.status, 0, rSeven.stderr);
  assert.equal(server.count(), sentSeven);
  const cachedSeven = reportIn(outSeven).json;
  assert.equal(cachedSeven.tier_agreement, "4/7");
  for (const label of TIERS) for (const tier of TIERS) assert.equal(cachedSeven.confusion[label][tier], SEVEN_CONFUSION[label][tier], `seven cached: ${label} -> ${tier}`);
  assert.equal(cachedSeven.quick_before_defect, 2);

  const empty = path.join(tmp, "empty-cache.json");
  fs.writeFileSync(empty, "");
  const out2 = fs.mkdtempSync(path.join(tmp, "empty-out-"));
  const bad = await run(CLI, ["--qset", "routing", "--fixture", SIX_FILE, "--cache", empty, "--out-dir", out2], noKeyEnv());
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /missing key/);
  assert.deepEqual(fs.readdirSync(out2), [], "no report for a failed run");
  pinRan(t, "P-13.4");
});

// ---- P-13.5 ----

test("P-13.5 an unknown --qset names the known sets", async (t) => {
  const r = await run(CLI, ["--qset", "nonsense"], fakeEnv());
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /unknown --qset nonsense/);
  assert.match(r.stderr, /known: test-integrity, routing/);
  pinRan(t, "P-13.5");
});

// ---- P-13.6, P-13.7: the generator ----

const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
function buildRepo() {
  const repo = fs.mkdtempSync(path.join(tmp, "repo-"));
  git(repo, "init", "-q");
  const lines = (n, tag) => Array.from({ length: n }, (_, i) => `${tag} ${i}`).join("\n") + "\n";
  const commit = (file, n, tag) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), lines(n, tag));
    git(repo, "add", file);
    git(repo, "commit", "-q", "-m", `${file} +${n}`);
    return git(repo, "rev-parse", "HEAD");
  };
  const C0 = commit("README.md", 1, "readme");
  const C1 = commit("src/x.mjs", 3, "x");
  const C2 = commit("tests/x.test.mjs", 2, "tx");
  const C3 = commit("tests/y.test.mjs", 2, "ty");
  return { repo, C0, C1, C2, C3 };
}
const ts = (n) => new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString();
const iterEntry = (iter, head, n) => ({ iter, head_sha: head, ts: ts(n), all_passed: true, integrity_flags: { likely_weakened: [], test_disabled: [], unclear: [], exempted: [] } });
const attEntry = (iter, verdict, n) => ({ attest: verdict, by: "codex", ts: ts(n), reviewed_iter: iter });

test("P-13.6 the generator pairs iterations with attestations, skips what it cannot use and labels by PD-9", (t) => {
  const { repo, C0, C1, C2, C3 } = buildRepo();
  const tracker = path.join(tmp, "tracker-closed.json");
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement",
    run_id: "i-test-closed",
    status: "closed",
    tasks: [
      { id: "T-1", title: "First task", step_text: "Change x.", files: ["src/x.mjs", "tests/x.test.mjs"] },
      { id: "T-2", title: "Second task", step_text: "Test y.", files: ["tests/y.test.mjs"] },
    ],
    lanes: [
      {
        id: "L-1",
        task_id: "T-1",
        start_from: C0,
        history: [
          iterEntry(1, C1, 1),
          attEntry(1, "PARTIAL", 2),
          iterEntry(2, C2, 3),
          attEntry(2, "FIXED", 4),
          iterEntry(3, "f".repeat(40), 5),
          attEntry(3, "FIXED", 6),
          iterEntry(4, C2, 7),
        ],
      },
      { id: "L-2", task_id: "T-2", start_from: C2, history: [iterEntry(1, C3, 8), attEntry(1, "FIXED", 9)] },
    ],
  }));
  const outFile = path.join(tmp, "generated-fixture.json");
  const r = spawnSync(process.execPath, [MAKE, "--run", `${tracker}:${repo}`, "--out", outFile], { encoding: "utf8", env: cleanEnv() });
  assert.equal(r.status, 0, r.stderr);
  const fx = readJson(outFile);
  assert.equal(fx.qset, "routing-v1");
  assert.equal(fx.source.length, 1);
  assert.equal(fx.source[0].tracker_sha256, sha256(fs.readFileSync(tracker)));
  assert.equal(fx.source[0].repo_head, C3);
  assert.equal(fx.source[0].iterations, 5);
  assert.equal(fx.source[0].included, 3);
  assert.equal(fx.source[0].unattested, 1);
  assert.equal(fx.source[0].missing_commits, 1);
  assert.equal(fx.items.length, 3);
  const [a, b, c] = fx.items;
  assert.deepEqual([a.lane, a.iter, a.task_id, a.verdict, a.label], ["L-1", 1, "T-1", "PARTIAL", "high"]);
  assert.deepEqual(a.diffstat, [{ path: "src/x.mjs", added: 3, removed: 0 }]);
  assert.deepEqual([b.lane, b.iter, b.verdict, b.label], ["L-1", 2, "FIXED", "standard"]);
  assert.deepEqual(b.diffstat, [{ path: "tests/x.test.mjs", added: 2, removed: 0 }]); // its base is C1, not the attestation entry
  assert.deepEqual([c.lane, c.iter, c.verdict, c.label], ["L-2", 1, "FIXED", "quick"]);
  assert.deepEqual(c.diffstat, [{ path: "tests/y.test.mjs", added: 2, removed: 0 }]);
  for (const it of fx.items) {
    assert.equal(it.tracker_sha256, fx.source[0].tracker_sha256);
    assert.equal(it.label_source, "derived");
    assert.deepEqual(Object.keys(it.state).sort(), [...EXECUTOR_KEYS].sort());
  }
  assert.deepEqual(b.state, {
    point: "executor",
    task_id: "T-1",
    title: "First task",
    step_text: "Change x.",
    files: ["src/x.mjs", "tests/x.test.mjs"],
    stakes: "",
    role: "executor",
    iteration: 2,
    reviews: 1,
    streak: 1,
    integrity_flags: 0,
  });
  pinRan(t, "P-13.6");
});

test("P-13.7 the generator refuses a run that is not closed and writes nothing", (t) => {
  const { repo, C0, C1 } = buildRepo();
  const tracker = path.join(tmp, "tracker-open.json");
  fs.writeFileSync(tracker, JSON.stringify({
    kind: "implement",
    run_id: "i-test-open",
    status: "open",
    tasks: [{ id: "T-1", title: "First task", step_text: "Change x.", files: ["src/x.mjs"] }],
    lanes: [{ id: "L-1", task_id: "T-1", start_from: C0, history: [iterEntry(1, C1, 1), attEntry(1, "FIXED", 2)] }],
  }));
  const outFile = path.join(tmp, "never-written.json");
  const r = spawnSync(process.execPath, [MAKE, "--run", `${tracker}:${repo}`, "--out", outFile], { encoding: "utf8", env: cleanEnv() });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /i-test-open/);
  assert.match(r.stderr, /not closed/);
  assert.equal(fs.existsSync(outFile), false);
  pinRan(t, "P-13.7");
});

// ---- P-13.8 ----

test("P-13.8 an HTTP-filled cache holds one entry per item and a no-key rerun reproduces the report", { skip: SKIP_HTTP }, async (t) => {
  const server = await startServer();
  const cache = path.join(tmp, "full-cache.json");
  fs.writeFileSync(cache, "");
  const items = readJson(FIXTURE).items.length;
  const out1 = fs.mkdtempSync(path.join(tmp, "full-out1-"));
  const sent0 = server.count();
  const r1 = await run(CLI, ["--qset", "routing", "--cache", cache, "--out-dir", out1], httpEnv(server.baseUrl));
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(server.count() - sent0, items, "one request per item");
  assert.equal(Object.keys(readJson(cache)).length, items, "one cache entry per item");
  const first = reportIn(out1).json;
  assert.ok(Object.values(first.routed_tier_counts).filter((n) => n > 0).length >= 2, "the answers map to at least two tiers");
  assert.equal(first.items, items);

  const sent1 = server.count();
  const out2 = fs.mkdtempSync(path.join(tmp, "full-out2-"));
  const r2 = await run(CLI, ["--qset", "routing", "--cache", cache, "--out-dir", out2], noKeyEnv());
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(server.count(), sent1, "the rerun made no request");
  const second = reportIn(out2).json;
  assert.deepEqual(second.tier_agreement, first.tier_agreement);
  assert.deepEqual(second.confusion, first.confusion);
  assert.deepEqual(second.quick_before_defect, first.quick_before_defect);
  pinRan(t, "P-13.8");
});
