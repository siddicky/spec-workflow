// AC-17 (model-routing plan, step 7): a lane with a finding to attest (PD-7) and every aux task keep their fixed settings and make no request;
// the tracker's own rule for who may attest a fix decides which lane that is. Run it through `node test/routing-pins.mjs AC-17`.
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

// ---- the pins

// cycle 2 with two ADOPTED findings codex reported (F-001, F-002), the larger id adopted and proposed first. `fixedBy` is the lane whose
// proposal fixed them, or null for a fix authored in-session. Every step is the same for any mode, so two runs compare.
function twoFixedFindings(name, routing, fixedBy) {
  const r = new Review(name, { routing }).toCycle(2);
  const a = r.find("codex", "MAJOR", "first defect");
  const b = r.find("codex", "MAJOR", "second defect");
  for (const id of [b, a]) {
    r.adopt(id);
    if (fixedBy) r.propose(id, fixedBy);
    r.fix(id);
  }
  return { r, ids: [a, b] };
}

test("P-17.1 a lane with ADOPTED findings to attest is fixed with the attests reason, makes no request and runs the off command; the proposing lane is routed", (t) => {
  const log = begin();
  const { r, ids } = twoFixedFindings("p171", "live", "claude-blind");
  const { r: off } = twoFixedFindings("p171-off", "off", "claude-blind");
  assert.deepEqual(ids, ["F-001", "F-002"]);
  const codex = delta(log, () => r.assign("codex"));
  assert.equal(codex.requests, 0);
  assert.equal(lastDecision(r, "codex", 2).fixed, "attests F-001, F-002");
  assert.equal(norm(codex.value.command, r), norm(off.assign("codex").command, off));
  const blind = delta(log, () => r.assign("claude-blind"));
  assert.equal(blind.requests, 1);
  assert.equal(lastDecision(r, "claude-blind", 2).fixed, undefined);
  pinRan(t, "P-17.1");
});

test("P-17.2 aux commands are the same in every mode and record one `aux task` decision with no request in shadow and live, none in off", (t) => {
  const aux = (mode, extra = {}) => {
    const log = begin();
    const r = new Review(`p172-${mode}`, { routing: mode, ...extra }).toCycle(2);
    const id = r.find("codex", "MAJOR");
    r.adopt(id);
    const before = r.decisions().length;
    const attest = delta(log, () => r.assign("claude-blind", { kind: "attest", finding_ids: [id] }));
    const propose = delta(log, () => r.assign("claude-blind", { kind: "propose", finding_ids: [id] }));
    return { r, attest, propose, added: r.decisions().slice(before) };
  };
  const off = aux("off");
  assert.equal(off.added.length, 0, "off recorded an aux decision");
  for (const mode of ["shadow", "live"]) {
    const got = aux(mode);
    for (const kind of ["attest", "propose"]) {
      assert.equal(got[kind].requests, 0, `${mode} ${kind} made a request`);
      assert.equal(norm(got[kind].value.command, got.r), norm(off[kind].value.command, off.r), `${mode} ${kind} command differs from off`);
    }
    assert.equal(got.added.length, 2, `${mode}: one decision per aux assignment`);
    for (const d of got.added) {
      assert.equal(d.fixed, "aux task", mode);
      assert.equal(d.point, "plan_review");
      assert.equal(d.lane, "claude-blind");
    }
  }
  // cycle 1: a lane that has returned its review is assigned kind=attest to cross-examine a finding: `aux task`, not `cycle 1`
  const log = begin();
  const r = new Review("p172-cycle1", { routing: "live" });
  const twin = new Review("p172-cycle1-off", { routing: "off" });
  for (const x of [r, twin]) {
    x.ret("claude-blind");
    x.find("codex", "MAJOR");
  }
  const before = r.decisions().length;
  const cross = delta(log, () => r.assign("claude-blind", { kind: "attest", finding_ids: ["F-001"] }));
  assert.equal(cross.requests, 0);
  const added = r.decisions().slice(before);
  assert.equal(added.length, 1);
  assert.equal(added[0].fixed, "aux task");
  assert.equal(added[0].cycle, 1);
  assert.equal(norm(cross.value.command, r), norm(twin.assign("claude-blind", { kind: "attest", finding_ids: ["F-001"] }).command, twin));
  pinRan(t, "P-17.2");
});

test("P-17.3 a fix authored in-session leaves both lanes fixed (they may attest it), with no request and the off command", (t) => {
  const log = begin();
  const { r } = twoFixedFindings("p173", "live", null);
  const { r: off } = twoFixedFindings("p173-off", "off", null);
  for (const lane of ["codex", "claude-blind"]) {
    const a = delta(log, () => r.assign(lane));
    assert.equal(a.requests, 0, lane);
    assert.equal(lastDecision(r, lane, 2).fixed, "attests F-001, F-002", lane);
    assert.equal(norm(a.value.command, r), norm(off.assign(lane).command, off), lane);
  }
  pinRan(t, "P-17.3");
});

test("P-17.4 attestsReason sorts ids numerically and is the only writer of the attests reason in server/", (t) => {
  assert.equal(router.attestsReason(["F-010", "F-002", "F-009"]), "attests F-002, F-009, F-010");
  assert.equal(router.attestsReason(["F-002"]), "attests F-002");
  // a source check: a string literal that begins `attests ` and goes on with an interpolation (or ends) is a decision's reason
  const writers = [];
  for (const file of fs.readdirSync(path.join(TD, "../server")).filter((f) => f.endsWith(".mjs"))) {
    const src = fs.readFileSync(path.join(TD, "../server", file), "utf8");
    for (const m of src.matchAll(/(["'`])attests (?:\$\{|\1)/g)) writers.push(`${file}:${m.index}`);
  }
  assert.deepEqual(writers.map((w) => w.split(":")[0]), ["router.mjs"], `writers of the attests reason: ${writers.join(", ")}`);
  pinRan(t, "P-17.4");
});

test("P-17.5 a new fix after an older FIXED awaits attestation again; a finding merged into one codex fixed makes codex an author, not an attester", (t) => {
  const log = begin();
  // codex's finding was attested FIXED, then a new fix was recorded and awaits attestation (authored in-session): `attests`
  const staged = (name, routing, attestAgain) => {
    const r = new Review(name, { routing }).toCycle(2);
    const id = r.find("codex", "MAJOR");
    r.adopt(id);
    r.fix(id); // the first fix, in cycle 2
    r.attest(id, "claude-blind");
    r.next();
    r.fix(id); // the new fix, in cycle 3
    if (attestAgain) r.attest(id, "claude-blind");
    return { r, id };
  };
  const { r, id } = staged("p175-awaiting", "live", false);
  const { r: off } = staged("p175-awaiting-off", "off", false);
  const waiting = delta(log, () => r.assign("codex"));
  assert.equal(waiting.requests, 0);
  assert.equal(lastDecision(r, "codex", 3).fixed, `attests ${id}`);
  assert.equal(norm(waiting.value.command, r), norm(off.assign("codex").command, off));
  // the new fix attested FIXED before the assignment: nothing awaits, codex is routed
  const { r: done } = staged("p175-attested", "live", true);
  const routed = delta(log, () => done.assign("codex"));
  assert.equal(routed.requests, 1);
  assert.equal(lastDecision(done, "codex", 3).fixed, undefined);
  // a second finding merged into the first, whose fix codex proposed: codex is an author of the merged finding
  const m = new Review("p175-merged", { routing: "live" }).toCycle(2);
  const first = m.find("codex", "MAJOR", "first");
  const second = m.find("claude-blind", "MAJOR", "second");
  m.adopt(first);
  m.adopt(second);
  m.propose(second, "codex");
  run("link_duplicate", { run_id: m.id, finding_id: second, duplicate_of: first, force: true });
  m.fix(first);
  const merged = delta(log, () => m.assign("codex"));
  assert.equal(merged.requests, 1, "codex authored a fix of the merged finding and may not attest it");
  assert.equal(lastDecision(m, "codex", 2).fixed, undefined);
  // control: the same merge with claude-blind as the proposer leaves the merged finding awaiting codex's attestation
  const c = new Review("p175-merged-control", { routing: "live" }).toCycle(2);
  const cFirst = c.find("codex", "MAJOR", "first");
  const cSecond = c.find("claude-blind", "MAJOR", "second");
  c.adopt(cFirst);
  c.adopt(cSecond);
  c.propose(cSecond, "claude-blind");
  run("link_duplicate", { run_id: c.id, finding_id: cSecond, duplicate_of: cFirst, force: true });
  c.fix(cFirst);
  const control = delta(log, () => c.assign("codex"));
  assert.equal(control.requests, 0);
  assert.equal(lastDecision(c, "codex", 2).fixed, `attests ${cFirst}`);
  pinRan(t, "P-17.5");
});

test("P-17.6 a CRITICAL attested FIXED on a stale gated snapshot awaits re-attestation: the eligible non-author lane is fixed with the attests reason", (t) => {
  const log = begin();
  // cycle 2: codex's CRITICAL is fixed in-session and attested FIXED by claude-blind on snapshot A; gate_status then records
  // snapshot B (the plan edited) in the same cycle, so the attestation is stale and must be repeated on B (gate model: stale_critical)
  const staged = (name, routing, severity, edited) => {
    const r = new Review(name, { routing }).toCycle(2);
    const id = r.find("codex", severity, `${severity} defect`);
    r.adopt(id);
    r.fix(id);
    r.attest(id, "claude-blind");
    if (edited) {
      r.edit();
      run("gate_status", { run_id: r.id, snapshot: sha(r.plan), artifact_path: r.plan });
    }
    return { r, id };
  };
  const { r, id } = staged("p176-stale", "live", "CRITICAL", true);
  const { r: off } = staged("p176-stale-off", "off", "CRITICAL", true);
  const g = run("gate_status", { run_id: r.id });
  assert.match(JSON.stringify(g.reasons), /re-attest on the gated revision/, "the staged attestation is stale on the gated revision");
  const stale = delta(log, () => r.assign("codex"));
  assert.equal(stale.requests, 0);
  assert.equal(lastDecision(r, "codex", 2).fixed, `attests ${id}`);
  assert.equal(norm(stale.value.command, r), norm(off.assign("codex").command, off));
  // control: the attestation on the gated revision itself is not stale, so nothing awaits and codex is routed
  const { r: fresh } = staged("p176-fresh", "live", "CRITICAL", false);
  const routed = delta(log, () => fresh.assign("codex"));
  assert.equal(routed.requests, 1);
  assert.equal(lastDecision(fresh, "codex", 2).fixed, undefined);
  pinRan(t, "P-17.6");
});
