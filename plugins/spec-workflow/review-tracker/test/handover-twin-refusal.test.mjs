import assert from "node:assert/strict";
import { test } from "node:test";
import { registerImplTools } from "../server/impl.mjs";

const builds = [
  ["workspace", { layout: 3, repos: { api: {} }, monotonic_gate: true, repro_container: { on: false } }],
  ["container without monotonic_gate", { layout: 1, repro_container: { on: true } }],
];

for (const [name, config] of builds) {
  test(`${name}: refusal names open tests when a twin is also owed`, () => {
    const repo = config.layout === 3 ? { repo: "api" } : {};
    const command = "node --test test/acceptance.test.mjs";
    const state = {
      ...config,
      run_id: "joint-refusal",
      handover: 1,
      status: "open",
      wave: 1,
      twins: true,
      tasks: [
        { ...repo, id: "T-1", status: "active", history: [], local_checks: [] },
        {
          ...repo, id: "T-2", status: "returned", history: [],
          local_checks: [{ ac: "AC-2", cmd: command }],
          repros: [
            { id: "R-1", file: "test/first.test.mjs", behaviour: "first behaviour", status: "verified" },
            { id: "R-2", file: "test/second.test.mjs", behaviour: "second behaviour", status: "verified" },
            { id: "R-3", file: "test/settled.test.mjs", behaviour: "settled behaviour", status: "verified", passed: { lane: "L-2" } },
          ],
        },
      ],
      lanes: [
        { ...repo, id: "L-1", task_id: "T-1", status: "attesting", history: [] },
        { ...repo, id: "L-2", task_id: "T-2", status: "done", merged: true, history: [] },
      ],
      acs: [{
        ac: "AC-2", steps: ["2"], check: { cmd: command },
        pins: [{ id: "P-2.1", wrong_answer: "accept the old result" }],
      }],
    };

    const tools = {};
    let saves = 0;
    registerImplTools(tools, {
      ToolError: Error,
      loadRun: () => structuredClone(state),
      requireOpen: () => {},
      requireString: (value) => value,
      nowIso: () => "2026-12-26T00:00:00.000Z",
      pushEvent: () => {},
      saveRun: () => { saves += 1; },
    });

    let message;
    assert.throws(() => tools.resolve_task.run({
      run_id: state.run_id,
      task_id: "T-2",
      by_task: "T-1",
      resolution: "superseded_by",
      reason: "the receiver replaces this step",
    }), (error) => {
      message = error.message;
      return true;
    });

    assert.equal(saves, 0);
    for (const expected of [
      "T-2/R-1", "test/first.test.mjs", "first behaviour",
      "T-2/R-2", "test/second.test.mjs", "second behaviour",
      "record_lane_attest L-1", "reset_lane L-1",
    ]) {
      assert.ok(message.includes(expected), `Missing ${expected} in refusal: ${message}`);
    }
    assert.doesNotMatch(message, /T-2\/R-3|settled\.test\.mjs/);
  });
}
