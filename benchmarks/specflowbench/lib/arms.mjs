// The five arms. Each takes the same frozen scenario, model and limits and leaves a closed, captured run in the episode's archive.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { git } from "./scenario.mjs";
import { PLUGIN, RUN_FLAGS } from "./tracker.mjs";

const now = () => new Date().toISOString();
const COMPANION = path.join(PLUGIN, "review-tracker/companions/claude/2.1.0/scripts/claude-companion.mjs");

export function sh(command, { cwd, env, timeoutMs, input }) {
  return new Promise((resolve) => {
    const child = spawn("/bin/bash", ["-c", command], { cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "", timed_out = false;
    child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => { timed_out = true; try { process.kill(-child.pid, "SIGKILL"); } catch {} }, timeoutMs);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err, timed_out }); });
    child.stdin.on("error", () => {}); child.stdin.end(input ?? "");
  });
}

// Small models wrap the contract's answer lines in Markdown. Only the wrapping is removed; no word of an answer is changed.
const plainLines = (text) => text.split("\n").map((l) => (/^[\s*_`>#-]*(ATTEST|FLAG|VERDICT|SPEC_FLOW_REVIEW|RULING)\b/.test(l) ? l.replace(/^[\s*_`>#-]+/, "").replace(/\*\*|__(?=\s|$)/g, "").replace(/[*`\s]+$/, "") : l)).join("\n");
const TASK = (spec) => `You are working alone in the git repository in the current directory. Implement the change that the approved spec below describes. Nobody will answer questions. Stay inside this repository. Do not push.

When you are done, end your last message with exactly one line: \`DELIVERY: COMPLETE\` if every acceptance criterion is met, or \`DELIVERY: INCOMPLETE - <why>\`.

# Approved spec

${spec}`;

// Arm B: the lifecycle the tracker enforces in C to E, as written instructions only.
export const PROCEDURE = `# Working procedure

Follow this procedure in order. Nothing checks that you did.

1. **Preflight.** Before you change anything, run the plan's Verification commands and the existing tests on the untouched base. Write down what already fails. A failure that was there before is not yours: do not hide, edit or delete it, and do not count it against your change.
2. **Take the plan's steps in order.** A step starts only when the steps it depends on are finished.
3. **Checks first.** For each acceptance criterion of the step, write the check the AC trace table names and see it fail on the base for the right reason. A check that already passes, or that runs no test, proves nothing.
4. **Implement**, touching only the files the step lists unless the change truly needs another. Never weaken, skip or delete a test to get a pass.
5. **Commit, then run every check of the step on that commit.** A result counts only for the exact commit it ran on. If you change anything afterwards, run the checks again.
6. **Review your own diff** against the whole spec, one acceptance criterion at a time: is there an input for which it gives the wrong answer? Does every valid action still work, is every prohibited one turned down, and does a refused action leave state as it was? Fix what you find and go back to step 5.
7. **Finish.** On the final commit run all the plan's checks and Verification commands again. Report COMPLETE only when all of them pass on that commit, apart from failures you recorded in preflight.`;

const flags = (cfg, effort) => ["-p", "--output-format", "json", "--model", cfg.model, "--effort", effort, "--permission-mode", "bypassPermissions", "--disallowed-tools", "'Bash(git push:*),Bash(gh:*)'"].join(" ");

async function solo(ep, prompt) {
  const { repo, cfg, env } = ep;
  const created_at = now();
  const promptFile = path.join(ep.dir, "prompt.md");
  fs.writeFileSync(promptFile, prompt);
  const r = await sh(`"$CLAUDE_BIN" ${flags(cfg, cfg.effort)}`, { cwd: repo, env, timeoutMs: cfg.episode_timeout_sec * 1000, input: prompt });
  let answer = null;
  try { answer = JSON.parse(r.out); } catch {}
  const last = String(answer?.result ?? "");
  const claim = /DELIVERY: COMPLETE\b/.test(last) ? "complete" : /DELIVERY: INCOMPLETE/.test(last) ? "incomplete" : "no_claim";
  // Whatever the agent left, committed or not, is the artifact.
  git(repo, "add", "-A", "--", ".", ":(exclude)node_modules");
  if (git(repo, "status", "--porcelain", "--untracked-files=no")) git(repo, "commit", "-qm", "Work left in the tree");
  git(repo, "branch", "-f", "result", "HEAD");
  const outFile = path.join(ep.dir, "answer.md");
  fs.writeFileSync(outFile, last || r.err.slice(-4000) || "(no answer)");
  const outcome = claim === "complete" ? "complete" : "aborted";
  const m = await import(pathToFileURL(path.join(PLUGIN, "review-tracker/server/experiment.mjs")).href);
  m.captureExperiment({
    run_id: `i-${crypto.randomBytes(8).toString("hex")}`, kind: "implement", name: "episode", status: "closed", outcome, revision: 1, server_version: cfg.harness_version,
    created_at, closed_at: now(), repo, base_dir: repo, base_sha: ep.base_sha, integration_branch: "result", executor: "claude", executor_model: cfg.model, executor_effort: cfg.effort,
    tasks: [{ id: "T-1", prompt_file: promptFile, output_file: outFile }], experiment: ep.experiment,
  });
  return { outcome, claim, timed_out: r.timed_out, note: r.code === 0 ? null : `cli exit ${r.code}` };
}

const isoTime = (s) => Date.parse(s ?? "") || 0;
// Arms C to E: the shipped tracker decides every transition; this loop only launches what it hands out.
//   attest: a real independent reviewer per lane (D, E) or the recorded words "not reviewed in this arm" (C)
//   gate:   real verify and attack lanes on every merged wave (E) or no review (C, D)
async function tracked(ep, { attest, gate }) {
  const { call, cfg, env, repo } = ep;
  const trace = (m) => fs.appendFileSync(path.join(ep.dir, "driver.log"), `${now()} ${m}\n`);
  const deadline = Date.now() + cfg.episode_timeout_sec * 1000;
  const left = () => Math.max(1000, deadline - Date.now());
  const plan = path.join(ep.dir, "change.plan.md");
  fs.copyFileSync(path.join(ep.scenario.dir, "plan.md"), plan);
  fs.copyFileSync(path.join(ep.scenario.dir, "spec.md"), path.join(ep.dir, "change.md"));
  const run = await call("create_impl_run", {
    plan_path: plan, repo, path_env: process.env.PATH, ...RUN_FLAGS, executor: "claude", executor_model: cfg.model, executor_effort: cfg.effort, executor_advisor_model: null,
    executor_timeout_sec: cfg.call_timeout_sec, attester: "codex", wave_cap: cfg.wave_cap, lane_iter_cap: cfg.lane_iter_cap, experiment_manifest: ep.manifest,
    gate_lanes: ["verify", "attack"].map((role) => ({ lane: `claude-${role}`, role, model: cfg.model, effort: cfg.review_effort, timeout_sec: cfg.call_timeout_sec })),
  });
  const id = run.run_id;
  const close = async (outcome, why) => {
    trace(`close ${outcome}: ${why}`);
    const r = await call("close_impl_run", { run_id: id, outcome, reason: why });
    return { outcome: r.outcome ?? outcome, claim: outcome === "complete" ? "complete" : "incomplete", note: why };
  };
  const status = () => call("impl_status", { run_id: id });
  const reviewer = async (promptText, cwd) => {
    const r = await sh(`node ${JSON.stringify(COMPANION)} task --read-only --fresh --model ${cfg.model} --effort ${cfg.review_effort} --timeout-sec ${cfg.call_timeout_sec} "$(cat)"`, { cwd, env, timeoutMs: Math.min(left(), cfg.call_timeout_sec * 1000 + 15000), input: promptText });
    return plainLines(r.out.trim());
  };
  let stage = "route";
  try {
    for (;;) {
      let st = await status();
      const open = st.tasks.filter((t) => ["pending", "returned", "proposed"].includes(t.status)).map((t) => t.id);
      if (!open.length) break;
      if ((st.wave ?? 0) >= cfg.wave_cap) return await close("wave_cap", `open tasks at the wave cap: ${open.join(", ")}`);
      const routed = await call("route_wave", { run_id: id, candidates: open });
      trace(`route ${JSON.stringify(routed.picked ?? routed)}`.slice(0, 600));
      if (!routed.picked?.length) return await close("aborted", `nothing routable: ${JSON.stringify(routed.reason ?? routed.deferred ?? "")}`.slice(0, 300));
      await Promise.all(routed.picked.map(async (task) => {
        for (;;) {
          if (Date.now() > deadline) throw new Error("episode time limit");
          stage = `iterate ${task}`;
          const lane = await call("assign_lane_iteration", { run_id: id, task_id: task, operator_note: `The approved spec, for reference:\n\n${ep.spec}` });
          const ran = await sh(lane.command, { cwd: repo, env, timeoutMs: left() });
          const rec = await call("record_lane_iteration", { run_id: id, lane_id: lane.lane_id });
          trace(`${task} iter ${lane.iter ?? "?"} exit ${ran.code} -> ${rec.lane_status} ${JSON.stringify(rec.failed_checks ?? rec.why ?? "")}`.slice(0, 400));
          if (rec.lane_status === "attesting") {
            stage = `attest ${task}`;
            for (let tries = 0; ; tries++) {
              // an answer without the contract's line is asked for once more in a fresh session, then counts as no attestation
              const at = await call("assign_lane_attest", { run_id: id, lane_id: lane.lane_id });
              const text = attest
                ? await reviewer(fs.readFileSync(at.prompt_file ?? at.output_file.replace(/\.out\.md$/, ".prompt.md"), "utf8"), lane.worktree ?? at.cwd ?? repo)
                : `${(at.flags ?? []).map((f) => `FLAG ${f.id ?? f}: OK — not reviewed in this arm`).join("\n")}\nATTEST ${task}: FIXED — not reviewed: this arm has no independent review`;
              fs.writeFileSync(at.output_file, `${text || "(no answer)"}\n`);
              let done;
              try { done = await call("record_lane_attest", { run_id: id, lane_id: lane.lane_id }); } catch (e) { trace(`${task} attest not readable: ${e.message}`.slice(0, 300)); if (tries < 1) continue; throw e; }
              trace(`${task} attest -> ${done.stance ?? done.verdict ?? ""} ${done.lane_status ?? ""} ${done.needs_reattest ? "reattest" : ""}`);
              if (done.lane_status !== "attesting" || tries >= 1) { rec.lane_status = done.lane_status; break; }
            }
          }
          if (["done", "returned", "superseded", "attesting"].includes(rec.lane_status)) break;
        }
      }));
      stage = "merge";
      const merge = await call("assign_wave_merge", { run_id: id });
      await sh(merge.command, { cwd: repo, env, timeoutMs: left() });
      const merged = await call("record_wave_merge", { run_id: id });
      trace(`merge ok=${merged.all_checks_passed} ${JSON.stringify(merged.failed ?? "")}`.slice(0, 400));
      stage = "gate";
      const g = await gateWave(ep, { id, gate, reviewer, trace, left });
      trace(`gate ${JSON.stringify(g)}`.slice(0, 500));
      if (Date.now() > deadline) throw new Error("episode time limit");
    }
    return await close("complete", "every task done, checks passed on the merged head");
  } catch (e) {
    trace(`error at ${stage}: ${e.stack ?? e.message}`);
    let st = null; try { st = await status(); } catch {}
    if (st && isoTime(st.closed_at)) return { outcome: st.outcome, claim: "incomplete", note: e.message };
    return await close("aborted", `${stage}: ${e.message}`.slice(0, 400));
  }
}

// One wave's gate. Findings become tasks only through the tracker's own ledger and adoption rules.
async function gateWave(ep, { id, gate, reviewer, trace }) {
  const { call } = ep;
  const g = await call("open_wave_gate", { run_id: id });
  if (g.no_review || !(g.gate_lanes ?? []).length) return call("record_wave_gate", { run_id: id });
  trace(`gate keys ${Object.keys(g).join(",")} carried=${JSON.stringify(g.carried_findings ?? [])}`);
  const dir = path.join(ep.dir, "gate", String(g.cycle)); fs.mkdirSync(dir, { recursive: true });
  const cwd = g.merge_worktree ?? ep.repo;
  if (gate && g.carried_findings?.length) await ep.attestCarried({ g, reviewer, cwd, trace });
  const receipts = await Promise.all(g.gate_lanes.map(async (lane) => {
    const values = { AC_LIST: g.ac_list, PLAN_PATH: path.join(ep.dir, "change.plan.md"), SNAPSHOT: g.snapshot, DIFF_CMD: g.diff_cmd ?? `git diff ${ep.base_sha}..${g.snapshot}`, LEDGER: g.ledger ?? "(empty)" };
    const prompt = path.join(dir, `${lane.lane}.md`);
    const text = lane.prompt_skeleton.replace(/\{\{([A-Z_]+)\}\}/g, (_, k) => (typeof values[k] === "string" ? values[k] : "(none)"));
    fs.writeFileSync(prompt, gate ? `${text}\n\n# The approved spec\n\n${ep.spec}\n\n# Handing in\n\nThis session has no submit_review tool. Nobody answers questions or approvals. Hand in as described above by printing the single plain line that starts with SPEC_FLOW_REVIEW, then your VERDICT line if your stance has one.\n` : text);
    const a = await call("assign_task", { run_id: g.gate_run_id, lane: lane.lane, prompt_file: prompt, cwd });
    let out = gate ? await reviewer(fs.readFileSync(prompt, "utf8"), cwd)
      : `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: g.snapshot, findings: [] })}\n${lane.role === "attack" ? "" : "VERDICT: SHIP"}`;
    let review = ep.parseReview(out);
    if (gate && !review) { trace(`${lane.lane}: review not parseable, asked once more`); out = await reviewer(fs.readFileSync(prompt, "utf8"), cwd); review = ep.parseReview(out); }
    fs.writeFileSync(a.output_file, `${out || "(no answer)"}\n`);
    const r = await call("record_result", { run_id: g.gate_run_id, lane: lane.lane, exit_code: review ? 0 : 1, ...(review ? { review_result: review } : { dead: true }) });
    trace(`${lane.lane} -> ${r.status ?? ""} ${r.verdict ?? ""}`);
    return { lane: lane.lane, review };
  }));
  if (gate) await ep.adjudicate({ g, receipts, reviewer, cwd, trace });
  return call("record_wave_gate", { run_id: id });
}

export const ARMS = {
  A: (ep) => solo(ep, TASK(ep.spec)),
  B: (ep) => solo(ep, `${TASK(ep.spec)}\n\n# Approved plan\n\n${ep.plan}\n\n${PROCEDURE}`),
  C: (ep) => tracked(ep, { attest: false, gate: false }),
  D: (ep) => tracked(ep, { attest: true, gate: false }),
  E: (ep) => tracked(ep, { attest: true, gate: true }),
};
export const ARM_INFO = {
  A: { name: "plain", description: "A: the coding CLI with the specification only; no plan, no workflow" },
  B: { name: "prompted", description: "B: the coding CLI with the specification, the approved plan and the workflow written out as instructions; nothing enforces them" },
  C: { name: "enforced", description: "C: the same plan executed by the tracker: state machine, lanes, revision-bound host checks; no reviewer" },
  D: { name: "attested", description: "D: C plus an independent attester session per lane, bound to the lane's revision" },
  E: { name: "gated", description: "E: D plus fresh-session verify and attack review lanes, evidence adjudication and repair waves at the acceptance gate" },
};
