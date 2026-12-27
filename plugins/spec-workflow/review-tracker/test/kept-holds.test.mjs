// Plan-hold, pause and contract-change behaviours kept from the former suite.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { builds, write } from "./helpers/kept.mjs";

const env = setupTestEnv("rt-kept-holds-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const B = builds(env, tools);
const make = (n) => `mkdir -p src && echo x >> src/f${n}.txt`;

describe("a lane held for the operator", () => {
  let b, id;
  before(async () => {
    b = await B.build({ steps: [{}, {}], params: { plan_adherence: true, monotonic_gate: true, lane_iter_cap: 4, hold_policy: "ask_timeout", hold_timeout_sec: 60 } });
    await b.route("T-1", "T-2");
    id = (await b.iterate("T-1", make(1))).lane.lane_id;
  });

  test("a missing PLAN line asks for a new attestation once, then holds the lane whatever the verdict says", async () => {
    const first = await b.answer(id, "ATTEST T-1: FIXED — ok\n");
    assert.deepEqual([first.rec.needs_reattest, b.lane(id).status], [true, "attesting"]);
    const second = await b.answer(id, "ATTEST T-1: FIXED — ok\n");
    assert.deepEqual([second.rec.lane_status, b.task("T-1").status], ["held", "active"]);
  });

  test("every call that would move a held lane is refused; the answer is the one step offered for it, and never a mechanical one", async () => {
    for (const [tool, args] of [["resolve_task", { task_id: "T-1", resolution: "waived", reason: "x" }], ["reset_lane", { lane_id: id }], ["assign_lane_attest", { lane_id: id }], ["assign_lane_iteration", { task_id: "T-1" }]]) {
      assert.match(await b.refused(tool, args), /held for an operator decision/, tool);
    }
    assert.match(await b.refused("assign_wave_merge"), /L-1\(held\)/);
    const offered = (await b.status()).next_actions.filter((a) => a.args.lane_id === id || a.args.task_id === "T-1");
    assert.deepEqual(offered.map((a) => [a.tool, a.mechanical]), [["answer_plan_hold", false]]);
  });

  test("the operator's answer needs a reason, is never automatic, and a timeout counts only after its time", async () => {
    const answer = { lane_id: id, answer: "back_to_plan", reason: "keep the plan", decision_ref: "chat" };
    assert.match(await b.refused("answer_plan_hold", { ...answer, auto: true }), /never under --auto/);
    assert.match(await b.refused("answer_plan_hold", { ...answer, reason: undefined }), /reason/);
    assert.match(await b.refused("answer_plan_hold", { lane_id: id, timed_out: true }), /s left to answer/);
  });

  test("a paused run refuses new work but takes the answer, stays paused, and goes on after unpause", async () => {
    await b.call("pause_impl_run", { reason: "lunch" });
    assert.match(await b.refused("assign_lane_iteration", { task_id: "T-2" }), /is paused \(lunch\)/);
    assert.match(await b.refused("route_wave", { candidates: ["T-2"] }), /is paused/);
    assert.match(await b.refused("answer_plan_hold", { lane_id: id, timed_out: true }), /does not time out on a paused run/);
    const r = await b.call("answer_plan_hold", { lane_id: id, answer: "back_to_plan", reason: "keep the plan", decision_ref: "chat" });
    assert.equal(r.lane_status, "checking");
    assert.match((await b.status()).next[0], /^unpause_impl_run/);
    assert.match(await b.refused("answer_plan_hold", { lane_id: id, answer: "back_to_plan", reason: "x", decision_ref: "x" }), /not held|is checking/);
    await b.call("unpause_impl_run");
    const it = await b.iterate("T-1", make(1));
    assert.match(fs.readFileSync(it.lane.prompt_file, "utf8"), /## Return to the plan\n[\s\S]*"keep the plan"/);
  });

  test("a hold can be answered by a policy set while it stands: always_back sends the lane back", async () => {
    await b.answer(id, "PLAN: DEVIATES — another parser\nATTEST T-1: FIXED — ok\n");
    assert.equal(b.lane(id).status, "held");
    const r = await b.call("set_hold_policy", { hold_policy: "always_back", by: "operator", reason: "away" });
    assert.deepEqual(r.answered.map((x) => [x.lane_id, x.answer]), [[id, "back_to_plan"]]);
    assert.equal(b.lane(id).status, "checking");
  });
});

describe("auto_policy on a lane's last iteration", () => {
  test("accepts a deviation rated FAILS-CLOSED, returns one that is not, and files a known issue for each", async () => {
    const b = await B.build({ steps: [{}, {}], params: { plan_adherence: true, monotonic_gate: true, lane_iter_cap: 1, hold_policy: "auto_policy" } });
    await b.route("T-1", "T-2");
    for (const [n, rating, status] of [[1, "FAILS-CLOSED", "done"], [2, "FAILS-OPEN", "returned"]]) {
      const it = await b.iterate(`T-${n}`, make(n));
      const r = await b.answer(it.lane.lane_id, `PLAN: DEVIATES ${rating} — refuses more than asked\nATTEST T-${n}: FIXED — ok\n`);
      assert.equal(b.task(`T-${n}`).status, status, JSON.stringify(r.rec));
    }
    assert.deepEqual(b.state().plan_hold_known_issues.map((k) => k.task), ["T-1", "T-2"]);
  });
});

describe("the plan's contract", () => {
  const spec = (requires) => `# spec\n\n## Acceptance criteria\n\n- AC-1 The file src/f1.txt exists.\n\n\`\`\`contract\nac: AC-1\nrequires:\n  R1: ${requires}\nensures:\n  E1: src/f1.txt exists\n\`\`\`\n`;

  test("a changed clause holds routing until the operator approves it; a removed one blocks the merge until it is back; the merge meets the obligation", async () => {
    const b = await B.build({ steps: [{}], spec: spec("an empty repo"), claims: ["AC-1", "P-1.1"], extra: "## Pins\n\n- P-1.1 [AC-1.E1] src/f1.txt exists.\n" });
    const file = path.join(b.dir, "build.md");
    write(file, spec("any repo"));
    await assert.rejects(b.route("T-1"), /contract change C-1 is held for an operator decision/);
    assert.match((await b.status()).next[0], /^approve_contract_change .*C-1/);
    const approve = { change_id: "C-1", reason: "wider is fine", decision_ref: "chat" };
    assert.match(await b.refused("approve_contract_change", { ...approve, auto: true }), /never under --auto/);
    await b.call("approve_contract_change", approve);
    await b.route("T-1");
    await b.land("T-1", make(1));
    write(file, "# spec\n");
    await assert.rejects(b.merge(), /C-2 blocks the build: contract_removed AC-1/);
    write(file, spec("any repo"));
    const obligation = async () => (await b.status()).contract_obligations.find((o) => o.id === "AC-1.E1").status;
    assert.equal(await obligation(), "pending");
    await b.merge();
    assert.equal(await obligation(), "satisfied");
  });
});
