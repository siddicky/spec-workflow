import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  executionPath,
  loadMap,
  mapStateDir,
  recordCredit,
  writeCleanup,
  writeExecution,
} from "../server/verification-map.mjs";
import { git } from "./helpers/realign.mjs";
import { makeMapRepo } from "./helpers/verification-map-fixture.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-incomplete-pass-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { repo, stateDir } = makeMapRepo(root, "fixture");
  const map = loadMap(repo);
  assert.deepEqual(map.problems, []);
  const [feature] = map.features;
  const execution_id = "i-00000000-0000-0000-0000-000000000019";
  const deployment_id = "a".repeat(32);
  const now = new Date().toISOString();
  const phase = (steps) => ({
    ran: true,
    ok: true,
    steps: steps.map(({ name }) => ({ name, outcome: "verified" })),
    problems: [],
  });
  const record = {
    execution_id,
    repo: map.root,
    feature_id: feature.id,
    feature_sha256: feature.sha256,
    map_sha256: map.sha256,
    environment_sha256: "b".repeat(64),
    revision: git(repo, "rev-parse", "HEAD"),
    control_of: null,
    status: "finished",
    worktree: path.join(root, "worktree"),
    deployment: { run_id: execution_id, deployment_id, project: `specwf-${deployment_id}` },
    phases: {
      launch: phase([{ name: "launch" }]),
      doctor: phase(feature.entry.doctor),
      drive: phase(feature.entry.drive),
      evidence: phase(feature.entry.evidence),
    },
    artifacts: [],
    classification: "pass",
    control_execution_id: null,
    environment_changed_since_credit: false,
    started_at: now,
    finished_at: now,
  };
  return { repo, stateDir, record };
}

test("writeExecution refuses a finished pass that omitted its visible evidence result", (t) => {
  const { repo, stateDir, record } = fixture(t);
  record.phases.evidence.steps = record.phases.evidence.steps.filter(
    ({ name }) => name !== "item-visible",
  );
  assert.throws(() => writeExecution(stateDir, repo, record));
  assert.equal(fs.existsSync(executionPath(stateDir, repo, record.execution_id)), false);
});

test("recordCredit refuses a stored pass with no deployment or Launch results", (t) => {
  const { repo, stateDir, record } = fixture(t);
  record.deployment = null;
  record.phases.launch.steps = [];
  const file = executionPath(stateDir, repo, record.execution_id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(record));
  writeCleanup(stateDir, repo, {
    execution_id: record.execution_id,
    ok: true,
    steps: [],
    removed: [],
    residual: [],
    worktree_removed: true,
    finished_at: record.finished_at,
  });

  assert.throws(() => recordCredit(stateDir, repo, {
    execution_id: record.execution_id,
    expect: record.feature_sha256.slice(0, 8),
  }));
  assert.equal(fs.existsSync(path.join(mapStateDir(stateDir, repo), "credit.json")), false);
});
