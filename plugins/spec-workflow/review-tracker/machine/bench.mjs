// The bench of the conformance test: one real build of the tracker (its tools in this process, real git, the real lane and merge
// runners) in which every worker outcome and every fault of machine/model.mjs can be produced on demand.
//
//   const b = await bench(cfg);  await b.act(state, action) -> { ok, why }   b.state() -> the run's JSON   b.facts() -> world facts
//
// Outcomes are switched by files the plan's own check commands read (ctl/fail) and by the fake container runtime's control file, so
// a check fails for the real runner the way it would in a build. Two outcomes are made by editing a runner's input and answer:
// a branch that conflicts or errors is left out of the merge manifest and written into result.json.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv } from "../test/helpers/env.mjs";
import * as R from "../test/helpers/realign.mjs";

const { read, write, git } = R;
const NOT_REALIZED = "not realized on the bench";
export class Unrealized extends Error { constructor(why) { super(`${NOT_REALIZED}: ${why}`); } }

const plan = (cfg, ctl) => {
  const n = cfg.tasks.length;
  const steps = cfg.tasks.map((deps, i) => `${i + 1}. **Add file ${i + 1}.** Files: \`src/f${i + 1}.txt\`.\n   Depends on: ${deps.length ? deps.map((d) => `Step ${d + 1}`).join(", ") : "none"}`);
  const rows = Array.from({ length: n }, (_, i) => `| AC-${i + 1} | ${i + 1} | [static_assertion] [new] \`sh ${ctl}/check.sh AC-${i + 1}\` |`);
  return `# fixture plan\n> Status: APPROVED by user on 2026-11-20\n\n## Steps\n\n${steps.join("\n")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${rows.join("\n")}\n\n## Verification\n\n- \`sh ${ctl}/check.sh suite\`\n`;
};

export async function bench(cfg, { params = {} } = {}) {
  const env = setupTestEnv("conform-");
  for (const [k, v] of Object.entries({ REVIEW_TRACKER_NO_FSYNC: "1", REVIEW_TRACKER_NO_PORT_PROBE: "1", REVIEW_TRACKER_REX: "0", REVIEW_TRACKER_CODEX_MCP_LIST: "0" })) process.env[k] = v;
  const { tools } = await import("../server/review-tracker.mjs");
  const { commandClaim } = await import("../server/orbstack.mjs");
  const root = env.root, ctl = path.join(root, "ctl"), at = (f) => path.join(ctl, f);
  write(at("check.sh"), `#!/bin/sh\nif [ "$1" = suite ] && [ -f ${at("baseline")} ]; then rm ${at("baseline")}; echo "ok 1 - on the base"; exit 0; fi\nif grep -qsx -- "$1" ${at("missing")}; then echo "not ok 1 - $1 is not there"; exit 1; fi\nif [ -f ${at("fail")} ] && { [ "$1" = suite ] || [ ! -f ${at("suite-only")} ]; }; then echo "TAP version 13"; echo "not ok 1 - $(cat ${at("fail")})"; echo "1..1"; exit 1; fi\necho "ok 1 - $1"\n`);
  const acs = cfg.tasks.map((_, i) => `AC-${i + 1}`);
  const model = { services: { web: { build: { context: "." } } } };
  const good = R.execRules([...acs, ...Array.from({ length: 40 }, (_, i) => `T-${i + 1}`)]);
  const docker = R.installFakeDocker(root, { model, exec: good });
  const repo = R.makeRepo(root, "repo", { stateDir: env.stateDir });
  const planFile = path.join(root, "build.plan.md");
  write(planFile, plan(cfg, ctl));
  const suite = commandClaim(`sh ${ctl}/check.sh suite`);
  const build = await R.createNewRulesBuild(tools, root, {
    repo, plan: planFile, runtime: R.runtimeFor(acs), unprovable: { [suite]: "the bench proves the acceptance checks only" },
    params: { lane_iter_cap: cfg.iters, ...(cfg.cap ? { wave_cap: cfg.cap } : {}), ...(cfg.planAdherence ? { plan_adherence: true } : {}), ...params },
  });
  const b = new Bench({ env, tools, root, ctl, docker, model, good, repo, planFile, build, cfg });
  return b;
}

class Bench {
  constructor(o) { Object.assign(this, o); this.n = 0; this.stateFile = o.build.state_file; this.gateTasks = {}; this.commands = {}; this.lost = new Set(); }
  state() { return read(this.stateFile); }
  dispose() { this.env.cleanup(); }
  lane(task) { return this.state().lanes.filter((l) => l.task_id === task).at(-1); }
  wave() { return this.state().waves.at(-1); }
  // at a merge only the Verification command fails, so one failure makes one repair task
  setFail(text, suiteOnly = false) {
    if (suiteOnly) write(path.join(this.ctl, "suite-only"), ""); else fs.rmSync(path.join(this.ctl, "suite-only"), { force: true });
    const f = path.join(this.ctl, "fail"); if (text) write(f, text); else fs.rmSync(f, { force: true }); }
  setDocker({ up = this.dockerUp ?? true, red = false } = {}) {
    this.dockerUp = up;
    this.docker.setControl(up ? { model: this.model, exec: red ? [{ when: "echo ", stdout: "wrong\n", status: 1 }] : this.good } : { model: this.model, exec: this.good, fail: Object.fromEntries(["up", "exec", "config", "ps"].map((k) => [k, { status: 1, stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" }])) });
  }
  sh(command, extra = {}) {
    const env = { ...process.env, ...extra };
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "NODE_TEST_CONTEXT"]) delete env[k];
    return spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env });
  }
  async call(name, args = {}) { return this.tools[name].run({ run_id: this.build.run_id, ...args }); }

  // One action of the model. `s` is the model state before it: task indexes are looked up there.
  async act(s, a) {
    const id = (i) => s.tasks[i].id;
    if (a.who === "work" || a.who === "env") { await this[a.do](s, a, id); return { ok: true }; }
    const args = {
      route_wave: () => ({ candidates: a.tasks.map(id), max_lanes: this.cfg.maxLanes }),
      propose_task: () => { const n = ++this.n; return { candidates: [{ new: { title: `operator task ${n}`, ac_refs: [], rationale: `Do the thing \`src/op${n}.txt\` names.`, operator_decision: { decision_ref: `decision-${n}`, reason: "the operator asks for it" } } }] }; },
      assign_lane_iteration: () => ({ task_id: id(a.t) }),
      record_lane_iteration: () => ({ lane_id: s.tasks[a.t].lane.id }),
      reset_lane: () => ({ lane_id: s.tasks[a.t].lane.id, reason: "conformance" }),
      assign_lane_attest: () => ({ lane_id: s.tasks[a.t].lane.id }),
      record_lane_attest: () => ({ lane_id: s.tasks[a.t].lane.id }),
      answer_plan_hold: () => ({ lane_id: s.tasks[a.t].lane.id, answer: a.answer, reason: "conformance" }),
      resolve_task: () => ({ task_id: id(a.t), resolution: a.kind, reason: "conformance", ...(a.by === undefined ? {} : { by_task: id(a.by) }) }),
      pause_impl_run: () => ({ reason: "conformance" }),
      close_impl_run: () => ({ outcome: a.outcome, ...(a.outcome === "complete" ? {} : { reason: "conformance" }) }),
      set_wave_cap: () => ({ wave_cap: this.state().wave_cap + 1, reason: "conformance" }),
      approve_contract_change: () => ({ change_id: (this.state().contract_changes ?? []).find((c) => c.status === "held")?.id ?? "none", reason: "conformance" }),
      resolve_remote_hold: () => ({ reason: "conformance" }),
    }[a.do]?.() ?? {};
    const tool = a.do === "propose_task" ? "route_wave" : a.do;
    // container checks of a merge follow the defect on the head, those of a lane its iteration's outcome
    this.setDocker({ red: a.do === "record_wave_merge" ? s.bad === 2 : a.do === "record_lane_iteration" && s.tasks[a.t].lane.res === "fail" });
    try {
      const value = await this.proven(tool, args);
      if (a.do === "open_wave_gate") this.gate = value;
      if (a.do === "assign_lane_iteration") this.commands[id(a.t)] = value.command;
      if (value?.command && /merge|retry/.test(a.do)) this.mergeCommand = value.command;
      return { ok: value?.closed !== false && value?.refused !== true, value };
    } catch (e) {
      if (e?.constructor?.name !== "ToolError") throw e;
      return { ok: false, why: e.message };
    }
  }

  // A record that asks for a container receipt of a claim without a stored check (a task outside the plan) gets it from its
  // worker, as the orchestrator would do on the refusal's next_action, and is made once more.
  async proven(tool, args) {
    try { return await this.call(tool, args); } catch (e) {
      const steps = [e?.nextAction].flat().filter((x) => x?.tool), checks = steps.filter((x) => x.tool === "run_claim_check");
      if (!checks.length) throw e;
      const where = steps.find((x) => x.tool === "start_deployment")?.args ?? (args.lane_id ? { lane_id: args.lane_id } : {});
      try {
        const { deployment_id } = await this.call("start_deployment", where);
        for (const { args: { claim } } of checks) await this.call("run_claim_check", { deployment_id, claim, verdict: "verified", service: "web", argv: ["echo", `${claim}: ok`], expected: `${claim}: ok`, observation: `${claim} holds` });
      } catch (x) { if (x?.constructor?.name !== "ToolError") throw x; throw e; }
      return this.call(tool, args);
    }
  }

  // ---- workers
  async lane_finishes(s, { t, out }, id) {
    const task = id(t), lane = this.lane(task), k = ++this.n;
    const command = this.commands[task];
    if (out === "crash") { write(path.join(lane.out_dir, "result.json"), "{\"cut off"); return; } // killed while it wrote
    const real = this.state().tasks.find((x) => x.id === task);
    const file = path.join(this.ctl, `exec-${k}.sh`), edits = real.plan_step && real.source === "plan" ? `src/f${real.plan_step}.txt` : `src/x${k}.txt`;
    write(file, out === "empty" ? "#!/bin/sh\nexit 0\n" : `#!/bin/sh\nmkdir -p src\necho ${k} >> ${edits}\ngit add -A\ngit commit -qm "iteration ${k}"\n`);
    this.setFail(out === "fail" ? `lane ${k}` : null);
    const ran = this.sh(command, { SPEC_RALPH_EXECUTOR_CMD: `sh ${file}` });
    this.setFail(null);
    this.last = ran;
  }
  async attester_answers(s, { t, out }, id) {
    const at = this.lane(id(t)).attest;
    const flags = (at.flags ?? []).map((f) => `FLAG ${f.id}: OK — read it`);
    const follow = this.cfg.planAdherence ? ["PLAN: FOLLOWS"] : [];
    const say = { fixed: [...flags, ...follow, `ATTEST ${id(t)}: FIXED — read the diff`], partial: [...flags, ...follow, `ATTEST ${id(t)}: PARTIAL — a branch is not handled`], junk: ["It looks fine to me."],
      deviates: [...flags, "PLAN: DEVIATES — uses a helper file the step does not name", `ATTEST ${id(t)}: FIXED — works`], noplan: [...flags, `ATTEST ${id(t)}: FIXED — works`] }[out];
    write(at.output_file, `${say.join("\n")}\n`);
  }
  async merge_finishes(s, { confs, errs, checks, bad }, id) {
    const w = this.wave().merge_assigned, manifest = read(w.manifest_file), all = structuredClone(manifest);
    const branch = (i) => this.lane(id(i)).branch, out = new Set([...confs, ...errs].map(branch));
    manifest.lanes = manifest.lanes.filter((l) => !out.has(l.branch));
    write(w.manifest_file, manifest);
    if (checks !== "ok") { if (checks === "flake") this.failure = `failure ${++this.n}`; this.setFail(this.failure, true); }
    // the first merge of a build runs the Verification command on the base first: that run passes
    if (!this.state().verification_baseline) write(path.join(this.ctl, "baseline"), "");
    // a step whose branch does not merge has no code on the merged head: its check fails there
    write(path.join(this.ctl, "missing"), [...confs, ...errs].flatMap((i) => (this.state().tasks.find((t) => t.id === id(i)).ac_refs ?? []).map((x) => `${x}\n`)).join(""));
    const ran = this.sh(this.mergeCommand);
    this.setFail(null);
    fs.rmSync(path.join(this.ctl, "missing"), { force: true });
    write(w.manifest_file, all);
    const r = read(w.result_path);
    const entry = (i) => { const l = all.lanes.find((x) => x.branch === branch(i)); return { lane: l.lane ?? l.id, branch: l.branch }; };
    r.conflicts = [...(r.conflicts ?? []), ...confs.map((i) => ({ ...entry(i), files: ["src/shared.txt"] }))];
    r.errors = [...(r.errors ?? []), ...errs.map((i) => ({ ...entry(i), error: "git merge exited 128" }))];
    write(w.result_path, r);
    this.last = ran;
  }
  async merge_crashes() { const w = this.wave().merge_assigned; write(w.result_path, { wave: this.wave().n, error: "wave-merge: killed" }); }

  // ---- the gate run: its reviewers and the steps between their answer and a settled verdict (next_action names them)
  gcall(name, args = {}) { return this.tools[name].run({ run_id: this.gate.gate_run_id, ...args }); }
  gateState() { this.gateFile ??= this.gate?.gate_run_id ? findRun(this.env.stateDir, this.gate.gate_run_id) ?? findRun(path.dirname(this.stateFile), this.gate.gate_run_id) : null; return this.gateFile ? read(this.gateFile) : null; }
  async assignReview(lane) {
    const g = this.gate, prompt = path.join(this.root, `gate-${g.cycle}-${lane.lane}-${++this.n}.md`);
    write(prompt, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
    this.reviews[lane.lane] = (await this.gcall("assign_task", { lane: lane.lane, prompt_file: prompt })).output_file;
  }
  async gate_lane_starts() { this.reviews = {}; for (const lane of this.gate.gate_lanes) await this.assignReview(lane); }
  async gate_reviewed(s, { out }) {
    const g = this.gate;
    if (out === "none") { for (const lane of g.gate_lanes) await this.gcall("record_result", { lane: lane.lane, exit_code: 1 }); return; }
    const found = out === "finding" ? [{ local_id: "D1", severity: "MAJOR", scope_kind: "requirement", scope_ref: "AC-1", realism: "EXPECTED", trigger: "a file is written", consequence: "its last line is lost", evidence: "read src/f1.txt", description: `flaw ${++this.n}: the last line of the file is lost`, ref: "src/f1.txt:1", fix: "keep the last line", diff_scope: "IN-DIFF", reachability: { entry_point: "the file reader", callers: "every user", preconditions: [{ state: "a written file", ref: "src/f1.txt:1" }] } }] : [];
    for (const c of g.carried_findings ?? []) await this.gcall("adjudicate", { finding_id: c.finding_id, disposition: "ADOPTED", cycle_fixed: g.cycle, force: true, note: "landed" });
    g.gate_lanes.forEach((lane, i) => {
      const mine = i === 0 ? found : [];
      write(this.reviews[lane.lane], `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: g.snapshot, findings: mine })}\n${lane.role === "attack" ? "" : `VERDICT: ${mine.length ? "FIX-FIRST (1 must-fix)" : "SHIP"}\n`}`);
    });
    for (const lane of g.gate_lanes) await this.gcall("record_result", { lane: lane.lane, exit_code: 0 });
    const show = async (id, present) => {
      const { deployment_id } = await this.gcall("start_deployment");
      this.docker.setControl({ model: this.model, exec: [{ when: "finding-check", stdout: `flaw: ${present ? "present" : "absent"}\n` }, ...this.good] });
      return (await this.gcall("run_claim_check", { deployment_id, claim: id, verdict: present ? "verified" : "contradicted", service: "web", argv: ["finding-check", id], expected: `flaw: ${present ? "present" : "absent"}`, observation: `the state of ${id} on the merged head` })).evidence_id;
    };
    for (let i = 0; i < 40; i++) {
      const n = await this.gcall("next_action"), step = n.now?.[0], args = { ...step?.args };
      delete args.run_id;
      if (!step || step.tool === "record_wave_gate" || !step.tool) return;
      if (step.tool === "reconcile_review") {
        const resolutions = [];
        for (const f of args.lane === g.gate_lanes[0].lane ? found : []) {
          const r = await this.gcall("ledger_add", { lane: args.lane, ...Object.fromEntries(["severity", "description", "scope_kind", "scope_ref", "trigger", "consequence", "evidence", "ref", "fix"].map((k) => [k, f[k]])) });
          resolutions.push({ local_id: f.local_id, disposition: "new", finding_id: r.id ?? r.finding_id, evidence: f.evidence });
        }
        await this.gcall("reconcile_review", { lane: args.lane, ...(args.attempt_id ? { attempt_id: args.attempt_id } : {}), resolutions });
      } else if (step.tool === "adjudicate") await this.gcall("adjudicate", { ...args, disposition: "ADOPTED", evidence: await show(args.finding_id, true), note: "shown on the merged head" });
      else if (step.tool === "assign_task" && (args.kind ?? "review") !== "review") {
        const t = await this.gcall("assign_task", { ...args, cwd: g.merge_worktree });
        const lines = [];
        for (const id of args.finding_ids) lines.push(`ATTEST ${id}: ${out === "notfixed" ? "NOT-FIXED" : "FIXED"} — ${await show(id, out === "notfixed")} shows the state on the merged head`);
        write(t.output_file, `${lines.join("\n")}\n`);
        await this.gcall("record_result", { lane: args.lane, kind: args.kind, task_id: t.task_id });
      } else throw new Error(`the bench does not know the gate step ${JSON.stringify(step).slice(0, 400)}`);
    }
  }

  // ---- the world
  async head_moves() {
    const w = git(this.repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9)).find((p) => /_merge(\/|$)/.test(p));
    write(path.join(w, "hotfix.txt"), `${++this.n}\n`); git(w, "add", "hotfix.txt"); git(w, "-c", "user.name=x", "-c", "user.email=x@localhost", "commit", "-qm", "a commit by hand");
  }
  async branch_moves(s, { t }, id) { const l = this.lane(id(t)); this.moved = { ...this.moved, [l.id]: git(l.worktree, "rev-parse", "HEAD") }; write(path.join(l.worktree, "later.txt"), "later\n"); git(l.worktree, "add", "later.txt"); git(l.worktree, "commit", "-qm", "later"); }
  async branch_restored(s, { t }, id) { const l = this.lane(id(t)); git(l.worktree, "reset", "-q", "--hard", this.moved[l.id]); }
  async docker_stops() { this.dockerUp = false; }
  async docker_starts() { this.dockerUp = true; }
  async remote_moves() { throw new Unrealized("remote_moves"); }
  async spec_edited() { throw new Unrealized("spec_edited"); }
}
function findRun(dir, id) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) if (e.isFile() && e.name.endsWith(".json") && path.join(e.parentPath, e.name).includes(id)) { try { const j = read(path.join(e.parentPath, e.name)); if (j.run_id === id && j.lanes) return path.join(e.parentPath, e.name); } catch {} }
  return null;
}
