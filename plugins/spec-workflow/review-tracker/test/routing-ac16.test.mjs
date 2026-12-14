// AC-16 (model-routing plan, step 8): wave-gate lanes are routed and the closing gate stays fixed. A gate cycle with a task still open
// routes each reviewing lane on a menu entry between `standard` and `high`; a lane PD-7 keeps fixed, or that the kill switch, a timeout or
// low confidence leaves on fixed settings, launches today's command; a gate cycle opened with no open task makes no request. Run it through
// `node test/routing-pins.mjs AC-16`. Expected values are the plan's `## Pins` P-16.1 to P-16.8 and P-1.1's menu, written out here (not read
// from the router): claude standard claude-sonnet-5-5/high, high claude-opus-5-5/medium; codex gpt-6.2-sol at medium and high. Builds are
// created under old rules, as test/routing-ac06.test.mjs does, in their own temporary git repos; the fake stands in for TypeSafe.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, startLog } from "./routing-fixtures.mjs";
import { makePlan, flow, git, write } from "./routing-ac-flow.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac16-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
resetRouting();
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
delete process.env.REX_SESSION;
process.env.REVIEW_TRACKER_REX = "0";
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(HERE, "..", "companions");
const { tools, setLegacyRules } = await import(path.join(SERVER, "review-tracker.mjs"));
setLegacyRules(true);
const F = flow({ tools, root });
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const call = (name, args) => tools[name].run(args);

const SPEC_STAKES_MARKER = "SPEC_STAKES_MARKER";
const SPEC_STAKES = `- ${SPEC_STAKES_MARKER} a verifier is never weakened`;
const SPEC = `# spec\n\n## Stakes\n\n- Never acceptable:\n  ${SPEC_STAKES}\n- Routine scale: small\n`;
const plan = (n) => makePlan({ slug: "gate", steps: ["a", "b", "c"].slice(0, n).map((x) => ({ files: `src/${x}.mjs`, check: "test -f README.md", title: `Add ${x}` })) });
const SENTINEL = "SENTINEL_LINE_ONLY_IN_THE_MERGED_DIFF";

let seq = 0;
// a build of `n` tasks (one step each) with the approved spec beside its plan, the light gate off so every gate is full
const build = async (label, n, extra = {}) => {
  const name = `${label}-${seq++}`;
  const repo = path.join(root, name, "repo");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "fixture@localhost");
  git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  write(path.join(repo, ".gitignore"), ".spec-ralph/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  const planFile = path.join(root, name, "p.plan.md");
  write(planFile, plan(n));
  write(path.join(root, name, "p.md"), SPEC);
  const run = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, light_gate_max_lines: 0, ...extra });
  return { name, repo, run };
};
const letter = (id) => ({ "T-1": "a", "T-2": "b", "T-3": "c" })[id];
// a wave of `ids`: each task iterated, attested FIXED, merged; then the gate cycle is opened. Returns the open_wave_gate result.
const wave = async (b, ids) => {
  await F.route(b, ids);
  for (const id of ids) {
    const lane = await F.assignIteration(b, id);
    await F.finishIteration(b, lane, `mkdir -p src && printf '${SENTINEL}\\n' > src/${letter(id)}.mjs`);
    const at = await F.assignAttest(b, lane);
    F.recordAttest(b, lane, at, "FIXED");
  }
  const a = await call("assign_wave_merge", { run_id: b.run.run_id });
  F.runCommand(a.command, "true");
  await call("record_wave_merge", { run_id: b.run.run_id });
  return call("open_wave_gate", { run_id: b.run.run_id });
};
const gateStateFile = (b, gate) => {
  const dir = path.join(b.repo, ".spec-ralph");
  const hit = fs.readdirSync(dir, { recursive: true }).find((f) => f.endsWith("review-run/tracker.json") && read(path.join(dir, f)).run_id === gate.gate_run_id);
  return path.join(dir, hit);
};

// ---- gate helpers

const stateFiles = new Map();
const gateState = (b, gate) => {
  if (!stateFiles.has(gate.gate_run_id)) {
    const dir = path.join(b.repo, ".spec-ralph");
    const hit = fs.readdirSync(dir, { recursive: true }).find((f) => f.endsWith("review-run/tracker.json") && read(path.join(dir, f)).run_id === gate.gate_run_id);
    stateFiles.set(gate.gate_run_id, path.join(dir, hit));
  }
  return read(stateFiles.get(gate.gate_run_id));
};
const decisionsOf = (b, gate) => gateState(b, gate).routing.decisions.filter((d) => d.fixed !== "aux task" && d.cycle === gate.cycle);
const filled = (b, gate, lane) => {
  const prompt = path.join(root, b.name, `gate${gate.cycle}-${lane}.prompt.md`);
  write(prompt, gate.gate_lanes.find((l) => l.lane === lane).prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "filled"));
  return prompt;
};
// the tracker-built review command of a gate lane (no command override: the routed pair is only applied to a generated command)
const assignLane = (b, gate, lane) =>
  tools.assign_task.run({
    run_id: gate.gate_run_id,
    lane,
    prompt_file: filled(b, gate, lane),
    output_file: path.join(root, b.name, `gate${gate.cycle}-${lane}.out.md`),
    err_file: path.join(root, b.name, `gate${gate.cycle}-${lane}.err`),
  });
// a gate cycle returned clean (tracker-generated assignment, scripted output written to output_file), then recorded
const returnGate = async (b, gate, { before } = {}) => {
  for (const { lane } of gate.gate_lanes) {
    const out = path.join(root, b.name, `gate${gate.cycle}-${lane}-canned.out.md`);
    const a = tools.assign_task.run({ run_id: gate.gate_run_id, lane, prompt_file: filled(b, gate, lane), output_file: out });
    write(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\nVERDICT: SHIP\n`);
    call("record_result", { run_id: gate.gate_run_id, lane, exit_code: 0 });
  }
  before?.();
  return call("record_wave_gate", { run_id: b.run.run_id });
};
// two MAJORs of the wave-1 gate, adopted (the larger id first), so the gate run holds findings whose fix wave 2 lands
const adoptTwo = (b, gate) => {
  const ids = [1, 2].map((n) => call("ledger_add", { run_id: gate.gate_run_id, severity: "MAJOR", description: `major defect ${n}`, lane: "codex", repro: "r", evidence: "src/a.mjs:1", scope_kind: "requirement", scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output" }).id);
  for (const id of [...ids].reverse()) call("adjudicate", { run_id: gate.gate_run_id, finding_id: id, disposition: "ADOPTED", evidence: "checked", force: true, note: "n" });
  return ids;
};
// the second gate cycle of a 3-task build (T-3 stays open) or of a 2-task build (T-2 is the last task: the closing gate)
const secondGate = async (b, { findings = false } = {}) => {
  const g1 = await wave(b, ["T-1"]);
  const ids = findings ? adoptTwo(b, g1) : [];
  const recorded = await returnGate(b, g1);
  const next = findings ? recorded.new_tasks : ["T-2"];
  const g2 = await wave(b, findings ? next : ["T-2"]);
  return { g1, g2, ids };
};
const lanesOf = (gate) => gate.gate_lanes.map((l) => l.lane);
// "string-equal commands": run ids, attempt ids and temp roots replaced with fixed tokens
const norm = (b, gate, cmd) => {
  const st = F.stateOf(b);
  return cmd
    .split(gate.gate_run_id).join("<GATE>")
    .split(st.run_id).join("<RUN>")
    .split(st.run8).join("<RUN8>")
    .split(path.join(root, b.name)).join("<TMP>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<ATTEMPT>");
};
// "launch settings" of a review command: its --model, --effort, SPEC_APPROVED_MODEL and SPEC_APPROVED_EFFORT values
const launch = (cmd) => ({
  flag_model: /--model '([^']+)'/.exec(cmd)?.[1] ?? null,
  flag_effort: /--effort (\S+)/.exec(cmd)?.[1] ?? null,
  env_model: /SPEC_APPROVED_MODEL='([^']+)'/.exec(cmd)?.[1] ?? null,
  env_effort: /SPEC_APPROVED_EFFORT='([^']+)'/.exec(cmd)?.[1] ?? null,
});
const allFour = (model, effort) => ({ flag_model: model, flag_effort: effort, env_model: model, env_effort: effort });
const NONE = allFour(null, null);
// effort-only routed pairs for default gate_lanes (gpt-6.2-sol and claude-sonnet-5-5) from server/routing-menu.json
const MENU = {
  codex: { standard: ["gpt-6.2-sol", "medium"], high: ["gpt-6.2-sol", "high"] },
  claude: { standard: ["claude-sonnet-5-5", "high"], high: ["claude-sonnet-5-5", "xhigh"] },
};
const FIXED_RAN = {
  codex: { vendor: "codex", model: "gpt-6.2-sol", effort: "medium", tier: null },
  "claude-blind": { vendor: "claude", model: "claude-sonnet-5-5", effort: "high", tier: null },
};

// the commands of each gate lane of the off build's second gate, and of `variant`'s, assigned in the same order
const offCommands = async (label, n, opts) => {
  const off = await build(`${label}-off`, n, { routing: "off" });
  const { g2 } = await secondGate(off, opts);
  const out = Object.fromEntries(lanesOf(g2).map((lane) => [lane, norm(off, g2, assignLane(off, g2, lane).command)]));
  await call("close_impl_run", { run_id: off.run.run_id, outcome: "aborted" }); // frees its port reservation: the next run gets the same port
  return out;
};

// ---- the pins

test("P-16.1 live build with two tasks, wave 1 lands task 1 while task 2 is open: each gate lane's review makes one request, records a gate decision and launches the menu entry of its tier", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const log = startLog(root);
  const b = await build("p161", 2, { routing: "live" });
  const gate = await wave(b, ["T-1"]);
  assert.equal(gate.cycle, 1);
  assert.deepEqual(lanesOf(gate), ["codex", "claude-blind"]);
  const expected = { codex: MENU.codex.standard, "claude-blind": MENU.claude.standard };
  for (const lane of lanesOf(gate)) {
    const before = log.count();
    const a = assignLane(b, gate, lane);
    assert.equal(log.count() - before, 1, `${lane}: one request`);
    const d = decisionsOf(b, gate).filter((x) => x.lane === lane).at(-1);
    assert.equal(d.point, "gate");
    assert.equal(d.mode, "live");
    assert.equal(d.routed.tier, "standard");
    assert.deepEqual(launch(a.command), allFour(...expected[lane]), `${lane} launch settings`);
    assert.deepEqual([d.ran.model, d.ran.effort, d.ran.tier], [...expected[lane], "standard"]);
  }
  pinRan(t, "P-16.1");
});

test("P-16.2 wave 2 lands task 2 with no task open (closing gate): each gate lane's review routes effort-only while keeping configured models", async (t) => {
  resetRouting();
  setFake({ complexity: 4, capability: 4 });
  const log = startLog(root);
  const b = await build("p162", 2, { routing: "live" });
  const { g2 } = await secondGate(b);
  assert.equal(g2.cycle, 2);
  const expected = { codex: MENU.codex.high, "claude-blind": MENU.claude.high };
  for (const lane of lanesOf(g2)) {
    const before = log.count();
    const a = assignLane(b, g2, lane);
    assert.equal(log.count() - before, 1, `${lane}: one request on closing gate`);
    const d = decisionsOf(b, g2).filter((x) => x.lane === lane).at(-1);
    assert.equal(d.point, "gate");
    assert.equal(d.mode, "live");
    assert.equal(d.fixed, undefined);
    assert.equal(d.routed.tier, "high");
    assert.deepEqual(launch(a.command), allFour(...expected[lane]), `${lane} launch settings`);
    assert.deepEqual([d.ran.model, d.ran.effort, d.ran.tier], [...expected[lane], "high"]);
  }
  pinRan(t, "P-16.2");
});

test("P-16.3 the gate request of P-16.1 has the ten gate keys with the landed task, the numstat rows, the gate scope and the spec's Stakes, and carries no diff text", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const log = startLog(root);
  const b = await build("p163", 2, { routing: "live" });
  const gate = await wave(b, ["T-1"]);
  const before = log.count();
  assignLane(b, gate, "codex");
  assert.equal(log.count() - before, 1);
  const request = log.lines().at(-1);
  assert.deepEqual(request.state, {
    point: "gate",
    role: "verify",
    lens: "plan ACs vs merged diff",
    cycle: 1,
    diffstat: [{ path: "src/a.mjs", added: 1, removed: 0 }],
    landed_tasks: [{ id: "T-1", title: "Add a" }],
    gate_scope: "full",
    open_findings: { critical: 0, major: 0, minor: 0, note: 0 },
    awaiting_attestation: 0,
    stakes: SPEC_STAKES,
  });
  assert.ok(request.state.stakes.includes(SPEC_STAKES_MARKER));
  assert.ok(!JSON.stringify(request).includes(SENTINEL), "the merged diff's added line is not in the request");
  pinRan(t, "P-16.3");
});

test("P-16.4 gate_lanes with an approved model and effort run that pair under routing off; a model without effort, and the model `default`, are refused naming the lane", async (t) => {
  resetRouting();
  const lanes = [
    { lane: "codex", role: "verify", model: "gpt-6.2-sol", effort: "high" },
    { lane: "claude-blind", role: "discover", model: "claude-sonnet-5-5", effort: "high" },
  ];
  const b = await build("p164", 2, { routing: "off", gate_lanes: lanes });
  const gate = await wave(b, ["T-1"]);
  assert.deepEqual(F.stateOf(b).gate_lanes.map((g) => [g.lane, g.model, g.effort]), [["codex", "gpt-6.2-sol", "high"], ["claude-blind", "claude-sonnet-5-5", "high"]]);
  assert.deepEqual(launch(assignLane(b, gate, "codex").command), allFour("gpt-6.2-sol", "high"));
  assert.deepEqual(launch(assignLane(b, gate, "claude-blind").command), allFour("claude-sonnet-5-5", "high"));
  await assert.rejects(build("p164n", 2, { routing: "off", gate_lanes: [{ lane: "codex", role: "verify", model: "gpt-6.2-sol" }, lanes[1]] }), /codex/);
  await assert.rejects(build("p164d", 2, { routing: "off", gate_lanes: [lanes[0], { lane: "claude-blind", role: "discover", model: "default", effort: "high" }] }), /claude-blind/);
  pinRan(t, "P-16.4");
});

test("P-16.5 the default roster with routing off uses models.json models and default build efforts in --model, --effort and SPEC_APPROVED_*", async (t) => {
  resetRouting();
  const b = await build("p165", 2, { routing: "off" });
  assert.deepEqual(
    F.stateOf(b).gate_lanes.map((g) => [g.lane, g.model, g.effort]),
    [["codex", "gpt-6.2-sol", "medium"], ["claude-blind", "claude-sonnet-5-5", "high"]],
  );
  const gate = await wave(b, ["T-1"]);
  const shape = {
    codex: ["gpt-6.2-sol", "medium", /codex-companion\.mjs$/],
    "claude-blind": ["claude-sonnet-5-5", "high", /claude-companion\.mjs$/],
  };
  for (const lane of lanesOf(gate)) {
    const cmd = assignLane(b, gate, lane).command;
    const [model, effort, companionRe] = shape[lane];
    assert.deepEqual(launch(cmd), allFour(model, effort), lane);
    const m = /node '([^']+)' task --read-only --model '([^']+)' --effort (\S+) /.exec(cmd);
    assert.ok(m, `${lane}: the command is companion, task --read-only, --model, --effort`);
    assert.match(m[1], companionRe);
    assert.equal(m[2], model);
    assert.equal(m[3], effort);
  }
  pinRan(t, "P-16.5");
});

test("P-16.6 in a non-closing wave-2 gate with findings awaiting attestation, both lanes route effort-only with awaiting_attestation=2 while the reporting lane keeps its cycle-1 monotonicity floor", async (t) => {
  resetRouting();
  setFake({ complexity: 4, capability: 4 }); // cycle 1 routes at high so codex's reported MAJORs carry a high min_tier
  const log = startLog(root);
  const b = await build("p166", 3, { routing: "live" });
  const { g1, g2, ids } = await secondGate(b, { findings: true });
  assert.equal(ids.length, 2);
  assert.equal(g2.cycle, 2);
  // wave 2 lands the fix of both findings; the gate run records it and nobody has attested it
  for (const id of ids) call("adjudicate", { run_id: g2.gate_run_id, finding_id: id, disposition: "ADOPTED", cycle_fixed: g2.cycle, force: true, note: "fix landed" });
  assert.ok(g1.gate_run_id === g2.gate_run_id);
  assert.ok(F.stateOf(b).tasks.some((x) => x.status !== "done"), "a task is still open: this is not the closing gate");

  // drop scores to (0, 0) for cycle 2: findings awaiting attestation do not hold either lane fixed,
  // codex is floored at high by monotonicity from its cycle-1 MAJORs, while claude-blind routes to standard.
  setFake({ complexity: 0, capability: 0 });
  const beforeCodex = log.count();
  const codexAssign = assignLane(b, g2, "codex");
  assert.equal(log.count() - beforeCodex, 1, "codex: one request");
  const dCodex = decisionsOf(b, g2).filter((x) => x.lane === "codex").at(-1);
  assert.equal(dCodex.fixed, undefined);
  assert.equal(dCodex.state.awaiting_attestation, 2);
  assert.ok(dCodex.trace.guards.some((g) => g.guard === "monotonic"), "codex keeps cycle-1 monotonicity floor");
  assert.deepEqual([dCodex.ran.model, dCodex.ran.effort, dCodex.ran.tier], [...MENU.codex.high, "high"]);
  assert.deepEqual(launch(codexAssign.command), allFour(...MENU.codex.high));

  const beforeBlind = log.count();
  const blindAssign = assignLane(b, g2, "claude-blind");
  assert.equal(log.count() - beforeBlind, 1, "claude-blind: one request");
  const dBlind = decisionsOf(b, g2).filter((x) => x.lane === "claude-blind").at(-1);
  assert.equal(dBlind.fixed, undefined);
  assert.equal(dBlind.state.awaiting_attestation, 2);
  assert.ok(!dBlind.trace.guards.some((g) => g.guard === "monotonic"), "claude-blind is not bound by codex findings");
  assert.deepEqual([dBlind.ran.model, dBlind.ran.effort, dBlind.ran.tier], [...MENU.claude.standard, "standard"]);
  assert.deepEqual(launch(blindAssign.command), allFour(...MENU.claude.standard));
  pinRan(t, "P-16.6");
});

// the settings of a non-closing wave-2 gate lane under `setup` (an environment change made after the build was created), with the
// off build's commands to compare against
const fixedCase = async (label, setup, check) => {
  resetRouting();
  const log = startLog(root);
  const b = await build(label, 3, { routing: "live" });
  const { g2 } = await secondGate(b);
  const expectedOff = await offCommands(label, 3, {});
  setup();
  const out = {};
  for (const lane of lanesOf(g2)) {
    const before = log.count();
    const a = assignLane(b, g2, lane);
    out[lane] = { requests: log.count() - before, command: norm(b, g2, a.command), decision: decisionsOf(b, g2).filter((x) => x.lane === lane).at(-1) ?? null };
  }
  check(out, expectedOff);
  // the gate then records
  for (const lane of lanesOf(g2)) {
    const file = path.join(root, b.name, `gate${g2.cycle}-${lane}.out.md`);
    write(file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: g2.snapshot, findings: [] })}\nVERDICT: SHIP\n`);
    call("record_result", { run_id: g2.gate_run_id, lane, exit_code: 0 });
  }
  const recorded = await call("record_wave_gate", { run_id: b.run.run_id });
  assert.ok(recorded.gate, "record_wave_gate succeeded");
  delete process.env.SPEC_ROUTING;
};

test("P-16.7 a live non-closing wave-2 gate under the kill switch, a timeout and a low confidence launches the off command, and record_wave_gate then succeeds", async (t) => {
  await fixedCase("p167k", () => { process.env.SPEC_ROUTING = "off"; }, (out, off) => {
    for (const lane of Object.keys(out)) {
      assert.equal(out[lane].requests, 0, `${lane}: kill switch, no request`);
      assert.equal(out[lane].decision, null, `${lane}: kill switch, no decision`);
      assert.equal(out[lane].command, off[lane], lane);
    }
  });
  await fixedCase("p167t", () => setFake({ complexity: 0, capability: 0, delay_ms: 4500 }), (out, off) => {
    for (const lane of Object.keys(out)) {
      assert.equal(out[lane].requests, 1, lane);
      assert.equal(out[lane].decision.fallback, "timeout", lane);
      assert.deepEqual(out[lane].decision.ran, FIXED_RAN[lane], lane);
      assert.equal(out[lane].command, off[lane], lane);
    }
  });
  await fixedCase("p167c", () => setFake({ complexity: 0, capability: 0, confidence_capability: 0.2 }), (out, off) => {
    for (const lane of Object.keys(out)) {
      assert.equal(out[lane].requests, 1, lane);
      assert.equal(out[lane].decision.fallback, "low confidence", lane);
      assert.deepEqual(out[lane].decision.ran, FIXED_RAN[lane], lane);
      assert.equal(out[lane].command, off[lane], lane);
    }
  });
  pinRan(t, "P-16.7");
});

test("P-16.8 a shadow build's non-closing wave-2 gate: each lane adds one request and one decision routed between standard and high, and runs the off build's command", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const log = startLog(root);
  const b = await build("p168", 3, { routing: "shadow" });
  const { g2 } = await secondGate(b);
  const expectedOff = await offCommands("p168", 3, {});
  for (const lane of lanesOf(g2)) {
    const before = log.count();
    const decisionsBefore = decisionsOf(b, g2).length;
    const a = assignLane(b, g2, lane);
    assert.equal(log.count() - before, 1, `${lane}: one request`);
    const added = decisionsOf(b, g2).slice(decisionsBefore);
    assert.equal(added.length, 1, lane);
    const d = added[0];
    assert.equal(d.point, "gate");
    assert.equal(d.mode, "shadow");
    const vendor = lane === "codex" ? "codex" : "claude";
    const entry = ["standard", "high"].map((tier) => ({ tier, pair: MENU[vendor][tier] })).find((e) => e.tier === d.routed.tier);
    assert.ok(entry, `${lane}: routed tier ${d.routed.tier} is standard or high`);
    assert.deepEqual([d.routed.model, d.routed.effort], entry.pair);
    assert.deepEqual(d.ran, FIXED_RAN[lane]);
    assert.equal(norm(b, g2, a.command), expectedOff[lane], `${lane} command differs from the off build's`);
  }
  pinRan(t, "P-16.8");
});
