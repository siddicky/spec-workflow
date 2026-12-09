import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot, write, read, makeRepo, createNewRulesBuild, drivers, receiptsOf } from "./helpers/realign.mjs";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";

const root = tmpRoot("s05-e2e-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
if (process.env.S05_LIVE_DOCKER === "1") process.env.DOCKER_CONFIG ??= path.join(process.env.HOME, ".docker");
process.env.HOME = path.join(root, "home");
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
delete process.env.TYPESAFE_API_KEY;
const { tools } = await import("../server/review-tracker.mjs");
const d = drivers(tools);
const quote = (text) => "'" + text.replaceAll("'", "'\\''") + "'";
const oracle = (expected) => `import test from "node:test";
import assert from "node:assert/strict";
import { value } from "../src/f.mjs";
test("value", () => assert.equal(value, ${expected}));
`;

test("P-6.1 a rewritten oracle cannot pass the exact-head validation, fix, and merge lifecycle", async (t) => {
  const docker = process.env.S05_LIVE_DOCKER === "1" ? null : installVmapDocker(root, {});
  t.after(() => { docker?.restore(); fs.rmSync(root, { recursive: true, force: true }); });
  const repo = makeRepo(root, "s05", { stateDir, files: {
    "src/f.mjs": "export const value = 1;\n",
    "Dockerfile": 'FROM node:22-alpine\nWORKDIR /app\nCOPY . .\nCMD ["node", "-e", "setInterval(() => {}, 1e9)"]\n',
  } });
  const plan = path.join(root, "s05.plan.md");
  write(plan, "# Independent test\n> Status: APPROVED by user on 2026-12-03\n\n## Steps\n\n### Step 1. Correct value\nDepends on: none\nFiles: `src/f.mjs`\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] `test -f src/f.mjs` |\n");
  const build = await createNewRulesBuild(tools, root, { repo, plan, plan_opts: { steps: 1 }, params: { repro_citations: false, repro_service: "web", review_policy: "adaptive-v1", executor_guidance: "vendor-v1" } });
  const state = () => read(build.state_file);
  const rep = () => state().tasks[0].repros[0];
  const args = { run_id: build.run_id };
  await d.call("route_wave", { ...args, candidates: [{ task_id: "T-1" }] });
  const first = await d.iterate(build, "T-1", "echo '// iteration one' >> src/f.mjs");
  const laneId = first.lane.lane_id;
  assert.equal(first.lane.verification.tier, "runtime");
  assert.equal(first.lane.execution.guidance, "vendor-v1");
  assert.match(fs.readFileSync(first.lane.prompt_file, "utf8"), /Executor hand-in/);
  const assignment = await d.call("assign_lane_attest", { ...args, lane_id: laneId });
  write(assignment.output_file, "REPRO R-1: value must equal two\nFILE: tests/f.test.mjs\nCMD: env -u NODE_TEST_CONTEXT node --test --test-reporter=tap tests/f.test.mjs\n" + "```js\n" + oracle(2) + "```\nATTEST T-1: PARTIAL — value is one\n");
  await d.call("record_lane_attest", { ...args, lane_id: laneId });
  assert.equal(rep().status, "verified", JSON.stringify(rep()));
  assert.equal(rep().runs[0].class, "confirmed");
  assert.equal(fs.existsSync(path.join(state().lanes[0].worktree, "tests/f.test.mjs")), false);
  const changed = await d.iterate(build, "T-1", `printf %s ${quote(oracle(1))} > tests/f.test.mjs`);
  const host = read(path.join(changed.lane.out_dir, "result.json"));
  assert.equal(host.checks.find((entry) => entry.repro === "R-1")?.exit, 0);
  assert.equal(rep().runs.at(-1).class, "failed", JSON.stringify(rep()));
  assert.equal(state().lanes[0].status, "checking");

  await d.iterate(build, "T-1", `printf %s ${quote(oracle(2))} > tests/f.test.mjs && printf '%s\\n' 'export const value = 2;' > src/f.mjs`);
  assert.equal(rep().runs.at(-1).class, "passed");
  const fixed = await d.call("assign_lane_attest", { ...args, lane_id: laneId });
  write(fixed.output_file, "FLAG J-1: OK — original test restored\nFLAG J-2: OK — original test restored\nATTEST T-1: FIXED — value is two\n");
  const accepted = await d.call("record_lane_attest", { ...args, lane_id: laneId });
  assert.equal(accepted.stance ?? state().lanes[0].attest.stance, "FIXED");
  const merged = await d.merge(build);
  assert.equal(rep().merge?.passed, true, JSON.stringify({ merged, rows: state().waves.at(-1).merge?.merge_checks }));
  assert.equal(rep().runs.at(-1).phase, "merge");
  const evidence = receiptsOf(stateDir, build.run_id);
  for (const run of rep().runs) {
    const receipt = evidence.find((item) => item.evidence_id === run.evidence_id);
    assert.deepEqual(receipt.source.heads, run.heads);
    assert.equal(receipt.environment_sha256, state().environment.repo);
    assert.ok(receipt.repro.executed >= 1);
  }
  await d.gateReview(build);
  assert.match(state().waves[0].gate_scope.why, /adaptive-v1: final completion boundary/);
  const closed = await d.call("close_impl_run", { ...args, outcome: "complete" });
  assert.deepEqual(closed.open_risks, []);
});
