import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { assignStudyV2 } from "../bin/study-roster.mjs";

test("an unserializable protocol leaves the assignment destination untouched", (t) => {
  const protocolFile = fileURLToPath(import.meta.url);
  const root = fs.mkdtempSync(path.join(path.dirname(protocolFile), ".study-serialization-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const protocol = {
    study_id: "pilot-study",
    hypothesis: "The arms differ",
    primary_metric: "Verified delivery",
    evaluation_protocol: "eval-v1",
    evaluation_protocol_file: protocolFile,
    evaluation_window_days: 14,
    missing_measurement_policy: "Count as failure",
    harness_version: "h-1",
    harness_source_hashes: { "study.mjs": 1n },
    arms: ["baseline", "candidate"].map((arm_id) => ({
      arm_id,
      description: `${arm_id} workflow`,
      workflow: { models: { executor_model: "test-model" }, budgets: { wave_cap: 2 } },
    })),
  };
  const tasks = ["task-a", "task-b"].map((task_id) => ({
    task_id,
    block_id: "block-a",
    base_sha: "1".repeat(40),
  }));

  assert.throws(() =>
    assignStudyV2(protocol, tasks, path.join(root, "output", "study"), {
      stateDir: path.join(root, "state"),
    }),
  );
  assert.deepEqual(fs.readdirSync(root), []);
});
