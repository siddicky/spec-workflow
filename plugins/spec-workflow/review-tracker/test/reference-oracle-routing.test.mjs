import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  initContractEnv,
  makeRepo,
  installFakeDocker,
  createNewRulesBuild,
  execRules,
  runtimeFor,
  drivers,
  read,
  write,
  refused,
  contractPlanText,
  outsideRunner,
  COMPANION_ROOT,
} from "./helpers/contract-fixture.mjs";

const { root, stateDir } = initContractEnv("rt-reference-oracle-routing-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const call = D.call;

const ATTESTER_MODEL = "gpt-6.2-sol";
const CLAIMS = ["AC-4", "T-2"];
const ORACLE_BULLET =
  "- AC-4: reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; min cases 200; interface price(order) in src/price.mjs";
const CODEX_COMPANION = path.join(COMPANION_ROOT, "codex") + path.sep;
const CLAUDE_COMPANION = path.join(COMPANION_ROOT, "claude") + path.sep;

function oraclePlan({ step2Body } = {}) {
  return contractPlanText({
    steps: [
      { n: 2, files: ["src/ref/price.mjs", "test/oracle/price.oracle.mjs"], ...(step2Body ? { body: step2Body } : {}) },
      { n: 3, files: ["src/price.mjs"], depends: [2] },
    ],
    acs: [{ ac: "AC-4", step: 3, tag: "[behavioral_test] [new]", cmd: "node test/oracle/price.oracle.mjs" }],
    extra: ["## Reference oracles", "", ORACLE_BULLET, ""].join("\n"),
  });
}

let seq = 0;
async function build(label, planOpts, params = {}) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "oracle.plan.md");
  write(planFile, oraclePlan(planOpts));
  return createNewRulesBuild(tools, dir, {
    repo,
    plan: planFile,
    runtime: runtimeFor(CLAIMS),
    params: { executor: "claude", attester: "codex", attester_model: ATTESTER_MODEL, ...params },
  });
}

const laneOf = (run, laneId) => read(run.state_file).lanes.find((l) => l.id === laneId);

const HARNESS = 'console.log("REFERENCE AC-4: cases=200 seed=42 corpus=0\\nREFERENCE AC-4: holds");';
const REFERENCE_FILES = `mkdir -p src/ref test/oracle && echo 'export const price = (o) => o.n;' > src/ref/price.mjs && cat > test/oracle/price.oracle.mjs <<'EOF'\n${HARNESS}\nEOF`;

test("P-2.1 the reference step's lane runs on the attester vendor and is attested by the executor vendor", async () => {
  const run = await build("p21");
  const s0 = read(run.state_file);
  assert.equal(s0.executor, "claude");
  assert.equal(s0.attester, "codex");
  assert.equal(s0.attester_model, ATTESTER_MODEL);

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const assigned = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-2" });
  const lane = laneOf(run, assigned.lane_id);
  assert.equal(lane.executor, "codex");
  assert.equal(lane.executor_model, ATTESTER_MODEL);
  assert.equal(lane.reference_oracle, "AC-4");
  assert.equal(lane.executor_reason, "reference oracle AC-4");
  assert.ok(assigned.command.includes(CODEX_COMPANION), assigned.command);
  assert.equal(assigned.command.includes(CLAUDE_COMPANION), false, assigned.command);
  assert.ok(assigned.command.includes(ATTESTER_MODEL), assigned.command);

  await outsideRunner(async () => {
    const ran = (await import("node:child_process")).spawnSync("/bin/sh", ["-c", assigned.command], {
      encoding: "utf8",
      timeout: 120000,
      env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: REFERENCE_FILES },
    });
    assert.equal(ran.status, 0, ran.stderr);
  });
  await call("record_lane_iteration", { run_id: run.run_id, lane_id: assigned.lane_id });
  assert.equal(laneOf(run, assigned.lane_id).status, "attesting");

  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: assigned.lane_id });
  assert.equal(at.attester, "claude");
  assert.ok(at.command.includes(CLAUDE_COMPANION), at.command);
  assert.equal(at.command.includes(CODEX_COMPANION), false, at.command);

  const st = read(run.state_file);
  st.lanes.find((l) => l.id === assigned.lane_id).attest.lane = "codex";
  write(run.state_file, st);
  write(at.output_file, "ATTEST T-2: FIXED — checked the diff and ran it\n");
  const err = await refused((async () => call("record_lane_attest", { run_id: run.run_id, lane_id: assigned.lane_id }))());
  assert.match(err, /attester codex is the same vendor as executor codex/);
});

test("P-2.2 the production step's lane keeps the run's executor and attester", async () => {
  const run = await build("p22");
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const it2 = await outsideRunner(() => D.iterate(run, "T-2", REFERENCE_FILES));
  await D.attest(run, it2.lane.lane_id, "T-2", "FIXED");
  await outsideRunner(() => D.merge(run));
  D.gateOpen(run);

  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-3" }] });
  const it3 = await outsideRunner(() => D.iterate(run, "T-3", "mkdir -p src && echo 'export const price = (o) => o.n;' > src/price.mjs"));
  const lane = laneOf(run, it3.lane.lane_id);
  assert.equal(lane.task_id, "T-3");
  assert.equal(lane.executor, "claude");
  assert.equal(Object.hasOwn(lane, "reference_oracle"), false);
  assert.equal(Object.hasOwn(lane, "executor_reason"), false);
  assert.equal(lane.status, "attesting");

  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: it3.lane.lane_id });
  assert.equal(at.attester, "codex");
  assert.ok(at.command.includes(CODEX_COMPANION), at.command);
});

test("a visual reference step is routed as a reference step", async () => {
  const run = await build("visual", { step2Body: "[visual] Visual verification: screenshot the price page." }, { visual_provider: "agy" });
  assert.equal(read(run.state_file).visual_provider, "agy");
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const it = await outsideRunner(() => D.iterate(run, "T-2", REFERENCE_FILES));
  const lane = laneOf(run, it.lane.lane_id);
  assert.equal(lane.executor, "codex");
  assert.equal(lane.reference_oracle, "AC-4");
  assert.equal(Object.hasOwn(lane, "visual"), false);

  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: it.lane.lane_id });
  assert.equal(at.attester, "claude");
});
