// AC-18 (model-routing plan, step 7): monotonicity of plan-review lanes. A lane never runs below the tier it ran in the last cycle in which it
// reported a CRITICAL or MAJOR that is still open (D7 as amended: a fallback keeps that minimum tier), and a lane whose earlier review ran the
// fixed settings is fixed in live (shadow keeps its request). Run it through `node test/routing-pins.mjs AC-18`.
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
const BLIND = { lane: "claude-blind", role: "discover", model: "claude-opus-5-5", effort: "high" };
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
const FIXED_BLIND = allFour("claude-opus-5-5", "high");
const guards = (d) => d.trace.guards.map((g) => g.guard);

// ---- the pins (effort-only: configured models gpt-6.2-astra / claude-opus-5-5 stay fixed)
const HIGH_CODEX = allFour("gpt-6.2-astra", "high");
const STANDARD_CODEX = allFour("gpt-6.2-astra", "medium");
const STANDARD_BLIND = allFour("claude-opus-5-5", "medium");

// cycle 2: the fake answers (4, 4) for codex, which then reports a finding that stays open; the run is left in cycle 3
function codexHighThenFinding(name, severity, routing = "live") {
  const r = new Review(name, { routing }).toCycle(2);
  setFake({ complexity: 4, capability: 4 });
  r.assign("codex");
  const id = r.find("codex", severity);
  return { r, id };
}

test("P-18.1 a lane that reported a still-open CRITICAL or MAJOR never runs below the tier it ran in that cycle; a lane with no open finding is not bound", (t) => {
  for (const severity of ["MAJOR", "CRITICAL"]) {
    begin();
    const { r } = codexHighThenFinding(`p181-${severity}`, severity);
    const c2 = lastDecision(r, "codex", 2);
    assert.equal(c2.ran.tier, "high", "codex did not run high in cycle 2");
    r.next();
    setFake({ complexity: 0, capability: 0 });
    const codex = r.assign("codex");
    const blind = r.assign("claude-blind");
    const d = lastDecision(r, "codex", 3);
    assert.equal(d.ran.tier, "high", severity);
    assert.ok(guards(d).includes("monotonic"), `${severity}: no monotonic guard entry`);
    assert.deepEqual(launch(codex.command), HIGH_CODEX, severity);
    // the other lane reported nothing: the tier the same answers give with no open finding, no monotonic guard entry
    const b = lastDecision(r, "claude-blind", 3);
    assert.equal(b.ran.tier, "standard");
    assert.ok(!guards(b).includes("monotonic"), `${severity}: claude-blind was bound`);
    assert.deepEqual(launch(blind.command), STANDARD_BLIND, severity);
    // control: with no open finding codex gets the same answers' tier
    const control = new Review(`p181-control-${severity}`, { routing: "live" }).toCycle(3);
    control.assign("codex");
    assert.equal(lastDecision(control, "codex", 3).ran.tier, "standard");
  }
  pinRan(t, "P-18.1");
});

test("P-18.2 the same run with the finding adjudicated ADJUDICATED-INVALID before cycle 3 launches the standard codex entry", (t) => {
  for (const severity of ["MAJOR", "CRITICAL"]) {
    begin();
    const { r, id } = codexHighThenFinding(`p182-${severity}`, severity);
    r.invalid(id);
    r.next();
    setFake({ complexity: 0, capability: 0 });
    const codex = r.assign("codex");
    assert.deepEqual(launch(codex.command), STANDARD_CODEX, severity);
    assert.ok(!guards(lastDecision(r, "codex", 3)).includes("monotonic"), severity);
  }
  pinRan(t, "P-18.2");
});

test("P-18.3 a fallback, a caught throw or the kill switch in the cycle after a routed MAJOR keeps the minimum tier or the fixed settings", (t) => {
  // a timeout: fallback timeout, a monotonic guard entry, the high pair in the flags and the approved environment values
  begin();
  let { r } = codexHighThenFinding("p183-timeout", "MAJOR");
  r.next();
  setFake({ delay_ms: 10000 });
  let d = (r.assign("codex"), lastDecision(r, "codex", 3));
  assert.equal(d.fallback, "timeout");
  assert.ok(guards(d).includes("monotonic"));
  assert.deepEqual(launch(r.state().lanes.codex.task.command), HIGH_CODEX);
  assert.deepEqual(d.ran, { vendor: "codex", model: "gpt-6.2-astra", effort: "high", tier: "high" });
  // a throw before the block's facts are built: fallback error, caught, the same pair
  begin();
  ({ r } = codexHighThenFinding("p183-throw", "MAJOR"));
  r.next();
  setFake({ throw_in_block: "before_facts" });
  const thrown = r.assign("codex");
  d = lastDecision(r, "codex", 3);
  assert.equal(d.fallback, "error");
  assert.equal(d.caught, true);
  assert.equal(r.decisions().filter((x) => x.lane === "codex" && x.cycle === 3).length, 1, "exactly one decision");
  assert.deepEqual(launch(thrown.command), HIGH_CODEX);
  // a throw after decide returned replaces its decision: still exactly one, the same pair
  begin();
  ({ r } = codexHighThenFinding("p183-after", "MAJOR"));
  r.next();
  setFake({ throw_in_block: "after_facts" });
  const after = r.assign("codex");
  assert.equal(r.decisions().filter((x) => x.lane === "codex" && x.cycle === 3).length, 1);
  assert.equal(lastDecision(r, "codex", 3).caught, true);
  assert.deepEqual(launch(after.command), HIGH_CODEX);
  // the kill switch set before cycle 3: no decision and the off run's command
  begin();
  ({ r } = codexHighThenFinding("p183-off", "MAJOR"));
  r.next();
  const off = new Review("p183-offtwin", { routing: "off" }).toCycle(3);
  process.env.SPEC_ROUTING = "off";
  const killed = r.assign("codex");
  assert.equal(decisionsOf(r, "codex", 3).length, 0);
  assert.equal(norm(killed.command, r), norm(off.assign("codex").command, off));
  delete process.env.SPEC_ROUTING;
  // codex also has a fixed reason (`earlier review ran fixed settings`) and the block throws: fixed settings, off run's command
  begin();
  const rFixed = new Review("p183-fixed-throw", { routing: "live" }).toCycle(2);
  process.env.SPEC_ROUTING = "off";
  rFixed.assign("codex"); // cycle 2 ran fixed settings
  rFixed.find("codex", "MAJOR");
  delete process.env.SPEC_ROUTING;
  rFixed.next();
  const twin = new Review("p183-fixed-throw-twin", { routing: "off" }).toCycle(3);
  setFake({ throw_in_block: "before_facts" });
  const fixed = rFixed.assign("codex");
  d = lastDecision(rFixed, "codex", 3);
  assert.equal(d.ran.tier, null, "the fixed-reason lane ran a routed tier");
  assert.equal(d.fixed, "earlier review ran fixed settings");
  assert.equal(norm(fixed.command, rFixed), norm(twin.assign("codex").command, twin));
  pinRan(t, "P-18.3");
});

test("P-18.4 a lane whose earlier review ran the fixed settings is fixed in live and routed in shadow", (t) => {
  // live: cycle 1 runs fixed under the kill switch for both lanes, codex reports a MAJOR that stays unadjudicated into cycle 2
  const log = begin();
  const r = new Review("p184-live", { routing: "live" });
  process.env.SPEC_ROUTING = "off";
  r.assign("codex");
  r.assign("claude-blind");
  delete process.env.SPEC_ROUTING;
  r.find("codex", "MAJOR");
  r.next();
  const off = new Review("p184-off", { routing: "off" });
  off.next();
  const locked = delta(log, () => r.assign("codex"));
  assert.equal(locked.requests, 0);
  assert.equal(lastDecision(r, "codex", 2).fixed, "earlier review ran fixed settings");
  assert.equal(norm(locked.value.command, r), norm(off.assign("codex").command, off));
  const free = delta(log, () => r.assign("claude-blind"));
  assert.equal(free.requests, 1);
  assert.equal(lastDecision(r, "claude-blind", 2).fixed, undefined);
  // shadow: cycle 1 ran fixed settings (shadow always runs fixed), cycle 2 still makes its request and stores effort-only `routed`
  const slog = begin();
  const s = new Review("p184-shadow", { routing: "shadow" });
  s.assign("codex");
  s.assign("claude-blind");
  s.find("codex", "MAJOR");
  s.next();
  const soff = new Review("p184-shadow-off", { routing: "off" });
  soff.next();
  for (const lane of ["codex", "claude-blind"]) {
    const a = delta(slog, () => s.assign(lane));
    assert.equal(a.requests, 1, `${lane} in shadow`);
    assert.equal(norm(a.value.command, s), norm(soff.assign(lane).command, soff), `${lane} command differs from the off run's`);
  }
  const d = lastDecision(s, "codex", 2);
  assert.equal(d.fixed, undefined);
  assert.deepEqual(d.routed, { vendor: "codex", model: "gpt-6.2-astra", effort: "medium", tier: "standard" });
  assert.deepEqual(d.ran, { vendor: "codex", model: "gpt-6.2-astra", effort: "medium", tier: null });
  pinRan(t, "P-18.4");
});
