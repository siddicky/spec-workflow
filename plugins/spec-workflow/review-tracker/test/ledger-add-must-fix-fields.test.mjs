// ledger_add on a review_contract_version 1 run: a CRITICAL/MAJOR finding (a duplicate_of re-report too) needs scope_kind,
// scope_ref, trigger, consequence and evidence. The refusal names the severity rule, every missing field and the allowed
// scope_kind values at once (sessions repeated the one-field "scope_kind must be a non-empty string" refusal), and the schema
// says so on each field.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-ledger-fields-"));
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
const full = { scope_kind: "requirement", scope_ref: "AC-2", trigger: "any upgrade", consequence: "data unreadable", evidence: "read plan.md:3" };

test("the schema states the CRITICAL/MAJOR rule on each claim field", () => {
  const props = tools.ledger_add.schema.properties;
  for (const key of ["scope_kind", "scope_ref", "trigger", "consequence", "evidence"])
    assert.match(props[key].description, /required for CRITICAL\/MAJOR \(a duplicate_of re-report too\)/, key);
  assert.match(props.scope_kind.description, /requirement .*stakes .*new_scope/);
});

test("a MAJOR with no claim fields is refused once, naming every missing field and the allowed scope_kind values", () => {
  const run_id = newRun("missing");
  assert.throws(
    () => tools.ledger_add.run({ run_id, severity: "MAJOR", description: "x" }),
    (err) => {
      assert.match(err.message, /a MAJOR finding needs scope_kind, scope_ref, trigger, consequence, evidence/);
      assert.match(err.message, /missing scope_kind, scope_ref, trigger, consequence, evidence/);
      assert.match(err.message, /requirement .*stakes .*new_scope/);
      assert.match(err.message, /MINOR or NOTE/);
      return true;
    },
  );
});

test("a duplicate_of re-report at MAJOR gets the same rule, said to apply to re-reports", () => {
  const run_id = newRun("dup");
  const orig = tools.ledger_add.run({ run_id, severity: "MAJOR", description: "orig", lane: "codex", ...full });
  assert.throws(
    () => tools.ledger_add.run({ run_id, severity: "MAJOR", description: "again", lane: "claude-l1", duplicate_of: orig.id, evidence: "lane read" }),
    /a MAJOR finding \(a duplicate_of re-report too\) needs .*: missing scope_kind, scope_ref, trigger, consequence\./,
  );
  const ok = tools.ledger_add.run({ run_id, severity: "MAJOR", description: "again", lane: "claude-l1", duplicate_of: orig.id, ...full });
  assert.ok(ok);
});

test("a bad scope_kind is named with the allowed values; MINOR needs none of the fields", () => {
  const run_id = newRun("kind");
  assert.throws(() => tools.ledger_add.run({ run_id, severity: "CRITICAL", description: "x", ...full, scope_kind: "security" }),
    /scope_kind "security" is not one of requirement \| stakes \| new_scope/);
  assert.ok(tools.ledger_add.run({ run_id, severity: "CRITICAL", description: "x", ...full }).id);
  assert.ok(tools.ledger_add.run({ run_id, severity: "MINOR", description: "y" }).id);
});
