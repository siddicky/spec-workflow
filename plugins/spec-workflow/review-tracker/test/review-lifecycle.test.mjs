import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv, initGitRepo } from "./helpers/env.mjs";

const env = setupTestEnv("rt-review-");
after(env.cleanup);

const { tools, extractStructuredReview, checkLaneReview } = await import("../server/review-tracker.mjs");
const { reviewSkeleton, skeletonProblems, effortError, sentinel } = await import("../server/prompts.mjs");
const { SEV_RANK, defectViews, gateHolds, convergenceCount } = await import("../server/gate-model.mjs");

const call = (name, args) => tools[name].run(args);

const reviewOutput = (snap, findings, verdict = null) => {
  const must = findings.filter((f) => f.severity === "CRITICAL" || f.severity === "MAJOR").length;
  const v = verdict ?? (must > 0 ? `FIX-FIRST (${must} must-fix)` : "SHIP");
  return `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: snap, findings })}\nVERDICT: ${v}\n`;
};

const majorFinding = (id, extra = {}) => ({
  local_id: id,
  severity: "MAJOR",
  realism: "EXPECTED",
  description: `defect ${id}`,
  evidence: "src/app.mjs:1",
  fix: "fix it",
  scope_kind: "requirement",
  scope_ref: "AC-1",
  trigger: "routine input",
  consequence: "wrong output",
  ...extra,
});

describe("prompts and skeletons", () => {
  test("reviewSkeleton produces a sentinel and skeletonProblems flags missing/unfilled markers", () => {
    const sk = reviewSkeleton({ stage: "ralplan", role: "verify" });
    assert.ok(sk.includes(sentinel("verify")));
    assert.ok(skeletonProblems("plain prompt without sentinel", "verify").length > 0);
    assert.ok(skeletonProblems(sk, "verify").length > 0);
    const filled = sk.replace(/\{\{[A-Z_]+\}\}/g, "value");
    assert.deepEqual(skeletonProblems(filled, "verify"), []);
  });

  test("effortError accepts valid efforts and rejects invalid ones", () => {
    assert.equal(effortError("codex", "high"), null);
    assert.ok(typeof effortError("codex", "ultra-bogus-effort") === "string");
  });
});

describe("review lifecycle, consensus, and gate rules", () => {
  test("combo run: assign, record structured review, reconcile, adjudicate, attest, next_cycle, and close", async () => {
    const repo = initGitRepo(path.join(env.root, "combo-repo"), { "src/app.mjs": "export const run = () => 1;\n" });
    const snap1 = "1".repeat(64);
    const snap2 = "2".repeat(64);

    // Invalid lane rejected
    await assert.rejects(
      async () => await call("create_run", { name: "bad", lanes: ["nonexistent_vendor"], base_dir: repo.dir }),
      /invalid lane/i,
    );

    const run = await call("create_run", {
      name: "combo",
      mode: "combo",
      lanes: [
        "claude",
        { lane: "codex-blind", role: "discover" },
        { lane: "muse", role: "adversary" },
        { lane: "grok", role: "attack" },
      ],
      base_dir: repo.dir,
      snapshot: snap1,
      confirmation_scope: "full",
      cycle_cap: 2,
    });
    assert.match(run.run_id, /^r-/);

    for (const lane of ["claude", "codex-blind", "muse", "grok"]) {
      const pf = path.join(env.root, `p-${lane}.md`);
      fs.writeFileSync(pf, `review ${lane}`);
      const a = await call("assign_task", { run_id: run.run_id, lane, prompt_file: pf });
      const text =
        lane === "grok"
          ? `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: snap1, findings: [] })}\n`
          : reviewOutput(snap1, lane === "claude" ? [majorFinding("A")] : []);
      const extracted = extractStructuredReview(text);
      assert.ok(extracted);
      fs.writeFileSync(a.output_file, text);
      await call("record_result", { run_id: run.run_id, lane, exit_code: 0 });
    }

    const stats = await call("lane_stats", { run_id: run.run_id });
    assert.ok(stats.lanes);

    const f1 = await call("ledger_add", {
      run_id: run.run_id,
      lane: "claude",
      severity: "MAJOR",
      scope_kind: "requirement",
      scope_ref: "AC-1",
      trigger: "routine input",
      consequence: "wrong output",
      evidence: "src/app.mjs:1",
      description: "defect A",
    });

    await call("reconcile_review", {
      run_id: run.run_id,
      lane: "claude",
      resolutions: [{ local_id: "A", disposition: "new", finding_id: f1.id, evidence: "confirmed in src/app.mjs" }],
    });

    const got = await call("get_run", { run_id: run.run_id });
    assert.ok(got.findings.length >= 1);

    const f2 = await call("ledger_add", {
      run_id: run.run_id,
      lane: "muse",
      severity: "MAJOR",
      scope_kind: "requirement",
      scope_ref: "AC-1",
      trigger: "routine input",
      consequence: "wrong output",
      evidence: "src/app.mjs:1",
      description: "duplicate defect A",
    });
    await call("link_duplicate", { run_id: run.run_id, finding_id: f2.id, duplicate_of: f1.id, reason: "same root cause" });

    // Gate is held while adopted must-fix is unfixed
    const g1 = await call("gate_status", { run_id: run.run_id, snapshot: snap1 });
    assert.equal(g1.gate, "HELD");
    const next = await call("next_action", { run_id: run.run_id });
    assert.ok(next);

    // Fix and advance to cycle 2 (at cycle_cap=2)
    await call("adjudicate", { run_id: run.run_id, finding_id: f1.id, disposition: "ADOPTED", note: "fixed in snap2", cycle_fixed: 2 });
    await call("next_cycle", { run_id: run.run_id, snapshot: snap2, reason: "verify fix" });

    // Cycle cap prevents cycle 3
    await assert.rejects(
      async () => await call("next_cycle", { run_id: run.run_id, snapshot: "3".repeat(64), reason: "too many" }),
      /cycle_cap/i,
    );

    // Add lane dynamically and verify
    await call("add_lane", { run_id: run.run_id, lane: "codex-extra", role: "verify" });

    // Close run with residue (unattested fix) using force
    const closed = await call("close_run", { run_id: run.run_id, reason: "test done", force: true });
    assert.ok(closed.gate_at_close);

    const listed = await call("list_runs", {});
    assert.ok(listed.runs.some((r) => r.run_id === run.run_id));
  });

  test("plan-text repo skips runtime; code-bearing runtime repo requires user_decision for rejection", async () => {
    // Non-code repo (only docs/txt) -> runtime_skipped
    const docRepo = initGitRepo(path.join(env.root, "doc-only"), { "README.md": "plan text\n" });
    const docRun = await call("create_run", {
      name: "doc-plan",
      lanes: ["codex"],
      base_dir: docRepo.dir,
      snapshot: "a".repeat(64),
      confirmation_scope: "full",
      runtime: {},
    });
    const docState = await call("get_run", { run_id: docRun.run_id });
    assert.ok(docState.runtime_skipped && /no code/i.test(docState.runtime_skipped.reason));

    // Code-bearing repo -> rejection without receipt needs user_decision
    const codeRepo = initGitRepo(path.join(env.root, "code-esc"), { "src/app.mjs": "export const x = 1;\n" });
    const snap = "b".repeat(64);
    const codeRun = await call("create_run", {
      name: "code-esc",
      lanes: ["codex"],
      base_dir: codeRepo.dir,
      snapshot: snap,
      confirmation_scope: "full",
      cycle_cap: 3,
      runtime: {},
    });
    const pf = path.join(env.root, "p-esc.md");
    fs.writeFileSync(pf, "review");
    const a = await call("assign_task", { run_id: codeRun.run_id, lane: "codex", prompt_file: pf });
    fs.writeFileSync(a.output_file, reviewOutput(snap, [majorFinding("X")]));
    await call("record_result", { run_id: codeRun.run_id, lane: "codex", exit_code: 0 });

    await assert.rejects(
      async () =>
        await call("reconcile_review", {
          run_id: codeRun.run_id,
          lane: "codex",
          resolutions: [{ local_id: "X", disposition: "rejected", evidence: "looks fine" }],
        }),
      /OrbStack evidence|E- id/i,
    );

    await call("reconcile_review", {
      run_id: codeRun.run_id,
      lane: "codex",
      resolutions: [{ local_id: "X", disposition: "rejected", evidence: "out of scope", user_decision: "User ruled out of scope" }],
    });
    const gate = await call("gate_status", { run_id: codeRun.run_id, snapshot: snap });
    assert.equal(gate.escalated_rejections.length, 1);
    assert.equal(gate.escalated_rejections[0].id, "codex/X");
  });

  test("gate-model pure views and checkLaneReview helper", () => {
    assert.ok(SEV_RANK.CRITICAL > SEV_RANK.MAJOR);
    assert.equal(typeof convergenceCount, "function");
    const empty = { cycle: 1, findings: [], lanes: {}, review_targets: {} };
    assert.deepEqual(defectViews(empty), []);
    const holds = gateHolds(empty);
    assert.ok(holds && typeof holds === "object");

    const bad = checkLaneReview("not a review");
    assert.ok(!bad.ok);
  });
});
