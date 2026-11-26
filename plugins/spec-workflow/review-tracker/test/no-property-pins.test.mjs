// A new build has no property pins (step 11). A new-rules request whose plan has a [property: ...] pin, a "## Property files"
// section or a check command that names the checker runner tlc-check.sh is refused and the message names the spec-guard stage;
// an open run created before the stamp is resumed as it is; and a run stamped `rules: 2` ignores property data in its state:
// its check rows are ordinary rows. In-process, with the fake docker standing in for Docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { tmpRoot, read, write, makeRepo, planText, writePlan, claimsOf, execRules, runtimeFor, createNewRulesBuild, passingPreflight, installFakeDocker, drivers, refused } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-no-property-pins-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
Object.assign(process.env, {
  HOME: path.join(root, "home"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions"),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
const dock = installFakeDocker(root, { exec: execRules(claimsOf({ steps: 1 })) });
const D = drivers(tools);

// a plan file of one step, its text changed by `edit`
const planWith = (name, edit, opts = {}) => {
  const file = path.join(root, `${name}.plan.md`);
  write(file, edit(planText({ steps: 1, ...opts })));
  return file;
};
// create_impl_run's own refusal. The helper createNewRulesBuild cannot show it: its preflight requires ready: true and throws
// first. Here a passing preflight is recorded for the same repo, path_env and recipe with a plain plan (the pass record is
// not keyed on the plan), then create_impl_run is called directly with the property plan. The refusal therefore cannot come
// from a missing preflight pass; a control call afterwards creates a build from the plain plan on the same record, which
// shows the record was valid. If create_impl_run stopped refusing property data, the call would create a run and the
// "was not refused" check would fail.
const refusal = async (name, plan, { runtime } = {}) => {
  const repo = makeRepo(root, name, { stateDir });
  const base = { repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } };
  const plainCall = { ...base, plan_path: writePlan(root, `${name}-plain`, { steps: 1 }), runtime: runtimeFor(claimsOf({ steps: 1 })) };
  const pre = await passingPreflight(tools, root, plainCall);
  assert.equal(pre.ready, true);
  const msg = await refused(tools.create_impl_run.run({ ...base, plan_path: plan, runtime: runtime ?? runtimeFor(claimsOf({ steps: 1 })) }));
  assert.doesNotMatch(msg, /no preflight pass/, "the refusal is not a missing preflight pass");
  const control = await tools.create_impl_run.run(plainCall);
  assert.equal(control.resumed, false, "the recorded preflight pass was valid: the plain plan creates a build");
  return msg;
};
const PIN = "\n## Pins\n\n- P-1.1 [property: model] At most one charge is recorded.\n  - Covers: `src/f1.txt`\n";

test("P-13.1 a plan with a [property: model] pin is refused with a message that names spec-guard", async () => {
  const msg = await refusal("p131-pin", planWith("p131-pin", (t) => t + PIN));
  assert.match(msg, /spec-guard/);
  assert.match(msg, /\[property: \.\.\.\]/);
});

test("P-13.1 a plan with a ## Property files section is refused with a message that names spec-guard", async () => {
  const msg = await refusal("p131-files", planWith("p131-files", (t) => `${t}\n## Property files\n\n- P-1.1 \`formal/Model.tla\` unbound\n`));
  assert.match(msg, /spec-guard/);
  assert.match(msg, /Property files/);
});

test("P-13.1 a plan with no property marker whose criterion check runs tlc-check.sh is refused with a message that names spec-guard", async () => {
  const msg = await refusal("p131-cmd", planWith("p131-cmd", (t) => t.replace("`test -f src/f1.txt`", "`sh formal/p/tlc-check.sh P-1.1`")));
  assert.match(msg, /spec-guard/);
  assert.match(msg, /tlc-check\.sh/);
});

test("P-13.1 a Verification command that runs tlc-check.sh is refused with a message that names spec-guard", async () => {
  const msg = await refusal("p131-verify", planWith("p131-verify", (t) => t, { verification: ["sh formal/tlc-check.sh"] }));
  assert.match(msg, /spec-guard/);
});

test("a pin whose supplied runtime check runs tlc-check.sh is refused with a message that names spec-guard", async () => {
  const name = "pin-runtime-runner";
  const plan = planWith(name, (t) => t + "\n## Pins\n\n- P-1.1 The receipt records one charge.\n");
  const runtime = runtimeFor(["AC-1"]);
  runtime.checks["P-1.1"] = { service: "web", argv: ["sh", "formal/p/tlc-check.sh", "P-1.1"], expected: "P-1.1: holds", observation: "P-1.1 holds" };
  const msg = await refusal(name, plan, { runtime });
  assert.match(msg, /spec-guard/);
  assert.match(msg, /tlc-check\.sh/);
});

test("P-13.1 a plan with none of these is not refused for property pins", async () => {
  const build = await createNewRulesBuild(tools, root, { name: "p131-plain", repo: makeRepo(root, "p131-plain", { stateDir }), plan_opts: { steps: 1 } });
  assert.equal(build.resumed, false);
});

test("P-13.2 an open run created before this release, whose state has property pins and no rules stamp, is returned as resumed", async () => {
  // the first run is created under the old rules from a plan WITH a property pin and a bound file; no stamp is left on it
  const model = "---- MODULE Rules ----\n====\n";
  const repo = makeRepo(root, "p132", { stateDir, files: { "formal/Rules.tla": model } });
  const digest = crypto.createHash("sha256").update(model).digest("hex");
  const plan = planWith("p132", (t) => `${t}${PIN}\n## Property files\n\n- P-1.1 \`formal/Rules.tla\` sha256:${digest}\n`);
  const args = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, setup_cmds: [] };
  setLegacyRules(true);
  let first;
  try { first = await tools.create_impl_run.run(args); } finally { setLegacyRules(false); }
  const state = read(first.state_file);
  assert.ok(state.acs.some((a) => (a.pins ?? []).some((p) => p.property)), "the run starts with a property pin in its state");
  delete state.rules;
  write(first.state_file, state);
  // under the new rules the open run is returned as it is, plan and all
  const second = await tools.create_impl_run.run(args);
  assert.equal(second.resumed, true);
  assert.equal(second.run_id, first.run_id);
});

// A stamped run whose state holds a property pin and a bound file with a wrong digest; AC-1's check records each start in
// a log and exits 0 without printing a holds line. The plan has an ordinary pin P-1.1 (a plan cannot carry a property pin);
// the state then gets the property data, as a run created before this release would hold it.
async function stampedRunWithPropertyData(name) {
  const log = path.join(root, `${name}-starts.log`);
  const repo = makeRepo(root, name, { stateDir, files: { "check.sh": `echo started >> '${log}'\nexit 0\n`, "formal/Rules.tla": "---- MODULE Rules ----\n====\n" } });
  const claims = [...claimsOf({ steps: 1 }), "P-1.1"];
  dock.setControl({ exec: execRules(claims) });
  const plan = planWith(name, (t) => `${t.replace("`test -f src/f1.txt`", "`sh check.sh`")}\n## Pins\n\n- P-1.1 At most one charge is recorded.\n`);
  const build = await createNewRulesBuild(tools, root, { name, repo, plan, plan_opts: { steps: 1 }, runtime: runtimeFor(claims) });
  const state = read(build.state_file);
  assert.equal(state.rules, 2);
  state.acs[0].pins = [{ id: "P-1.1", text: "At most one charge is recorded.", property: { kind: "model", covers: ["src/f1.txt"], files: [{ path: "formal/Rules.tla", sha256: "f".repeat(64) }, { path: "formal/Gone.cfg", sha256: "e".repeat(64) }] } }];
  write(build.state_file, state);
  const starts = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0);
  return { build, starts };
}

test("P-14.1 on a rules 2 run with a property pin and a wrongly bound file the check starts once at the merge, is accepted, carries no property data and the gate lists no property-pin block", async () => {
  const { build, starts } = await stampedRunWithPropertyData("p141");
  await D.call("route_wave", { run_id: build.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(build, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(build, lane.lane_id, "T-1");
  const before = starts();
  const assigned = await D.assignMerge(build);
  const manifest = read(assigned.manifest_file);
  const manifestRows = [...(manifest.checks?.merge ?? []), ...(manifest.checks?.local ?? []), ...(manifest.checks?.run ?? [])];
  assert.ok(JSON.stringify(manifest).includes("sh check.sh"), "the plan's command is in the manifest");
  assert.ok(!JSON.stringify(manifest).includes("\"property\""), "no manifest row carries property data");
  assert.ok(manifestRows.every((r) => !("property" in r)));
  const merged = await D.call("record_wave_merge", { run_id: build.run_id });
  assert.equal(starts() - before, 1, "the check was started exactly once at the merge");
  assert.equal(merged.all_checks_passed, true);
  const rows = (read(build.state_file).waves.at(-1).merge.local_checks ?? []).concat(read(build.state_file).waves.at(-1).merge.merge_checks ?? []);
  assert.deepEqual(rows.map((r) => r.cmd), ["sh check.sh"], "the merge's check rows are the plan's commands and nothing else");
  for (const r of rows) {
    assert.equal(r.exit, 0);
    assert.notEqual(r.acceptance_valid, false);
    assert.ok(!("property" in r), "the row carries no property data");
  }
  const gate = await D.call("open_wave_gate", { run_id: build.run_id });
  assert.match(gate.ac_list, /- AC-1:/);
  assert.doesNotMatch(gate.ac_list, /PROPERTY PINS|\[property:/);
});

test("P-14.2 on the same run nothing pauses at the lane record or the merge record", async () => {
  const { build } = await stampedRunWithPropertyData("p142");
  await D.call("route_wave", { run_id: build.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane, rec } = await D.iterate(build, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  assert.equal(rec.all_passed, true);
  assert.ok(!read(build.state_file).pause, "no pause after the lane record");
  await D.attest(build, lane.lane_id, "T-1");
  await D.merge(build);
  const state = read(build.state_file);
  assert.ok(!state.pause, "no pause after the merge record");
  assert.ok(!state.events.some((e) => /paused|bound property files/.test(typeof e === "string" ? e : (e.text ?? e.msg ?? JSON.stringify(e)))));
});
