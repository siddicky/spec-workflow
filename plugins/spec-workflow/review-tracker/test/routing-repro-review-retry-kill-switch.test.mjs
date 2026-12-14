import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake } from "./routing-fixtures.mjs";

test("cycle 3 uses the settings of the cycle-2 attempt that returned", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-retry-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  resetRouting();
  Object.assign(process.env, {
    TMPDIR: root,
    REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_REX: "0",
    REVIEW_TRACKER_NO_FSYNC: "1",
  });
  const { tools } = await import("../server/review-tracker.mjs");
  const prompt_file = path.join(root, "prompt.md");
  fs.writeFileSync(prompt_file, "Review the plan.\n");
  const { run_id, tracker_file } = tools.create_run.run({
    name: "retry under kill switch",
    base_dir: root,
    routing: "live",
    confirmation_scope: "full",
    review_contract_version: 0,
    lanes: [{ lane: "codex", role: "verify", model: "gpt-6.2-astra", effort: "medium" }],
  });
  const review = { run_id, lane: "codex", prompt_file };

  tools.next_cycle.run({ run_id, force: true });
  setFake({ complexity: 4, capability: 4 });
  const abandoned = tools.assign_task.run(review);
  assert.match(abandoned.command, /--model 'gpt-6\.2-astra' --effort high\b/);

  process.env.SPEC_ROUTING = "off";
  const retry = tools.assign_task.run({ ...review, force: true });
  assert.match(retry.command, /--model 'gpt-6\.2-astra' --effort medium\b/);
  fs.writeFileSync(retry.output_file, "Reviewed.\nVERDICT: SHIP\n");
  tools.record_result.run({ run_id, lane: "codex" });
  tools.ledger_add.run({
    run_id,
    lane: "codex",
    severity: "MAJOR",
    description: "The plan omits rollback.",
    repro: "Read the deployment steps.",
  });

  tools.next_cycle.run({ run_id, force: true });
  delete process.env.SPEC_ROUTING;
  setFake({ complexity: 0, capability: 0 });
  const next = tools.assign_task.run(review);
  const { routing } = JSON.parse(fs.readFileSync(tracker_file, "utf8"));
  const decision = routing.decisions.find((entry) => entry.cycle === 3);
  assert.equal(decision?.fixed, "earlier review ran fixed settings");
  assert.match(next.command, /--model 'gpt-6\.2-astra' --effort medium\b/);
  pinRan(t, "R:routing-repro-review-retry-kill-switch");
});
