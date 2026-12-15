import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { block, reproCode } from "./repro-build.mjs";
import { tmpRoot, makeRepo, createNewRulesBuild, drivers, read, write } from "./realign.mjs";
import { installVmapDocker } from "./verification-map-fixture.mjs";

const stateDir = process.env.REVIEW_TRACKER_STATE_DIR;
const STAKE = "A build must never stay blocked by reviewer findings that no container run can confirm";

export const FIX = "printf '%s\\n' 'export const value = 2;' > src/f.mjs";

export const contradictionFor = (ids) =>
  `recorded as PARTIAL: the verdict says FIXED but flag(s) ${(Array.isArray(ids) ? ids : [ids]).join(", ")} were left unanswered on the second attestation of this head`;

const planText = (stakes) => "# Fixture\n> Status: APPROVED by user on 2026-12-03\n\n" +
  (stakes ? `## Stakes\n\n- ${STAKE}\n\n` : "") +
  "## Steps\n\n### Step 1. Correct value\nDepends on: none\nFiles: ~src/f.mjs~\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] ~test -f src/f.mjs~ |\n".replaceAll("~", "\x60");

export async function build(t, { params = {}, stakes = false } = {}) {
  const root = tmpRoot("ki20-build-");
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const dock = installVmapDocker(root, {});
  t.after(() => {
    dock.restore();
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { tools } = await import("../../server/review-tracker.mjs");
  const d = drivers(tools);
  const repo = makeRepo(root, "repo", { stateDir, files: { "src/f.mjs": "export const value = 1;\n", "tests/existing.test.mjs": reproCode(1) } });
  const plan = path.join(root, "plan.md");
  write(plan, planText(stakes));
  const run = await createNewRulesBuild(tools, root, { repo, plan, plan_opts: { steps: 1 }, params: { repro_citations: false, monotonic_gate: true, ...params } });
  const args = { run_id: run.run_id };
  const state = () => read(run.state_file);
  const edit = (fn) => { const st = state(); fn(st); write(run.state_file, st); };
  await d.call("route_wave", { ...args, candidates: [{ task_id: "T-1" }] });
  const first = await d.iterate(run, "T-1", "echo '// first iteration' >> src/f.mjs");
  const laneId = first.lane.lane_id;
  const assign = () => d.call("assign_lane_attest", { ...args, lane_id: laneId });
  const record = () => d.call("record_lane_attest", { ...args, lane_id: laneId });
  const attest = async (body, stance = "PARTIAL") => {
    const at = await assign();
    write(at.output_file, body + `ATTEST T-1: ${stance} — fixture finding\n`);
    return { at, prompt: fs.readFileSync(at.prompt_file, "utf8"), result: await record() };
  };
  return {
    root, dock, d, run, args, state, edit, laneId, assign, record, attest,
    task: () => state().tasks[0],
    lane: () => state().lanes.find((l) => l.id === laneId),
    reps: () => state().tasks[0].repros ?? [],
    iterate: (cmd = "echo '// next iteration' >> src/f.mjs") => d.iterate(run, "T-1", cmd),
  };
}

export function injectFlag(h) {
  h.edit((st) => {
    const lane = st.lanes.find((l) => l.id === h.laneId);
    lane.facts ??= {};
    lane.facts.integrity_flags = {
      likely_weakened: [{ file: "tests/existing.test.mjs", why: "an assertion was loosened", source: "heuristic" }],
      test_disabled: [],
      unclear: [],
    };
  });
}

export async function setupIntegrityFlag(t, { params = {}, reviewRule = null } = {}) {
  const h = await build(t, { params });
  const first = await h.attest("");
  assert.equal(first.result.lane_status, "checking");
  const iter2 = await h.iterate();
  assert.equal(iter2.rec.lane_status, "attesting");
  injectFlag(h);
  if (reviewRule) h.edit((st) => { st.tasks[0].review_rule = reviewRule; });
  return h;
}

export async function setupReproFlag(t, { params = {}, mode = "edited", ids = ["R-1"] } = {}) {
  const h = await build(t, { params });
  const first = await h.attest(ids.map((id) => block(id)).join(""));
  assert.equal(first.result.lane_status, "checking");
  assert.deepEqual(h.reps().map((r) => [r.id, r.status]), ids.map((id) => [id, "verified"]));
  if (mode === "edited") {
    const editCmds = ids.map((id) => `echo '// import path fixed' >> tests/${id}.test.mjs`).join(" && ");
    const iter2 = await h.iterate(`${FIX} && ${editCmds}`);
    assert.equal(iter2.rec.lane_status, "attesting");
    for (const id of ids) {
      const rep = h.reps().find((r) => r.id === id);
      assert.equal(rep.passed?.head_sha, h.lane().last_head_sha);
      assert.equal(rep.runs.findLast((r) => r.phase === "fix")?.class, "passed");
      assert.deepEqual(rep.edits.map((e) => [e.kind, e.answered]), [["repro_edited", false]]);
    }
    return h;
  }
  if (mode === "deleted") {
    const delCmds = ids.map((id) => `rm tests/${id}.test.mjs`).join(" && ");
    const iter2 = await h.iterate(`${FIX} && ${delCmds}`);
    assert.equal(iter2.rec.lane_status, "checking");
    for (const id of ids) {
      const rep = h.reps().find((r) => r.id === id);
      assert.deepEqual(rep.edits.map((e) => [e.kind, e.answered]), [["repro_deleted", false]]);
    }
    const iter3 = await h.iterate("echo '// restored' >> src/f.mjs");
    assert.equal(iter3.rec.lane_status, "attesting");
    for (const id of ids) {
      const rep = h.reps().find((r) => r.id === id);
      assert.equal(rep.passed?.head_sha, h.lane().last_head_sha);
      assert.equal(rep.runs.findLast((r) => r.phase === "fix")?.class, "passed");
      assert.deepEqual(rep.edits.map((e) => [e.kind, e.answered]), [["repro_deleted", false]]);
    }
    return h;
  }
  throw new Error(`unknown repro flag mode: ${mode}`);
}
