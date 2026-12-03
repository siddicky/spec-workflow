import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, startLog } from "./routing-fixtures.mjs";

test("routing sends the approved Stakes section outside fenced examples", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-stakes-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  resetRouting();
  Object.assign(process.env, {
    TMPDIR: root,
    REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_REX: "0",
    REVIEW_TRACKER_NO_FSYNC: "1",
  });
  const log = startLog(root);
  const { tools } = await import("../server/review-tracker.mjs");
  const artifact_path = path.join(root, "demo.plan.md");
  const plan = "# Plan\n";
  fs.writeFileSync(artifact_path, plan);
  fs.writeFileSync(path.join(root, "demo.md"), [
    "# Approved spec",
    "",
    "An example of the input format follows.",
    "",
    "```markdown",
    "## Stakes",
    "",
    "- Never acceptable:",
    "  - EXAMPLE_ONLY_MARKER",
    "```",
    "",
    "## Stakes",
    "",
    "- Never acceptable:",
    "  - Keep the existing rollback step.",
    "",
  ].join("\n"));
  const prompt_file = path.join(root, "prompt.md");
  fs.writeFileSync(prompt_file, "Review the plan.\n");
  const { run_id } = tools.create_run.run({
    name: "approved Stakes with a fenced example",
    base_dir: root,
    routing: "live",
    confirmation_scope: "full",
    review_contract_version: 0,
    artifact_path,
    snapshot: crypto.createHash("sha256").update(plan).digest("hex"),
    lanes: [{ lane: "codex", role: "verify", model: "gpt-6.2-astra", effort: "medium" }],
  });

  tools.next_cycle.run({ run_id, force: true });
  tools.assign_task.run({ run_id, lane: "codex", prompt_file });
  assert.equal(log.count(), 1);
  assert.equal(log.lines()[0].state.stakes, "- Keep the existing rollback step.");
  pinRan(t, "R:routing-repro-review-stakes-fence");
});
