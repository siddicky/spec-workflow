// Routing, lane and attestation behaviours kept from the former suite, told on two builds in order.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { setupTestEnv } from "./helpers/env.mjs";
import { builds, write } from "./helpers/kept.mjs";

const env = setupTestEnv("rt-kept-lanes-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const B = builds(env, tools);
const put = (file, text) => `mkdir -p "$(dirname ${file})" && printf '%s\\n' '${text}' > ${file}`;
const prompt = (it) => fs.readFileSync(it.lane.prompt_file, "utf8");

describe("routing and iterations", () => {
  let b;
  before(async () => { b = await B.build({ steps: [{}, { depends: "step 1" }, { files: ["src/f1.txt"] }, {}, {}], params: { max_lanes: 2, lane_iter_cap: 2 } }); });

  test("before a wave exists nothing can be merged, gated or closed, and an unknown task is not routed", async () => {
    assert.match(await b.refused("assign_wave_merge"), /no wave yet/);
    assert.match(await b.refused("open_wave_gate"), /no wave yet/);
    assert.match(await b.refused("close_impl_run", { outcome: "complete" }), /complete refused/);
    assert.match(await b.refused("close_impl_run", { outcome: "wave_cap" }), /wave_cap refused/);
    assert.match(await b.refused("route_wave", { candidates: ["T-1", "T-9"] }), /unknown task_id "T-9"/);
  });

  test("a wave takes ready tasks in plan order up to max_lanes; each deferred task says what it waits for", async () => {
    const r = await b.route("T-5", "T-4", "T-3", "T-2", "T-1");
    assert.deepEqual(r.picked, ["T-1", "T-4"]);
    assert.match(r.reasons["T-2"], /waits on T-1 \(pending\)/);
    assert.match(r.reasons["T-3"], /same file\(s\) as T-1: src\/f1\.txt/);
    assert.ok(r.deferred.includes("T-5"));
    assert.match(await b.refused("route_wave", { candidates: ["T-5"] }), /wave 1 is not finished/);
    assert.match(await b.refused("assign_lane_iteration", { task_id: "T-5" }), /T-5/);
  });

  test("an iteration is recorded once, from the runner's result; a reset lane repeats the same iteration", async () => {
    const a = await b.call("assign_lane_iteration", { task_id: "T-1" });
    assert.match(await b.refused("record_lane_iteration", { lane_id: a.lane_id }), /result not readable/);
    assert.match(await b.refused("assign_lane_iteration", { task_id: "T-1" }), /iteration 1 is in flight/);
    await b.call("reset_lane", { lane_id: a.lane_id });
    assert.equal(b.lane(a.lane_id).status, "interrupted");
    const it = await b.iterate("T-1", put("src/f1.txt", "one"));
    assert.deepEqual([it.lane.lane_id, it.lane.iteration], [a.lane_id, 1]);
    assert.notEqual(it.lane.attempt_id, a.attempt_id);
    assert.match(await b.refused("record_lane_iteration", { lane_id: a.lane_id }), /attesting|no iteration/);
  });

  test("an answer without an ATTEST line is not a verdict: the lane waits for a new attestation", async () => {
    const id = b.laneOf("T-1").id;
    await assert.rejects(b.answer(id, "looks fine to me\n"), /no `ATTEST T-1:/);
    await assert.rejects(b.answer(id, "ATTEST T-4: FIXED — wrong task\n"), /ATTEST T-1/);
    assert.equal(b.lane(id).status, "attesting");
    assert.match(await b.refused("assign_wave_merge"), /lanes still active: .*L-1\(attesting\)/);
  });

  test("PARTIAL sends the lane back with the reviewer's words in the next prompt; at lane_iter_cap the task returns with its branch", async () => {
    const id = b.laneOf("T-1").id;
    const first = await b.answer(id, "ATTEST T-1: PARTIAL — the sign is dropped\n");
    assert.deepEqual([first.rec.lane_status, first.rec.task_status], ["checking", "active"]);
    const it = await b.iterate("T-1", put("src/f1.txt", "two"));
    assert.match(prompt(it), /Reviewer feedback \(\w+: PARTIAL\)\nthe sign is dropped/);
    const second = await b.answer(id, "ATTEST T-1: NOT-FIXED — still dropped\n");
    assert.match(second.prompt, /the sign is dropped/, "the reviewer is told the earlier finding");
    assert.deepEqual([second.rec.lane_status, second.rec.task_status], ["returned", "returned"]);
    assert.equal(b.task("T-1").last_branch, b.lane(id).branch);
  });

  test("a failing check costs an iteration and is named in the next prompt; a second one with no new commit returns the task", async () => {
    const one = await b.iterate("T-4", put("src/other.txt", "x"));
    assert.deepEqual([one.rec.all_passed, one.rec.lane_status, one.rec.failing[0].ac], [false, "checking", "AC-4"]);
    assert.match(await b.refused("assign_lane_attest", { lane_id: one.lane.lane_id }), /checking|not attesting/);
    const two = await b.iterate("T-4", "true");
    assert.match(prompt(two), /test -f src\/f4\.txt/);
    assert.ok(two.rec.failing.some((f) => /no new commit/.test(f.reason ?? "")));
    assert.equal(two.rec.task_status, "returned");
  });

  test("a wave whose lanes all returned merges nothing, and a returned task starts again in a new lane from its branch", async () => {
    const m = await b.merge();
    assert.deepEqual(m.merged, []);
    await b.gate();
    await b.route("T-1");
    const it = await b.iterate("T-1", put("src/f1.txt", "three"));
    assert.notEqual(it.lane.lane_id, "L-1");
    assert.equal(it.lane.start_from, b.lane("L-1").branch);
    assert.match(prompt(it), /still dropped/);
  });
});

describe("the attester's verdict", () => {
  let b;
  before(async () => {
    b = await B.build({ steps: [{}, { files: ["src/f2.txt", "tests/a.test.mjs"] }, {}], params: { lane_iter_cap: 3 }, files: { "tests/a.test.mjs": 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("a", () => assert.equal(1, 1));\ntest("b", () => assert.equal(2, 2));\n' } });
    await b.route("T-1", "T-2", "T-3");
  });

  test("a verdict given before a later iteration was recorded is stale; the builder's own vendor may not attest", async () => {
    const it = await b.iterate("T-1", put("src/f1.txt", "one"));
    const id = it.lane.lane_id;
    assert.match(await b.refused("assign_lane_attest", { lane_id: id, attester: b.state().executor }), /same vendor/);
    const at = await b.call("assign_lane_attest", { lane_id: id });
    write(at.output_file, "ATTEST T-1: FIXED — ok\n");
    const head = b.lane(id).last_head_sha;
    b.edit((s) => { s.lanes.find((l) => l.id === id).last_head_sha = "0".repeat(40); });
    assert.match(await b.refused("record_lane_attest", { lane_id: id }), /stale attestation/);
    b.edit((s) => { s.lanes.find((l) => l.id === id).last_head_sha = head; });
    assert.equal((await b.call("record_lane_attest", { lane_id: id })).task_status, "done");
  });

  test("a removed assertion is flagged to the attester: FIXED with the flag unanswered does not close the task, an answer does", async () => {
    const it = await b.iterate("T-2", `${put("src/f2.txt", "two")} && sed -i '/"b"/d' tests/a.test.mjs`);
    const id = it.lane.lane_id;
    assert.equal(it.rec.integrity_flags.likely_weakened[0].file, "tests/a.test.mjs");
    const silent = await b.answer(id, "ATTEST T-2: FIXED — ok\n");
    assert.match(silent.prompt, /J-1/);
    assert.notEqual(b.task("T-2").status, "done", JSON.stringify(silent.rec));
    const problem = await b.answer(id, "FLAG J-1: PROBLEM — the assertion was needed\nATTEST T-2: FIXED — ok\n");
    assert.equal(problem.rec.stance, "PARTIAL", JSON.stringify(problem.rec));
  });

  test("a reproduction that cites nothing in the plan is filed as a note, and a verdict that rests on notes alone closes the task", async () => {
    const it = await b.iterate("T-3", put("src/f3.txt", "three"));
    const body = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("t", () => assert.equal(1, 2));\n';
    const r = await b.answer(it.lane.lane_id, `REPRO R-1: an odd case\nFILE: tests/r1.test.mjs\nCMD: node --test tests/r1.test.mjs\nCITES: none\n\`\`\`js\n${body}\`\`\`\nATTEST T-3: PARTIAL — see R-1\n`);
    assert.equal(r.rec.repros.stored.length, 0);
    assert.equal(b.task("T-3").status, "done", JSON.stringify(r.rec));
    assert.ok(b.task("T-3").repro_notes?.length || JSON.stringify(b.task("T-3")).includes("an odd case"));
  });
});
