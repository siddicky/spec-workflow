import assert from "node:assert/strict";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

test("recorded assumption violations remain in effect during a same-head retry", async () => {
  const oldHead = "1".repeat(40);
  const head = "2".repeat(40);
  const check = "test -f flag.txt";
  const cmd = "test -f src/a.mjs";
  const wave2 = {
    head_sha: head, conflicts: [], all_checks_passed: false,
    local_checks: [{ cmd, exit: 0 }],
    verification: [{ cmd: "test -f ready", exit: 1 }],
    changed_paths: ["flag.txt"],
    assumption_checks: [{ assumption: "A-1", cmd: check, exit: 1 }],
  };
  const state = {
    run_id: "i-fixture", kind: "implement", layout: 2, run8: "fixture", status: "open",
    repo: process.cwd(), wave: 2, integration_branch: "fixture", integration_head: head,
    tasks: [], lanes: [], acs: [], verification: [], merge_checks: [],
    contract: {
      snapshot: { "AC-1": { assumes: ["A-1"] } },
      assumptions: { "A-1": { claim: "flag exists", check } },
    },
    contract_obligations: [{
      id: "AC-1.E1", acceptance_criterion: "AC-1", verify: "machine",
      assumptions: ["A-1"], dependencies: ["src/a.mjs"], checker: [cmd],
    }],
    waves: [
      { n: 1, task_ids: [], lanes: [], merge: {
        head_sha: oldHead, conflicts: [], all_checks_passed: true,
        local_checks: [{ cmd, exit: 0 }],
        assumption_checks: [{ assumption: "A-1", cmd: check, exit: 0 }],
      } },
      { n: 2, task_ids: [], lanes: [], merge: wave2, verification_retry: true },
    ],
  };
  const tools = {};
  registerImplTools(tools, { loadRun: () => state, git: () => head, nowIso: () => "2026-12-20T00:00:00Z" });
  const getStatus = () => tools.impl_status.run({ run_id: state.run_id });
  const summary = (s) => [s.assumptions[0].status, s.assumptions[0].evidence, s.contract_obligations[0].reason];
  const expected = ["violated", [{ wave: 2, head_sha: head, cmd: check, exit: 1 }], "assumption A-1 violated"];
  assert.deepEqual(summary(await getStatus()), expected);

  // This is the stored shape after the retry archives the original merge.
  state.waves[1].verification_attempts = [{ merge: wave2 }];
  state.waves[1].verification_retry = false;
  delete state.waves[1].merge;
  state.waves[1].merge_assigned = {
    command: "true", out_dir: "/fixture/verification-2", result_path: "/fixture/verification-2/result.json",
  };
  assert.deepEqual(summary(await getStatus()), expected);
});
