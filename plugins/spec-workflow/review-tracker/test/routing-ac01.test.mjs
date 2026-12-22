// AC-1 (model-routing plan, step 3): an implement run records its routing mode, menu and ceiling at creation, shows them back
// unchanged, and refuses an invalid menu by entry. Run it through `node test/routing-pins.mjs AC-1`. Expected values are the plan's
// `## Pins` P-1.1 to P-1.4, written out here (not read from routing-menu.json or the router). Builds are created under old rules, as
// test/repro-handover.test.mjs does; no model call is made (the fake stands in for TypeSafe).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { noKeyChild, resetRouting } from "./routing-fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac01-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
resetRouting(); // SPEC_ROUTING unset, the fake on (REVIEW_TRACKER_JEV_FAKE=1)
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(HERE, "..", "companions");
const { tools, setLegacyRules } = await import(path.join(SERVER, "review-tracker.mjs"));
setLegacyRules(true);

const write = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, v);
};
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const makeRepo = (name) => {
  const repo = path.join(root, name);
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "fixture@localhost");
  git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  write(path.join(repo, ".gitignore"), ".spec-ralph/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  return repo;
};
const PLAN = `# routing settings plan
> Status: APPROVED by user on 2026-12-03

## Steps

1. **Touch a file.** Files: \`src/a.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |

## Verification

- \`test -f README.md\`

## Stakes

- Never acceptable:
  - PLAN_STAKES_MARKER a plan-level line
- Routine scale and workflow: PLAN_ROUTINE_LINE
`;
const SPEC_STAKES = `# spec

## Stakes

- Never acceptable:
  - SPEC_STAKES_MARKER first line
  - SPEC_STAKES_MARKER second line
- Routine scale and workflow: SPEC_ROUTINE_LINE

## Non-goals

- NOT_A_STAKE
`;
// a repo, its plan file (and, when `spec` is given, the approved spec beside it)
const fixture = (name, { spec = null, plan = PLAN } = {}) => {
  const repo = makeRepo(name);
  const planFile = path.join(root, `${name}.plan.md`);
  write(planFile, plan);
  if (spec !== null) write(path.join(root, `${name}.md`), spec);
  return { repo, planFile };
};
const args = (f, extra = {}) => ({ plan_path: f.planFile, repo: f.repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, ...extra });
const create = (f, extra) => tools.create_impl_run.run(args(f, extra));
const status = (runId) => tools.impl_status.run({ run_id: runId });

const TIER_LMH = [
  { tier: "quick", effort: "low" },
  { tier: "standard", effort: "medium" },
  { tier: "high", effort: "high" },
];
const TIER_MHX = [
  { tier: "quick", effort: "medium" },
  { tier: "standard", effort: "high" },
  { tier: "high", effort: "xhigh" },
];
const DEFAULT_MENU = {
  claude: TIER_LMH,
  codex: TIER_LMH,
  agy: TIER_LMH,
  muse: TIER_LMH,
  grok: TIER_LMH,
  models: {
    "claude-fable-5-2": TIER_LMH,
    "claude-opus-5-6": TIER_LMH,
    "claude-opus-5-5": TIER_LMH,
    "claude-sonnet-5-6": TIER_MHX,
    "claude-sonnet-5-5": TIER_MHX,
    "gpt-6.3-astra": TIER_LMH,
    "gpt-6.2-sol": TIER_LMH,
    "gpt-6.1-terra": TIER_LMH,
    "gpt-6-luna": TIER_MHX,
    "gemini-4-carbon": TIER_LMH,
    "gemini-4-neon": TIER_MHX,
    "gemini-4-hydrogen": TIER_LMH,
    "gemini-helium": TIER_LMH,
  },
};
const menuWith = (mutate) => {
  const m = JSON.parse(JSON.stringify(DEFAULT_MENU));
  mutate(m);
  return m;
};

// drives one lane to 'attesting' and returns the attest command the run assigns
const attestCommand = async (runId) => {
  await tools.route_wave.run({ run_id: runId, candidates: [{ task_id: "T-1" }] });
  const lane = await tools.assign_lane_iteration.run({ run_id: runId, task_id: "T-1" });
  const env = { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "mkdir -p src && echo 'x' >> src/a.mjs" };
  delete env.NODE_TEST_CONTEXT; // the lane command is not part of this test run
  const ran = spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", timeout: 120000, env });
  assert.equal(ran.status, 0, ran.stderr);
  const rec = await tools.record_lane_iteration.run({ run_id: runId, lane_id: lane.lane_id });
  assert.equal(rec.lane_status, "attesting");
  return (await tools.assign_lane_attest.run({ run_id: runId, lane_id: lane.lane_id })).command;
};

test("P-1.1 create_impl_run with routing live and no menu shows mode live and the default menu, in the result and in impl_status", async (t) => {
  resetRouting();
  const f = fixture("p11", { spec: SPEC_STAKES });
  const out = await create(f, { routing: "live", attester_model: "gpt-6.2-sol" });
  assert.equal(out.routing.mode, "live");
  assert.deepEqual(out.routing.menu, DEFAULT_MENU);
  assert.equal(out.routing.ceiling, null);
  const st = status(out.run_id);
  assert.equal(st.routing.mode, "live");
  assert.deepEqual(st.routing.menu, DEFAULT_MENU);
  // `summary` is the cost summary of AC-11 (plan step 9): one entry per decision point, zero counts before the first decision
  assert.deepEqual(Object.keys(st.routing), ["mode", "mode_reason", "menu", "ceiling", "summary"]);
  // what the run stored (PD-3, PD-11) and the attester model it sends
  const saved = read(out.state_file);
  assert.equal(saved.routing.mode, "live");
  assert.deepEqual(saved.routing.menu, DEFAULT_MENU);
  assert.equal(saved.routing.policy_version, "routing-policy-v1");
  assert.deepEqual(saved.routing.decisions, []);
  assert.equal(saved.attester_model, "gpt-6.2-sol");
  assert.deepEqual(saved.stakes_lines, ["- SPEC_STAKES_MARKER first line", "- SPEC_STAKES_MARKER second line"]);
  // plan step 4: the attest command carries the routed pair of the stored attester decision, not a fixed effort
  const cmd = await attestCommand(out.run_id);
  const attesterDecisions = read(out.state_file).routing.decisions.filter((d) => d.point === "attester");
  assert.equal(attesterDecisions.length, 1, "one attester decision is stored");
  const argv = / task --read-only --model ('[^']*') --effort (\S+) /.exec(cmd);
  assert.ok(argv, `the attest command names --model and --effort: ${cmd}`);
  assert.deepEqual({ model: argv[1], effort: argv[2] }, { model: `'${attesterDecisions[0].ran.model}'`, effort: attesterDecisions[0].ran.effort });
  // the kill switch changes the mode shown, not the saved mode
  process.env.SPEC_ROUTING = "off";
  assert.deepEqual({ mode: status(out.run_id).routing.mode, reason: status(out.run_id).routing.mode_reason }, { mode: "off", reason: "kill switch" });
  delete process.env.SPEC_ROUTING;
  assert.equal(read(out.state_file).routing.mode, "live");
  pinRan(t, "P-1.1");
});

test("P-1.2 create_impl_run is refused, naming the entry, for each invalid routing setting, and creates no run directory", async (t) => {
  resetRouting();
  const cases = [
    ["codex quick effort ultra", { routing_menu: menuWith((m) => (m.codex[0].effort = "ultra")) }, '"ultra"'],
    ["claude tier list {}", { routing_menu: menuWith((m) => (m.claude = {})) }, "{}"],
    ["per-tier model refused", { routing_menu: menuWith((m) => (m.claude[0].model = "claude-haiku-5-5")) }, "is not allowed here"],
    ["executor_vendor refused", { routing_menu: menuWith((m) => (m.executor_vendor = { quick: "run", standard: "run", high: "run" })) }, "is not allowed here"],
    ["models key default", { routing_menu: menuWith((m) => (m.models.default = structuredClone(TIER_LMH))) }, "default"],
    ["models key bad model", { routing_menu: menuWith((m) => (m.models["bad model"] = structuredClone(TIER_LMH))) }, "bad model"],
    ["models gemini-4-carbon unsupported xhigh", { routing_menu: menuWith((m) => (m.models["gemini-4-carbon"][2].effort = "xhigh")) }, '"xhigh"'],
    ["routing_ceiling top", { routing_ceiling: "top" }, '"top"'],
    ["reachable attester codex missing tier list", { routing_menu: menuWith((m) => { delete m.codex; }) }, "codex"],
  ];
  const f = fixture("p12");
  for (const [label, extra, quoted] of cases) {
    await assert.rejects(() => create(f, { routing: "live", ...extra }), (err) => {
      assert.ok(String(err.message).includes(quoted), `${label}: "${quoted}" is not in: ${err.message}`);
      return true;
    }, label);
    assert.equal(fs.existsSync(path.join(f.repo, ".spec-ralph")), false, `${label}: a run directory was created`);
  }
  pinRan(t, "P-1.2");
});

test("P-1.3 with no routing argument a run records shadow under the fake, and off with a no-key reason in a child process without a key", async (t) => {
  resetRouting();
  const f = fixture("p13");
  const out = await create(f);
  assert.equal(out.routing.mode, "shadow");
  assert.equal(status(out.run_id).routing.mode, "shadow");
  assert.equal(read(out.state_file).routing.mode, "shadow");
  assert.equal(read(out.state_file).attester_model, null);
  assert.doesNotMatch(await attestCommand(out.run_id), / --model /);
  // a light run records off (light path)
  const light = fixture("p13-light");
  const lo = await create(light, { light: true });
  assert.equal(lo.routing.mode, "off");
  assert.equal(lo.routing.mode_reason, "light path");
  assert.equal(read(lo.state_file).routing.mode, "off");
  // no TypeSafe key, the fake off
  const nk = fixture("p13-nokey");
  const script = `process.env.REVIEW_TRACKER_NO_STDIO = "1";
    const { tools, setLegacyRules } = await import(${JSON.stringify(path.join(SERVER, "review-tracker.mjs"))});
    setLegacyRules(true);
    const out = await tools.create_impl_run.run(${JSON.stringify(args(nk))});
    const st = tools.impl_status.run({ run_id: out.run_id });
    process.stdout.write(JSON.stringify({ created: out.routing, status: st.routing }));`;
  const got = noKeyChild(script);
  assert.equal(got.created.mode, "off");
  assert.match(got.created.mode_reason, /no TypeSafe API key/);
  assert.equal(got.status.mode, "off");
  assert.match(got.status.mode_reason, /no TypeSafe API key/);
  pinRan(t, "P-1.3");
});

test("P-1.4 a custom menu and ceiling are accepted, shown back unchanged, kept on resume, and a different menu or ceiling on resume is refused", async (t) => {
  resetRouting();
  const custom = menuWith((m) => (m.claude[0] = { tier: "quick", effort: "medium" }));
  const f = fixture("p14");
  const out = await create(f, { routing: "live", routing_menu: custom, routing_ceiling: "standard" });
  assert.deepEqual(out.routing.menu, custom);
  assert.equal(out.routing.menu.claude[0].effort, "medium");
  assert.equal(out.routing.ceiling, "standard");
  const st = status(out.run_id);
  assert.deepEqual(st.routing.menu, custom);
  assert.equal(st.routing.menu.claude[0].effort, "medium");
  assert.equal(st.routing.ceiling, "standard");
  // a resume with a different menu or ceiling is refused
  await assert.rejects(() => create(f, { routing: "live", routing_menu: DEFAULT_MENU, routing_ceiling: "standard" }), /routing_menu cannot change on resume/);
  await assert.rejects(() => create(f, { routing: "live", routing_menu: custom, routing_ceiling: "high" }), /routing_ceiling cannot change on resume/);
  // a resume that passes the same settings, or none, keeps what the run saved
  for (const extra of [{ routing_menu: custom, routing_ceiling: "standard" }, {}]) {
    const again = await create(f, extra);
    assert.equal(again.resumed, true);
    assert.equal(again.run_id, out.run_id);
    assert.deepEqual(again.routing.menu, custom);
    assert.equal(again.routing.ceiling, "standard");
    assert.equal(again.routing.mode, "live");
  }
  const after = read(out.state_file);
  assert.deepEqual(after.routing.menu, custom);
  assert.equal(after.routing.ceiling, "standard");
  assert.equal(after.routing.mode, "live");
  pinRan(t, "P-1.4");
});
