// AC-20 (model-routing plan, step 7): the kill switch, a timeout, an error or low confidence never fail, block or change a plan-review
// assignment: it runs the lane's fixed settings. Run it through `node test/routing-pins.mjs AC-20`. Expected values are written out here.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { noKeyChild, resetRouting, setFake, startLog } from "./routing-fixtures.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-routing-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
resetRouting(); // the fake on, SPEC_ROUTING and every other routing variable off; each test starts from this again
Object.assign(process.env, {
  REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_REX: "0",
  REVIEW_TRACKER_NO_FSYNC: "1",
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TD, "../companions"),
});
const SERVER = path.join(TD, "../server/review-tracker.mjs");
const { tools } = await import(SERVER);
const router = await import(path.join(TD, "../server/router.mjs"));
const run = (tool, args) => tools[tool].run(args);
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// ---- fixtures: a plan review of demo.plan.md with the approved spec demo.md beside it (PD-11), review_contract_version 0 so a
// lane returns with `VERDICT: SHIP`. The lanes carry approved settings that differ from every menu entry.
const CODEX = { lane: "codex", role: "verify", lens: "plan lens", model: "gpt-6.2-astra", effort: "medium" };
const BLIND = { lane: "claude-blind", role: "discover", model: "claude-opus-5-6", effort: "high" };
const LANES = [CODEX, BLIND];
const SPEC_STAKES = ["- SPEC_STAKES_MARKER a verifier is never weakened", "- a review lane never runs below standard"];
const SPEC = `# spec\n\n## Stakes\n\n- Never acceptable:\n${SPEC_STAKES.map((l) => `  ${l}`).join("\n")}\n- Routine scale: small\n\n## Non-goals\n\n- nothing\n`;
const PLAN = "# plan\n\nline one\n\n## Stakes\n\n- Never acceptable:\n  - PLAN_STAKES_MARKER only the plan has this\n";

let seq = 0;
class Review {
  constructor(name, { routing = "live", lanes = LANES, spec = SPEC, ...extra } = {}) {
    this.base = path.join(root, `${name}-${seq++}`);
    fs.mkdirSync(this.base, { recursive: true });
    this.plan = path.join(this.base, "demo.plan.md");
    this.edits = 0;
    this.files = 0;
    fs.writeFileSync(this.plan, PLAN);
    if (spec !== null) fs.writeFileSync(path.join(this.base, "demo.md"), spec);
    this.created = run("create_run", {
      name, lanes, base_dir: this.base, review_contract_version: 0, snapshot: sha(this.plan), artifact_path: this.plan,
      ...(routing === null ? {} : { routing }), ...extra, // routing: null leaves the argument out
    });
    this.id = this.created.run_id;
  }
  edit(n = 1) {
    for (let i = 0; i < n; i++) fs.appendFileSync(this.plan, `edit ${++this.edits}\n`);
  }
  prompt() {
    const p = path.join(this.base, `prompt-${++this.files}.md`);
    fs.writeFileSync(p, "review\n");
    return p;
  }
  assign(lane, extra = {}) {
    return run("assign_task", { run_id: this.id, lane, prompt_file: this.prompt(), ...extra });
  }
  // the lane returns its review of the cycle
  ret(lane) {
    const a = this.assign(lane);
    fs.writeFileSync(a.output_file, "ok\nVERDICT: SHIP\n");
    run("record_result", { run_id: this.id, lane });
    return a;
  }
  // the next cycle, reviewing the plan after an edit (lanes still in flight are abandoned: force)
  next(edits = 1) {
    this.edit(edits);
    return run("next_cycle", { run_id: this.id, snapshot: sha(this.plan), artifact_path: this.plan, force: true });
  }
  toCycle(n) {
    while (this.state().cycle < n) this.next();
    return this;
  }
  state() {
    return JSON.parse(fs.readFileSync(path.join(this.base, "review-run", "tracker.json"), "utf8"));
  }
  decisions() {
    return this.state().routing.decisions;
  }
  find(lane, severity = "MAJOR", description = `${severity} defect`) {
    const cycle = this.state().cycle;
    return run("ledger_add", { run_id: this.id, severity, description, lane, repro: "r", ...(cycle >= 2 ? { scope: "in_diff" } : {}) }).id;
  }
  adopt(id) {
    run("adjudicate", { run_id: this.id, finding_id: id, disposition: "ADOPTED", evidence: "checked", force: true, note: "n" });
  }
  fix(id) {
    run("adjudicate", { run_id: this.id, finding_id: id, disposition: "ADOPTED", force: true, cycle_fixed: this.state().cycle, note: "fix landed" });
  }
  invalid(id) {
    run("adjudicate", { run_id: this.id, finding_id: id, disposition: "ADJUDICATED-INVALID", evidence: "checked", force: true, note: "n" });
  }
  // a lane proposes the fix of an ADOPTED finding: the proposal is recorded and the lane becomes its author
  propose(id, lane) {
    const a = this.assign(lane, { kind: "propose", finding_ids: [id] });
    fs.writeFileSync(a.output_file, "the fix\n");
    run("record_result", { run_id: this.id, lane, kind: "propose" });
    return a;
  }
  attest(id, lane, stance = "FIXED") {
    // a second attestation by the same lane in one cycle replaces the first (history kept): force
    run("attest", { run_id: this.id, lane, force: true, attestations: [{ finding_id: id, stance, evidence: "checked the fix" }] });
  }
}

// ---- helpers of the pins
const begin = (fake = null) => {
  resetRouting();
  const log = startLog(root);
  setFake(fake);
  return log;
};
// requests made by `fn`
const delta = (log, fn) => {
  const before = log.count();
  const value = fn();
  return { value, requests: log.count() - before };
};
// the command with run ids, uuids, temp roots and prompt file numbers replaced by tokens
const norm = (cmd, r) => cmd.split(r.id).join("RUN").split(r.base).join("BASE").split(root).join("ROOT").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "UUID").replace(/prompt-\d+\.md/g, "prompt.md");
// "launch settings" of a review command: its --model, --effort, SPEC_APPROVED_MODEL and SPEC_APPROVED_EFFORT values
const launch = (cmd) => ({
  flag_model: /--model '([^']+)'/.exec(cmd)?.[1] ?? null,
  flag_effort: /--effort (\S+)/.exec(cmd)?.[1] ?? null,
  env_model: /SPEC_APPROVED_MODEL='([^']+)'/.exec(cmd)?.[1] ?? null,
  env_effort: /SPEC_APPROVED_EFFORT='([^']+)'/.exec(cmd)?.[1] ?? null,
});
const allFour = (model, effort) => ({ flag_model: model, flag_effort: effort, env_model: model, env_effort: effort });
const decisionsOf = (r, lane, cycle) => r.decisions().filter((d) => d.lane === lane && d.cycle === cycle && d.fixed !== "aux task");
const lastDecision = (r, lane, cycle) => decisionsOf(r, lane, cycle).at(-1);
const FIXED_CODEX = allFour("gpt-6.2-astra", "medium");
const FIXED_BLIND = allFour("claude-opus-5-6", "high");
const guards = (d) => d.trace.guards.map((g) => g.guard);

// ---- the pins

test("P-20.1 SPEC_ROUTING=off: a run created live shows off (kill switch), its cycle-2 commands equal the off run's and make no request", (t) => {
  const log = begin();
  process.env.SPEC_ROUTING = "off";
  const live = new Review("p201-live", { routing: "live" });
  const off = new Review("p201-off", { routing: "off" });
  assert.deepEqual({ mode: live.created.routing.mode, why: live.created.routing.mode_reason }, { mode: "off", why: "kill switch" });
  const status = run("status", { run_id: live.id }).routing;
  assert.deepEqual({ mode: status.mode, why: status.mode_reason }, { mode: "off", why: "kill switch" });
  live.toCycle(2);
  off.toCycle(2);
  for (const lane of ["codex", "claude-blind"]) {
    const { value, requests } = delta(log, () => live.assign(lane));
    assert.equal(requests, 0, `${lane} made a request`);
    assert.equal(norm(value.command, live), norm(off.assign(lane).command, off), `${lane} command differs from the off run's`);
  }
  assert.equal(log.count(), 0);
  assert.deepEqual(live.decisions(), []);
  pinRan(t, "P-20.1");
});

test("P-20.2 a live run that made 1 request in cycle 2: after SPEC_ROUTING=off the next review has no request, fixed launch settings and status shows off (kill switch)", (t) => {
  const log = begin({ complexity: 4, capability: 4 });
  const r = new Review("p202", { routing: "live" }).toCycle(2);
  const first = delta(log, () => r.assign("codex"));
  assert.equal(first.requests, 1);
  assert.notDeepEqual(launch(first.value.command), FIXED_CODEX, "codex was routed while the kill switch was unset");
  process.env.SPEC_ROUTING = "off";
  const second = delta(log, () => r.assign("claude-blind"));
  assert.equal(second.requests, 0);
  assert.deepEqual(launch(second.value.command), FIXED_BLIND);
  const status = run("status", { run_id: r.id }).routing;
  assert.deepEqual({ mode: status.mode, why: status.mode_reason }, { mode: "off", why: "kill switch" });
  assert.equal(decisionsOf(r, "claude-blind", 2).length, 0, "a decision was recorded with the kill switch set");
  assert.equal(r.state().routing.mode, "live", "the saved mode was rewritten");
  pinRan(t, "P-20.2");
});

test("P-20.3 a request delayed 10 s returns in under 4,500 ms with fixed settings and fallback timeout; a throwing request records an error fallback", (t) => {
  const log = begin({ delay_ms: 10000 });
  const r = new Review("p203", { routing: "live" }).toCycle(2);
  const t0 = Date.now();
  const slow = delta(log, () => r.assign("codex"));
  assert.ok(Date.now() - t0 < 4500, `assign_task took ${Date.now() - t0} ms`);
  assert.equal(slow.requests, 1);
  assert.deepEqual(launch(slow.value.command), FIXED_CODEX);
  assert.equal(lastDecision(r, "codex", 2).fallback, "timeout");
  setFake({ throw: true });
  const t1 = Date.now();
  const thrown = delta(log, () => r.assign("claude-blind"));
  assert.ok(Date.now() - t1 < 4500, `assign_task took ${Date.now() - t1} ms`);
  assert.equal(thrown.requests, 1);
  assert.deepEqual(launch(thrown.value.command), FIXED_BLIND);
  assert.match(lastDecision(r, "claude-blind", 2).fallback, /error/);
  pinRan(t, "P-20.3");
});

test("P-20.4 confidence_capability 0.2: the cycle-2 command carries the fixed settings, the fallback is low confidence, next_cycle and gate_status succeed", (t) => {
  const log = begin({ confidence_capability: 0.2 });
  const r = new Review("p204", { routing: "live" }).toCycle(2);
  const a = delta(log, () => r.ret("codex"));
  assert.equal(a.requests, 1);
  assert.deepEqual(launch(a.value.command), FIXED_CODEX);
  assert.equal(lastDecision(r, "codex", 2).fallback, "low confidence");
  r.ret("claude-blind");
  assert.ok(run("gate_status", { run_id: r.id }));
  r.edit();
  const next = run("next_cycle", { run_id: r.id, snapshot: sha(r.plan), artifact_path: r.plan });
  assert.equal(next.cycle, 3);
  pinRan(t, "P-20.4");
});
