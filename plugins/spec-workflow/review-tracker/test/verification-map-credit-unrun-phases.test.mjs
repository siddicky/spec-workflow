import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  loadMap, mapStateDir, recordCredit, writeCleanup, writeExecution,
} from "../server/verification-map.mjs";
import { git, tmpRoot } from "./helpers/realign.mjs";
import { makeMapRepo } from "./helpers/verification-map-fixture.mjs";

test("an execution with no phases run cannot earn credit", (t) => {
  const root = tmpRoot("vmap-unrun-credit-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { repo, stateDir } = makeMapRepo(root, "fixture");
  const map = loadMap(repo);
  assert.deepEqual(map.problems, []);
  const [feature] = map.features;
  const execution_id = "i-00000000-0000-0000-0000-000000000001";
  const now = new Date().toISOString();

  writeCleanup(stateDir, repo, {
    execution_id, ok: true, steps: [], removed: [], residual: [],
    worktree_removed: true, finished_at: now,
  });

  assert.throws(() => {
    writeExecution(stateDir, repo, {
      execution_id, repo: map.root, feature_id: feature.id,
      feature_sha256: feature.sha256, map_sha256: map.sha256,
      environment_sha256: "a".repeat(64),
      revision: git(repo, "rev-parse", "HEAD"),
      control_of: null, status: "finished", worktree: null, deployment: null,
      phases: {
        launch: { ran: false }, doctor: { ran: false },
        drive: { ran: false }, evidence: { ran: false },
      },
      artifacts: [], classification: "pass", control_execution_id: null,
      environment_changed_since_credit: false, started_at: now, finished_at: now,
    });
    recordCredit(stateDir, repo, { execution_id, expect: feature.sha256.slice(0, 8) });
  }, /invalid execution record|nothing was credited/);
  assert.equal(fs.existsSync(path.join(mapStateDir(stateDir, repo), "credit.json")), false);
});
