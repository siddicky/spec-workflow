import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { block, reproBuild } from "./helpers/repro-build.mjs";
import { read, write, receiptsOf } from "./helpers/realign.mjs";
// What the harness's report request makes Node write for the faked failing run (nodeReportContainerScript): the fake
// docker's rule writes it where the run asked for it, as Node's own run would.
const FAILED_REPORT = "TAP version 13\n# Subtest: fixture\nnot ok 1 - fixture\n  ---\n  duration_ms: 0.5\n  type: 'test'\n  failureType: 'testCodeFailure'\n  error: 'Expected values to be strictly equal'\n  code: 'ERR_ASSERTION'\n  ...\n1..1\n# tests 1\n# pass 0\n# fail 1\n";

const fix = "printf '%s\\n' 'export const value = 2;' > src/f.mjs";
const on = (h, phase, id = "R-1") => h.reps().find((rep) => rep.id === id).runs?.findLast((run) => run.phase === phase);
const fileOf = (h, entry) => path.join(h.stateDir, "orbstack", h.build.run_id, `${entry.evidence_id}.json`);
async function verified(t, blocks = block("R-1")) {
  const h = await reproBuild(t);
  await h.attest(blocks);
  assert.equal(h.reps()[0].status, "verified");
  return h;
}
async function fixed(t, blocks) {
  const h = await verified(t, blocks);
  await h.d.iterate(h.build, "T-1", fix);
  assert.equal(on(h, "fix").class, "passed");
  return h;
}
function shellQuote(s) { return "'" + s.replaceAll("'", "'\\''") + "'"; }

test("P-1.1 reviewed, fixed and merged revisions retain independent receipts", async (t) => {
  const h = await fixed(t);
  await h.attest("", "FIXED");
  await h.d.merge(h.build);
  const state = h.state();
  const heads = [h.reps()[0].reviewed_sha, state.lanes[0].last_head_sha, state.waves[0].merge.head_sha];
  const evidence = receiptsOf(h.stateDir, h.build.run_id);
  for (const [i, phase] of ["validate", "fix", "merge"].entries()) {
    const receipt = evidence.find((row) => row.evidence_id === on(h, phase).evidence_id);
    assert.deepEqual(receipt.source.heads, { ".": heads[i] });
    assert.equal(receipt.environment_sha256, state.environment.repo);
  }
});

test("P-1.4 startup failure during fix writes a blocked receipt and removes passing credit", async (t) => {
  const h = await verified(t);
  const original = h.dock.control();
  h.dock.setControl({ ...original, fail: { up: { stderr: "fixture startup error" } } });
  // Run via the test runner's result path with a failed host row, so generic AC probing cannot mask the reproduction case.
  const next = await h.d.iterate(h.build, "T-1", "echo '// still wrong' >> src/f.mjs");
  assert.equal(next.rec.all_passed, false);
  const entry = on(h, "fix");
  const proof = read(fileOf(h, entry));
  assert.equal(proof.outcome, "blocked");
  assert.deepEqual(proof.source.heads, entry.heads);
  assert.equal(h.reps()[0].passed, null);
});

test("P-1.5 recorded head does not excuse uncommitted tracked edits", async (t) => {
  const h = await verified(t);
  // Inject dirt between the completed lane runner and tracker record without changing its result.
  const lane = await h.d.call("assign_lane_iteration", { ...h.args, task_id: "T-1" });
  const worktree = h.state().lanes[0].worktree;
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "echo '// still wrong' >> src/f.mjs" } });
  assert.equal(run.status, 0, run.stderr);
  fs.appendFileSync(path.join(worktree, "src/f.mjs"), "// uncommitted edit\n");
  await h.d.call("record_lane_iteration", { ...h.args, lane_id: lane.lane_id });
  assert.match(on(h, "fix").reason, /worktree not clean/);
  assert.equal(on(h, "fix").class, "unresolved");
});

test("P-2.1 a weakened lane oracle cannot provide passing container evidence", async (t) => {
  const h = await verified(t);
  const fake = 'import test from "node:test"; test("always green", () => {});\n';
  const next = await h.d.iterate(h.build, "T-1", `printf %s ${shellQuote(fake)} > tests/R-1.test.mjs`);
  // the host never judges a reproduction of a container-judged run (it may lack the recipe's runtime): only the container does
  assert.equal(read(path.join(next.lane.out_dir, "result.json")).checks.some((row) => row.repro === "R-1"), false);
  assert.equal(on(h, "fix").class, "failed");
  assert.equal(h.state().lanes[0].status, "checking");
});

test("P-2.2 altered tracker-owned bytes leave an unresolved fix receipt", async (t) => {
  const h = await verified(t);
  fs.appendFileSync(h.reps()[0].content_file, "// different bytes\n");
  await h.d.iterate(h.build, "T-1", fix);
  assert.match(on(h, "fix").reason, /stored bytes/);
  assert.equal(h.reps()[0].passed, null);
});

test("P-2.3 deleting the worktree copy leaves the approved oracle verified but does not credit the fix", async (t) => {
  const h = await verified(t);
  await h.d.iterate(h.build, "T-1", "rm tests/R-1.test.mjs && echo 'tests/R-1.test.mjs' >> .gitignore");
  assert.equal(h.reps()[0].status, "verified");
  assert.equal(on(h, "fix").class, "failed");
  assert.equal(h.reps()[0].passed, null);
});

test("P-3.1 an unrecorded hand-written receipt cannot stand in for a missing tracker receipt", async (t) => {
  const h = await fixed(t);
  const recorded = fileOf(h, on(h, "fix"));
  const copy = read(recorded);
  fs.rmSync(recorded);
  const fake = "E-" + "f".repeat(32);
  write(path.join(path.dirname(recorded), `${fake}.json`), { ...copy, evidence_id: fake });
  const result = await h.attest("", "FIXED");
  assert.equal(result.stance, "PARTIAL");
  assert.match(h.state().lanes[0].attest.evidence, /missing tracker receipt/);
});

test("P-3.2 a receipt copied from another test loses credit", async (t) => {
  const h = await fixed(t, block("R-1") + block("R-2"));
  fs.copyFileSync(fileOf(h, on(h, "fix")), fileOf(h, on(h, "fix", "R-2")));
  const result = await h.attest("", "FIXED");
  assert.equal(result.stance, "PARTIAL");
  assert.match(h.state().lanes[0].attest.evidence, /R-2.*hash mismatch/);
});

test("P-3.3 one changed byte makes FIXED become PARTIAL", async (t) => {
  const h = await fixed(t);
  fs.appendFileSync(fileOf(h, on(h, "fix")), " ");
  const result = await h.attest("", "FIXED");
  assert.equal(result.stance, "PARTIAL");
  assert.match(h.state().lanes[0].attest.evidence, /hash mismatch/);
});

test("P-9.1 confirmed evidence is in the effective executor prompt and judged in the container, not as a host row", async (t) => {
  const h = await fixed(t);
  const location = h.state().lanes[0].out_dir;
  assert.equal(read(path.join(location, "result.json")).checks.some((row) => row.repro === "R-1"), false);
  assert.match(fs.readFileSync(path.join(location, "prompt.effective.md"), "utf8"), /R-1[\s\S]*now: judged in the container/);
  assert.equal(on(h, "fix").class, "passed");
});

function disposition(h, successor_id) {
  const args = { ...h.args, task_id: "T-1", expected_revision: h.state().revision, repro_id: "R-1",
    reason: "supplied a more direct witness", decision_ref: "operator-test", ...(successor_id ? { successor_id } : {}) };
  return h.d.call("disposition_repro", args);
}
test("P-9.2 a retired reproduction has no fix or merge receipt", async (t) => {
  const h = await verified(t);
  const retired = await disposition(h);
  assert.equal(retired.repro_id, "R-1");
  await h.d.iterate(h.build, "T-1", fix);
  await h.attest("", "FIXED");
  await h.d.merge(h.build);
  assert.deepEqual(h.reps()[0].runs.map((row) => row.phase), ["validate"]);
});

test("P-9.3 a passing host merge row still needs independent container credit", async (t) => {
  const h = await fixed(t);
  await h.attest("", "FIXED");
  const assignment = await h.d.assignMerge(h.build);
  assert.equal(read(assignment.result_path).merge_checks.find((row) => row.repro).exit, 0);
  h.dock.setControl({ exec: [{ when: "node --test --test-reporter=tap tests/R-1.test.mjs", status: 1, stdout: "TAP version 13\nnot ok 1 - fixture\n1..1\n# tests 1\n# fail 1\n", report: FAILED_REPORT }] });
  const merged = await h.d.call("record_wave_merge", h.args);
  assert.equal(merged.all_checks_passed, false);
  assert.equal(h.reps()[0].merge.passed, false);
  assert.equal(on(h, "merge").class, "failed");
});

test("a container-judged reproduction's merge row is not run on the host; its container merge receipt decides it", async (t) => {
  const h = await fixed(t);
  await h.attest("", "FIXED");
  const assignment = await h.d.assignMerge(h.build);
  const row = read(assignment.result_path).merge_checks.find((r) => r.repro);
  assert.equal(row.container_only, true);
  assert.equal(row.host_skipped, "judged in the container");
  assert.equal(row.log, null, "wave-merge never ran the reproduction's command on the host");
  const merged = await h.d.call("record_wave_merge", h.args);
  assert.equal(merged.all_checks_passed, true);
  assert.equal(h.reps()[0].merge.passed, true);
  assert.equal(on(h, "merge").class, "passed");
});

test("P-9.4 a confirmed replacement takes over fix and merge checks", async (t) => {
  const h = await verified(t, block("R-1") + block("R-2"));
  await disposition(h, "R-2");
  await h.d.iterate(h.build, "T-1", fix);
  await h.attest("", "FIXED");
  await h.d.merge(h.build);
  assert.deepEqual(h.reps().map((rep) => rep.runs.map((row) => row.phase)), [["validate"], ["validate", "fix", "merge"]]);
});

test("P-1.2 reapproved recipe produces no credited fix receipt", async (t) => {
  const h = await verified(t);
  const { installRecipe, recipeFor } = await import("./helpers/realign.mjs");
  installRecipe(h.repo, h.stateDir, { recipe: recipeFor({ tools: [{ name: "node", argv: ["node", "--version"] }] }) });
  // If the lane's own host check passes, existing required-environment validation can refuse the record first.
  await h.d.iterate(h.build, "T-1", "echo '// host reproduction is still red' >> src/f.mjs");
  assert.equal(on(h, "fix").class, "unresolved");
  assert.equal(h.reps()[0].passed, null);
});

test("P-1.3 a passing fix receipt cannot credit a different head", async (t) => {
  const h = await fixed(t);
  const { creditFor, expectFor } = await import("../server/repro-container.mjs");
  const rep = h.reps()[0], entry = on(h, "fix");
  const store = { evidenceBytes: (_run, id) => id === entry.evidence_id ? fs.readFileSync(fileOf(h, entry)) : null };
  assert.equal(creditFor(h.state(), rep, expectFor(h.state(), "T-1", rep, { heads: entry.heads }, "fix", entry.attempt), store), null);
  assert.match(creditFor(h.state(), rep, expectFor(h.state(), "T-1", rep, { heads: { ".": "different" } }, "fix", entry.attempt), store), /head mismatch/);
});

test("P-3.4 a fix receipt cannot be reused on another attempt at the same head", async (t) => {
  const h = await fixed(t);
  const { creditFor, expectFor } = await import("../server/repro-container.mjs");
  const rep = h.reps()[0], entry = on(h, "fix");
  const store = { evidenceBytes: () => fs.readFileSync(fileOf(h, entry)) };
  const expect = expectFor(h.state(), "T-1", rep, { heads: entry.heads }, "fix", entry.attempt);
  assert.equal(creditFor(h.state(), rep, expect, store), null);
  assert.match(creditFor(h.state(), rep, { ...expect, attempt: { ...entry.attempt, attempt_id: "new-attempt" } }, store), /missing tracker receipt/);
});

test("P-3.5 a corrupted merge receipt causes the tracker to record the merge check failed", async (t) => {
  const h = await fixed(t);
  await h.attest("", "FIXED");
  const assign = await h.d.assignMerge(h.build);
  assert.equal(read(assign.result_path).merge_checks.find((row) => row.repro).exit, 0);
  const original = fs.readFileSync;
  let injected = 0;
  const mock = t.mock.method(fs, "readFileSync", (file, ...args) => {
    const bytes = original(file, ...args);
    if (Buffer.isBuffer(bytes) && /E-[0-9a-f]{32}\.json$/.test(String(file))) {
      const receipt = JSON.parse(bytes.toString());
      if (receipt.repro?.phase === "merge") { injected++; return Buffer.concat([bytes, Buffer.from(" ")]); }
    }
    return bytes;
  });
  let verdict;
  try { verdict = await h.d.call("record_wave_merge", h.args); } finally { mock.mock.restore(); }
  assert.equal(injected, 1);
  assert.equal(verdict.all_checks_passed, false);
  assert.match(verdict.failing.find((row) => row.cmd.includes("tests/R-1")).reason, /hash mismatch/);
});

test("P-3.6 a merge retry credits its fresh receipt on the same revision", async (t) => {
  const h = await fixed(t);
  await h.attest("", "FIXED");
  h.dock.setControl({ exec: [{ when: "node --test --test-reporter=tap tests/R-1.test.mjs", status: 1, stdout: "TAP version 13\nnot ok 1 - fixture\n1..1\n# tests 1\n# fail 1\n", report: FAILED_REPORT }] });
  await h.d.merge(h.build);
  const first = on(h, "merge");
  assert.equal(first.class, "failed");
  h.dock.setControl({});
  const retry = await h.d.call("retry_wave_verification", h.args);
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync("/bin/sh", ["-c", retry.command], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const merged = await h.d.call("record_wave_merge", h.args);
  const second = on(h, "merge");
  assert.equal(merged.all_checks_passed, true);
  assert.deepEqual(second.heads, first.heads);
  assert.notDeepEqual(second.attempt, first.attempt);
  assert.equal(second.class, "passed");
});
