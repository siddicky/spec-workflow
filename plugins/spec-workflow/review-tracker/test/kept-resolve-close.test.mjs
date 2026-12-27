// Resolutions and closing, kept from the former suite.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { setupTestEnv } from "./helpers/env.mjs";
import { builds, git } from "./helpers/kept.mjs";

const env = setupTestEnv("rt-kept-resolve-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const B = builds(env, tools);
const make = (n) => `mkdir -p src && echo x >> src/f${n}.txt`;

describe("an accepted lane and a waived task", () => {
  let b;
  before(async () => { b = await B.build({ steps: [{}, { depends: "step 1" }, {}], params: { lane_iter_cap: 1 } }); await b.route("T-1", "T-3"); });
  const resolve = (task_id, resolution, args = {}) => ({ task_id, resolution, reason: "operator's words", ...args });

  test("a resolution that names no reason, an unknown task, the task itself, or work that is not there is refused and writes nothing", async () => {
    assert.match(await b.refused("resolve_task", resolve("T-1", "waived", { reason: " " })), /reason/);
    assert.match(await b.refused("resolve_task", resolve("T-1", "superseded_by", { by_task: "T-9" })), /unknown task_id "T-9"/);
    assert.match(await b.refused("resolve_task", resolve("T-1", "superseded_by", { by_task: "T-1" })), /itself/);
    assert.match(await b.refused("resolve_task", resolve("T-1", "accepted")), /no lane iteration to accept/);
  });

  test("a task in flight is not resolved; a returned one with a green last iteration is accepted as it stands, a red one is not", async () => {
    const green = await b.iterate("T-1", make(1));
    assert.match(await b.refused("resolve_task", resolve("T-1", "waived")), /in flight \(attesting\)/);
    await b.answer(green.lane.lane_id, "ATTEST T-1: PARTIAL — a detail\n");
    await b.iterate("T-3", "mkdir -p src && echo x > src/wrong.txt");
    assert.deepEqual([b.task("T-1").status, b.task("T-3").status], ["returned", "returned"]);
    assert.match(await b.refused("resolve_task", resolve("T-3", "accepted")), /test -f src\/f3\.txt/);
    await b.call("resolve_task", resolve("T-1", "accepted"));
    assert.deepEqual([b.task("T-1").status, b.task("T-1").resolution.reason], ["done", "operator's words"]);
    assert.match(await b.refused("resolve_task", resolve("T-1", "waived")), /done|already/);
  });

  test("the accepted branch lands at the next merge, after which its dependents run; a waived task is no longer waited for", async () => {
    await b.call("resolve_task", resolve("T-3", "waived"));
    const m = await b.merge();
    assert.deepEqual(m.merged, ["L-1"]);
    assert.ok(!JSON.stringify(m.failing).includes("f3.txt"));
    b.gateOpen();
    assert.deepEqual((await b.route("T-2")).picked, ["T-2"]);
    await b.land("T-2", make(2));
    await b.merge();
    b.gateOpen();
  });

  test("complete closes the build once every task is settled; the report gives the ruling; nothing moves a closed build", async () => {
    const closed = await b.call("close_impl_run", { outcome: "complete" });
    assert.equal(closed.outcome, "complete");
    const report = fs.readFileSync(closed.report, "utf8");
    assert.match(report, /Resolved by operator[\s\S]*T-3 [^\n]*waived[^\n]*operator's words/);
    assert.equal(git(b.repo, "rev-parse", closed.integration_branch), closed.head_sha);
    for (const [tool, args] of [["route_wave", { candidates: [] }], ["assign_lane_iteration", { task_id: "T-3" }], ["reset_lane", { lane_id: "L-1" }], ["resolve_task", resolve("T-3", "on_base")], ["assign_wave_merge", {}], ["open_wave_gate", {}], ["record_wave_gate", {}], ["pause_impl_run", { reason: "x" }], ["set_wave_cap", { wave_cap: 20, reason: "x" }], ["close_impl_run", { outcome: "aborted", reason: "x" }]]) {
      assert.match(await b.refused(tool, args), /is closed/, tool);
    }
    assert.equal(git(b.repo, "status", "--porcelain"), "", "the checkout is left clean");
  });
});

describe("a build with no lane to run", () => {
  test("every task resolved before a wave: next alone leads through a merge-only wave to a complete close", async () => {
    const b = await B.build({ steps: [{}, {}], files: { "src/f1.txt": "there\n" } });
    await b.call("resolve_task", { task_id: "T-1", resolution: "on_base", reason: "already there" });
    await b.call("resolve_task", { task_id: "T-2", resolution: "waived", reason: "not wanted" });
    const taken = [];
    for (let i = 0; i < 12 && b.state().status === "open"; i++) {
      const [a] = (await b.status()).next_actions;
      assert.ok(a, `no action offered: ${JSON.stringify((await b.status()).next)}`);
      taken.push(a.tool);
      if (a.tool === "assign_wave_merge") await b.merge();
      else await tools[a.tool].run(a.args);
    }
    assert.equal(b.state().outcome, "complete", taken.join(" "));
    assert.deepEqual(taken, ["route_wave", "assign_wave_merge", "open_wave_gate", "record_wave_gate", "close_impl_run"]);
  });

  test("an aborted build lists its open tasks, removes nothing from the repo and frees it", async () => {
    const b = await B.build({ steps: [{}, {}] });
    await b.route("T-1");
    await b.call("assign_lane_iteration", { task_id: "T-1" });
    const closed = await b.call("close_impl_run", { outcome: "aborted", reason: "wrong plan" });
    assert.deepEqual(closed.unresolved.map((t) => t.slice(0, 3)), ["T-1", "T-2"]);
    assert.match(fs.readFileSync(closed.report, "utf8"), /wrong plan/);
    assert.ok(git(b.repo, "rev-parse", closed.integration_branch));
  });
});
