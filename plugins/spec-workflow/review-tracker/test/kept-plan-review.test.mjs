// Plan-review behaviours kept from the former suite: cap rule, fix attestation, corroboration, re-reports, hand-over of ledgers.
import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { refusal } from "./helpers/kept.mjs";

const env = setupTestEnv("rt-kept-review-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const run = async (tool, args) => tools[tool].run(args);
const LANES = [{ lane: "claude", role: "verify" }, { lane: "muse", role: "discover" }, { lane: "grok", role: "discover" }];
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

class Review {
  static async open(name, { cap = 3, scope = "diff", contract = 0, lanes = LANES, params = {} } = {}) {
    const r = new Review();
    r.base = path.join(env.root, name);
    fs.mkdirSync(r.base, { recursive: true });
    r.plan = path.join(r.base, "plan.md");
    r.n = 0;
    r.edit();
    r.created = await run("create_run", { name, lanes, base_dir: r.base, cycle_cap: cap, confirmation_scope: scope, review_contract_version: contract, snapshot: sha(r.plan), ...(scope === "diff" ? { artifact_path: r.plan } : {}), ...params });
    r.id = r.created.run_id;
    return r;
  }
  edit() { fs.writeFileSync(this.plan, `# plan\nedit ${++this.n}\n`); }
  call(tool, args = {}) { return run(tool, { run_id: this.id, ...args }); }
  bytes() { return fs.readFileSync(this.created.tracker_file, "utf8"); }
  refused(tool, args = {}) { return refusal(() => this.call(tool, args), () => this.bytes()); }
  async assign(lane, kind, extra = {}) {
    const prompt = path.join(this.base, `prompt-${++this.n}.md`);
    fs.writeFileSync(prompt, `${kind ?? "review"}\n`);
    return this.call("assign_task", { lane, prompt_file: prompt, ...(kind ? { kind } : {}), ...extra });
  }
  async review(lane, findings, verdict = "SHIP") {
    const a = await this.assign(lane);
    fs.writeFileSync(a.output_file, `${findings ? `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: sha(this.plan), findings })}` : "ok"}\nVERDICT: ${verdict}\n`);
    return this.call("record_result", { lane, exit_code: 0 });
  }
  async reviewAll() { for (const { lane } of LANES) await this.review(lane); }
  async nextCycle() { this.edit(); return this.call("next_cycle", { snapshot: sha(this.plan), artifact_path: this.plan }); }
  async toCycle(n) { for (let c = 1; c < n; c++) { await this.reviewAll(); await this.nextCycle(); } await this.reviewAll(); }
  async find(severity, extra = {}) { return (await this.call("ledger_add", { severity, description: `${severity} defect ${++this.n}`, lane: "muse", repro: "r", ...extra })).id; }
  adopt(id, extra = {}) { return this.call("adjudicate", { finding_id: id, disposition: "ADOPTED", evidence: "checked", force: true, note: "n", ...extra }); }
  async fix(id) { return this.adopt(id, { cycle_fixed: (await this.call("get_run")).cycle, note: "fix landed" }); }
  gated() { this.edit(); return this.call("gate_status", { snapshot: sha(this.plan), artifact_path: this.plan }); }
  attest(id, lane = "claude", stance = "FIXED", extra = {}) { return this.call("attest", { lane, attestations: [{ finding_id: id, stance, evidence: "checked the fix" }], ...extra }); }
  gate() { return this.call("gate_status"); }
}

const major = (id, extra = {}) => ({ local_id: id, severity: "MAJOR", realism: "EXPECTED", description: `defect ${id}`, evidence: "plan.md:1", fix: "fix it", scope_kind: "requirement", scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output", ...extra });

describe("the cap rule", () => {
  test("a diff review at the last cycle of its cap opens once every new fix is attested, and names the fixes no blind lane saw", async () => {
    const r = await Review.open("cap-open");
    await r.toCycle(3);
    const ids = [await r.find("MAJOR", { scope: "in_diff" }), await r.find("CRITICAL", { scope: "in_diff" })];
    for (const id of ids) { await r.adopt(id); await r.fix(id); }
    await r.gated();
    assert.equal((await r.gate()).gate, "HELD", "not attested yet");
    for (const id of ids) await r.attest(id);
    const g = await r.gate();
    assert.equal(g.gate, "OPEN", JSON.stringify(g.reasons));
    assert.deepEqual(g.not_blind_reviewed.map((d) => d.id), ids);
    assert.equal((await r.call("next_action")).now[0].tool, "close_run");
    const closed = await r.call("close_run", { reason: "gate OPEN at the cap" });
    assert.deepEqual(closed.gate_at_close.not_blind_reviewed.map((d) => d.id), ids);
  });

  test("below the cap an attested new fix still holds for a confirmation cycle; one unfixed must-fix holds at the cap", async () => {
    const early = await Review.open("cap-early");
    await early.toCycle(2);
    const a = await early.find("MAJOR", { scope: "in_diff" });
    await early.adopt(a); await early.fix(a); await early.gated(); await early.attest(a);
    assert.equal((await early.gate()).gate, "HELD");
    await early.nextCycle();
    await early.reviewAll();
    assert.equal((await early.gate()).gate, "OPEN");
    const late = await Review.open("cap-unfixed", { cap: 2 });
    await late.toCycle(2);
    const b = await late.find("CRITICAL", { scope: "in_diff" });
    await late.adopt(b);
    const g = await late.gate();
    assert.equal(g.gate, "HELD");
    assert.ok(g.unresolved_must_fix.some((u) => u.startsWith(`${b}(`)));
  });
});

describe("fixes and attestations", () => {
  test("PARTIAL keeps the gate held, the lane that proposed a fix may not attest it, another lane's FIXED opens it", async () => {
    const r = await Review.open("attest", { scope: "full", cap: 4 });
    await r.reviewAll();
    const id = await r.find("MAJOR");
    await r.adopt(id);
    const p = await r.assign("claude", "propose", { finding_ids: [id] });
    fs.writeFileSync(p.output_file, "the fix\n");
    await r.call("record_result", { lane: "claude", kind: "propose" });
    await r.nextCycle();
    await r.fix(id);
    await r.reviewAll();
    assert.match(await r.refused("attest", { lane: "claude", attestations: [{ finding_id: id, stance: "FIXED", evidence: "mine" }] }), /propos|own/i);
    await r.attest(id, "grok", "PARTIAL");
    assert.equal((await r.gate()).gate, "HELD");
    assert.match(await r.refused("attest", { lane: "grok", attestations: [{ finding_id: id, stance: "FIXED", evidence: "again" }] }), /already attested PARTIAL/);
    await r.attest(id, "grok", "FIXED", { force: true });
    const g = await r.gate();
    assert.equal(g.unresolved_must_fix.length, 0, JSON.stringify(g));
  });

  test("a finding that was never adopted has no fix to attest", async () => {
    const r = await Review.open("unadopted");
    await r.reviewAll();
    const id = await r.find("MAJOR");
    assert.match(await r.refused("attest", { lane: "claude", attestations: [{ finding_id: id, stance: "FIXED", evidence: "x" }] }), /only ADOPTED/i);
  });

  test("a must-fix reported again after its attested fix reopens it", async () => {
    const r = await Review.open("rereport", { cap: 4 });
    await r.reviewAll();
    const id = await r.find("MAJOR");
    await r.adopt(id);
    await r.nextCycle();
    await r.fix(id);
    await r.reviewAll();
    await r.attest(id);
    assert.equal((await r.gate()).unresolved_must_fix.length, 0);
    await r.call("ledger_add", { severity: "MAJOR", description: "still broken", lane: "grok", duplicate_of: id, repro: "r", evidence: "seen again", scope: "in_diff" });
    const g = await r.gate();
    assert.equal(g.gate, "HELD");
    assert.ok(JSON.stringify([g.unresolved_must_fix, g.unadjudicated_must_fix, g.reasons]).includes(id), JSON.stringify(g));
  });
});

describe("the ledger", () => {
  test("a lane cannot confirm its own report; a second lane's independent report corroborates it", async () => {
    const r = await Review.open("corroborate");
    await r.reviewAll();
    const id = await r.find("MAJOR");
    assert.match(await r.refused("attest", { lane: "muse", attestations: [{ finding_id: id, stance: "CONFIRM", evidence: "mine" }] }), /its own report/);
    assert.match(await r.refused("attest", { lane: "grok", attestations: [{ finding_id: id, stance: "REFUTE" }] }), /evidence/);
    const dup = await r.find("MAJOR", { lane: "grok" });
    await r.call("link_duplicate", { finding_id: dup, duplicate_of: id });
    const f = (await r.call("get_run")).findings.find((x) => x.id === id);
    assert.ok(JSON.stringify(f.independent_reports).includes("grok"));
    assert.match(await r.refused("link_duplicate", { finding_id: id, duplicate_of: id }), /itself|same/i);
  });

  test("structured findings must be reconciled before the next cycle; every refused mapping records nothing", async () => {
    const r = await Review.open("reconcile", { contract: 1, lanes: [{ lane: "claude", role: "verify" }] });
    await r.review("claude", [major("A"), major("B")], "FIX-FIRST (2 must-fix)");
    assert.match(await r.refused("next_cycle", { snapshot: sha(r.plan), artifact_path: r.plan }), /reconcil/i);
    await r.refused("reconcile_review", { lane: "claude", resolutions: [{ local_id: "A", disposition: "new", finding_id: "F-999", evidence: "x" }] });
    await r.refused("reconcile_review", { lane: "claude", resolutions: [{ local_id: "Z", disposition: "rejected", evidence: "x" }] });
    assert.equal((await r.gate()).gate, "HELD");
  });

  test("a stated must-fix count that differs from the listed findings needs evidence before the review reconciles", async () => {
    const r = await Review.open("count", { contract: 1, lanes: [{ lane: "claude", role: "verify" }] });
    await r.review("claude", [major("A")], "FIX-FIRST (3 must-fix)");
    const id = await r.find("MAJOR", { lane: "claude", scope_kind: "requirement", scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output", evidence: "plan.md:1" });
    const resolutions = [{ local_id: "A", disposition: "new", finding_id: id, evidence: "same defect" }];
    assert.match(await r.refused("reconcile_review", { lane: "claude", resolutions }), /count/i);
    await r.call("reconcile_review", { lane: "claude", resolutions, count_mismatch_evidence: "the lane counted one defect three times" });
  });
});

describe("lanes and runs", () => {
  test("a lane has one task in flight, an abandoned lane is not waited for, and a reviewed lane is not asked twice", async () => {
    const r = await Review.open("lanes");
    await r.assign("claude");
    assert.match(await r.refused("assign_task", { lane: "claude", prompt_file: r.plan }), /in flight|already/i);
    assert.match(await r.refused("record_result", { lane: "muse", exit_code: 0 }), /unassigned/);
    await r.review("muse");
    assert.match(await r.refused("assign_task", { lane: "muse", prompt_file: r.plan }), /verdict shopping|already returned/i);
    assert.match(await r.refused("abandon_lane", { lane: "claude" }), /in flight/);
    await r.call("record_result", { lane: "claude", dead: true });
    await r.call("abandon_lane", { lane: "claude", note: "the terminal died" });
    await r.review("grok");
    const g = await r.gate();
    assert.ok(!g.reasons.some((x) => /not final.*claude/.test(x)), JSON.stringify(g));
  });

  test("an empty output is a dead lane, and the gate waits for a voting lane that did not return", async () => {
    const r = await Review.open("dead");
    const a = await r.assign("claude");
    fs.writeFileSync(a.output_file, "");
    const rec = await r.call("record_result", { lane: "claude", exit_code: 1 });
    assert.notEqual(rec.status, "returned");
    assert.equal((await r.gate()).gate, "HELD");
  });

  test("next_cycle past the cap is refused and tells how to end; a closed run takes no more calls", async () => {
    const r = await Review.open("cap-hard", { cap: 1 });
    await r.reviewAll();
    assert.match(await r.refused("next_cycle", { snapshot: sha(r.plan), artifact_path: r.plan }), /cycle_cap/);
    assert.match(await r.refused("close_run", { reason: "x", expected_gate: "HELD" }), /expected|OPEN/i);
    await r.call("close_run", { reason: "done" });
    for (const [tool, args] of [["ledger_add", { severity: "NOTE", description: "late" }], ["next_cycle", {}], ["assign_task", { lane: "claude", prompt_file: r.plan }], ["close_run", { reason: "again" }]]) {
      assert.match(await r.refused(tool, args), /closed/, tool);
    }
  });

  test("carry_from seeds the ledger of a restarted review with what the closed run left open", async () => {
    const r = await Review.open("carry-source", { cap: 1 });
    await r.reviewAll();
    const id = await r.find("MAJOR");
    await r.adopt(id);
    await r.call("close_run", { reason: "cap", force: true });
    const next = await Review.open("carry-target", { params: { carry_from: r.id } });
    const got = await next.call("get_run");
    const carried = got.findings.find((f) => f.carried_from);
    assert.ok(carried, JSON.stringify(got.findings));
    assert.equal(carried.disposition, "ADOPTED");
    await next.reviewAll();
    assert.equal((await next.gate()).gate, "HELD", "the carried must-fix still holds");
  });

  test("a tracker of another format is refused by every tool and left as it is", async () => {
    const r = await Review.open("format");
    const st = JSON.parse(r.bytes());
    st.tracker_format = 99;
    fs.writeFileSync(r.created.tracker_file, JSON.stringify(st));
    for (const tool of ["gate_status", "next_action", "get_run", "next_cycle"]) assert.match(await r.refused(tool), /tracker_format|format/i, tool);
  });
});
