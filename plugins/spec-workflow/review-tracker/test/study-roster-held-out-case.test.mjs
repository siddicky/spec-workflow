import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { assignStudyV2 } from "../bin/study-roster.mjs";

test("cross-role SHA-256 reuse is refused regardless of hex casing", (t) => {
  const protocolFile = fileURLToPath(import.meta.url);
  const root = fs.mkdtempSync(path.join(path.dirname(protocolFile), ".held-out-case-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const directory = path.join(root, "study");
  const digest = "a".repeat(64);
  const protocol = {
    study_id: "pilot-study",
    hypothesis: "The arms differ",
    primary_metric: "Verified delivery",
    evaluation_protocol: "eval-v1",
    evaluation_protocol_file: protocolFile,
    evaluation_window_days: 14,
    missing_measurement_policy: "Count as failure",
    harness_version: "h-1",
    arms: ["baseline", "candidate"].map((arm_id) => ({
      arm_id,
      description: `${arm_id} workflow`,
      workflow: { models: { executor_model: "test-model" }, budgets: { wave_cap: 2 } },
    })),
    held_out: [
      { id: "tuning-ref", role: "tuning", sha256: digest },
      { id: "held-ref", role: "held_out", sha256: digest.toUpperCase() },
    ],
  };
  const tasks = ["task-a", "task-b"].map((task_id) => ({
    task_id,
    block_id: "block-a",
    base_sha: "1".repeat(40),
  }));

  assert.throws(
    () => assignStudyV2(protocol, tasks, directory, { stateDir: path.join(root, "state") }),
    new RegExp(`tuning and held-out share sha256 ${digest}`, "i"),
  );
  assert.deepEqual(fs.readdirSync(root), []);
});
