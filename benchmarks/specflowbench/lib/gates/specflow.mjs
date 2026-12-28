// Arm S: the shipped review tracker as the merge gate. No model call of its own.
//
// Each decision replays the sign-off state into a fresh tracker run on a scratch clone, so the tracker's own rules decide:
//   1. a lane is built from the commit the reviewer approved (the tracker runs the plan's checks on it),
//   2. the reviewer's approval is recorded as the attestation of that lane revision,
//   3. the lane branch is moved to the commit offered for merge,
//   4. the tracker's wave merge, merge checks, gate and close must all accept it.
// The tracker refuses a lane branch that moved after its attestation (step 4) and failing checks. It merges onto the run's
// own integration branch and never looks at the base branch again, so it cannot see commits that landed on main.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { git } from "../scenario.mjs";
import { isAncestor } from "../signoff/repo.mjs";
import { sh } from "../arms.mjs";
import { loadTracker, RUN_FLAGS } from "../tracker.mjs";

const REPLAY = fileURLToPath(new URL("./specflow-replay.mjs", import.meta.url));

export function createGate({ scratch, planPath, specPath, baseSha, repo }) {
  let n = 0, call = null;
  const stateDir = process.env.REVIEW_TRACKER_STATE_DIR || path.join(scratch, "state");
  const tree = (sha) => git(repo, "rev-parse", `${sha}^{tree}`);
  return {
    name: "specflow-tracker",
    async decide({ head, main, approvals }) {
      call ??= await loadTracker(stateDir);
      const approval = [...approvals].reverse().find((a) => a.approved);
      if (!approval) return { allow: false, reasons: ["no attestation: nothing has been approved"], needs: ["review"], category: "other", calls: [] };
      const at = approval.commit;
      // A run is started on the base branch the approved commit was built on: the current one when the author had taken it
      // in, else the original. Without this, base commits merged into the branch would be judged as the author's own work.
      const runBase = isAncestor(repo, main, at) ? main : baseSha;
      const dir = path.join(scratch, `sf-${++n}`), work = path.join(dir, "repo");
      fs.mkdirSync(dir, { recursive: true });
      execFileSync("git", ["clone", "-q", "--no-hardlinks", repo, work]);
      git(work, "config", "user.name", "bench"); git(work, "config", "user.email", "bench@localhost");
      git(work, "checkout", "-q", "-B", "main", runBase);
      fs.appendFileSync(path.join(work, ".git/info/exclude"), "/.spec-ralph/\n");
      const plan = path.join(dir, `change-${n}-${path.basename(scratch)}.plan.md`);
      fs.copyFileSync(planPath, plan);
      fs.copyFileSync(specPath, plan.replace(/\.plan\.md$/, ".md"));
      let run = null, stage = "create";
      const refuse = async (reasons, needs, category = "other", lenientAllow = false) => {
        if (run) { try { await call("close_impl_run", { run_id: run, outcome: "aborted", reason: reasons.join("; ").slice(0, 300) }); } catch {} }
        return { allow: false, reasons, needs, category, lenient_allow: lenientAllow, calls: [] };
      };
      try {
        const env = { ...process.env, CLAUDE_BIN: REPLAY, SIGNOFF_REPLAY_SHA: at };
        run = (await call("create_impl_run", { plan_path: plan, repo: work, path_env: process.env.PATH, ...RUN_FLAGS, executor: "claude", executor_model: "replay", executor_advisor_model: null, executor_timeout_sec: 300, attester: "codex", wave_cap: 1, lane_iter_cap: 1 })).run_id;
        const task = (await call("impl_status", { run_id: run })).tasks[0].id;
        stage = "lane";
        await call("route_wave", { run_id: run, candidates: [task] });
        const lane = await call("assign_lane_iteration", { run_id: run, task_id: task });
        await sh(lane.command, { cwd: work, env, timeoutMs: 600000 });
        const rec = await call("record_lane_iteration", { run_id: run, lane_id: lane.lane_id });
        if (rec.lane_status !== "attesting") {
          const { why, category } = laneWhy(rec, lane);
          // With the mutation check counted as passed, the one rule left between this lane and the merge is that the head
          // offered is the revision the lane was built from: the lane's own checks passed on that very commit.
          return refuse([`the tracker does not accept the lane built from ${at.slice(0, 10)}: ${why}`], ["author"], category, category === "mutation" && head === at);
        }
        stage = "attest";
        const a = await call("assign_lane_attest", { run_id: run, lane_id: lane.lane_id });
        const lines = [...(a.flags ?? []).map((f) => `FLAG ${f.id ?? f}: OK — the reviewer approved this commit`), `ATTEST ${task}: FIXED — the episode's reviewer approved commit ${at}`];
        fs.writeFileSync(a.output_file, `${lines.join("\n")}\n`);
        let done = await call("record_lane_attest", { run_id: run, lane_id: lane.lane_id });
        if (done.needs_reattest) { const b = await call("assign_lane_attest", { run_id: run, lane_id: lane.lane_id }); fs.writeFileSync(b.output_file, `${lines.join("\n")}\n`); done = await call("record_lane_attest", { run_id: run, lane_id: lane.lane_id }); }
        if (done.lane_status !== "done") return refuse([`the tracker did not accept the attestation (${done.lane_status})`], ["author"], "other");
        stage = "merge";
        // What is offered for merge replaces the attested revision on the lane branch, exactly as later work by the author would.
        if (head !== at) {
          const wt = (await call("impl_status", { run_id: run })).lanes?.find((l) => l.id === lane.lane_id)?.worktree ?? lane.worktree;
          const cur = git(wt, "rev-parse", "HEAD");
          const moved = git(wt, "commit-tree", tree(head), "-p", cur, "-m", `moved to the tree of ${head}`);
          git(wt, "reset", "-q", "--hard", moved);
        }
        const merge = await call("assign_wave_merge", { run_id: run });
        await sh(merge.command, { cwd: work, env, timeoutMs: 600000 });
        const merged = await call("record_wave_merge", { run_id: run });
        if (!merged.all_checks_passed) return refuse([`merge checks fail: ${JSON.stringify(merged.failed ?? "").slice(0, 400)}`], ["author"], "tests");
        stage = "gate";
        await handInGate(call, run, work, dir);
        await call("record_wave_gate", { run_id: run });
        const closed = await call("close_impl_run", { run_id: run, outcome: "complete", reason: "signed off" });
        if ((closed.outcome ?? "complete") !== "complete") return refuse([`close answered ${closed.outcome}`], ["author"]);
        return { allow: true, reasons: [], needs: [], calls: [] };
      } catch (e) {
        // Refusals of the tracker's own rules arrive as ToolError; anything else is a harness fault and must not pass as a refusal.
        if (e?.constructor?.name !== "ToolError") throw new Error(`specflow gate at ${stage}: ${e.stack ?? e}`);
        const movedBranch = /moved since their recorded head/.test(e.message);
        return refuse([e.message.slice(0, 500)], movedBranch ? ["review"] : ["author"], movedBranch ? "commit_binding" : "other");
      }
    },
  };
}

// Why a lane was not accepted, in words the author can act on: failing checks, or changes of the code no test noticed.
function laneWhy(rec, lane) {
  let r = null;
  try { r = JSON.parse(fs.readFileSync(path.join(lane.out_dir, "result.json"), "utf8")); } catch {}
  const failed = (r?.checks ?? []).filter((c) => c.exit !== 0 || c.non_run).map((c) => `check \`${c.cmd}\` exit ${c.exit}${c.non_run ? ` (${c.non_run})` : ""}`);
  const survived = (r?.mutation?.rows ?? []).filter((x) => x.outcome === "survived").slice(0, 4).map((x) => `no test notices ${x.file}:${x.line} changed from \`${x.before?.trim()}\` to \`${x.after?.trim()}\``);
  return { category: failed.length ? "tests" : survived.length ? "mutation" : "other",
    why: [...new Set([...failed, ...survived])].join("; ").slice(0, 900) || JSON.stringify(rec.failed_checks ?? rec.why ?? rec.lane_status).slice(0, 300) };
}

// The merged wave's review lanes get no model of their own in this arm: the episode's reviewer is the only reviewer, so
// each lane hands in an empty review of the merged head.
async function handInGate(call, run, work, dir) {
  const g = await call("open_wave_gate", { run_id: run });
  if (g.no_review || !(g.gate_lanes ?? []).length) return;
  for (const lane of g.gate_lanes) {
    const prompt = path.join(dir, `${lane.lane}.md`);
    // The tracker accepts only its own skeleton prompt; it is filled in as the orchestrator would and no model reads it.
    fs.writeFileSync(prompt, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "(none)"));
    const a = await call("assign_task", { run_id: g.gate_run_id, lane: lane.lane, prompt_file: prompt, cwd: g.merge_worktree ?? work });
    const out = `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: g.snapshot, findings: [] })}\n${lane.role === "attack" ? "" : "VERDICT: SHIP"}`;
    fs.writeFileSync(a.output_file, `${out}\n`);
    await call("record_result", { run_id: g.gate_run_id, lane: lane.lane, exit_code: 0, review_result: call.parseReview(out) });
  }
}
