// Pins P-12.1 to P-12.4: the three pilots (and the three-arm variant of pilot 1) assign as v2 studies. No pilot is run.
// Each pilot fixture is assigned once through `node bin/study.mjs assign` into a temp state directory; each pin checks it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "..", "bin", "study.mjs");
const pilots = JSON.parse(fs.readFileSync(path.join(here, "corpus", "study-pilots", "pilots.json"), "utf8"));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "study-pilots-"));
process.on("exit", () => fs.rmSync(tmpRoot, { recursive: true, force: true }));
const stateDir = path.join(tmpRoot, "state");
const NAMES = ["pilot1", "pilot1_three_arm", "pilot2", "pilot3"];

const assigned = {};
for (const name of NAMES) {
  const pilot = pilots[name];
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir);
  const protocolDoc = path.join(dir, "evaluation-protocol.md");
  fs.writeFileSync(protocolDoc, pilot.protocol_text);
  const protocol = { ...pilot.protocol, evaluation_protocol_file: protocolDoc };
  const tasks = pilot.tasks.map((t) => {
    const file = path.join(dir, `${t.task_id}.md`);
    fs.writeFileSync(file, pilot.task_texts[t.task_id]);
    return { ...t, task_file: file };
  });
  fs.writeFileSync(path.join(dir, "protocol.json"), JSON.stringify(protocol));
  fs.writeFileSync(path.join(dir, "tasks.json"), JSON.stringify(tasks));
  const studyDir = path.join(tmpRoot, `${name}-study`);
  const run = spawnSync(process.execPath, [cli, "assign", path.join(dir, "protocol.json"), path.join(dir, "tasks.json"), studyDir], {
    encoding: "utf8", env: { ...process.env, REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_NO_FSYNC: "1" },
  });
  const manifests = fs.existsSync(path.join(studyDir, "study.json"))
    ? JSON.parse(fs.readFileSync(path.join(studyDir, "study.json"), "utf8")).episodes.map((e) =>
      JSON.parse(fs.readFileSync(path.join(stateDir, "experiments", pilot.protocol.study_id, e.episode_id, "manifest.json"), "utf8")))
    : [];
  assigned[name] = { run, protocol, tasks, study: fs.existsSync(path.join(studyDir, "study.json")) ? JSON.parse(fs.readFileSync(path.join(studyDir, "study.json"), "utf8")) : null, manifests };
}

const armsOf = (name) => Object.fromEntries(assigned[name].study.arms.map((a) => [a.arm_id, a]));

test("P-12.1 each pilot assigns with exit 0 as a v2 study with its named arms and the workflow keys that tell them apart", () => {
  for (const name of NAMES) {
    const { run, study } = assigned[name];
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    assert.equal(study.schema_version, 2, name);
  }
  const p1 = armsOf("pilot1");
  assert.deepEqual(Object.keys(p1).sort(), ["s04-p1-pbt", "s04-p1-seeded"]);
  assert.equal(p1["s04-p1-seeded"].workflow.test_generation, "seeded-sequences");
  assert.equal(p1["s04-p1-pbt"].workflow.test_generation, "property-based");
  const p2 = armsOf("pilot2");
  assert.deepEqual(Object.keys(p2).sort(), ["s04-p2-existing", "s04-p2-premise"]);
  assert.equal(p2["s04-p2-existing"].workflow.recovery_prompt, "existing");
  assert.equal(p2["s04-p2-premise"].workflow.recovery_prompt, "premise-driven");
  const p1c = armsOf("pilot1_three_arm");
  assert.deepEqual(Object.keys(p1c), ["s04-p1a-seeded", "s04-p1b-pbt", "s04-p1c-agentgen"]);
  assert.deepEqual(Object.values(p1c).map((a) => a.workflow.test_generation), ["seeded-sequences", "property-based", "agent-optimized"]);
  const refs = assigned.pilot1_three_arm.study.held_out;
  assert.ok(refs.some((r) => r.role === "held_out") && refs.some((r) => r.role === "tuning"));
  const budgets = Object.values(p1c).map((a) => JSON.stringify(a.workflow.budgets));
  assert.equal(new Set(budgets).size, 1);
  assert.ok(Object.keys(Object.values(p1c)[0].workflow.budgets).length > 0);
  assert.equal(assigned.pilot1_three_arm.study.episodes.length, assigned.pilot1_three_arm.tasks.length);
});

test("P-12.2 pilot 3's second arm carries its extra reviewer lanes and empirical verification; the first does not; both share the Claude and GPT lanes", () => {
  const { manifests } = assigned.pilot3;
  const base = manifests.filter((m) => m.arm === "s04-p3-base"), empirical = manifests.filter((m) => m.arm === "s04-p3-empirical");
  assert.deepEqual(Object.keys(armsOf("pilot3")).sort(), ["s04-p3-base", "s04-p3-empirical"]);
  assert.ok(base.length > 0 && base.length === empirical.length);
  const core = ["claude-blind", "codex"];
  const coreKeys = core.map((l) => `lanes.${l}.model`);
  const laneKeys = (m) => Object.keys(m.workflow.models).filter((k) => k.startsWith("lanes."));
  for (const m of [...base, ...empirical]) {
    assert.equal("lanes" in m.workflow.models, false, "no nested lanes object under workflow.models");
  }
  for (const m of base) {
    assert.deepEqual(laneKeys(m).sort(), coreKeys);
    assert.equal("empirical_verification" in m.workflow, false);
  }
  for (const m of empirical) {
    assert.equal(m.workflow.empirical_verification, true);
    const keys = laneKeys(m);
    assert.ok(coreKeys.every((k) => keys.includes(k)));
    assert.ok(keys.length > coreKeys.length, "extra reviewer lanes are listed in workflow.models");
    assert.ok(keys.every((k) => /^lanes\.[^.]+\.model$/.test(k)), "every lane key is flat lanes.<lane>.model");
  }
  for (const k of coreKeys) {
    assert.ok(typeof base[0].workflow.models[k] === "string" && base[0].workflow.models[k]);
    assert.equal(empirical[0].workflow.models[k], base[0].workflow.models[k]);
  }
});

test("P-12.3 after assigning all four, the state directory holds only each episode's manifest.json and creates no run or observation", () => {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p); else found.push(path.relative(stateDir, p).split(path.sep).join("/"));
    }
  };
  walk(stateDir);
  const expected = NAMES.flatMap((name) => assigned[name].study.episodes.map((e) => `experiments/${assigned[name].protocol.study_id}/${e.episode_id}/manifest.json`));
  assert.ok(expected.length > 0);
  assert.deepEqual(found.sort(), expected.sort());
  assert.deepEqual(fs.readdirSync(stateDir), ["experiments"]);
  for (const name of NAMES) {
    for (const e of assigned[name].study.episodes) {
      assert.deepEqual(fs.readdirSync(path.join(stateDir, "experiments", assigned[name].protocol.study_id, e.episode_id)), ["manifest.json"]);
    }
  }
});

test("P-12.4 the persisted seed, arms and held-out references equal the fixture's, and every manifest matches its roster episode", () => {
  for (const name of NAMES) {
    const { protocol, study, manifests, tasks } = assigned[name];
    assert.match(protocol.seed, /^[0-9a-f]{64}$/, `${name} fixture declares an explicit seed`);
    assert.equal(study.seed, protocol.seed, name);
    assert.deepEqual(study.arms, pilots[name].protocol.arms, name);
    assert.deepEqual(study.held_out, pilots[name].protocol.held_out ?? [], name);
    assert.equal(study.episodes.length, tasks.length, name);
    const arms = armsOf(name);
    for (const episode of study.episodes) {
      const manifest = manifests.find((m) => m.episode_id === episode.episode_id);
      assert.ok(manifest, `${name}: manifest of ${episode.episode_id}`);
      assert.equal(manifest.arm, episode.arm_id);
      assert.deepEqual(manifest.workflow, arms[episode.arm_id].workflow);
      assert.deepEqual(manifest.held_out, pilots[name].protocol.held_out ?? []);
      assert.equal(manifest.study_id, protocol.study_id);
    }
    // Each block holds one episode of every arm.
    const blocks = Map.groupBy(study.episodes, (e) => e.block_id);
    for (const rows of blocks.values()) assert.deepEqual(rows.map((r) => r.arm_id).sort(), study.arms.map((a) => a.arm_id).sort(), name);
  }
});
