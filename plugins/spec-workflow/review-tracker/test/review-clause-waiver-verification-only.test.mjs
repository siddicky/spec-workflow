import assert from "node:assert/strict";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

const base = "1".repeat(40);
const previousHead = "2".repeat(40);

function waivedTask(n, reason) {
  return {
    id: `T-${n}`, source: "plan", plan_step: String(n), status: "skipped",
    files_line: [], ac_refs: [],
    resolution: {
      kind: "waived", reason, seq: n, at: `2026-12-20T00:0${n}:00.000Z`,
      handed: { to: "waived", acs: ["AC-1"], checks: [], findings: [] },
      held_by: "waived",
    },
  };
}

function wave(n, from, head, seq, changed_paths) {
  return { n, base_sha: from, task_ids: [], lanes: [], merge: {
    base_sha: from, head_sha: head, seq, changed_paths, merged: [], already: [], conflicts: [],
  } };
}

async function clause(waves, head) {
  const state = {
    run_id: "i-fixture", kind: "implement", layout: 2, run8: "fixture", handover: 1,
    status: "closed", repo: process.cwd(), integration_branch: "fixture",
    base_sha: base, wave: waves.length, waves, lanes: [], verification: [], merge_checks: [],
    acs: [{ ac: "AC-1", steps: [1, 2] }],
    tasks: [waivedTask(1, "first dropped"), waivedTask(2, "second dropped")],
    contract: { snapshot: {}, assumptions: {} },
    contract_obligations: [{
      id: "AC-1.E2", acceptance_criterion: "AC-1", verify: "review", dependencies: [], checker: [],
    }],
  };
  const tools = {};
  registerImplTools(tools, { loadRun: () => state, git: () => head, nowIso: () => "2026-12-20T00:09:00Z" });
  const [ob] = (await tools.impl_status.run({ run_id: state.run_id })).contract_obligations;
  return [ob.status, ob.evidence_class, ob.revision, ob.reason];
}

test("a verification-only merge at the ruling's head preserves an all-waived clause", async (t) => {
  const expected = ["operator_accepted", null, null,
    "accepted by the operator: T-1 waived: first dropped; T-2 waived: second dropped"];
  for (const [name, before, head] of [
    ["run base", [], base],
    ["previous final merge", [wave(1, base, previousHead, 0, ["docs/guide.md"])], previousHead],
  ]) {
    await t.test(name, async () => {
      assert.deepEqual(await clause(before, head), expected);
      assert.deepEqual(await clause([...before, wave(before.length + 1, head, head, 2, [])], head), expected);
    });
  }
});
