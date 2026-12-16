// assign_task kind=attest/propose with no prompt_file renders a default prompt from finding_ids: each finding's claim, the
// stance to answer and the ATTEST output contract. Sessions were refused "prompt_file must be a non-empty string" with no
// hint of what the file must hold. Round trip: an answer written to the rendered contract is accepted by record_result.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-aux-prompt-"));
Object.assign(process.env, {
  REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_REX: "0",
  REVIEW_TRACKER_NO_FSYNC: "1",
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TD, "../companions"),
});
const { tools } = await import("../server/review-tracker.mjs");

function newRun(name) {
  const base = path.join(root, name);
  fs.mkdirSync(base, { recursive: true });
  return tools.create_run.run({ name, lanes: [{ lane: "codex", role: "verify" }, { lane: "claude-l1", role: "discover" }], base_dir: base }).run_id;
}
const claim = { scope_kind: "requirement", scope_ref: "AC-2", trigger: "any upgrade", consequence: "data unreadable", evidence: "read plan.md:3" };

test("attest with no prompt_file renders the findings and the ATTEST contract, and record_result accepts an answer in that format", () => {
  const run_id = newRun("attest");
  const f = tools.ledger_add.run({ run_id, severity: "MAJOR", description: "plan step 3 skips the migration", lane: "codex", ref: "plan:3", ...claim });
  const task = tools.assign_task.run({ run_id, lane: "claude-l1", kind: "attest", finding_ids: [f.id] });
  assert.equal(task.prompt_rendered, true);
  const prompt = fs.readFileSync(task.prompt_file, "utf8");
  assert.match(prompt, new RegExp(`## ${f.id} \\(MAJOR, unadjudicated\\)`));
  assert.match(prompt, /plan step 3 skips the migration/);
  assert.match(prompt, /- scope_ref: AC-2/);
  assert.match(prompt, /- trigger: any upgrade/);
  assert.match(prompt, new RegExp(`ATTEST ${f.id}: CONFIRM\\|REFUTE\\|CANNOT-VERIFY — evidence`));
  assert.match(prompt, /`ATTEST F-NNN: STANCE — evidence`/);
  assert.ok(task.command.includes(task.prompt_file), "the generated command runs the rendered prompt");

  fs.writeFileSync(task.output_file, `notes first\nATTEST ${f.id}: CONFIRM — plan.md:3 has no migration step\n`);
  const rec = tools.record_result.run({ run_id, lane: "claude-l1", kind: "attest", task_id: task.task_id, exit_code: 0 });
  const after = tools.get_run.run({ run_id }).findings.find((x) => x.id === f.id);
  assert.ok(after.attestations.some((a) => a.lane === "claude-l1" && a.stance === "CONFIRM"), JSON.stringify(rec));
});

test("an adopted finding asks for FIXED|PARTIAL|NOT-FIXED; propose renders too; a given prompt_file is still checked", () => {
  const run_id = newRun("adopted");
  const f = tools.ledger_add.run({ run_id, severity: "MAJOR", description: "missing migration", lane: "codex", ...claim });
  tools.adjudicate.run({ run_id, finding_id: f.id, disposition: "ADOPTED", evidence: "plan.md:3 has no migration step" });
  const propose = tools.assign_task.run({ run_id, lane: "claude-l1", kind: "propose", finding_ids: [f.id] });
  const pp = fs.readFileSync(propose.prompt_file, "utf8");
  assert.match(pp, /# Proposed fix/);
  assert.match(pp, /unified diff or exact replacement blocks/);
  const attest = tools.assign_task.run({ run_id, lane: "codex", kind: "attest", finding_ids: [f.id] });
  assert.match(fs.readFileSync(attest.prompt_file, "utf8"), new RegExp(`ATTEST ${f.id}: FIXED\\|PARTIAL\\|NOT-FIXED — evidence`));
  assert.throws(() => tools.assign_task.run({ run_id, lane: "codex", kind: "attest", finding_ids: [f.id], prompt_file: path.join(root, "nope.md") }), /prompt file not found/);
});

test("the schema and description say prompt_file is optional for attest/propose", () => {
  assert.match(tools.assign_task.schema.properties.prompt_file.description, /For attest\/propose, leave it out and the tracker renders one from finding_ids/);
  assert.match(tools.assign_task.description, /prompt_file is optional/);
});
