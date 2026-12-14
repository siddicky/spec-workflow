// AC-15 (model-routing plan, step 7): plan-review lanes are routed in cycles 2 and 3 only. Cycle 1, other stages and cycles, lanes without a menu and
// the settings a run saves are unchanged; a live lane launches the menu entry its decision ran, in the flags and in the approved environment.
// Run it through `node test/routing-pins.mjs AC-15`. Expected values are written out here, never read from the code under test.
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
const companionOf = (cmd) => /node '([^']+)'/.exec(cmd)?.[1] ?? null;

test("P-15.1 shadow, cycle 1: each review assignment makes one request with whole-plan diffstat, records a shadow plan_review decision and runs the off command", (t) => {
  const log = begin();
  const r = new Review("p151", { routing: "shadow" });
  const off = new Review("p151-off", { routing: "off" });
  const expectedLines = PLAN.split("\n").length;
  for (const lane of ["codex", "claude-blind"]) {
    const before = r.decisions().length;
    const a = delta(log, () => r.assign(lane));
    assert.equal(a.requests, 1, lane);
    const added = r.decisions().slice(before);
    assert.equal(added.length, 1, lane);
    assert.equal(added[0].point, "plan_review", lane);
    assert.equal(added[0].mode, "shadow", lane);
    assert.equal(added[0].fixed, undefined, lane);
    assert.equal(added[0].lane, lane);
    assert.deepEqual(added[0].state.diffstat, [{ path: "demo.plan.md", added: expectedLines, removed: 0 }], lane);
    assert.deepEqual(added[0].ran, added[0].fixed_choice, lane);
    assert.equal(norm(a.value.command, r), norm(off.assign(lane).command, off), `${lane} command differs from off`);
  }
  pinRan(t, "P-15.1");
});

test("P-15.2 shadow, cycle 2: each review makes one request, adds one plan_review decision and runs the command the off run runs", (t) => {
  const log = begin();
  const r = new Review("p152", { routing: "shadow" });
  const off = new Review("p152-off", { routing: "off" });
  for (const x of [r, off]) {
    x.assign("codex");
    x.assign("claude-blind");
    x.next();
  }
  for (const lane of ["codex", "claude-blind"]) {
    const before = r.decisions().length;
    const a = delta(log, () => r.assign(lane));
    assert.equal(a.requests, 1, lane);
    const added = r.decisions().slice(before);
    assert.equal(added.length, 1, lane);
    assert.equal(added[0].point, "plan_review");
    assert.equal(added[0].mode, "shadow");
    assert.equal(norm(a.value.command, r), norm(off.assign(lane).command, off), `${lane} command differs from the off run's`);
  }
  pinRan(t, "P-15.2");
});

test("P-15.3 live, fake (0, 0): the cycle-2 codex command keeps configured gpt-6.2-astra with routed standard effort medium in all four places", (t) => {
  const log = begin({ complexity: 0, capability: 0 });
  const r = new Review("p153", { routing: "live" }).toCycle(2);
  const off = new Review("p153-off", { routing: "off" }).toCycle(2);
  const a = r.assign("codex");
  const o = off.assign("codex");
  assert.deepEqual(launch(a.command), allFour("gpt-6.2-astra", "medium"));
  assert.deepEqual([companionOf(a.command), a.lane, a.role], [companionOf(o.command), o.lane, o.role]);
  const d = lastDecision(r, "codex", 2);
  assert.equal(d.trace.tier, "quick");
  assert.equal(d.ran.tier, "standard");
  assert.equal(d.trace.vendor_reason, "configured provider");
  assert.ok(guards(d).includes("review floor"));
  assert.deepEqual(d.ran, d.routed);
  assert.equal(log.count(), 1);
  pinRan(t, "P-15.3");
});

test("P-15.4 live, fake (4, 4): the cycle-2 claude-blind command keeps claude-opus-5-5 and routes effort to high; companion, lane and role are the off run's; the lane's saved settings are unchanged", (t) => {
  begin({ complexity: 4, capability: 4 });
  const lanes = [CODEX, { ...BLIND, effort: "low" }];
  const r = new Review("p154", { routing: "live", lanes }).toCycle(2);
  const off = new Review("p154-off", { routing: "off", lanes }).toCycle(2);
  const a = r.assign("claude-blind");
  const o = off.assign("claude-blind");
  assert.deepEqual(launch(a.command), allFour("claude-opus-5-5", "high"));
  assert.equal(lastDecision(r, "claude-blind", 2).ran.tier, "high");
  assert.deepEqual([companionOf(a.command), a.lane, a.role], [companionOf(o.command), o.lane, o.role]);
  const lane = run("status", { run_id: r.id }).lanes["claude-blind"];
  assert.deepEqual([lane.model, lane.effort], ["claude-opus-5-5", "low"]);
  assert.deepEqual(launch(o.command), allFour("claude-opus-5-5", "low"));
  pinRan(t, "P-15.4");
});

test("P-15.5 a custom menu and ceiling are saved and shown, and the cycle-2 codex review launches the menu's standard effort with configured model", (t) => {
  begin({ complexity: 4, capability: 4 }); // routes above standard unless the ceiling holds it
  const menu = router.defaultMenu();
  menu.codex.find((e) => e.tier === "standard").effort = "high";
  const r = new Review("p155", { routing: "live", routing_menu: menu, routing_ceiling: "standard" });
  assert.equal(r.created.routing.mode, "live");
  assert.deepEqual(r.created.routing.menu, menu);
  assert.equal(r.created.routing.ceiling, "standard");
  const status = run("status", { run_id: r.id }).routing;
  assert.equal(status.mode, "live");
  assert.deepEqual(status.menu, menu);
  assert.equal(status.ceiling, "standard");
  r.toCycle(2);
  assert.deepEqual(launch(r.assign("codex").command), allFour("gpt-6.2-astra", "high"));
  assert.equal(lastDecision(r, "codex", 2).ran.tier, "standard");
  pinRan(t, "P-15.5");
});

test("P-15.6 create_run refuses each invalid routing setting naming the entry and leaves no run directory; with no routing it records shadow under the fake and off with no key", (t) => {
  begin();
  const cases = [
    ["codex quick effort ultra", (m) => { m.codex.find((e) => e.tier === "quick").effort = "ultra"; }, '"ultra"'],
    ["claude tier list {}", (m) => { m.claude = {}; }, "{}"],
    ["per-tier model refused", (m) => { m.claude.find((e) => e.tier === "standard").model = "claude-sonnet-5-5"; }, "is not allowed here"],
    ["models key default", (m) => { m.models.default = m.claude; }, "default"],
    ["models key with a space", (m) => { m.models["bad model"] = m.claude; }, "bad model"],
    ["executor_vendor refused", (m) => { m.executor_vendor = { quick: "run", standard: "run", high: "run" }; }, "executor_vendor"],
    ["gemini-4-carbon unsupported xhigh", (m) => { m.models["gemini-4-carbon"].find((e) => e.tier === "high").effort = "xhigh"; }, '"xhigh"'],
  ];
  let n = 0;
  const attempt = (args) => {
    const base = path.join(root, `p156-refused-${n++}`);
    assert.throws(() => run("create_run", { name: "refused", lanes: ["codex"], base_dir: base, ...args }), (err) => {
      attempt.message = err.message;
      return true;
    });
    assert.equal(fs.existsSync(base), false, `a refusal left ${base}`);
    return attempt.message;
  };
  for (const [name, mutate, quoted] of cases) {
    const menu = router.defaultMenu();
    mutate(menu);
    assert.ok(attempt({ routing: "live", routing_menu: menu }).includes(quoted), `${name}: the message does not name ${quoted}`);
  }
  assert.ok(attempt({ routing: "live", routing_ceiling: "top" }).includes('"top"'));
  // no routing: shadow under the fake, off with a reason that names the missing key in a child with no TypeSafe key
  const shadow = new Review("p156-default", { routing: null });
  assert.equal(shadow.created.routing.mode, "shadow");
  assert.equal(shadow.state().routing.mode, "shadow");
  const base = path.join(root, "p156-nokey");
  const out = noKeyChild(`
    const { tools } = await import(${JSON.stringify(SERVER)});
    const r = tools.create_run.run({ name: "nokey", lanes: ["codex"], base_dir: ${JSON.stringify(base)} });
    console.log(JSON.stringify(r.routing));
  `);
  assert.equal(out.mode, "off");
  assert.match(out.mode_reason, /no TypeSafe API key/);
  pinRan(t, "P-15.6");
});

test("P-15.7 the cycle-2 request holds exactly the eight plan-review fields: the plan diff, the open finding, the spec's stakes and nothing else", (t) => {
  const log = begin();
  const r = new Review("p157", { routing: "live" });
  r.find("claude-blind", "MAJOR", "SENTINEL_FINDING is a defect in the plan");
  fs.appendFileSync(r.plan, "SENTINEL_PLAN_LINE\nedit b\nedit c\nedit d\nedit e\n"); // five added lines in one file
  run("next_cycle", { run_id: r.id, snapshot: sha(r.plan), artifact_path: r.plan, force: true });
  r.assign("codex");
  const request = log.lines().at(-1);
  assert.deepEqual(request.state, {
    point: "plan_review",
    role: "verify",
    lens: "plan lens",
    cycle: 2,
    diffstat: [{ path: "demo.plan.md", added: 5, removed: 0 }],
    open_findings: { critical: 0, major: 1, minor: 0, note: 0 },
    awaiting_attestation: 0,
    stakes: SPEC_STAKES.join("\n"),
  });
  const whole = JSON.stringify(request);
  for (const secret of ["SENTINEL_PLAN_LINE", "SENTINEL_FINDING", "PLAN_STAKES_MARKER"]) assert.ok(!whole.includes(secret), `the request holds ${secret}`);
  assert.ok(request.state.stakes.includes("SPEC_STAKES_MARKER"));
  // with no spec beside the plan the plan's own Stakes section is read (PD-11)
  const alone = new Review("p157-plan-only", { routing: "live", spec: null }).toCycle(2);
  alone.assign("codex");
  assert.equal(log.lines().at(-1).state.stakes, "- PLAN_STAKES_MARKER only the plan has this");
  pinRan(t, "P-15.7");
});

test("P-15.8 a pr-stage run in cycle 2 makes no request with `stage pr`, while a ralplan run in cycle 4 is routed effort-only", (t) => {
  const log = begin({ complexity: 4, capability: 4 });
  const pr = new Review("p158-pr", { routing: "live", skeleton_stage: "pr" }).toCycle(2);
  const prOff = new Review("p158-pr-off", { routing: "off", skeleton_stage: "pr" }).toCycle(2);
  const a = delta(log, () => pr.assign("codex"));
  assert.equal(a.requests, 0);
  assert.equal(lastDecision(pr, "codex", 2).fixed, "stage pr");
  assert.equal(norm(a.value.command, pr), norm(prOff.assign("codex").command, prOff));
  const four = new Review("p158-c4", { routing: "live", cycle_cap: 4 }).toCycle(4);
  const b = delta(log, () => four.assign("codex"));
  assert.equal(b.requests, 1);
  const d4 = lastDecision(four, "codex", 4);
  assert.equal(d4.fixed, undefined);
  assert.equal(d4.ran.tier, "high");
  assert.deepEqual(launch(b.value.command), allFour("gpt-6.2-astra", "high"));
  pinRan(t, "P-15.8");
});

test("P-15.9 assign_task stays synchronous in live: the routed cycle-2 review returns a plain object whose command is readable without await", (t) => {
  begin({ complexity: 4, capability: 4 });
  const r = new Review("p159", { routing: "live" }).toCycle(2);
  const a = r.assign("codex");
  assert.equal(typeof a.then, "undefined");
  assert.equal(Object.getPrototypeOf(a), Object.prototype);
  assert.equal(typeof a.command, "string");
  assert.notDeepEqual(launch(a.command), FIXED_CODEX, "the review was not routed");
  assert.deepEqual(launch(a.command), allFour("gpt-6.2-astra", "high"));
  // test/lane-mode.test.mjs and test/lane-mcp.test.mjs are not edited by this plan
  try {
    const changed = execFileSync("git", ["status", "--porcelain", "--", "test/lane-mode.test.mjs", "test/lane-mcp.test.mjs"], { cwd: path.join(TD, ".."), encoding: "utf8" });
    assert.equal(changed.trim(), "");
  } catch (err) {
    if (err.code === "ERR_ASSERTION") throw err; // not a git checkout: nothing to compare
  }
  pinRan(t, "P-15.9");
});

test("P-15.10 a lane with no model or effort is routed effort-only and a muse lane omitted from the menu is fixed `no menu for muse`; neither is invalid input", (t) => {
  const log = begin();
  const lanes = [{ lane: "codex", role: "verify" }, { lane: "muse", role: "verify" }];
  const noMuseMenu = router.defaultMenu();
  delete noMuseMenu.muse;
  const r = new Review("p1510", { routing: "live", lanes, routing_menu: noMuseMenu }).toCycle(2);
  const off = new Review("p1510-off", { routing: "off", lanes }).toCycle(2);
  const codex = delta(log, () => r.assign("codex"));
  assert.equal(codex.requests, 1);
  const d = lastDecision(r, "codex", 2);
  assert.equal(d.fixed_choice.effort, null);
  assert.equal(d.fixed_choice.model, null);
  assert.equal(d.fallback, undefined);
  assert.equal(d.fixed, undefined);
  assert.equal(d.ran.tier, "standard");
  assert.equal(d.ran.model, null);
  assert.deepEqual(launch(codex.value.command), { flag_model: null, flag_effort: "medium", env_model: null, env_effort: null });
  const muse = delta(log, () => r.assign("muse"));
  assert.equal(muse.requests, 0);
  const m = lastDecision(r, "muse", 2);
  assert.equal(m.fixed, "no menu for muse");
  assert.notEqual(m.fallback, "invalid input");
  assert.equal(norm(muse.value.command, r), norm(off.assign("muse").command, off));
  pinRan(t, "P-15.10");
});

test("P-15.11 live cycle-1 review routes effort-only on whole-plan diffstat while keeping configured models and fixed_choice", (t) => {
  const log = begin({ complexity: 0, capability: 0 });
  const r = new Review("p1511", { routing: "live" });
  const expectedLines = PLAN.split("\n").length;
  for (const [lane, model] of [["codex", "gpt-6.2-astra"], ["claude-blind", "claude-opus-5-5"]]) {
    const a = delta(log, () => r.assign(lane));
    assert.equal(a.requests, 1, lane);
    const d = lastDecision(r, lane, 1);
    assert.equal(d.fixed, undefined, lane);
    assert.equal(d.ran.tier, "standard", lane);
    assert.equal(d.ran.model, model, lane);
    assert.equal(d.ran.effort, "medium", lane);
    assert.deepEqual(d.state.diffstat, [{ path: "demo.plan.md", added: expectedLines, removed: 0 }], lane);
    assert.deepEqual(launch(a.value.command), allFour(model, "medium"), lane);
  }
  assert.deepEqual(r.decisions().find((d) => d.lane === "codex").fixed_choice, { vendor: "codex", model: "gpt-6.2-astra", effort: "medium", tier: null });
  pinRan(t, "P-15.11");
});
