import assert from "node:assert/strict";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

const head = "2".repeat(40);
const at = (minute) => `2026-12-20T00:0${minute}:00.000Z`;

async function clause({ relay, kind, gated }) {
  const proposal = {
    title: "Re-judge AC-2",
    ac_refs: ["AC-2"],
    operator_decision: { decision_ref: "op", reason: "review AC-2" },
  };
  const proposed = (n) => ({ source: "proposed", ...(gated ? {
    proposal: { ...proposal, title: `${proposal.title} (${n})`,
      operator_decision: { ...proposal.operator_decision, decision_ref: `op-${n}` } },
  } : {}) });
  const handover = (by, resolutionKind, acs, seq, minute) => ({
    kind: resolutionKind,
    by_task: by,
    reason: "the named task takes the assigned work",
    at: at(minute),
    seq,
    handed: { to: by, acs, checks: [], findings: [] },
    held_by: "T-4",
  });
  const state = {
    run_id: "i-fixture", kind: "implement", layout: 2, run8: "fixture", handover: 1,
    ...(gated ? { proposal_gate: 1 } : {}),
    status: "closed", repo: process.cwd(), integration_branch: "fixture", wave: 2,
    verification: [], merge_checks: [],
    acs: [{ ac: "AC-1", steps: [1, 2] }, { ac: "AC-2", steps: [3] }],
    contract: { snapshot: {}, assumptions: {} },
    contract_obligations: [{
      id: "AC-1.E2", acceptance_criterion: "AC-1", verify: "review",
      dependencies: ["src/a.mjs"], checker: [],
    }],
    tasks: [
      { id: "T-1", source: "plan", plan_step: "1", status: "skipped", ac_refs: [],
        resolution: { kind: "waived", reason: "first dropped", seq: 2, at: at(3),
          handed: { to: "waived", acs: ["AC-1"], checks: [], findings: [] }, held_by: "waived" } },
      { id: "T-2", source: "plan", plan_step: "2", status: "skipped", ac_refs: [],
        resolution: handover(relay ? "T-3" : "T-4", "superseded_by", ["AC-1"], 1, 2) },
      ...(relay ? [{ ...proposed(3), id: "T-3", status: "skipped", ac_refs: [],
        resolution: handover("T-4", kind, ["AC-2", "AC-1"], 3, 6) }] : []),
      { ...proposed(4), id: "T-4", status: "done", ac_refs: ["AC-2"], delivers_acs: ["AC-1"] },
    ],
    lanes: [{
      id: "L-4", task_id: "T-4", wave: 2, status: "done", merged: true, last_head_sha: head,
      history: [{ iter: 1, head_sha: head }, { attest: "FIXED", snapshot: head }],
    }],
    waves: [
      { n: 1, started_at: at(1), task_ids: [], lanes: [],
        merge: { head_sha: "1".repeat(40), seq: 0, conflicts: [], changed_paths: [] } },
      { n: 2, started_at: at(4), task_ids: ["T-4"], lanes: ["L-4"],
        merge: { head_sha: head, seq: relay ? 3 : 2, merged: ["L-4"], conflicts: [], changed_paths: ["src/a.mjs"] } },
    ],
  };
  const tools = {};
  registerImplTools(tools, { loadRun: () => state, git: () => head, nowIso: () => at(9) });
  const [ob] = (await tools.impl_status.run({ run_id: state.run_id })).contract_obligations;
  return [ob.status, ob.evidence_class, ob.revision, ob.reason];
}

test("an AC-2 review that takes over step 2 does not clear AC-1's separate waiver", async (t) => {
  const expected = ["operator_accepted", null, head, "accepted by the operator: T-1 waived: first dropped"];
  for (const gated of [true, false]) {
    await t.test(`with proposal gate ${gated}`, async (t) => {
      assert.deepEqual(await clause({ relay: false, gated }), expected);
      for (const kind of ["landed_by", "superseded_by"]) {
        await t.test(kind, async () => {
          assert.deepEqual(await clause({ relay: true, kind, gated }), expected);
        });
      }
    });
  }
});
