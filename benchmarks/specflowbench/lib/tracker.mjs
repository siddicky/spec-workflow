// The real review-tracker, loaded from the frozen plugin copy.
//
// Runs use the tracker's host-check rules (setLegacyRules): the container receipts added in 1.26 need a deployable service,
// and the scenarios are libraries without one. Everything else is the shipped code: routing, lane worktrees, lane-iter,
// attestation, reproductions, wave-merge, the gate and close.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { materializeBase } from "./scenario.mjs";

export const PLUGIN = process.env.SFB_PLUGIN || "/opt/sfb/plugin";
export async function loadTracker(stateDir) {
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  const m = await import(pathToFileURL(path.join(PLUGIN, "review-tracker/server/review-tracker.mjs")).href);
  m.setLegacyRules(true);
  const call = (name, args = {}) => m.tools[name].run(args);
  // A review counts only when its structured line parses into the contract's shape.
  call.parseReview = (text) => { try { const r = m.extractStructuredReview(text); return r && Array.isArray(r.findings) ? r : null; } catch { return null; } };
  return call;
}
export const RUN_FLAGS = { reachability_rules: false, monotonic_gate: true, plan_adherence: false, setup_cmds: [], qa_mcp_servers: { playwright: null }, max_lanes: 2, light_gate_max_lines: 0 };

// Does the tracker accept this scenario's plan on its base tree? No model call.
export async function checkPlan(scenario) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sfb-plan-")));
  try {
    const repo = path.join(root, "repo");
    materializeBase(scenario, repo);
    const plan = path.join(root, `${scenario.id}.plan.md`);
    fs.copyFileSync(path.join(scenario.dir, "plan.md"), plan);
    const call = await loadTracker(path.join(root, "state"));
    const r = await call("preflight_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, ...RUN_FLAGS });
    return [...(r.problems ?? []).map((p) => `plan: ${typeof p === "string" ? p : JSON.stringify(p)}`), ...(r.warnings ?? []).filter((w) => !/TypeSafe|QA/i.test(String(w))).map((w) => `plan warning: ${typeof w === "string" ? w : JSON.stringify(w)}`)];
  } catch (e) { return [`plan: ${e.message}`]; } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
