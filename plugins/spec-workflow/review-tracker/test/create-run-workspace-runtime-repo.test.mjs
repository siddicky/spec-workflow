import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot, makeWorkspace, installFakeDocker, write, read, git, planText } from "./helpers/realign.mjs";

// A single-repo plan (no `## Repos`) reviewed from a workspace: runtime_repo names its repo, and the review baseline is that
// repo alone. Before, the baseline took every repo of the workspace, so an unrelated repo holding an untracked nested repo
// refused the run ("snapshot requires checked-in files at <dir>").
const setup = () => {
  const root = tmpRoot("rt-ws-runtime-repo-");
  const stateDir = path.join(root, "state");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  const { ws, repos } = makeWorkspace(root, "workspace", ["alpha", "beta"], { stateDir });
  // beta holds an untracked nested repo: git lists it as one directory entry, which the snapshot refuses
  const nested = path.join(repos.beta, "vendor-tool");
  fs.mkdirSync(nested, { recursive: true });
  git(nested, "init", "-q");
  write(path.join(nested, "x.txt"), "x");
  installFakeDocker(root, { model: { services: { "web-alpha": { build: { context: "alpha" } } } } });
  const plan = path.join(ws, ".claude", "specs", "single.plan.md");
  write(plan, planText({ steps: 1 }));
  const snapshot = createHash("sha256").update(fs.readFileSync(plan)).digest("hex");
  const baseDir = path.join(ws, ".spec-ralph", "reviews", "single");
  return { ws, repos, plan, snapshot, baseDir };
};

const params = ({ ws, plan, snapshot, baseDir }, extra = {}) => ({
  name: "single-repo plan in a workspace",
  workspace: ws,
  base_dir: baseDir,
  artifact_path: plan,
  snapshot,
  lanes: ["codex", "claude-blind"],
  runtime: {},
  confirmation_scope: "full",
  review_contract_version: 0,
  ...extra,
});

test("create_run with workspace and runtime_repo reviews that repo alone when the plan has no ## Repos", async () => {
  const ctx = setup();
  const { tools } = await import("../server/review-tracker.mjs");

  // without runtime_repo the baseline still spans the workspace, and beta's nested repo refuses it
  await assert.rejects(async () => tools.create_run.run(params(ctx)), /snapshot requires checked-in files at vendor-tool/);

  // runtime_repo outside the workspace is refused, naming both
  const outside = path.join(path.dirname(ctx.ws), "outside");
  fs.mkdirSync(outside, { recursive: true });
  git(outside, "init", "-q");
  await assert.rejects(async () => tools.create_run.run(params(ctx, { runtime_repo: outside })), /is not a repo of the workspace/);

  const created = await tools.create_run.run(params(ctx, { runtime_repo: ctx.repos.alpha }));
  const state = read(path.join(ctx.baseDir, "review-run", "tracker.json"));
  assert.deepEqual(state.runtime_baseline.repos.map((r) => r.alias), ["alpha"]);
  assert.deepEqual(Object.keys(state.runtime_baseline.baseline.heads), ["alpha"]);
  await tools.close_run.run({ run_id: created.run_id, reason: "test" });
});

test("every skeleton handed out is also written to the run's c<N>/skeletons/<lane>.md", async () => {
  const ctx = setup();
  const { tools } = await import("../server/review-tracker.mjs");
  const created = await tools.create_run.run(params(ctx, { runtime_repo: ctx.repos.alpha, skeleton_stage: "ralplan" }));
  for (const [lane, info] of Object.entries(created.lanes)) {
    assert.equal(info.prompt_skeleton_file, path.join(ctx.baseDir, "review-run", created.run_id, "c1", "skeletons", `${lane}.md`));
    assert.equal(fs.readFileSync(info.prompt_skeleton_file, "utf8"), info.prompt_skeleton);
  }
  const added = await tools.add_lane.run({ run_id: created.run_id, lane: "claude-fresh", role: "discover" });
  assert.equal(fs.readFileSync(added.prompt_skeleton_file, "utf8"), added.prompt_skeleton);
  await tools.close_run.run({ run_id: created.run_id, reason: "test" });
});
