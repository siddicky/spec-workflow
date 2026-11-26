// The cap rule: a diff-scoped plan review that reaches the last cycle its cap allows (cycle 2 or later) can end OPEN
// with the cycle's resolved new must-fixes listed as not_blind_reviewed; every other rule of the gate holds as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(TD, "../server/review-tracker.mjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-cap-"));
Object.assign(process.env, {
  REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_REX: "0",
  REVIEW_TRACKER_NO_FSYNC: "1",
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TD, "../companions"),
});
const { tools } = await import(SERVER);
const run = (tool, args) => tools[tool].run(args);
const LANES = [{ lane: "claude", role: "verify" }, { lane: "muse", role: "discover" }, { lane: "grok", role: "discover" }];
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

class Review {
  constructor(name, { cap, scope = "diff" }) {
    this.base = path.join(root, name);
    fs.mkdirSync(this.base, { recursive: true });
    this.plan = path.join(this.base, "plan.md");
    this.edits = 0;
    this.files = 0;
    this.edit();
    const snap = scope === "diff" ? { snapshot: sha(this.plan), artifact_path: this.plan } : {};
    this.id = run("create_run", { name, lanes: LANES, base_dir: this.base, cycle_cap: cap, confirmation_scope: scope, review_contract_version: 0, ...snap }).run_id;
  }
  edit() {
    fs.writeFileSync(this.plan, `# plan\nedit ${++this.edits}\n`);
  }
  // every lane returns a review of the cycle
  reviewAll() {
    for (const { lane } of LANES) {
      const prompt = path.join(this.base, `prompt-${++this.files}.md`);
      fs.writeFileSync(prompt, "review\n");
      const a = run("assign_task", { run_id: this.id, lane, prompt_file: prompt });
      fs.writeFileSync(a.output_file, "ok\nVERDICT: SHIP\n");
      run("record_result", { run_id: this.id, lane });
    }
  }
  // cycles 1..n-1 are blind reviews that found nothing; the run then sits in cycle n with all lanes returned
  toCycle(n) {
    for (let c = 1; c < n; c++) {
      this.reviewAll();
      this.edit();
      run("next_cycle", { run_id: this.id, snapshot: sha(this.plan), artifact_path: this.plan });
    }
    this.reviewAll();
  }
  find(severity, scope) {
    const cycle = run("get_run", { run_id: this.id }).cycle;
    const r = run("ledger_add", { run_id: this.id, severity, description: `${severity} defect`, lane: "muse", repro: "r", ...(cycle >= 2 && scope ? { scope } : {}) });
    return r.id;
  }
  adopt(id) {
    run("adjudicate", { run_id: this.id, finding_id: id, disposition: "ADOPTED", evidence: "checked", force: true, note: "n" });
  }
  fix(id) {
    const cycle = run("get_run", { run_id: this.id }).cycle;
    run("adjudicate", { run_id: this.id, finding_id: id, disposition: "ADOPTED", force: true, cycle_fixed: cycle, note: "fix landed" });
  }
  gated() {
    this.edit();
    return run("gate_status", { run_id: this.id, snapshot: sha(this.plan), artifact_path: this.plan });
  }
  // a lane proposes the fix for an ADOPTED finding: the proposal is recorded and the lane becomes its author
  propose(id, lane = "claude") {
    const prompt = path.join(this.base, `prompt-${++this.files}.md`);
    fs.writeFileSync(prompt, "propose a fix\n");
    const a = run("assign_task", { run_id: this.id, lane, kind: "propose", prompt_file: prompt, finding_ids: [id] });
    fs.writeFileSync(a.output_file, "the fix\n");
    run("record_result", { run_id: this.id, lane, kind: "propose" });
  }
  attest(id, lane = "claude", stance = "FIXED") {
    run("attest", { run_id: this.id, lane, attestations: [{ finding_id: id, stance, evidence: "checked the fix" }] });
  }
  gate() {
    return run("gate_status", { run_id: this.id });
  }
}

// cycle 3 of cap 3: two must-fixes (MAJOR, CRITICAL) found in the cycle, both in the diff, adopted and fixed
function cycleThree(name) {
  const r = new Review(name, { cap: 3 });
  r.toCycle(3);
  const major = r.find("MAJOR", "in_diff");
  const critical = r.find("CRITICAL", "in_diff");
  r.adopt(major);
  r.adopt(critical);
  r.fix(major);
  r.fix(critical);
  r.gated();
  return { r, major, critical };
}

test("P-18.1 a diff review at the last cycle of its cap opens with the new fixes named as not blind-reviewed", () => {
  const { r, major, critical } = cycleThree("p181");
  r.attest(major);
  r.attest(critical);
  const g = r.gate();
  assert.equal(g.gate, "OPEN", JSON.stringify(g.reasons));
  assert.deepEqual(g.not_blind_reviewed.map((d) => d.id), [major, critical]);
  assert.deepEqual(g.not_blind_reviewed.map((d) => d.severity), ["MAJOR", "CRITICAL"]);
  assert.ok(g.not_blind_reviewed.every((d) => typeof d.title === "string" && d.title));
  assert.ok(g.warnings.some((w) => w.includes(major) && w.includes(critical) && /not blind-reviewed/.test(w)));
});

test("P-18.2 next_action closes that run and gate_at_close records the same list", () => {
  const { r, major, critical } = cycleThree("p182");
  r.attest(major);
  r.attest(critical);
  const na = run("next_action", { run_id: r.id });
  assert.equal(na.now[0].tool, "close_run", JSON.stringify(na.now[0]));
  const closed = run("close_run", { run_id: r.id, reason: "gate OPEN at the cap" });
  assert.equal(closed.gate_at_close.gate, "OPEN");
  assert.deepEqual(closed.gate_at_close.not_blind_reviewed.map((d) => d.id), [major, critical]);
});

test("P-19.1 the same review with one must-fix not fixed is HELD and names it", () => {
  const r = new Review("p191", { cap: 3 });
  r.toCycle(3);
  const fixed = r.find("MAJOR", "in_diff");
  const open = r.find("CRITICAL", "in_diff");
  r.adopt(fixed);
  r.adopt(open);
  r.fix(fixed);
  r.gated();
  r.attest(fixed);
  const g = r.gate();
  assert.equal(g.gate, "HELD");
  assert.ok(g.unresolved_must_fix.some((u) => u.startsWith(`${open}(`)), JSON.stringify(g.unresolved_must_fix));
  assert.ok(!g.not_blind_reviewed.some((d) => d.id === open));
});

test("P-19.2 the same review with a fix no other lane attested FIXED is HELD", () => {
  const { r, major, critical } = cycleThree("p192");
  r.attest(major);
  const g = r.gate();
  assert.equal(g.gate, "HELD");
  assert.ok(g.unresolved_must_fix.some((u) => u.startsWith(`${critical}(`)), JSON.stringify(g.unresolved_must_fix));
  const partial = new Review("p192b", { cap: 3 });
  partial.toCycle(3);
  const id = partial.find("MAJOR", "in_diff");
  partial.adopt(id);
  partial.fix(id);
  partial.gated();
  partial.attest(id, "claude", "PARTIAL");
  assert.equal(partial.gate().gate, "HELD");
  // a fix a lane proposed, attested FIXED only by that proposer: the proposer cannot attest its own fix, so nothing counts
  const authored = new Review("p192c", { cap: 3 });
  authored.toCycle(3);
  const mine = authored.find("MAJOR", "in_diff");
  authored.adopt(mine);
  authored.propose(mine, "claude");
  authored.fix(mine);
  authored.gated();
  assert.throws(() => authored.attest(mine, "claude"), /authored the proposed fix/);
  const held = authored.gate();
  assert.equal(held.gate, "HELD", JSON.stringify(held.reasons));
  assert.ok(held.unresolved_must_fix.some((u) => u.startsWith(`${mine}(`)), JSON.stringify(held.unresolved_must_fix));
  assert.ok(!held.not_blind_reviewed.some((d) => d.id === mine));
});

test("P-19.3 at cycle 2 of cap 3 a new attested fix still holds for a confirmation cycle", () => {
  const r = new Review("p193", { cap: 3 });
  r.toCycle(2);
  const id = r.find("MAJOR", "in_diff");
  r.adopt(id);
  r.fix(id);
  r.gated();
  r.attest(id);
  const g = r.gate();
  assert.equal(g.gate, "HELD");
  assert.deepEqual(g.not_blind_reviewed, []);
  assert.ok(g.reasons.some((x) => x.includes("their fixes have had no blind review") && x.includes("next_cycle")), JSON.stringify(g.reasons));
  assert.equal(run("next_action", { run_id: r.id }).now[0].tool, "next_cycle");
});

test("P-19.4 a cap-1 run in cycle 1 holds its attested fix for want of a blind review", () => {
  const r = new Review("p194", { cap: 1 });
  r.reviewAll();
  const id = r.find("MAJOR");
  r.adopt(id);
  r.fix(id);
  r.gated();
  r.attest(id);
  const g = r.gate();
  assert.equal(g.gate, "HELD");
  assert.deepEqual(g.not_blind_reviewed, []);
  assert.ok(g.reasons.some((x) => x.includes("their fixes have had no blind review")), JSON.stringify(g.reasons));
});

test("a must-fix found in cycle 2 and fixed and attested in cycle 3 of cap 3 stays HELD", () => {
  const r = new Review("early", { cap: 3 });
  r.toCycle(2);
  const id = r.find("MAJOR", "in_diff");
  r.adopt(id);
  r.edit();
  run("next_cycle", { run_id: r.id, snapshot: sha(r.plan), artifact_path: r.plan });
  r.reviewAll();
  r.fix(id);
  r.gated();
  r.attest(id);
  const g = r.gate();
  assert.equal(g.gate, "HELD", JSON.stringify(g.reasons));
  assert.ok(!g.not_blind_reviewed.some((d) => d.id === id), JSON.stringify(g.not_blind_reviewed));
});

test("a full-scope run at its last cycle stays HELD", () => {
  const r = new Review("full", { cap: 3, scope: "full" });
  r.toCycle(3);
  const id = r.find("MAJOR");
  r.adopt(id);
  r.fix(id);
  r.attest(id);
  const g = r.gate();
  assert.equal(g.gate, "HELD", JSON.stringify(g.reasons));
  assert.deepEqual(g.not_blind_reviewed, []);
});
