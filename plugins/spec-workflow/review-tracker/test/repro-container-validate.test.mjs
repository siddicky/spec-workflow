import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { block, reproBuild, reproCode } from "./helpers/repro-build.mjs";
import { receiptsOf, read, write, checkFor } from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";
import { overlayFor, resolveReproContainer } from "../server/repro-container.mjs";

const tap = (pass) => `TAP version 13\n${pass ? "ok" : "not ok"} 1 - fixture\n1..1\n# tests 1\n# pass ${pass ? 1 : 0}\n# fail ${pass ? 0 : 1}\n`;
// What the harness's report request makes Node write for the faked run (nodeReportContainerScript): the fake docker's rule
// writes it where the run asked for it, as Node's own run would.
const report = (pass) => `TAP version 13\n# Subtest: fixture\n${pass ? "ok" : "not ok"} 1 - fixture\n  ---\n  duration_ms: 0.5\n  type: 'test'\n${pass ? "" : "  failureType: 'testCodeFailure'\n  error: 'Expected values to be strictly equal'\n  code: 'ERR_ASSERTION'\n"}  ...\n1..1\n# tests 1\n# pass ${pass ? 1 : 0}\n# fail ${pass ? 0 : 1}\n`;
const marker = 'import fs from "node:fs"; fs.writeFileSync(process.env.HOME + "/repro-marker", "unexpected");\n';
const statuses = (h) => h.reps().map((r) => r.status);

test("P-4.1 a reproduction is confirmed before the next assignment can carry it", async (t) => {
  const h = await reproBuild(t);
  await h.attest(block("R-1"));
  assert.deepEqual(statuses(h), ["verified"]);
  const rep = h.reps()[0];
  assert.equal(rep.verified_on.sha, rep.reviewed_sha);
  assert.equal(rep.runs[0].class, "confirmed");
  assert.equal(fs.existsSync(path.join(h.state().lanes[0].worktree, rep.file)), false);
  const lane = await h.d.call("assign_lane_iteration", { ...h.args, task_id: "T-1" });
  assert.deepEqual(read(path.join(lane.out_dir, "repros.json")).repros.map((r) => r.status), ["verified"]);
});

test("P-4.2 a refuted reproduction does not execute its code on the host", async (t) => {
  const h = await reproBuild(t);
  h.dock.setControl({ exec: [{ when: "node --test --test-reporter=tap tests/R-1.test.mjs", stdout: tap(true), report: report(true) }] });
  await h.attest(block("R-1", { code: marker + reproCode(2) }));
  assert.deepEqual(statuses(h), ["rejected"]);
  await h.d.iterate(h.build, "T-1", "echo '// follow-up' >> src/f.mjs");
  assert.equal(fs.existsSync(path.join(h.home, "repro-marker")), false);
  assert.equal(fs.existsSync(path.join(h.state().lanes[0].worktree, "tests/R-1.test.mjs")), false);
});

test("P-4.3 failed startup leaves a blocked receipt and never hands off the file", async (t) => {
  const h = await reproBuild(t);
  h.dock.setControl({ fail: { up: { stderr: "fixture unavailable" } } });
  await h.attest(block("R-1", { code: marker + reproCode(2) }));
  assert.deepEqual(statuses(h), ["unresolved"]);
  const rep = h.reps()[0];
  assert.equal(receiptsOf(h.stateDir, h.build.run_id).find((r) => r.evidence_id === rep.runs[0].evidence_id).outcome, "blocked");
  const lane = await h.d.call("assign_lane_iteration", { ...h.args, task_id: "T-1" });
  assert.equal(fs.existsSync(path.join(lane.out_dir, "repros.json")), false);
  assert.equal(fs.existsSync(path.join(h.home, "repro-marker")), false);
});

test("P-4.4 a command naming another repository test remains unresolved", async (t) => {
  const h = await reproBuild(t);
  await h.attest(block("R-1", { command: "node --test tests/R-1.test.mjs tests/existing.test.mjs" }));
  assert.deepEqual(statuses(h), ["unresolved"]);
  assert.match(h.reps()[0].unresolved_reason, /another test/);
});

test("P-4.5 service selection is bound to rules, topology and handoff and bad bytes never overlay", () => {
  const options = { rules2: true, workspace: false, handoff: true, services: ["test"], checks: {} };
  assert.deepEqual(resolveReproContainer(options), { on: true, service: "test", reason: null });
  assert.equal(resolveReproContainer({ ...options, workspace: true }).reason, "workspace build");
  assert.equal(resolveReproContainer({ ...options, handoff: false }).reason, "handoff disabled");
  assert.equal(resolveReproContainer({ ...options, services: ["one", "two"] }).service, null);
  assert.deepEqual(overlayFor([{ id: "R-1", content_file: path.resolve("nonexistent-fixture"), content_sha256: "bad" }]),
    { overlay: [], mismatched: ["R-1"] });
});

test("P-4.6 the reproduction orchestration uses the approved store for subprocesses", () => {
  for (const file of ["repro-container.mjs", "repro-evidence.mjs"])
    assert.doesNotMatch(fs.readFileSync(new URL(`../server/${file}`, import.meta.url), "utf8"), /["'](?:node:)?child_process["']/);
});

test("P-8.1 a single attestation records confirmed, refuted and unresolved separately", async (t) => {
  const h = await reproBuild(t);
  h.dock.setControl({ exec: [
    { when: "node --test --test-reporter=tap tests/R-2.test.mjs", stdout: tap(true), report: report(true) },
    { when: "node --test --test-reporter=tap tests/R-3.test.mjs", stdout: "TAP version 13\n1..0\n# tests 0\n", report: "TAP version 13\n1..0\n# tests 0\n" },
  ] });
  await h.attest(block("R-1") + block("R-2") + block("R-3"));
  assert.deepEqual(statuses(h), ["verified", "rejected", "unresolved"]);
  const receipts = receiptsOf(h.stateDir, h.build.run_id);
  assert.deepEqual(h.reps().map((rep) => {
    const proof = receipts.find((receipt) => receipt.evidence_id === rep.runs[0].evidence_id);
    assert.equal(proof.claim, `repro:T-1/${rep.id}`);
    return proof.repro.class;
  }), ["confirmed", "refuted", "unresolved"]);
});

test("P-8.2 assignment carries confirmed tests and refuted prose and leaves unresolved evidence in status", async (t) => {
  const h = await reproBuild(t);
  await h.attest(block("R-1") + block("R-2", { code: reproCode(1) }) + block("R-3", { code: "// empty\n" }));
  const lane = await h.d.call("assign_lane_iteration", { ...h.args, task_id: "T-1" });
  const rows = read(path.join(lane.out_dir, "repros.json")).repros;
  assert.deepEqual(rows.map((r) => [r.id, r.status]), [["R-1", "verified"], ["R-2", "rejected"]]);
});

test("P-8.4 two submitted reproductions leave exactly two validation receipts", async (t) => {
  const h = await reproBuild(t);
  await h.attest(block("R-1") + block("R-2"));
  const ids = h.reps().map((r) => r.runs.map((row) => row.evidence_id));
  assert.equal(ids.length, 2);
  assert.deepEqual(ids.map((list) => list.length), [1, 1]);
  assert.equal(new Set(ids.flat()).size, 2);
});

test("P-11.1 disabled handoff neither parses nor deploys a submitted block", async (t) => {
  const h = await reproBuild(t, { params: { repro_handoff: false } });
  const before = h.dock.calls().length;
  await h.attest(block("R-1"));
  assert.deepEqual(h.reps(), []);
  assert.equal(h.dock.calls().length, before);
});

test("P-11.2 ambiguous services leave validation unresolved and unlisted services are refused", async (t) => {
  const h = await reproBuild(t, { recipeOverrides: {
    compose: { services: { web: { build: { context: "." } }, worker: { build: { context: "." } } } },
    services: ["web", "worker"],
  }, verification: ["test -f README.md"], runtime: { checks: {
    "AC-1": checkFor("AC-1"), [commandClaim("test -f README.md")]: { ...checkFor(commandClaim("test -f README.md")), service: "worker" },
  } } });
  assert.equal(h.state().repro_container.service, null);
  await h.attest(block("R-1"));
  assert.match(h.reps()[0].unresolved_reason, /no reproduction service/);
  await assert.rejects(h.d.call("create_impl_run", { repo: h.repo, plan_path: h.plan, path_env: process.env.PATH, repro_service: "other", runtime: {} }), /listed service/);
});

test("P-11.3 a pre-change rules-2 build keeps validation on the legacy path", async (t) => {
  const h = await reproBuild(t);
  const old = h.state();
  delete old.repro_container;
  write(h.build.state_file, old);
  const before = h.dock.calls().length;
  await h.attest(block("R-1"));
  assert.deepEqual(statuses(h), ["proposed"]);
  assert.equal(h.dock.calls().length, before);
  const next = await h.d.call("assign_lane_iteration", { ...h.args, task_id: "T-1" });
  assert.deepEqual(read(path.join(next.out_dir, "repros.json")).repros.map((r) => r.status), ["proposed"]);
});
