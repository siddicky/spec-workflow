import fs from "node:fs";
import { after } from "node:test";
import path from "node:path";
import { tmpRoot, makeRepo, createNewRulesBuild, drivers, read, write } from "./realign.mjs";
import { installVmapDocker } from "./verification-map-fixture.mjs";

export const reproCode = (expected) => `import test from "node:test";
import assert from "node:assert/strict";
import { value } from "../src/f.mjs";
test("fixture value", () => assert.equal(value, ${expected}));
`;
export const block = (id, { code = reproCode(2), file = `tests/${id}.test.mjs`, suffix = "", command = `env -u NODE_TEST_CONTEXT node --test --test-reporter=tap ${file}` } = {}) =>
  `REPRO ${id}: fixture return value\nFILE: ${file}\nCMD: ${command}\n${suffix}\`\`\`js\n${code}\`\`\`\n`;

const shared = tmpRoot("s05-tracker-");
const stateDir = path.join(shared, "state");
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
delete process.env.TYPESAFE_API_KEY;
after(() => fs.rmSync(shared, { recursive: true, force: true }));

export async function reproBuild(t, { params = {}, recipeOverrides = {}, runtime, verification = [] } = {}) {
  const root = tmpRoot("s05-build-");
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const dock = installVmapDocker(root, {});
  t.after(() => {
    dock.restore();
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { tools } = await import("../../server/review-tracker.mjs");
  const d = drivers(tools);
  const repo = makeRepo(root, "repo", { stateDir, recipeOverrides, files: {
    "src/f.mjs": "export const value = 1;\n", "tests/existing.test.mjs": reproCode(1),
  } });
  const plan = path.join(root, "plan.md");
  write(plan, "# Fixture\n> Status: APPROVED by user on 2026-12-03\n\n## Steps\n\n### Step 1. Correct value\nDepends on: none\nFiles: `src/f.mjs`\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] `test -f src/f.mjs` |\n");
  if (verification.length) fs.appendFileSync(plan, "\n## Verification\n" + verification.map((cmd) => `- \`${cmd}\`\n`).join(""));
  const build = await createNewRulesBuild(tools, root, { repo, plan, runtime, plan_opts: { steps: 1 }, params: { repro_citations: false, ...params } });
  const args = { run_id: build.run_id };
  const state = () => read(build.state_file);
  await d.call("route_wave", { ...args, candidates: [{ task_id: "T-1" }] });
  const first = await d.iterate(build, "T-1", "echo '// first iteration' >> src/f.mjs");
  const laneId = first.lane.lane_id;
  const attest = async (blocks, stance = "PARTIAL") => {
    const assignment = await d.call("assign_lane_attest", { ...args, lane_id: laneId });
    write(assignment.output_file, blocks + `ATTEST T-1: ${stance} — fixture\n`);
    return d.call("record_lane_attest", { ...args, lane_id: laneId });
  };
  return { root, home, stateDir, dock, d, repo, plan, build, args, state, laneId, attest, reps: () => state().tasks[0].repros ?? [] };
}
