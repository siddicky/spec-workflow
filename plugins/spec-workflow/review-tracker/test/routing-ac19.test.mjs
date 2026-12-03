// AC-19 (model-routing plan, step 2): the state sent for a gate or plan-review decision holds only the review fields of
// spec D13 (IC-5): a plan-review request has no `landed_tasks` and no `gate_scope`.
// Run it through `node test/routing-pins.mjs AC-19`. Expected objects are written out here, not read from the production schema.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, startLog, validRequest } from "./routing-fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { buildReviewState, decide } = await import(path.join(HERE, "..", "server", "router.mjs"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac19-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

const GATE_KEYS = ["point", "role", "lens", "cycle", "diffstat", "landed_tasks", "gate_scope", "open_findings", "awaiting_attestation", "stakes"];
const PLAN_REVIEW_KEYS = ["point", "role", "lens", "cycle", "diffstat", "open_findings", "awaiting_attestation", "stakes"];
const SENTINELS = ["SENTINEL_PLAN", "SENTINEL_HUNK", "SENTINEL_FINDING", "SENTINEL_SECRET", "SENTINEL_TASK_OUT", "SENTINEL_ROW"];
const input = {
  role: "verify",
  lens: "plan ACs vs merged diff",
  cycle: 2,
  diffstat: [{ path: "plan.md", added: 5, removed: 0, hunk: "SENTINEL_ROW" }],
  landed_tasks: [{ id: "T-1", title: "Add a thing", output: "SENTINEL_TASK_OUT" }],
  gate_scope: "full",
  open_findings: { critical: 0, major: 1, minor: 0, note: 2 },
  awaiting_attestation: 1,
  stakes: "never break X",
  plan_text: "SENTINEL_PLAN",
  diff_hunks: "SENTINEL_HUNK",
  findings: [{ description: "SENTINEL_FINDING" }],
  env: { K: "SENTINEL_SECRET" },
};

test("P-19.1 buildReviewState carries exactly the review fields of its point and none of the sentinels", (t) => {
  const gate = buildReviewState(input, "gate");
  assert.deepEqual(gate, {
    point: "gate",
    role: "verify",
    lens: "plan ACs vs merged diff",
    cycle: 2,
    diffstat: [{ path: "plan.md", added: 5, removed: 0 }],
    landed_tasks: [{ id: "T-1", title: "Add a thing" }],
    gate_scope: "full",
    open_findings: { critical: 0, major: 1, minor: 0, note: 2 },
    awaiting_attestation: 1,
    stakes: "never break X",
  });
  const plan = buildReviewState(input, "plan_review");
  assert.deepEqual(plan, {
    point: "plan_review",
    role: "verify",
    lens: "plan ACs vs merged diff",
    cycle: 2,
    diffstat: [{ path: "plan.md", added: 5, removed: 0 }],
    open_findings: { critical: 0, major: 1, minor: 0, note: 2 },
    awaiting_attestation: 1,
    stakes: "never break X",
  });
  assert.deepEqual(Object.keys(gate).sort(), [...GATE_KEYS].sort());
  assert.deepEqual(Object.keys(plan).sort(), [...PLAN_REVIEW_KEYS].sort());
  for (const text of [JSON.stringify(gate), JSON.stringify(plan)]) for (const s of SENTINELS) assert.ok(!text.includes(s), `${s} leaked`);
  pinRan(t, "P-19.1");
});

test("P-19.2 a plan-review request has exactly the plan-review keys even when the input carries gate fields; a gate request the gate keys", (t) => {
  resetRouting();
  const log = startLog(tmp);
  const withGateFields = { ...validRequest("plan_review").state, landed_tasks: [{ id: "T-1", title: "x" }], gate_scope: "full" };
  const p = decide(validRequest("plan_review", { state: withGateFields }));
  const g = decide(validRequest("gate"));
  assert.equal(p.fallback, undefined);
  assert.equal(g.fallback, undefined);
  const [first, second] = log.lines();
  assert.deepEqual(Object.keys(first.state).sort(), [...PLAN_REVIEW_KEYS].sort());
  assert.deepEqual(Object.keys(second.state).sort(), [...GATE_KEYS].sort());
  assert.deepEqual(Object.keys(p.state).sort(), [...PLAN_REVIEW_KEYS].sort());
  resetRouting();

  // the sentinel-bearing fixture goes through decide with the log on and a SENTINEL value in process.env: the complete logged
  // request holds none of the sentinels, whether the state came from the builder or carries the excluded fields itself
  const sentinelLog = startLog(tmp);
  process.env.SENTINEL_ENV_TOKEN = "SENTINEL_SECRET";
  try {
    for (const point of ["gate", "plan_review"]) {
      const built = buildReviewState(input, point);
      const raw = { ...built, plan_text: input.plan_text, diff_hunks: input.diff_hunks, findings: input.findings, env: input.env };
      for (const [label, state] of [["built", built], ["raw", raw]]) {
        const before = sentinelLog.count();
        const d = decide(validRequest(point, { state }));
        assert.equal(d.fallback, undefined, `${point} ${label}: ${d.fallback} ${d.invalid_field}`);
        const sent = sentinelLog.lines().slice(before);
        assert.equal(sent.length, 1, `${point} ${label}: one request`);
        const text = JSON.stringify(sent[0]);
        for (const s of SENTINELS) assert.ok(!text.includes(s), `${point} ${label}: ${s} reached the request`);
        assert.ok(!text.includes(process.env.SENTINEL_ENV_TOKEN), `${point} ${label}: the env value reached the request`);
        assert.deepEqual(Object.keys(sent[0].state).sort(), [...(point === "gate" ? GATE_KEYS : PLAN_REVIEW_KEYS)].sort(), `${point} ${label}`);
        // the built allow-listed values did arrive
        assert.equal(sent[0].state.stakes, "never break X");
        assert.equal(sent[0].state.lens, "plan ACs vs merged diff");
      }
    }
  } finally {
    delete process.env.SENTINEL_ENV_TOKEN;
    resetRouting();
  }

  // a review request has no step text; its free text is the Stakes (clipped to 1,500) and a long plan body must not ride in
  // any field: a sentinel past the Stakes clip and one in a 9,000-character plan body appear nowhere in the serialized request
  const STAKES_TAIL = "SENTINEL_STAKES_TAIL";
  const PLAN_TAIL = "SENTINEL_PLAN_TAIL";
  const longStakes = "k".repeat(50) + "HEADMARK" + "k".repeat(1442) + STAKES_TAIL + "m".repeat(1500);
  const longPlan = "p".repeat(4000) + PLAN_TAIL + "q".repeat(5000);
  assert.equal(longStakes.indexOf(STAKES_TAIL), 1500);
  const clipLog = startLog(tmp);
  try {
    for (const point of ["gate", "plan_review"]) {
      const built = buildReviewState({ ...input, stakes: longStakes, plan_text: longPlan }, point);
      for (const [label, state] of [["built", built], ["raw", { ...built, stakes: longStakes, plan_text: longPlan }]]) {
        const before = clipLog.count();
        const d = decide(validRequest(point, { state }));
        assert.equal(d.fallback, undefined, `${point} ${label}: ${d.fallback} ${d.invalid_field}`);
        const sent = clipLog.lines().slice(before);
        assert.equal(sent.length, 1, `${point} ${label}: one request`);
        const text = JSON.stringify(sent[0]);
        for (const s of [STAKES_TAIL, PLAN_TAIL]) {
          assert.ok(!text.includes(s), `${point} ${label}: ${s} reached the request`);
          assert.ok(!JSON.stringify(d).includes(s), `${point} ${label}: ${s} reached the decision`);
        }
        assert.ok(!text.includes("m".repeat(50)) && !text.includes("p".repeat(50)) && !text.includes("q".repeat(50)), `${point} ${label}: clipped or excluded text reached the request`);
        assert.equal(sent[0].state.stakes, longStakes.slice(0, 1500), `${point} ${label}`);
      }
    }
  } finally {
    resetRouting();
  }
  pinRan(t, "P-19.2");
});
