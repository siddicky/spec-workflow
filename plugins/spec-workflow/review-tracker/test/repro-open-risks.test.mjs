import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { block, reproBuild, reproCode } from "./helpers/repro-build.mjs";
import { openRisks } from "../server/repro-container.mjs";

async function completedWithRisks(t) {
  const h = await reproBuild(t);
  await h.attest(block("R-1", { code: "// no actual test\n" }) + block("R-2", { file: "bad-file.txt" }) + block("R-3", { file: "../bad.test.mjs" }));
  const before = await h.d.call("impl_status", h.args);
  await h.d.iterate(h.build, "T-1", "echo '// independent repair' >> src/f.mjs");
  await h.attest("", "FIXED");
  await h.d.merge(h.build);
  await h.d.gateReview(h.build);
  const closed = await h.d.call("close_impl_run", { ...h.args, outcome: "complete" });
  return { before, closed, report: fs.readFileSync(closed.report, "utf8") };
}

test("P-8.3 status distinguishes confirmed, refuted and unresolved reproductions", async (t) => {
  const h = await reproBuild(t);
  await h.attest(block("R-1") + block("R-2", { code: reproCode(1) }) + block("R-3", { code: "// zero tests\n" }));
  const { tasks } = await h.d.call("impl_status", h.args);
  assert.equal(tasks[0].repros.confirmed, 1);
  assert.equal(tasks[0].repros.refuted, 1);
  assert.equal(tasks[0].repros.unresolved, 1);
});

test("P-10.1 unresolved and malformed evidence remain visible in status, report and close", async (t) => {
  const { before, closed, report } = await completedWithRisks(t);
  assert.deepEqual(before.open_risks.map((risk) => risk.kind), ["unresolved", "not_kept", "not_kept"]);
  assert.deepEqual(closed.open_risks, before.open_risks);
  assert.match(report, /### Open risks/);
  for (const risk of before.open_risks) assert.ok(report.includes(risk.reason ?? risk.note));
});

test("P-10.2 risk reporting does not block a complete run", async (t) => {
  const { closed } = await completedWithRisks(t);
  assert.equal(closed.outcome, "complete");
  assert.ok(closed.open_risks.length > 0);
});

test("P-10.3 a cited unresolved test and a cited note retain the original citations", () => {
  const state = { tasks: [{ id: "T-1", repros: [
    { id: "R-1", status: "unresolved", cites: "AC-2: expected return value" },
    { id: "R-2", status: "unresolved" },
  ] }], lanes: [{ id: "L-1", task_id: "T-1", history: [{ snapshot: "head", repros: {
    notes: [{ note: "R-3 not kept", cites: "STAKES: result remains visible" }, "R-4 not kept"],
  } }] }] };
  const risks = openRisks(state);
  assert.equal(risks[0].citation, "AC-2: expected return value");
  assert.equal(risks[2].citation, "STAKES: result remains visible");
  assert.equal(risks[2].attestation, "head");
  assert.ok(!Object.hasOwn(risks[1], "citation") && !Object.hasOwn(risks[3], "citation"));
});

test("P-10.4 risk projection yields one entry per unresolved reproduction or note", () => {
  const risks = openRisks({ tasks: [{ id: "T-1", repros: [{ id: "R-1", status: "unresolved" }] }],
    lanes: [{ id: "L-1", task_id: "T-1", history: [{ repros: { notes: ["not kept"] } }] }] });
  assert.deepEqual(risks.map((r) => [r.task, r.kind]), [["T-1", "unresolved"], ["T-1", "not_kept"]]);
});
