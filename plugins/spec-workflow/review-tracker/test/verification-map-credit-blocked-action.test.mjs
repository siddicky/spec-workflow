import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  loadMap, mapStateDir, recordCredit, writeCleanup, writeExecution,
} from "../server/verification-map.mjs";
import { git } from "./helpers/realign.mjs";
import { makeMapRepo } from "./helpers/verification-map-fixture.mjs";

test("a recorded blocked action cannot earn credit", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-blocked-credit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { repo, stateDir } = makeMapRepo(root, "fixture");
  const map = loadMap(repo);
  assert.deepEqual(map.problems, []);
  const [feature] = map.features;
  const execution_id = "i-00000000-0000-0000-0000-000000000018";
  const deployment_id = "a".repeat(32);
  const now = new Date().toISOString();
  const phase = (steps) => ({ ran: true, ok: true, steps, problems: [] });
  const stepResults = (steps) => steps.map(({ name, kind, phase }) => ({
    name, kind, phase, outcome: "verified",
  }));
  const drive = stepResults(feature.entry.drive);
  Object.assign(drive.find((step) => step.kind === "action"), {
    outcome: "blocked",
    exit_code: 1,
  });

  const record = {
    execution_id, repo: map.root, feature_id: feature.id,
    feature_sha256: feature.sha256, map_sha256: map.sha256,
    environment_sha256: "b".repeat(64),
    revision: git(repo, "rev-parse", "HEAD"),
    control_of: null, status: "finished", worktree: path.join(root, "worktree"),
    deployment: { run_id: execution_id, deployment_id, project: `specwf-${deployment_id}` },
    phases: {
      launch: phase([{ name: "launch", outcome: "verified" }]),
      doctor: phase(stepResults(feature.entry.doctor)),
      drive: phase(drive),
      evidence: phase(stepResults(feature.entry.evidence)),
    },
    artifacts: [], classification: "pass", control_execution_id: null,
    environment_changed_since_credit: false, started_at: now, finished_at: now,
  };
  writeCleanup(stateDir, repo, {
    execution_id, ok: true, steps: [], removed: [deployment_id], residual: [],
    worktree_removed: true, finished_at: now,
  });

  assert.throws(() => {
    writeExecution(stateDir, repo, record);
    recordCredit(stateDir, repo, { execution_id, expect: feature.sha256.slice(0, 8) });
  }, /invalid execution record|nothing was credited/);
  assert.equal(fs.existsSync(path.join(mapStateDir(stateDir, repo), "credit.json")), false);
});
