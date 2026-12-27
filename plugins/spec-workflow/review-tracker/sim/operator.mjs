// A protocol-following operator. It knows what skills/spec-ralph prescribes and what the tracker tells it: impl_status next /
// next_actions, next_action of the gate run, a refusal's nextAction and text. It decides nothing from the tracker's state file (read only for what a
// prompt file would tell a worker, and for coverage and invariants). When a call it
// was told to make is refused, that is recorded as a refused hint, and it recovers only by what the refusal says, by repairing the
// environment, or by a documented operator decision. When nothing of that is left, the build is stuck.
import fs from "node:fs";
import path from "node:path";
import { rngOf } from "./rng.mjs";
import { FAULTS } from "./faults.mjs";
import { write, withBrokenWrites } from "./world.mjs";
import { checkInvariants, abstractState, transitionsBetween } from "./invariants.mjs";

const clip = (t, n = 300) => String(t ?? "").replace(/\s+/g, " ").slice(0, n);
// a refusal without its ids, hashes and paths: what the coverage and the triage group by
export const signature = (text) => clip(text, 400)
  .replace(/\/[^\s"'`,;)]+/g, "<path>").replace(/\b[0-9a-f]{7,64}\b/g, "<sha>").replace(/\b[ri]-[0-9a-f-]{30,}\b/g, "<run>").replace(/\bE-<sha>|\bE-[0-9a-f]+/g, "<E>")
  .replace(/\b(L|T|F|A|AC|R|J|N)-\d+\b/g, "$1-n").replace(/\b\d+\b/g, "n").slice(0, 160);

export class Operator {
  constructor(world, { maxCalls = 420, log = null } = {}) {
    this.w = world;
    this.sc = world.sc;
    this.maxCalls = maxCalls;
    this.trace = [];
    this.rng = rngOf(this.sc.seed, `operator:${this.sc.profile}`);
    this.refusedHints = [];
    this.crashes = [];
    this.broken = [];
    this.returns = {};
    this.decisions = [];
    this.stats = { calls: 0, refused: 0, ok: {}, tried: {} };
    this.coverage = new Set();
    this.transitions = new Set();
    this.log = log;
    this.memory = { attests: {}, merges: new Set(), lanes: {} };
    this.failures = new Map();
  }

  get runId() { return this.w.runId; }

  // One tool call. -> { ok, value } or { ok: false, error, message, kind: refused | crash | killed | env }
  async call(tool, args, { hint = null, deviant = false, act = false } = {}) {
    if (!act) await this.acts(tool);
    const { acting, arm } = act ? { arm() {} } : this.w.before(tool);
    await arm();
    if (++this.stats.calls > this.maxCalls) throw new BudgetError();
    const before = this.w.stateFile ? this.snapshot() : null;
    this.stats.tried[tool] = (this.stats.tried[tool] ?? 0) + 1;
    const entry = { n: this.trace.length + 1, tool, args: slim(args), ...(deviant ? { deviant: true } : {}), ...(hint ? { hint: clip(hint, 160) } : {}), ...(acting ? { fault: acting.kind } : {}) };
    this.trace.push(entry);
    let out;
    const t0 = performance.now();
    const run = async () => this.w.tools[tool].run(structuredClone(args));
    try {
      if (!this.w.tools[tool]) throw Object.assign(new Error(`unknown tool ${tool}`), { unknownTool: true });
      const io = acting && FAULTS[acting.kind].io;
      if (io) {
        const r = await withBrokenWrites(io, rngOf(this.sc.seed, `io:${acting.i}`).int(0, 3), [this.w.root], run);
        if (io === "kill" && r.struck) { await this.w.restart(); out = { ok: false, kind: "killed", message: "the tracker process was killed in this call" }; }
        else if (r.error && r.struck && r.error?.constructor?.name !== "ToolError") out = { ok: false, kind: "env", message: r.error.message };
        else if (r.error) throw r.error;
        else out = { ok: true, value: r.value };
      } else out = { ok: true, value: await run() };
    } catch (error) {
      const refused = error?.constructor?.name === "ToolError";
      out = { ok: false, kind: refused ? "refused" : "crash", error, message: String(error?.message ?? error), nextAction: error?.nextAction ?? null };
      if (!refused) this.crashes.push({ n: entry.n, tool, args: slim(args), message: clip(out.message), stack: String(error?.stack ?? "").split("\n").slice(1, 5).map((l) => l.trim()) });
      else this.stats.refused++;
    }
    entry.ms = Math.round(performance.now() - t0);
    entry.out = out.ok ? "ok" : out.kind;
    if (!out.ok) entry.message = clip(out.message, 500);
    if (out.ok) this.stats.ok[tool] = (this.stats.ok[tool] ?? 0) + 1;
    if (hint && !out.ok && out.kind === "refused") {
      const row = { n: entry.n, tool, args: slim(args), hint: clip(hint, 240), message: clip(out.message, 400), cause: this.causeOf(tool, args, out), recovered: false };
      this.refusedHints.push(row);
      this.lastRefusedHint = row;
    }
    if (this.w.stateFile) {
      const after = this.snapshot();
      this.coverage.add(`${tool}|${out.ok ? "ok" : signature(out.message)}|${abstractState(before)}`);
      for (const t of transitionsBetween(before, after)) this.transitions.add(`${tool}: ${t}`);
      for (const b of checkInvariants(this.w, before, after, { tool, ok: out.ok })) if (!this.broken.some((x) => x.what === b)) { this.broken.push({ n: entry.n, tool, what: b }); entry.broken = b; }
    }
    this.log?.(entry);
    return out;
  }
  // the scenario's own calls (sim/directed.mjs), made just before the nth call of a tool
  async acts(tool) {
    const n = (this.actCount ??= {})[tool] = (this.actCount[tool] ?? 0) + 1;
    for (const a of (this.sc.acts ?? []).filter((x) => x.before === tool && x.nth === n)) {
      if (a.world) { await this.w[a.world](); this.trace.push({ n: this.trace.length + 1, launch: `world: ${a.world}`, out: "done" }); continue; }
      if (a.restart) { await this.w.restart(); continue; }
      const patch = a.create ?? a.preflight;
      const [name, args] = patch ? [a.create ? "create_impl_run" : "preflight_impl_run", { ...(await this.w.createParams()), ...patch }] : a.call;
      const r = await this.call(name, this.fill(args), { deviant: true, act: true });
      if (r.ok && r.value?.command) await this.runWorker(name, r.value);
      if (this.w.stateFile && r.ok) { const st = await this.w.tools.impl_status.run({ run_id: this.runId }); this.st = st; }
    }
  }
  fill(v) {
    if (Array.isArray(v)) return v.map((x) => this.fill(x));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, this.fill(x)]));
    if (typeof v !== "string" || !v.includes("$")) return v;
    const s = this.w.stateFile ? this.snapshot() : null;
    const values = {
      $mergeHead: () => s?.waves.at(-1)?.merge?.head_sha, $run: () => this.runId, $gate: () => s?.gate_run_id, $rev: () => s?.revision, $head: () => this.w.headOf(), $lane: () => s?.lanes.at(-1)?.id,
      $incident: () => s?.remote_incidents?.at(-1)?.id, $change: () => s?.contract_changes?.at(-1)?.id, $root: () => this.w.root, $repo: () => this.w.repos[this.w.aliases[0]], $readme: () => `${this.w.repos[this.w.aliases[0]]}/README.md`,
      $otherPlan: () => this.w.planVariant("other"), $singlePlan: () => this.w.planVariant("single"), $ghostPlan: () => this.w.planVariant("ghost"),
    };
    const key = Object.keys(values).find((k) => v === k || v.startsWith(`${k}/`));
    if (!key) return v;
    const got = values[key]();
    return v === key ? got ?? v : got + v.slice(key.length);
  }
  async runWorker(tool, value) {
    if (tool === "assign_lane_iteration") { const ex = this.w.executorScript(this.fullTask(value.task_id)); await this.launch("lane", value.command, { env: ex.env, what: `${value.task_id}: ${ex.what}`, resultPath: path.join(value.out_dir, "result.json") }); }
    else if (["retry_wave_verification", "assign_wave_merge"].includes(tool)) { this.memory.merges.add(value.out_dir ?? path.dirname(value.result_path ?? "")); await this.launch("merge", value.command, { resultPath: value.result_path }); }
    else if (tool === "rerun_lane_checks") await this.launch("lane", value.command, { what: "checks only" });
  }

  // why a hinted call was refused, by what the simulator itself did: a worker that answered badly, a fault that struck, or neither.
  // Only the last is a hint that was not true.
  causeOf(tool, args, out) {
    const struckNow = this.w.struckCount();
    const struck = struckNow > (this.struckSeen ?? 0);
    this.struckSeen = struckNow;
    if (struck || this.w.active.length) return "fault";
    const attest = this.memory.lastAttest?.[args.lane_id];
    if (tool === "record_lane_attest" && ["malformed", "no_output"].includes(attest)) return "worker";
    if (this.lastLaunch?.killed) return "fault";
    if (/did not verify|verification blocked|finished as contradicted/i.test(out.message)) return "worker"; // the code a worker left fails its check
    return "tracker";
  }
  // for the coverage and the invariants only, never for a decision
  snapshot() { try { return JSON.parse(fs.readFileSync(this.w.stateFile, "utf8")); } catch { return null; } }

  async launch(kind, command, opts = {}) {
    const { acting, arm } = this.w.before(`launch_${kind}`);
    await arm();
    const mode = acting ? FAULTS[acting.kind].launch : null;
    const entry = { n: this.trace.length + 1, launch: kind, ...(opts.what ? { worker: opts.what } : {}), ...(mode ? { fault: acting.kind } : {}) };
    this.trace.push(entry);
    const t0 = performance.now();
    const r = await this.w.launch(command, { env: opts.env, mode, resultPath: opts.resultPath });
    entry.ms = Math.round(performance.now() - t0);
    this.lastLaunch = { killed: Boolean(mode) };
    entry.out = r.signal ? `killed ${r.signal}` : `exit ${r.code}`;
    this.log?.(entry);
    return r;
  }

  // ---- creation

  async create() {
    const params = await this.w.createParams();
    for (let tries = 0; ; tries++) {
      const pre = await this.call("preflight_impl_run", params);
      if (pre.ok && pre.value.ready) {
        const made = await this.call("create_impl_run", params);
        if (made.ok) {
          this.w.runId = made.value.run_id;
          this.w.stateFile = made.value.state_file ?? made.value.tracker_file;
          this.created = made.value;
          return true;
        }
        this.createProblem = made.message;
      } else this.createProblem = pre.ok ? clip(JSON.stringify([...(pre.value.problems ?? []), ...(pre.value.environment ?? []).filter((e) => !e.ok), ...(pre.value.verification ?? []).filter((e) => e.ok === false)]), 900) : pre.message;
      const fixed = await this.w.repair(this.createProblem, { investigate: tries > 0 });
      if (tries >= 3 || (!fixed.length && tries >= 1)) return false;
    }
  }

  // ---- the loop

  async drive() {
    try {
      if (!(await this.create())) return this.end("not_created", this.createProblem);
      for (;;) {
        const st = await this.status();
        if (!st) return this.end("stuck", "impl_status is refused");
        if (st.status === "closed") return this.end(st.outcome === "aborted" ? this.abortClass ?? "aborted" : st.outcome, this.abortReason ?? null);
        if (this.sc.deviation && this.rng.chance(this.sc.deviation)) await this.deviate(st);
        const moved = await this.round(st);
        if (moved) this.idle = 0;
        else if ((this.idle = (this.idle ?? 0) + 1) < 2) continue; // the status is read once more: the step may have been stale
        else {
          // nothing the tracker, the skill or a repair offers is accepted: the way out is the abort
          this.abortClass ??= "stuck";
          this.abortReason ??= clip(this.lastProblem ?? st.next?.[0] ?? "no next step", 500);
          const closed = await this.call("close_impl_run", { run_id: this.runId, outcome: "aborted", reason: `simulator: ${this.abortReason}` });
          if (!closed.ok) return this.end("stuck", `even the abort is refused: ${closed.message}`);
        }
      }
    } catch (error) {
      if (error instanceof BudgetError) return this.end("loop", clip(this.lastProblem ?? "the call budget ran out", 500));
      return this.end("simulator_error", String(error?.stack ?? error).slice(0, 900));
    }
  }
  end(outcome, why) { this.outcome = outcome; this.why = why; return outcome; }

  async status() {
    for (let i = 0; i < 3; i++) { const r = await this.call("impl_status", { run_id: this.runId }); if (r.ok) return r.value; this.lastProblem = `impl_status: ${r.message}`; }
    return null;
  }

  // One round: what next_actions says. -> true when a call was accepted (the state is asked again)
  async round(st) {
    const actions = st.next_actions ?? [];
    this.st = st;
    if (!actions.length) return this.withoutAction(st);
    // every lane of the wave at once
    const lanes = actions.filter((a) => a.tool === "assign_lane_iteration" && !/fix the cause/.test(a.why));
    if (actions[0].tool === "assign_lane_iteration" && lanes.length) {
      const jobs = [];
      let any = false;
      for (const a of lanes) { const j = await this.assignLane(st, a); if (j) { any = true; if (j !== true) jobs.push(j); } }
      await Promise.all(jobs.map((j) => j()));
      if (any) return true;
      return this.fallback(st, actions[0]);
    }
    for (const a of actions) {
      if (await this.take(st, a)) return true;
      if (this.outcome) return false;
    }
    return this.fallback(st, actions[0]);
  }

  async take(st, a) {
    const args = a.args;
    const why = a.why ?? "";
    if (/fix the cause/.test(why)) await this.investigate(why);
    for (const e of a.runtime_evidence ?? []) await this.manualReceipt(e.deployment.args, e.before.args.claim);
    switch (a.tool) {
      case "assign_lane_iteration": { const j = await this.assignLane(st, a); if (typeof j === "function") await j(); return Boolean(j); }
      case "assign_lane_attest": return this.assignAttest(args.lane_id, why);
      case "record_lane_attest": {
        const lane = st.lanes.find((l) => l.id === args.lane_id);
        // an attestation this session does not know (a restart, a killed call): its worker is started from the status row
        if (lane?.attest?.output_file && !this.memory.attests[lane.attest.output_file]) await this.attest(lane, lane.attest);
        return this.act(a);
      }
      case "assign_wave_merge": return this.merge("assign_wave_merge", a);
      case "retry_wave_verification": return this.merge("retry_wave_verification", a);
      case "record_wave_merge": {
        const m = st.waves.at(-1)?.merge_assigned;
        if (m && !this.memory.merges.has(m.out_dir)) { this.memory.merges.add(m.out_dir); await this.launch("merge", m.command, { resultPath: m.result_path }); }
        return this.act(a);
      }
      case "open_wave_gate": return this.gate(a);
      case "record_wave_gate": return this.gate(a);
      case "route_wave": return this.route(st, a);
      case "answer_plan_hold": return this.answerHold(a);
      case "resolve_remote_hold": return this.remoteHold(st, a);
      case "close_impl_run": {
        if (args.outcome === "aborted") { this.abortClass = "aborted_by_tracker"; this.abortReason = clip(why, 500); }
        return this.act(a);
      }
      case "approve_contract_change": this.decide("contract change approved"); return this.act(a, { ...args, reason: "the operator agrees with the new words", decision_ref: `D-${this.decisions.length}` });
      case "reset_lane": return this.act(a, { ...args, reason: "the iteration cannot be recorded" });
      case "resolve_task": this.decide(`resolve_task ${args.task_id} ${args.resolution}`); return this.act(a, { ...args, reason: "the operator drops it: no open task can start" });
      case "unpause_impl_run": this.decide("unpause"); return this.act(a);
      default: return this.act(a);
    }
  }
  // "fix the cause": the operator reads the check's output that the status row or the merge record holds, then looks further
  async investigate(why) { const m = this.st?.waves?.at(-1)?.merge; await this.w.repair(`${why} ${JSON.stringify(m?.failing ?? "")} ${JSON.stringify(m ?? "")}`, { investigate: true }); }
  decide(what) { this.decisions.push(what); }

  // the operator went on only by knowing more than the tracker said
  gap(what) { (this.gaps ??= []).push({ n: this.trace.length, what }); }

  // make a hinted call; on a refusal do what the refusal says, once per kind of refusal and step
  async act(a, args = a.args) {
    const r = await this.call(a.tool, args, { hint: a.why || a.tool });
    if (r.ok) { this.settled(a.tool); return r.value ?? true; }
    return this.recover(a.tool, args, r);
  }
  settled(tool) { for (const k of [...this.failures.keys()]) if (k.startsWith(`${tool}|`)) this.failures.delete(k); if (this.lastRefusedHint) { this.lastRefusedHint.recovered = true; this.lastRefusedHint = null; } }

  // -> truthy when a call that changes something was accepted
  async recover(tool, args, r) {
    this.lastProblem = `${tool}: ${r.message}`;
    this.refusedCall = { tool, args };
    if (r.kind === "killed") return true; // a new session reads the status again
    if (r.kind === "env") return true; // the disk has room again: the same call
    if (r.kind === "crash") { const k = `${tool}|crash`; const n = (this.failures.get(k) ?? 0) + 1; this.failures.set(k, n); if (n === 1) { await this.w.repair(r.message); return true; } return false; }
    const key = `${tool}|${signature(r.message)}`;
    const n = (this.failures.get(key) ?? 0) + 1;
    this.failures.set(key, n);
    if (n > 4) return false;
    const msg = r.message;
    const run_id = args.run_id ?? this.runId;
    const ok = async (t, p) => { const x = await this.call(t, p); if (!x.ok) this.lastProblem = `${t} (named by the refusal of ${tool}): ${x.message}`; return x.ok ? x.value ?? true : false; };
    // 1. the structured next action
    const steps = [r.nextAction].flat().filter((x) => x?.tool);
    const checks = steps.filter((x) => x.tool === "run_claim_check");
    if (checks.length && n <= 2) {
      const lane_id = steps.find((x) => x.tool === "start_deployment")?.args?.lane_id ?? (tool === "record_lane_iteration" || tool === "record_lane_attest" ? args.lane_id : undefined);
      if (n === 2) await this.w.repair(msg, { investigate: true });
      let all = true;
      for (const c of checks) all = (await this.manualReceipt({ run_id: c.args.run_id, ...(lane_id ? { lane_id } : {}) }, c.args.claim)) && all;
      if (all) return true;
    }
    // 2. what the text names
    if (tool === "record_lane_attest" && /re-assign|assign_lane_attest again|output not found/.test(msg)) return this.assignAttest(args.lane_id, null);
    const reset = msg.match(/reset_lane (L-\d+)/);
    if (reset && n <= 2) return ok("reset_lane", { run_id: this.runId, lane_id: reset[1], reason: "named by the refusal" });
    if (tool === "record_wave_merge" && /wave-merge failed|wave-merge result|stale result|re-assign the wave merge/.test(msg)) { await this.w.repair(msg, { investigate: n > 1 }); return this.merge("assign_wave_merge", null); }
    if (/retry_wave_verification/.test(msg) && tool !== "retry_wave_verification") return this.merge("retry_wave_verification", null);
    if (/unpause_impl_run/.test(msg)) { this.decide("unpause"); return ok("unpause_impl_run", { run_id: this.runId }); }
    if (/restore it in /.test(msg) && this.w.restoreSpec() !== false) { this.decide("spec restored"); return true; }
    // 3. the machine: a refusal that comes from the environment is repaired once and the call made again
    if ((await this.w.repair(msg, { investigate: n > 1 })).length) return true;
    // nothing was found broken: a flake is over by now, so the call is made once more as it is
    if (n === 1) return true;
    // 4. the record of a lane that cannot be recorded: the skill's interrupted-lane rule (reset, dispatch again)
    if (tool === "record_lane_iteration" && n >= 2) return ok("reset_lane", { run_id, lane_id: args.lane_id, reason: "its result cannot be recorded" });
    return false;
  }

  // The first hint and everything it led to was refused. What the skill still allows: an environment repair, then a decision.
  async fallback(st, a) {
    if ((await this.w.repair(this.lastProblem, { investigate: true })).length) return true;
    const stuckTask = (st.tasks ?? []).find((t) => t.status === "returned");
    if (stuckTask && !this.decisions.includes(`waive ${stuckTask.id}`)) {
      this.decide(`waive ${stuckTask.id}`);
      const r = await this.call("resolve_task", { run_id: this.runId, task_id: stuckTask.id, resolution: "waived", reason: "the operator drops it: it cannot be finished here" });
      if (r.ok) return true;
    }
    return false;
  }

  async withoutAction(st) {
    // a hint that only says to wait: the worker this session started has ended (launch waits for it), so ask again, then use the
    // interrupted-lane rule
    if (/restore it in /.test(String(st.next?.[0])) && this.w.restoreSpec() !== false) { this.decide("spec restored"); return true; }
    if (/restore it in /.test(String(st.next?.[0])) && this.refusedCall) {
      // the spec is restored and the status still says to restore it: only a call that reads the spec again finds out, and no
      // text names one. The operator knows which call was refused, and makes it again.
      this.gap("a restored contract change still blocks in impl_status, and no call is named that reads the spec again");
      const { tool, args } = this.refusedCall;
      this.refusedCall = null;
      if (["assign_wave_merge", "retry_wave_verification"].includes(tool)) return this.merge(tool, null);
      return (await this.call(tool, args)).ok;
    }
    const m = String(st.next?.[0] ?? "").match(/^wait for (L-\d+)/);
    if (!m) { this.lastProblem = `no next action: ${clip(st.next?.[0])}`; return false; }
    const r = await this.call("reset_lane", { run_id: this.runId, lane_id: m[1], reason: "its process is gone" });
    if (!r.ok) this.lastProblem = `reset_lane: ${r.message}`;
    return r.ok;
  }

  // ---- lanes

  // -> false, or a function that runs the lane's command
  async assignLane(st, a) {
    const task = st.tasks.find((t) => t.id === a.args.task_id);
    const replan = (st.replan ?? []).some((r) => r.task === a.args.task_id);
    const args = { ...a.args, ...(replan ? { operator_note: "Rule: the last line of a file is never lost. Audit every writer." } : {}) };
    const r = await this.call(a.tool, args, { hint: a.why });
    if (!r.ok) return this.recover(a.tool, args, r);
    this.settled(a.tool);
    const lane = r.value;
    if (!lane.command) return true;
    const full = this.fullTask(task.id);
    const ex = this.w.executorScript(full);
    this.memory.lanes[lane.lane_id] = { worktree: lane.worktree };
    return () => this.launch("lane", lane.command, { env: ex.env, what: `${task.id}: ${ex.what}`, resultPath: path.join(lane.out_dir, "result.json") });
  }
  // what the lane's prompt would tell the executor about its task (its text is not in impl_status)
  fullTask(id) { return this.snapshot().tasks.find((t) => t.id === id); }

  async assignAttest(lane_id, hint) {
    const args = { run_id: this.runId, lane_id };
    const r = await this.call("assign_lane_attest", args, { hint });
    if (!r.ok) return this.recover("assign_lane_attest", args, r);
    this.settled("assign_lane_attest");
    await this.attest(this.st.lanes.find((l) => l.id === lane_id), r.value);
    return true;
  }
  async attest(lane, at) {
    const task = this.fullTask(lane.task_id);
    const full = this.snapshot().lanes.find((l) => l.id === lane.id);
    const said = this.w.attesterAnswer(task, full, at);
    this.memory.attests[at.output_file] = said.what;
    (this.memory.lastAttest ??= {})[lane.id] = said.what;
    this.trace.push({ n: this.trace.length + 1, launch: "attester", worker: `${task.id}: ${said.what}${said.flaw ? " (flaw there)" : ""}`, out: "done" });
  }

  async answerHold(a) {
    const answer = this.rng.weighted({ back_to_plan: 60, accept_deviation: 30, return_task: 10 });
    this.decide(`hold: ${answer}`);
    return this.act(a, { ...a.args, answer, reason: "the operator's words", decision_ref: `D-${this.decisions.length}` });
  }

  // ---- receipts taken by hand

  async manualReceipt(where, claim) {
    // a task the build added has no command of the plan's: the operator shows the repo's suite for it
    const def = this.w.definitions[claim] ?? this.findingDefinition(claim, where.run_id) ?? (/^T-\d+$/.test(claim) ? this.w.echoing("sh scripts/suite.sh", claim, this.fullTask(claim)?.repo ?? this.sc.repos?.[0]) : null);
    if (!def) { this.lastProblem = `no command is known for the claim ${claim}`; return false; }
    const d = await this.deployment(where);
    if (!d) return false;
    const r = await this.call("run_claim_check", { run_id: where.run_id, deployment_id: d, claim, verdict: "verified", service: def.service, argv: def.argv, expected: def.expected, observation: def.observation });
    if (!r.ok) this.lastProblem = `run_claim_check ${claim}: ${r.message}`;
    return r.ok && r.value.outcome === "verified" ? r.value.evidence_id : false;
  }
  async deployment(where) {
    for (let i = 0; i < 4; i++) {
      const r = await this.call("start_deployment", where);
      if (r.ok && r.value.deployment_id) return r.value.deployment_id;
      this.lastProblem = `start_deployment: ${r.message}`;
      if (!(await this.w.repair(this.lastProblem, { investigate: i > 0 })).length && i > 0) break;
    }
    return null;
  }
  findingDefinition(claim) {
    const text = this.findings?.[claim];
    const c = text && this.w.findingCheck(text);
    return c ? { ...c, expected: "flaw: absent", observation: `${claim} is fixed` } : null;
  }

  // ---- the merge

  async merge(tool, a) {
    const args = { run_id: this.runId };
    if (a && /fix the cause/.test(a.why)) await this.investigate(a.why);
    const r = await this.call(tool, args, a ? { hint: a.why } : {});
    if (!r.ok) return a ? this.recover(tool, args, r) : ((this.lastProblem = `${tool}: ${r.message}`), false);
    this.settled(tool);
    if (r.value.command) {
      this.memory.merges.add(r.value.out_dir ?? path.dirname(r.value.result_path ?? ""));
      await this.launch("merge", r.value.command, { resultPath: r.value.result_path ?? null });
    }
    return true;
  }

  // ---- routing

  async route(st, a) {
    // tasks the lanes gave back: route again, or decide what the note says
    for (const t of st.tasks.filter((x) => x.status === "returned")) {
      const lane = st.lanes.filter((l) => l.task_id === t.id).at(-1);
      const key = `${t.id}:${lane?.id}`;
      if (this.returns[key]) continue;
      this.returns[key] = true;
      this.returns[t.id] = (this.returns[t.id] ?? 0) + 1;
      if (this.onBase(t)) {
        this.decide(`${t.id} on_base`);
        const r = await this.call("resolve_task", { run_id: this.runId, task_id: t.id, resolution: "on_base", reason: "the step is on the base: its check passes there" });
        if (r.ok) return true;
      } else if (this.returns[t.id] >= 3) {
        this.decide(`accept or waive ${t.id}`);
        const ok = await this.call("resolve_task", { run_id: this.runId, task_id: t.id, resolution: "accepted", reason: "the operator accepts it as it stands" });
        if (ok.ok) return true;
        const w = await this.call("resolve_task", { run_id: this.runId, task_id: t.id, resolution: "waived", reason: "the operator drops it" });
        if (w.ok) return true;
      }
    }
    if (Array.isArray(a.args.candidates)) return this.act(a);
    return this.propose(st, a);
  }
  onBase(t) { return this.sc.baseline === "passes_on_base" && t.id === "T-1" && this.st.lanes.filter((l) => l.task_id === t.id).at(-1)?.status === "returned"; }

  // a wave that no open task can serve: a proposal on one of the bases the skill lists
  async propose(st, a) {
    const m = st.waves.at(-1)?.merge;
    const failed = m?.failed_approved_checks?.[0];
    const base = failed ? { failed_check: { claim: failed.claim, revision: failed.repo ? m.head_sha : m.head_sha } } : { operator_decision: { decision_ref: `D-new-${this.decisions.length}`, reason: "the operator wants this repaired" } };
    this.decide(`propose on ${Object.keys(base)[0]}`);
    const task = { title: "Repair what holds the build", ac_refs: [], rationale: clip(a.why, 300), ...base, ...(this.sc.workspace ? { repo: failed?.repo ?? this.sc.repos[0] } : {}) };
    const args = { run_id: this.runId, candidates: [{ new: task }] };
    const r = await this.call("route_wave", args, { hint: a.why });
    if (r.ok) { this.settled("route_wave"); return true; }
    return this.recover("route_wave", args, r);
  }

  async remoteHold(st, a) {
    const s = this.snapshot().remote_incidents?.find((i) => i.id === a.args.incident_id); // the operator looks at the remote itself
    const kind = s?.classification === "verification_unavailable" ? "verification_restored" : s?.evidence?.run_ref_match ? "acknowledged_publication" : "external_movement";
    if (kind === "verification_restored") await this.w.repair("remote");
    this.decide(`remote hold: ${kind}`);
    const r = await this.call(a.tool, { ...a.args, resolution: kind, evidence: "git log on the remote" }, { hint: a.why });
    if (r.ok) { this.settled(a.tool); return true; }
    this.lastProblem = `resolve_remote_hold: ${r.message}`;
    if (kind === "verification_restored") { const x = await this.call(a.tool, { ...a.args, evidence: "a teammate pushed while the remote was away" }); return x.ok; }
    return false;
  }

  // ---- the gate

  async gate(a) {
    this.gateLanes ??= {};
    const g = await this.call("open_wave_gate", { run_id: this.runId }, { hint: a.tool === "open_wave_gate" ? a.why : null });
    if (!g.ok) return this.recover("open_wave_gate", { run_id: this.runId }, g);
    this.settled("open_wave_gate");
    const gate = g.value;
    const checks = {}, repos = {};
    this.findings ??= {};
    if (!gate.no_review) {
      for (const c of gate.carried_findings ?? []) {
        await this.call("adjudicate", { run_id: gate.gate_run_id, finding_id: c.finding_id, disposition: "ADOPTED", cycle_fixed: gate.cycle, force: true, note: String(c.covered_by ?? c.task_id ?? "landed") });
      }
      const seen = new Map();
      for (let i = 0; i < 60; i++) {
        const n = await this.call("next_action", { run_id: gate.gate_run_id });
        if (!n.ok) return this.recover("next_action", {}, n);
        if (n.value.kind === "implement" || n.value.phase === "closed") break;
        const step = n.value.now?.[0];
        if (!step) {
          const wait = n.value.waiting?.[0];
          if (!wait) { this.lastProblem = "the gate run names no step"; return false; }
          if (!(await this.finishGateTask(gate, wait))) return this.retryGate(seen, `wait ${wait.lane} ${wait.kind}`);
          continue;
        }
        if (step.tool === "record_wave_gate") break;
        if (!(await this.gateStep(gate, step))) { if (!(await this.retryGate(seen, `${step.tool} ${step.args?.lane ?? step.args?.finding_id ?? ""}`))) return false; }
      }
      for (const f of this.adopted ?? []) { const c = this.w.findingCheck(this.findings[f] ?? ""); if (c) { checks[f] = c.cmd; if (c.repo) repos[f] = c.repo; } }
    }
    this.adopted = [];
    const args = { run_id: this.runId, ...(Object.keys(checks).length ? { finding_checks: checks } : {}), ...(Object.keys(repos).length ? { finding_repos: repos } : {}) };
    const r = await this.call("record_wave_gate", args, { hint: "record_wave_gate" });
    if (r.ok) { this.settled("record_wave_gate"); return true; }
    return this.recover("record_wave_gate", args, r);
  }
  // a gate step that failed is tried again (after a repair) twice
  async retryGate(seen, key) { const n = (seen.get(key) ?? 0) + 1; seen.set(key, n); await this.w.repair(this.lastProblem, { investigate: n > 1 }); return n <= 3; }

  async gateStep(gate, step) {
    const args = step.args ?? {};
    const hint = step.why ?? step.needs ?? step.tool;
    if (step.tool === "assign_task" && (args.kind ?? "review") === "review") {
      const lane = gate.gate_lanes.find((l) => l.lane === args.lane) ?? { role: "verify" };
      const prompt = path.join(this.w.sim, "prompts", `${gate.cycle}-${args.lane}.md`);
      write(prompt, String(step.prompt_skeleton ?? lane.prompt_skeleton).replace(/\{\{[A-Z_]+\}\}/g, "given"));
      const r = await this.call("assign_task", { ...args, prompt_file: prompt, cwd: gate.merge_worktree }, { hint });
      if (!r.ok) { this.lastProblem = `assign_task: ${r.message}`; return false; }
      this.gateLanes[args.lane] = r.value.output_file;
      return this.finishGateTask(gate, { lane: args.lane, kind: "review", then: { args: { run_id: args.run_id, lane: args.lane } } });
    }
    if (step.tool === "assign_task") {
      const r = await this.call("assign_task", { ...args, cwd: gate.merge_worktree }, { hint });
      if (!r.ok) { this.lastProblem = `assign_task ${args.kind}: ${r.message}`; return false; }
      this.auxFiles = { ...(this.auxFiles ?? {}), [r.value.task_id ?? args.lane]: { file: r.value.output_file, ids: args.finding_ids } };
      return this.finishGateTask(gate, { lane: args.lane, kind: args.kind, task_id: r.value.task_id, then: { args: { run_id: args.run_id, lane: args.lane, kind: args.kind, task_id: r.value.task_id } } });
    }
    if (step.tool === "reconcile_review") return this.reconcile(gate, args);
    if (step.tool === "adjudicate") return this.adjudicate(gate, args);
    if (step.tool === "approve_review_scope") { this.decide("scope"); return (await this.call(step.tool, { ...args, evidence: "the operator takes it into scope" }, { hint })).ok; }
    if (!step.tool) { this.lastProblem = `the gate run asks for an edit: ${clip(step.edit)}`; return false; }
    const r = await this.call(step.tool, args, { hint });
    if (!r.ok) this.lastProblem = `${step.tool}: ${r.message}`;
    return r.ok;
  }

  async finishGateTask(gate, wait) {
    const args = wait.then.args;
    if (wait.kind === "review") {
      const lane = gate.gate_lanes.find((l) => l.lane === wait.lane) ?? { role: "verify" };
      const file = this.gateLanes[wait.lane] ?? this.laneOutput(gate, wait.lane);
      const said = this.w.gateReview({ lane: wait.lane, role: lane.role, cycle: gate.cycle, snapshot: gate.snapshot, index: gate.gate_lanes.indexOf(lane) });
      if (said.text !== null) write(file, said.text);
      this.reviews = { ...(this.reviews ?? {}), [wait.lane]: said };
      this.trace.push({ n: this.trace.length + 1, launch: "gate reviewer", worker: `${wait.lane}: ${said.what}`, out: "done" });
      const r = await this.call("record_result", { ...args, exit_code: said.exit_code }, { hint: `record ${wait.lane}` });
      if (!r.ok) this.lastProblem = `record_result: ${r.message}`;
      return r.ok;
    }
    // a carried finding's attestation, on the receipt of the merge or on a replay that shows the defect gone
    const aux = this.auxFiles?.[wait.task_id];
    const ids = aux?.ids ?? this.snapshotGate(gate)?.lanes[wait.lane]?.aux_tasks.find((t) => t.id === wait.task_id)?.finding_ids ?? [];
    const file = aux?.file ?? this.snapshotGate(gate)?.lanes[wait.lane]?.aux_tasks.find((t) => t.id === wait.task_id)?.output_file;
    const lines = [];
    for (const id of ids) {
      const receipt = await this.fixReceipt(gate, id);
      const c = this.w.findingCheck(this.findingText(gate, id));
      const present = c && this.w.flaws().some((f) => f.file === c.file);
      lines.push(`ATTEST ${id}: ${present ? "NOT-FIXED" : "FIXED"} — ${receipt ?? "read"} shows the state on the merged head`);
    }
    write(file, `${lines.join("\n")}\n`);
    const r = await this.call("record_result", args, { hint: `record ${wait.lane} ${wait.kind}` });
    if (!r.ok) this.lastProblem = `record_result ${wait.kind}: ${r.message}`;
    return r.ok;
  }
  snapshotGate(gate) { const f = path.join(path.dirname(this.w.stateFile), "gate"); const p = this.gateFile ?? findTracker(f); this.gateFile = p; try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } }
  laneOutput(gate, lane) { return this.snapshotGate(gate)?.lanes?.[lane]?.task?.output_file; }
  findingText(gate, id) { return (this.findings[id] ??= this.snapshotGate(gate)?.findings.find((f) => f.id === id)?.description ?? ""); }

  async fixReceipt(gate, id) {
    const merged = this.st.runtime_evidence?.[id];
    if (merged) return merged;
    const c = this.w.findingCheck(this.findingText(gate, id));
    if (!c) return null;
    const d = await this.deployment({ run_id: gate.gate_run_id });
    if (!d) return null;
    const present = this.w.flaws().some((f) => f.file === c.file);
    const r = await this.call("run_claim_check", { run_id: gate.gate_run_id, deployment_id: d, claim: id, verdict: present ? "verified" : "contradicted", service: c.service, argv: c.argv, expected: `flaw: ${present ? "present" : "absent"}`, observation: "the state of the finding on the merged head" });
    return r.ok ? r.value.evidence_id : null;
  }

  async reconcile(gate, args) {
    const said = this.reviews?.[args.lane];
    const findings = said?.findings ?? [];
    const base = { run_id: args.run_id, lane: args.lane, ...(args.attempt_id ? { attempt_id: args.attempt_id } : {}) };
    if (said?.what === "malformed") {
      const r = await this.call("reconcile_review", { ...base, review_result: { schema_version: 1, reviewed_revision: gate.snapshot, findings: [] } }, { hint: "reconcile" });
      if (!r.ok) this.lastProblem = `reconcile_review: ${r.message}`;
      return r.ok;
    }
    const resolutions = [];
    for (const f of findings) {
      const same = Object.entries(this.findings).find(([, text]) => this.w.findingCheck(text)?.file && this.w.findingCheck(text).file === this.w.findingCheck(f.description)?.file)?.[0];
      const add = { run_id: args.run_id, lane: args.lane, severity: f.severity, description: f.description, ...Object.fromEntries(["scope_kind", "scope_ref", "trigger", "consequence", "evidence", "ref", "fix"].filter((k) => f[k]).map((k) => [k, f[k]])), ...(f.test_hardening ? { test_hardening: true } : {}) };
      let id;
      const r = await this.call("ledger_add", add, {});
      if (!r.ok) { this.lastProblem = `ledger_add: ${r.message}`; return false; }
      id = r.value.id ?? r.value.finding_id;
      this.findings[id] = f.description;
      if (same && same !== id) { const l = await this.call("link_duplicate", { run_id: args.run_id, finding_id: id, duplicate_of: same }); if (!l.ok) this.lastProblem = `link_duplicate: ${l.message}`; }
      resolutions.push({ local_id: f.local_id, disposition: "new", finding_id: id, evidence: f.evidence });
    }
    const r = await this.call("reconcile_review", { ...base, resolutions }, { hint: "reconcile" });
    if (!r.ok) this.lastProblem = `reconcile_review: ${r.message}`;
    return r.ok;
  }

  async adjudicate(gate, args) {
    const id = args.finding_id;
    const c = this.w.findingCheck(this.findingText(gate, id));
    const d = await this.deployment({ run_id: gate.gate_run_id });
    if (!d) return false;
    const check = (verdict, def, expected) => this.call("run_claim_check", { run_id: gate.gate_run_id, deployment_id: d, claim: id, verdict, service: def.service, argv: def.argv, expected, observation: `what ${id} says` });
    if (!c) { // a small finding with nothing to run: its text is on record
      const def = { service: this.w.service(this.sc.repos?.[0] ?? "repo"), argv: ["sh", "-c", "echo 'comment: misleading'"] };
      const r = await check("verified", def, "comment: misleading");
      if (!r.ok) return false;
      return (await this.call("adjudicate", { ...args, disposition: "ADOPTED", evidence: r.value.evidence_id, note: "a known issue" }, { hint: "adjudicate" })).ok;
    }
    let r = await check("verified", c, "flaw: present");
    const real = r.ok && r.value.outcome === "verified";
    if (!real) { r = await check("contradicted", c, "flaw: absent"); if (!r.ok || r.value.outcome !== "contradicted") { this.lastProblem = `run_claim_check ${id}: ${r.ok ? `${r.value.outcome} ${r.value.reason ?? ""}` : r.message}`; return false; } }
    const x = await this.call("adjudicate", { ...args, disposition: real ? "ADOPTED" : "ADJUDICATED-INVALID", evidence: r.value.evidence_id, note: real ? "shown on the merged head" : "the check contradicts it" }, { hint: "adjudicate" });
    if (!x.ok) this.lastProblem = `adjudicate: ${x.message}`;
    if (x.ok && real) (this.adopted ??= []).push(id);
    return x.ok;
  }

  // ---- wrong calls an operator plausibly makes

  async deviate(st) {
    const lanes = st.lanes.map((l) => l.id);
    const any = (list, d) => (list.length ? this.rng.pick(list) : d);
    const last = this.trace.filter((e) => e.tool && !["impl_status", "preflight_impl_run", "create_impl_run"].includes(e.tool) && e.args?.run_id).at(-1);
    const run_id = this.runId;
    const L = () => any(lanes, "L-1"), T = () => any(st.tasks.map((t) => t.id), "T-1");
    const wrong = [
      () => last && [last.tool, last.args],
      () => ["record_lane_iteration", { run_id, lane_id: L() }], () => ["record_lane_attest", { run_id, lane_id: L() }], () => ["assign_lane_attest", { run_id, lane_id: L() }],
      () => ["assign_lane_iteration", { run_id, task_id: T() }], () => ["reset_lane", { run_id, lane_id: L(), reason: "a mistake" }],
      () => ["record_wave_merge", { run_id }], () => ["open_wave_gate", { run_id }], () => ["record_wave_gate", { run_id }], () => ["route_wave", { run_id, candidates: [T()] }], () => ["route_wave", { run_id, candidates: [] }],
      () => ["retry_wave_verification", { run_id }], () => ["close_impl_run", { run_id, outcome: "complete" }], () => ["close_impl_run", { run_id, outcome: "wave_cap" }],
      () => ["resolve_task", { run_id, task_id: T(), resolution: "landed_by", by_task: T(), reason: "a mistake" }], () => ["resolve_task", { run_id, task_id: T(), resolution: "accepted", reason: "a mistake" }],
      () => ["answer_plan_hold", { run_id, lane_id: L(), answer: "accept_deviation", reason: "a mistake", decision_ref: "D-0" }],
      () => ["pause_impl_run", { run_id, reason: "wait" }], () => ["rerun_lane_checks", { run_id, lane_id: L(), reason: "a guess", by: "operator" }], () => ["set_unattended", { run_id, unattended: true }],
    ];
    const pick = this.rng.pick(wrong)();
    if (!pick) return;
    const r = await this.call(pick[0], pick[1], { deviant: true });
    // a wrong call that was accepted and returned a worker's command: the worker runs, as it would
    if (r.ok && r.value?.command) await this.runWorker(pick[0], r.value);
  }
}

class BudgetError extends Error {}
const slim = (args) => JSON.parse(JSON.stringify(args ?? {}, (k, v) => (k === "runtime" || k === "path_env" ? undefined : typeof v === "string" && v.length > 400 ? `${v.slice(0, 400)}…` : v)));
function findTracker(dir) {
  try { for (const e of fs.readdirSync(dir, { recursive: true })) if (String(e).endsWith("tracker.json")) return path.join(dir, String(e)); } catch {}
  return null;
}
