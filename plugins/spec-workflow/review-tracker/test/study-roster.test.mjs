// Pins P-1.1 to P-1.6, P-2.1, P-2.2, P-2.5, P-3.1: the multi-arm randomized roster (bin/study-roster.mjs).
// Each pin is one top-level test(); loops over cases live inside the single body.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "study-roster-"));
process.env.REVIEW_TRACKER_STATE_DIR = path.join(tmpRoot, "state");
process.on("exit", () => fs.rmSync(tmpRoot, { recursive: true, force: true }));
const { assignStudyV2, deriveRoster, shuffleWithWords } = await import("../bin/study-roster.mjs");
const { canonicalJson, sha256 } = await import("../bin/study-canonical.mjs");
const { enrollExperiment } = await import("../server/experiment.mjs");

const ARMS = ["seeded-baseline", "property-based", "agent-generators"];
const SEED0 = "00".repeat(32);
let counter = 0;
const fresh = () => { const d = path.join(tmpRoot, `case-${++counter}`); fs.mkdirSync(d); return d; };
const protocolDoc = path.join(tmpRoot, "protocol.md");
fs.writeFileSync(protocolDoc, "evaluation protocol document\n");
const taskFile = (name, text) => { const f = path.join(tmpRoot, name); fs.writeFileSync(f, text); return f; };

const makeArm = (arm_id) => ({ arm_id, description: `${arm_id} description`, workflow: { models: { executor_model: `m-${arm_id}` }, budgets: { wave_cap: 8 }, test_generation: arm_id } });
const makeProtocol = (over = {}) => ({
  study_id: "pilot-study-1", hypothesis: "arms differ", primary_metric: "verified delivery", evaluation_protocol: "eval-v1",
  evaluation_protocol_file: protocolDoc, evaluation_window_days: 14, missing_measurement_policy: "count as failure", harness_version: "h-1",
  arms: ARMS.map(makeArm), seed: SEED0, ...over,
});
const makeTasks = (blocks = ["b1", "b2"], per = 3) => blocks.flatMap((b) => Array.from({ length: per }, (_, i) => ({
  task_id: `${b}-t${i + 1}`, block_id: b, base_sha: `sha-${b}-${i + 1}`, task_file: taskFile(`${b}-t${i + 1}.md`, `task ${b} ${i + 1}\n`),
})));
const readStudy = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "study.json"), "utf8"));
const parent = () => path.join(tmpRoot, `parent-${++counter}`);

// The test's own PD-3 computation.
function oracleOrder(seedHex, blockId, armIds) {
  const key = Buffer.from(seedHex, "hex");
  let counter = 0, buf = Buffer.alloc(0), at = 0;
  const word = () => {
    if (at + 4 > buf.length) { buf = crypto.createHmac("sha256", key).update(`${blockId}:${counter++}`).digest(); at = 0; }
    const w = buf.readUInt32BE(at); at += 4; return w;
  };
  const order = [...armIds];
  for (let i = order.length - 1; i >= 1; i--) {
    const n = i + 1, bound = Math.floor(2 ** 32 / n) * n;
    let w; do { w = word(); } while (w >= bound);
    const j = w % n; [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

// Independent roster oracle: blocks and tasks sorted by code unit, arm i of the block's order goes to its i-th sorted task.
const cu = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function oracleRoster(seedHex, armIds, tasks) {
  const blocks = new Map();
  for (const t of tasks) blocks.set(t.block_id, [...(blocks.get(t.block_id) ?? []), t.task_id]);
  return [...blocks.keys()].sort(cu).flatMap((block_id) => {
    const order = oracleOrder(seedHex, block_id, armIds);
    return blocks.get(block_id).sort(cu).map((task_id, i) => ({ block_id, task_id, arm_id: order[i] }));
  });
}
// Block and task ids whose code-unit order differs from locale and numeric order ("B" < "a", "Z" < "a", "b10" < "b2").
const ODD_BLOCKS = ["b2", "a-blk", "b10", "B-blk"];
const oddTasks = () => ODD_BLOCKS.flatMap((b) => ["m", "Z", "a"].map((s) => ({
  task_id: `${b}-${s}`, block_id: b, base_sha: `sha-${b}-${s}`, task_file: taskFile(`${b}-${s}.md`, `task ${b} ${s}\n`),
})));
// A fixed scramble that moves every block and task out of sorted order (reverse, then rotate by 5).
const scramble = (list) => { const r = [...list].reverse(); return [...r.slice(5), ...r.slice(0, 5)]; };
const SEEDS = ["a1".repeat(32), "0123456789abcdef".repeat(4), "00".repeat(31) + "01", "ff".repeat(32)];
const triplesOf = (study) => study.episodes.map((e) => ({ block_id: e.block_id, task_id: e.task_id, arm_id: e.arm_id }));

test("P-1.1 three arms over two blocks of three tasks write a v2 roster with every arm once per block", () => {
  const dir = path.join(fresh(), "study");
  assignStudyV2(makeProtocol({ seed: undefined }), makeTasks(), dir);
  const study = readStudy(dir);
  assert.equal(study.schema_version, 2);
  assert.deepEqual(study.arms.map((a) => a.arm_id), ARMS);
  assert.match(study.seed, /^[0-9a-f]{64}$/);
  assert.equal(study.episodes.length, 6);
  for (const b of ["b1", "b2"]) assert.deepEqual(study.episodes.filter((e) => e.block_id === b).map((e) => e.arm_id).sort(), [...ARMS].sort());
});

test("P-1.2 the recorded seed re-derives the roster; the same seed gives the same triples and new episode ids", () => {
  const a = path.join(fresh(), "study"), b = path.join(fresh(), "study");
  assignStudyV2(makeProtocol(), makeTasks(), a);
  assignStudyV2(makeProtocol(), makeTasks(), b);
  const sa = readStudy(a), sb = readStudy(b);
  const blocks = ["b1", "b2"].map((block_id) => ({ block_id, task_ids: sa.episodes.filter((e) => e.block_id === block_id).map((e) => e.task_id) }));
  const derived = deriveRoster(sa.seed, ARMS, blocks);
  assert.equal(derived.length, sa.episodes.length);
  derived.forEach((row, i) => assert.deepEqual(row, { block_id: sa.episodes[i].block_id, task_id: sa.episodes[i].task_id, arm_id: sa.episodes[i].arm_id }));
  const triples = (s) => s.episodes.map((e) => [e.block_id, e.task_id, e.arm_id]);
  assert.deepEqual(triples(sa), triples(sb));
  const ids = new Set([...sa.episodes, ...sb.episodes].map((e) => e.episode_id));
  assert.equal(ids.size, 12);
  // Nonzero seeds, shuffled blocks and tasks: the written triples follow the independent oracle for the supplied seed.
  const scrambled = scramble(oddTasks());
  assert.notDeepEqual(scrambled.map((t) => t.task_id), oddTasks().map((t) => t.task_id).sort(cu));
  const written = SEEDS.slice(0, 2).map((seed) => {
    const dir = path.join(fresh(), "study");
    assignStudyV2(makeProtocol({ seed }), scrambled, dir);
    const study = readStudy(dir);
    assert.equal(study.seed, seed);
    assert.deepEqual(triplesOf(study), oracleRoster(seed, ARMS, scrambled));
    return triplesOf(study);
  });
  assert.notDeepEqual(written[0], written[1]);
  assert.deepEqual(written[0], oracleRoster(SEEDS[0], ARMS, oddTasks()));
});

test("P-1.3 seeds 1 to 600 produce each of the six arm orders at least 60 times", () => {
  const counts = new Map();
  for (let n = 1; n <= 600; n++) {
    const seed = n.toString(16).padStart(64, "0");
    const roster = deriveRoster(seed, ARMS, [{ block_id: "b1", task_ids: ["t1", "t2", "t3"] }]);
    assert.deepEqual(roster.map((r) => r.task_id), ["t1", "t2", "t3"]);
    // Out-of-order blocks and tasks still give the oracle's roster for this seed.
    const blocks = scramble(ODD_BLOCKS).map((block_id) => ({ block_id, task_ids: ["m", "Z", "a"].map((s) => `${block_id}-${s}`) }));
    assert.deepEqual(deriveRoster(seed, ARMS, blocks), oracleRoster(seed, ARMS, oddTasks()));
    const key = roster.map((r) => r.arm_id).join(">");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  assert.equal(counts.size, 6);
  for (const [order, count] of counts) assert.ok(count >= 60, `${order} occurred ${count} times`);
});

test("P-1.4 refusals leave no directory, no study.json and no archive", () => {
  const cases = [
    ["block b1 has 2 tasks for 3 arms", makeProtocol(), makeTasks(["b1"], 2)],
    ["duplicate arm", makeProtocol({ arms: [makeArm("arm-aaaa"), makeArm("arm-aaaa"), makeArm("arm-cccc")] }), makeTasks()],
    ["at least two arms", makeProtocol({ arms: [makeArm("arm-aaaa")] }), makeTasks(["b1"], 1)],
    ["arm_id", makeProtocol({ arms: [makeArm("bad id!"), makeArm("arm-bbbb")] }), makeTasks(["b1"], 2)],
    ["block_id", makeProtocol(), makeTasks(["b1"]).map((t) => ({ ...t, block_id: "b:1" }))],
    ["task_id", makeProtocol(), makeTasks().map((t, i) => (i ? t : { ...t, task_id: "bad task" }))],
    ["shorter than 6 characters", makeProtocol({ arms: [makeArm("arm-a"), makeArm("arm-bbbb")] }), makeTasks(["b1"], 2)],
    ["shorter than 6 characters", makeProtocol({ study_id: "pilot" }), makeTasks()],
    ["shorter than 6 characters", makeProtocol({ arms: [{ ...makeArm("arm-aaaa"), description: "short" }, makeArm("arm-bbbb")] }), makeTasks(["b1"], 2)],
    ["study_id", makeProtocol({ study_id: "pilot study" }), makeTasks()],
    ["hypothesis", makeProtocol({ hypothesis: "   " }), makeTasks()],
    ["primary_metric", makeProtocol({ primary_metric: undefined }), makeTasks()],
    ["evaluation_protocol", makeProtocol({ evaluation_protocol: "" }), makeTasks()],
  ];
  const archived = () => { const out = []; const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) e.isDirectory() ? walk(path.join(d, e.name)) : out.push(path.join(d, e.name)); }; walk(process.env.REVIEW_TRACKER_STATE_DIR); return out.sort(); };
  const archivedBefore = archived();
  for (const [message, protocol, tasks] of cases) {
    const base = parent(), dir = path.join(base, "study");
    assert.throws(() => assignStudyV2(protocol, tasks, dir), (e) => e.message.includes(message), message);
    assert.equal(fs.existsSync(dir), false, message);
    assert.deepEqual(archived(), archivedBefore, message);
  }
});

test("P-1.5 assignStudyV2 reproduces an independent computation of the PD-3 orders", () => {
  const dir = path.join(fresh(), "study");
  const tasks = makeTasks(["b1", "b2", "b3"]);
  assignStudyV2(makeProtocol(), tasks, dir);
  const study = readStudy(dir);
  for (const b of ["b1", "b2", "b3"]) {
    const got = study.episodes.filter((e) => e.block_id === b);
    assert.deepEqual(got.map((e) => e.task_id), [`${b}-t1`, `${b}-t2`, `${b}-t3`]);
    assert.deepEqual(got.map((e) => e.arm_id), oracleOrder(SEED0, b, ARMS));
  }
  // Distinct nonzero seeds with blocks and tasks given out of order, compared with the oracle's (block, task, arm) triples.
  const orders = new Set();
  for (const seed of SEEDS) {
    const scrambled = scramble(oddTasks());
    const d = path.join(fresh(), "study");
    assignStudyV2(makeProtocol({ seed }), scrambled, d);
    const written = triplesOf(readStudy(d));
    assert.deepEqual(written, oracleRoster(seed, ARMS, scrambled));
    assert.deepEqual(written.map((r) => r.block_id), ["B-blk", "B-blk", "B-blk", "a-blk", "a-blk", "a-blk", "b10", "b10", "b10", "b2", "b2", "b2"]);
    assert.deepEqual(written.slice(0, 3).map((r) => r.task_id), ["B-blk-Z", "B-blk-a", "B-blk-m"]);
    orders.add(JSON.stringify(written.map((r) => r.arm_id)));
    // The result does not depend on input order.
    const d2 = path.join(fresh(), "study");
    assignStudyV2(makeProtocol({ seed }), oddTasks(), d2);
    assert.deepEqual(triplesOf(readStudy(d2)), written);
  }
  assert.equal(orders.size, SEEDS.length);
});

test("P-1.6 shuffleWithWords rejects a word in the biased tail and draws exactly three words", () => {
  const words = [0xffffffff, 5, 0];
  let calls = 0;
  const next = () => words[calls++];
  const got = shuffleWithWords(["a-arm-1", "b-arm-2", "c-arm-3"], next);
  let k = 0;
  const feed = [5, 0];
  const order = ["a-arm-1", "b-arm-2", "c-arm-3"];
  for (let i = 2; i >= 1; i--) { const j = feed[k++] % (i + 1); [order[i], order[j]] = [order[j], order[i]]; }
  assert.deepEqual(got, order);
  assert.deepEqual(got, ["b-arm-2", "a-arm-1", "c-arm-3"]);
  assert.equal(calls, 3);
});

// Test-owned canonical encoder: object keys sorted by code unit, no whitespace.
const canon = (v) => {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  return `{${Object.keys(v).sort(cu).map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
};
const hex = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const EFFORTS = { "seeded-baseline": "low", "property-based": "medium", "agent-generators": "high" };

test("P-2.1 episodes and manifests carry the frozen revisions, protocol, workflow and hashes", () => {
  const dir = path.join(fresh(), "study");
  const tasks = makeTasks();
  const protocol = makeProtocol({ arms: ARMS.map((id) => { const arm = makeArm(id); return { ...arm, workflow: { ...arm.workflow, models: { ...arm.workflow.models, executor_effort: EFFORTS[id] } } }; }) });
  const input = JSON.parse(JSON.stringify(protocol));
  assignStudyV2(protocol, tasks, dir);
  const study = readStudy(dir);
  const protocolHash = hex(fs.readFileSync(protocolDoc));
  assert.equal(study.protocol_sha256, protocolHash);
  assert.equal(study.protocol.evaluation_protocol, "eval-v1");
  // Workflows, including the per-arm effort setting, equal the INPUT protocol's arms.
  assert.deepEqual(study.arms, input.arms);
  assert.deepEqual(study.protocol.arms, input.arms);
  for (const id of ARMS) {
    assert.equal(input.arms.find((a) => a.arm_id === id).workflow.models.executor_effort, EFFORTS[id]);
    assert.equal(study.arms.find((a) => a.arm_id === id).workflow.models.executor_effort, EFFORTS[id]);
    assert.equal(study.protocol.arms.find((a) => a.arm_id === id).workflow.models.executor_effort, EFFORTS[id]);
  }
  assert.equal(new Set(Object.values(EFFORTS)).size, ARMS.length);
  const rosterFields = study.episodes.map(({ block_id, task_id, arm_id, episode_id, evaluator_id, task_revision }) => ({ block_id, task_id, arm_id, episode_id, evaluator_id, task_revision }));
  assert.equal(study.roster_sha256, hex(canon(rosterFields)));
  for (const episode of study.episodes) {
    const task = tasks.find((t) => t.task_id === episode.task_id);
    const revision = { base_sha: task.base_sha, task_sha256: hex(fs.readFileSync(task.task_file)) };
    assert.deepEqual(episode.task_revision, revision);
    assert.equal(episode.task_file, task.task_file);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, `${episode.episode_id}.experiment.json`), "utf8"));
    assert.equal(manifest.schema_version, 1);
    assert.deepEqual(manifest.task_revision, revision);
    const inputArm = input.arms.find((a) => a.arm_id === episode.arm_id);
    assert.deepEqual(manifest.workflow, inputArm.workflow);
    assert.equal(manifest.workflow.models.executor_effort, EFFORTS[episode.arm_id]);
    assert.equal(manifest.workflow.models.executor_model, `m-${episode.arm_id}`);
    assert.equal("efforts" in manifest.workflow, false);
    assert.equal(manifest.arm, episode.arm_id);
    assert.equal(manifest.evaluation_protocol, "eval-v1");
    assert.equal(manifest.harness_version, "h-1");
    assert.equal(manifest.protocol_sha256, protocolHash);
    assert.equal(manifest.roster_sha256, study.roster_sha256);
    assert.equal("task_file" in manifest, false);
    const archived = path.join(process.env.REVIEW_TRACKER_STATE_DIR, "experiments", "pilot-study-1", episode.episode_id, "manifest.json");
    assert.equal(hex(fs.readFileSync(archived)), episode.manifest_sha256);
  }
  // A task without a task file records a null hash.
  const bare = path.join(fresh(), "study");
  assignStudyV2(makeProtocol({ study_id: "pilot-study-2" }), makeTasks().map(({ task_file, ...t }) => t), bare);
  assert.ok(readStudy(bare).episodes.every((e) => e.task_revision.task_sha256 === null && e.task_file === null));
});

test("P-2.2 refusals write nothing: missing models, empty budgets, missing protocol file, existing directory, second assignment", () => {
  const withArm = (patch) => makeProtocol({ arms: [makeArm("seeded-baseline"), makeArm("property-based"), { ...makeArm("agent-generators"), ...patch }] });
  const noModels = withArm({ workflow: { budgets: { wave_cap: 8 } } });
  const noBudgets = withArm({ workflow: { models: { executor_model: "m" }, budgets: {} } });
  const noFile = makeProtocol({ evaluation_protocol_file: path.join(tmpRoot, "absent.md") });
  const cases = [["arm agent-generators needs models", noModels], ["arm agent-generators needs budgets", noBudgets], ["evaluation_protocol_file", noFile]];
  for (const [message, protocol] of cases) {
    const dir = path.join(parent(), "study");
    assert.throws(() => assignStudyV2(protocol, makeTasks(), dir), (e) => e.message.includes(message), message);
    assert.equal(fs.existsSync(dir), false, message);
  }
  const empty = fresh();
  assert.throws(() => assignStudyV2(makeProtocol(), makeTasks(), empty), /study directory already exists/);
  assert.deepEqual(fs.readdirSync(empty), []);
  const dir = path.join(fresh(), "study");
  assignStudyV2(makeProtocol({ study_id: "pilot-study-3" }), makeTasks(), dir);
  const before = fs.readFileSync(path.join(dir, "study.json"));
  const files = fs.readdirSync(dir).sort();
  assert.throws(() => assignStudyV2(makeProtocol({ study_id: "pilot-study-3" }), makeTasks(), dir), /study directory already exists/);
  assert.ok(fs.readFileSync(path.join(dir, "study.json")).equals(before));
  assert.deepEqual(fs.readdirSync(dir).sort(), files);
});

test("P-2.5 study.json is complete before the first enrollment and each recorded hash equals the enrolled one", () => {
  const dir = path.join(fresh(), "study");
  const calls = [];
  let atFirst;
  const spy = (file, stateDir) => {
    if (!calls.length) {
      const bytes = fs.readFileSync(path.join(dir, "study.json"));
      atFirst = { bytes, study: JSON.parse(bytes) };
    }
    const result = enrollExperiment(file, stateDir);
    calls.push(result);
    return result;
  };
  assignStudyV2(makeProtocol({ study_id: "pilot-study-4" }), makeTasks(), dir, { enroll: spy });
  assert.equal(calls.length, 6);
  assert.ok(atFirst.study.episodes.every((e) => /^[0-9a-f]{64}$/.test(e.manifest_sha256)));
  const final = readStudy(dir);
  assert.ok(fs.readFileSync(path.join(dir, "study.json")).equals(atFirst.bytes));
  final.episodes.forEach((e) => assert.equal(calls.find((c) => c.episode_id === e.episode_id).manifest_sha256, e.manifest_sha256));
});

test("P-3.1 held-out references are validated and stored as id, role, sha256 and path only", () => {
  const H = "a".repeat(64), T = "b".repeat(64);
  const bad = [
    ["held-out entry H1 must not carry content", [{ id: "H1", role: "held_out", sha256: H, content: "secret" }]],
    ["sha256", [{ id: "H1", role: "held_out", sha256: "abc" }]],
    ["tuning and held-out share sha256", [{ id: "T1", role: "tuning", sha256: H }, { id: "H1", role: "held_out", sha256: H }]],
  ];
  for (const [message, held_out] of bad) {
    const dir = path.join(parent(), "study");
    assert.throws(() => assignStudyV2(makeProtocol({ held_out }), makeTasks(), dir), (e) => e.message.includes(message), message);
    assert.equal(fs.existsSync(dir), false, message);
  }
  const dir = path.join(fresh(), "study");
  assignStudyV2(makeProtocol({ study_id: "pilot-study-5", held_out: [{ id: "H1", role: "held_out", sha256: H, path: "mutants/held-1.mjs", extra: "dropped" }, { id: "T1", role: "tuning", sha256: T }] }), makeTasks(), dir);
  const study = readStudy(dir);
  const expected = [{ id: "H1", role: "held_out", sha256: H, path: "mutants/held-1.mjs" }, { id: "T1", role: "tuning", sha256: T }];
  assert.deepEqual(study.held_out, expected);
  assert.deepEqual(study.protocol.held_out, expected);
  for (const e of study.episodes) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, `${e.episode_id}.experiment.json`), "utf8")).held_out, expected);
});
