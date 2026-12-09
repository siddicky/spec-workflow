import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { guidedRun } from "./guided-seq.mjs";
import { spawnSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "guided-compare.mjs");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

test("P-10.1 a frozen comparison accounts for every row and exports one observation per row", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-compare-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const held = path.join(root, "held");
  fs.mkdirSync(held);
  const mutant = { ...read(path.join(here, "mutants/impl-no-pause-off.json")), set: "heldout" };
  fs.writeFileSync(path.join(held, "trial.json"), JSON.stringify(mutant));
  const driver = path.join(root, "driver.mjs");
  fs.writeFileSync(driver, `import fs from "node:fs";
const args = process.argv;
const arg = (key) => args[args.indexOf(key) + 1];
const killed = arg("--server").includes("/candidate/");
const budget = Number(arg("--budget-calls"));
fs.writeFileSync(arg("--out"), JSON.stringify({ spent_calls: killed ? 3 : budget, detection: killed ? { index: 0, class: "fixture" } : null }));
process.exitCode = killed ? 1 : 0;`);
  const out = path.join(root, "out");
  const call = (...args) => spawnSync(process.execPath, [cli, ...args, "--out", out], { encoding: "utf8", env: { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(root, "state") } });
  const assigned = call("assign", "--seeds", "1", "--budget-calls", "10", "--heldout-dir", held);
  assert.equal(assigned.status, 0, assigned.stderr);
  const file = path.join(held, "trial.json");
  fs.appendFileSync(file, " ");
  const refused = call("execute", "--driver", driver);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /held-out set changed/);
  assert.equal(fs.existsSync(path.join(out, "rows.jsonl")), false);

  fs.writeFileSync(file, JSON.stringify(mutant));
  const ran = call("execute", "--driver", driver);
  assert.equal(ran.status, 0, ran.stderr);
  const rows = read(path.join(out, "result.json")).rows;
  assert.deepEqual(rows.map((row) => row.outcome), ["survived", "killed", "survived", "killed"]);
  assert.equal(call("report").status, 0);
  const exported = call("export");
  assert.equal(exported.status, 0, exported.stderr);
  assert.equal(fs.readdirSync(path.join(out, "exports")).length, 2);
});

function campaign(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-campaign-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, "out"), held = path.join(root, "held");
  fs.mkdirSync(held);
  const mutant = { ...read(path.join(here, "mutants/impl-no-pause-off.json")), set: "heldout" };
  fs.writeFileSync(path.join(held, "trial.json"), JSON.stringify(mutant));
  const env = { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(root, "state") };
  const args = (...parts) => [cli, ...parts, "--out", out];
  const call = (...parts) => spawnSync(process.execPath, args(...parts), { encoding: "utf8", env, timeout: 10000 });
  const assign = (...extra) => call("assign", "--seeds", "1", "--budget-calls", "10", "--heldout-dir", held, ...extra);
  return { root, out, held, env, args, call, assign, result: () => read(path.join(out, "result.json")) };
}

test("P-2.3 inter-arm coverage reports only transitions unique to each arm", (t) => {
  const h = campaign(t);
  assert.equal(h.assign().status, 0);
  const driver = path.join(h.root, "driver.mjs");
  fs.writeFileSync(driver, `import fs from "node:fs";
const arg = (key) => process.argv[process.argv.indexOf(key) + 1];
const transitions = arg("--arm") === "seeded" ? {a:1,b:2} : {b:1,c:2};
fs.writeFileSync(arg("--out"), JSON.stringify({ spent_calls: Number(arg("--budget-calls")), detection: null, coverage: { transitions } }));`);
  assert.equal(h.call("execute", "--driver", driver).status, 0);
  assert.deepEqual(h.result().arms.seeded.only_in, ["a"]);
  assert.deepEqual(h.result().arms.guided.only_in, ["c"]);
});

test("P-6.4 enrollment binds independent held-out and tuning digests", (t) => {
  const h = campaign(t);
  assert.equal(h.assign().status, 0);
  const roster = read(path.join(h.out, "roster.json"));
  const study = read(path.join(h.out, "study", "study.json"));
  assert.deepEqual(study.held_out.map((x) => [x.role, x.sha256]), [["held_out", roster.heldout.digest], ["tuning", roster.tuning]]);
  fs.appendFileSync(path.join(h.held, "trial.json"), " ");
  assert.match(h.call("execute").stderr, /held-out set changed since assignment/);
  assert.equal(fs.existsSync(path.join(h.out, "rows.jsonl")), false);
});

test("P-8.1 assignment writes the complete roster before requesting study assignment", (t) => {
  const h = campaign(t);
  const script = path.join(h.root, "reject.mjs");
  fs.writeFileSync(script, `import fs from "node:fs"; import path from "node:path";
const r = JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv.at(-1)), "roster.json")));
if (r.rows.length !== 4 || new Set(r.rows.map((x) => x.row_id)).size !== 4) process.exit(2);
console.error("fixture assignment refusal"); process.exit(1);`);
  assert.match(h.assign("--study-cli", script).stderr, /fixture assignment refusal/);
  assert.ok(h.result().rows.every((row) => row.outcome === "not_run" && row.observation.includes("no archive")));
});

test("P-8.2 timeouts, failed drivers, and unapplied mutants do not count as survivors", (t) => {
  const h = campaign(t);
  const mutant = read(path.join(h.held, "trial.json"));
  fs.writeFileSync(path.join(h.held, "trial.json"), JSON.stringify({ ...mutant, find: "nonexistent sentinel" }));
  assert.equal(h.assign("--row-timeout-sec", "1").status, 0);
  const driver = path.join(h.root, "driver.mjs");
  fs.writeFileSync(driver, `if (process.argv.includes("seeded")) process.exit(2); await new Promise((r) => setTimeout(r, 10000));`);
  assert.equal(h.call("execute", "--driver", driver).status, 0);
  assert.deepEqual(h.result().rows.map((row) => row.outcome), ["infra_error", "not_run", "infra_error", "not_run"]);
  assert.match(h.result().rows[2].reason, /timed out/);
});

test("P-8.3 a killed comparison accounts for started and unstarted rows", async (t) => {
  const { spawn } = await import("node:child_process");
  const h = campaign(t);
  assert.equal(h.assign().status, 0);
  const driver = path.join(h.root, "driver.mjs");
  fs.writeFileSync(driver, `await new Promise((r) => setTimeout(r, 10000));`);
  const child = spawn(process.execPath, h.args("execute", "--driver", driver), { env: h.env, stdio: "ignore" });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    const events = path.join(h.out, "rows.jsonl");
    for (let i = 0; i < 100 && !fs.existsSync(events); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(fs.existsSync(events));
    child.kill("SIGTERM");
    assert.equal(await exited, 143);
    assert.deepEqual(h.result().rows.map((row) => row.outcome), ["incomplete", "not_run", "not_run", "not_run"]);
  } finally { if (child.exitCode === null) child.kill("SIGTERM"); }
});

test("P-8.4 reporting the same assigned comparison repeatedly adds no duplicated observations", (t) => {
  const h = campaign(t);
  assert.equal(h.assign().status, 0);
  assert.equal(h.call("report").status, 0);
  assert.equal(h.call("report").status, 0);
  assert.equal(h.call("export").status, 0);
  for (const name of fs.readdirSync(path.join(h.out, "exports"))) {
    const { observations } = read(path.join(h.out, "exports", name));
    assert.equal(observations.length, 2);
    assert.equal(new Set(observations.map((item) => item.data.row_id)).size, 2);
  }
});

test("P-10.2 separated row outcomes reconcile with the frozen roster budget", (t) => {
  const h = campaign(t);
  assert.equal(h.assign().status, 0);
  const driver = path.join(h.root, "driver.mjs");
  fs.writeFileSync(driver, `import fs from "node:fs";
const out = process.argv[process.argv.indexOf("--out") + 1];
fs.writeFileSync(out, JSON.stringify({ spent_calls: 11, shrink_calls: 3, wall_sec: 1, detection: null }));`);
  assert.equal(h.call("execute", "--driver", driver).status, 0);
  assert.equal(h.result().rows.length, 4);
  for (const arm of ["seeded", "guided"]) {
    const result = h.result().arms[arm];
    assert.equal(result.spent_calls, 22);
    assert.equal(result.shrink_calls, 6);
    assert.equal(result.outcomes.survived, 2);
  }
});

test("P-10.3 export refuses when an assigned row's observation is missing", (t) => {
  const h = campaign(t);
  assert.equal(h.assign().status, 0);
  assert.equal(h.call("report").status, 0);
  assert.equal(h.call("export").status, 0);
  const dirs = fs.readdirSync(path.join(h.root, "state/experiments/.episodes-v2"));
  const observations = path.join(h.root, "state/experiments/.episodes-v2", dirs[0], "observations");
  const file = path.join(observations, fs.readdirSync(observations)[0]);
  const { data } = read(file);
  fs.rmSync(file);
  const failed = h.call("export");
  assert.notEqual(failed.status, 0);
  assert.ok(failed.stderr.includes(data.row_id));
});

test("P-7.3 planting a known killing tape in either corpus does not affect a fresh comparison", (t) => {
  const h = campaign(t);
  const copied = path.join(h.root, "tracker");
  for (const name of ["server", "bin", "companions", "test"]) {
    const from = path.join(here, "..", name), to = path.join(copied, name);
    fs.cpSync(from, to, { recursive: true, filter: (file) => path.basename(file) !== "node_modules" });
  }
  fs.symlinkSync(path.join(here, "../server/node_modules"), path.join(copied, "server/node_modules"));
  const mutant = read(path.join(h.held, "trial.json"));
  const server = path.join(copied, "server");
  const file = path.join(copied, mutant.file);
  const original = fs.readFileSync(file, "utf8");
  assert.equal(original.split(mutant.find).length, 2);
  fs.writeFileSync(file, original.replace(mutant.find, () => mutant.replace));
  const tuningDir = path.join(h.root, "tuning-replay");
  const known = spawnSync(process.execPath, [path.join(here, "guided-seq.mjs"), "--server", server, "--clean-server", path.join(here, "../server"),
    "--work", tuningDir, "--seed", "0", "--budget-calls", "600", "--initial", "2", "--shrink-candidates", "0"], { env: h.env, encoding: "utf8", timeout: 90000 });
  assert.equal(known.status, 1, known.stderr);
  const proof = read(read(path.join(tuningDir, "result.json")).counterexample);
  fs.writeFileSync(file, original);

  const project = path.join(copied, "test");
  const compare = (label, trace) => {
    const out = path.join(h.root, label);
    const env = { ...h.env, ...(trace ? { S08_FS_TRACE: trace } : {}) };
    const run = spawnSync(process.execPath, [path.join(project, "guided-compare.mjs"), "run", "--out", out, "--seeds", "1", "--budget-calls", "220",
      "--initial", "2", "--heldout-dir", h.held], { env, encoding: "utf8", timeout: 90000 });
    assert.equal(run.status, 0, run.stderr);
    return read(path.join(out, "result.json")).rows.map((row) => [row.outcome, read(row.driver_result).spent_calls]);
  };
  const before = compare("before");
  assert.deepEqual(before.map(([outcome]) => outcome), ["survived", "survived", "survived", "survived"]);
  fs.writeFileSync(path.join(project, "corpus/impl-seq/planted.json"), JSON.stringify(proof));
  fs.writeFileSync(path.join(project, "corpus/impl-seq-guided/planted.json"), JSON.stringify({ gen: 2, tapes: [{ tape: proof.tape, keys: ["planted"] }] }));
  const trace = path.join(h.root, "traced.jsonl");
  const after = compare("after", trace);
  assert.deepEqual(after, before);
  assert.doesNotMatch(fs.readFileSync(trace, "utf8"), /corpus\/impl-seq(?!\.mjs)/);
});

test("P-7.1 every replay argument points to a tape written under the assigned work directory", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-owned-tapes-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { result, exit } = await guidedRun({ work: root, server: path.join(here, "../server"), "clean-server": path.join(here, "../server"), seed: "1", initial: "2", "budget-calls": "220" });
  assert.equal(exit, 0);
  const replays = result.children.filter((row) => row.argv.includes("--tape"));
  assert.ok(replays.length);
  for (const row of result.children) assert.ok(!row.argv.includes("--corpus"));
  for (const row of replays) assert.ok(row.argv[row.argv.indexOf("--tape") + 1].startsWith(root + path.sep));
});

test("P-7.2 the guided arm starts empty and uses only fresh seeds for the initial rounds", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-empty-pool-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { result, exit } = await guidedRun({ work: root, server: path.join(here, "../server"), "clean-server": path.join(here, "../server"), seed: "1", initial: "2", "budget-calls": "220" });
  assert.equal(exit, 0);
  assert.equal(result.pool_initial, 0);
  assert.deepEqual(result.children.slice(0, 2).map((child) => child.seed), [2, 3]);
  assert.ok(result.children.slice(0, 2).every((child) => child.argv.includes("--seeds") && !child.argv.includes("--tape")));
});
