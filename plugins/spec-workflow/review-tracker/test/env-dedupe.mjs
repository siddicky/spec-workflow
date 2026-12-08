// Environment receipts (~2.3 KB each, identical across most rows of a merge) are stored once per run in
// tracker.json (`environments: {<sha256-16>: receipt}`); every stored check row carries `environment_ref` instead of
// the inline `environment`. Every reader of a stored row's receipt resolves it through envOf, and a tracker written
// before the change (inline receipts, no `environments`) keeps working. No network: the real wave-merge runner runs
// against a throwaway git repo (the fake Jev is on).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-env-dedupe-"));
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_JEV_FAKE = "1";
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true); // these builds have no runtime and no recipe: old rules (PD-1)
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`PASS: ${name}`); };
const call = async (name, args) => tools[name].run(args);
const git = (repo, ...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const mkrepo = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.email", "fixture@localhost"); git(dir, "config", "user.name", "fixture");
  write(path.join(dir, "README.md"), "base"); git(dir, "add", "."); git(dir, "-c", "commit.gpgsign=false", "commit", "-qm", "base");
};
// a Verification command that already fails on the run's base with a stable failure line (judged by signature delta,
// which also needs the baseline's receipt and the merge's receipt to match), and one that passes
const FAIL = "sh -c 'echo FAIL known issue; exit 1'";
const PASS = "test -s README.md";
const makeBuild = async (name, { verification = [FAIL, PASS] } = {}) => {
  const repo = path.join(root, name); mkrepo(repo);
  const plan = path.join(root, `${name}.plan.md`);
  write(plan, `# fixture\n> Status: APPROVED by user\n\n## Steps\n\n1. **Preserve existing readme.** Files: \`README.md\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n${verification.map((v) => `- \`${v}\``).join("\n")}\n`);
  const build = await call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null } });
  await call("resolve_task", { run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "existing behavior" });
  await call("route_wave", { run_id: build.run_id, candidates: [] });
  return { build, repo };
};
const runMerge = async (build, assignment = null) => {
  const a = assignment ?? await call("assign_wave_merge", { run_id: build.run_id });
  const run = spawnSync("/bin/sh", ["-c", a.command], { encoding: "utf8", timeout: 60000 });
  assert.equal(run.status, 0, fs.readFileSync(path.join(path.dirname(a.result_path), "wave-merge.err"), "utf8"));
  return { assignment: a, recorded: await call("record_wave_merge", { run_id: build.run_id }), result: read(a.result_path) };
};
const gate = async (build) => { await call("open_wave_gate", { run_id: build.run_id }); await call("record_wave_gate", { run_id: build.run_id }); };
// every check row the tracker keeps: the baseline's, each merge's, and the merges kept as verification attempts
const mergeRows = (m) => [...m.verification, ...m.merge_checks, ...m.local_checks];
const rowsOf = (state) => [
  ...(state.verification_baseline?.checks ?? []),
  ...state.waves.flatMap((w) => [w.merge, ...(w.verification_attempts ?? []).map((a) => a.merge)].filter(Boolean).flatMap(mergeRows)),
];
const envKeys = (v, p = "$", out = []) => { if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if (k === "environment") out.push(p); envKeys(x, `${p}.${k}`, out); } return out; };
// what a tracker written before the change holds: every receipt inline, no `environments`
const legacy = (file) => {
  const state = read(file);
  for (const r of rowsOf(state)) if (r.environment_ref) { r.environment = state.environments[r.environment_ref]; delete r.environment_ref; }
  delete state.environments; write(file, state);
  return state;
};
const countOf = (text, needle) => text.split(needle).length - 1;
try {
  await test("a wave merge stores each receipt once and rows carry only environment_ref", async () => {
    const { build } = await makeBuild("intern");
    // an AC merge check (the plan's own are none here): the third array a merge stores rows in
    const seeded = read(build.state_file); seeded.merge_checks.push({ ac: "AC-1", cmd: "test -f README.md" }); write(build.state_file, seeded);
    const { recorded, result } = await runMerge(build);
    assert.equal(result.merge_checks.length, 1);
    // the runner's own result.json keeps the inline receipt: that file is the evidence, the tracker is the index
    const raw = result.verification[0].environment;
    assert.ok(raw?.fingerprint && raw.executables, "the runner records a receipt on every row");
    // Verification judged by signature delta needs the baseline's receipt to match the merge's: both resolved through envOf
    assert.equal(recorded.all_checks_passed, true);
    assert.equal(recorded.preexisting.length, 1);
    assert.equal(recorded.preexisting[0].cmd, FAIL);
    assert.deepEqual(recorded.failing, []);
    const text = fs.readFileSync(build.state_file, "utf8"), state = JSON.parse(text);
    assert.deepEqual(envKeys(state.waves), []); assert.deepEqual(envKeys(state.verification_baseline), []);
    const rows = rowsOf(state);
    assert.equal(state.waves[0].merge.merge_checks.length, 1);
    assert.equal(rows.length, 6, "baseline (2) and merge rows (2 verification, 1 merge check, 1 local) are all stored");
    for (const r of rows) assert.match(r.environment_ref, /^[0-9a-f]{16}$/);
    assert.equal(Object.keys(state.environments).length, 1, "one distinct receipt, stored once");
    assert.equal(countOf(text, raw.fingerprint), 1, "the receipt is in tracker.json exactly once");
    // every row resolves to exactly the receipt the runner recorded for it
    const merge = state.waves[0].merge;
    for (const [kind, rawRows] of [["verification", result.verification], ["merge_checks", result.merge_checks], ["local_checks", result.local_checks]])
      rawRows.forEach((r, i) => assert.deepEqual(state.environments[merge[kind][i].environment_ref], r.environment, `${kind}[${i}]`));
    result.baseline.forEach((b, i) => assert.deepEqual(state.environments[state.verification_baseline.checks[i].environment_ref], b.environment, `baseline[${i}]`));
    // the rest of a row is untouched
    assert.equal(merge.verification[0].cmd, FAIL); assert.equal(merge.verification[0].exit, 1); assert.equal(merge.verification[0].preexisting, true);
    assert.ok(merge.verification[0].log && merge.verification[0].check_contract_version === 1);
    assert.ok(state.verification_baseline.checks[0].sigs.length > 0 && state.verification_baseline.checks[0].failure_evidence.complete);
    // impl_status does not echo the receipt, inline or by reference
    const status = JSON.stringify(await call("impl_status", { run_id: build.run_id }));
    assert.ok(!status.includes(raw.fingerprint) && !status.includes("environment_ref"));
  });
  await test("interned receipts still gate completion on environment drift, and the report is unchanged", async () => {
    const { build } = await makeBuild("drift");
    await runMerge(build); await gate(build);
    const cwd = read(build.state_file).waves.at(-1).merge.verification[0].cwd;
    write(path.join(cwd, "package.json"), { name: "environment-drift" });
    await assert.rejects(call("close_impl_run", { run_id: build.run_id, outcome: "complete" }), /environment changed/);
    assert.match((await call("impl_status", { run_id: build.run_id })).next[0], /retry_wave_verification/);
    fs.rmSync(path.join(cwd, "package.json"));
    await call("close_impl_run", { run_id: build.run_id, outcome: "complete" });
    const report = fs.readFileSync(path.join(path.dirname(build.state_file), "report.md"), "utf8");
    assert.match(report, /Pre-existing failures/); assert.ok(report.includes(FAIL)); assert.ok(!report.includes("environment_ref"));
    assert.equal(read(build.state_file).outcome, "complete");
  });
  await test("after a dependency change, only a failure identical to the baseline's is pre-existing", async () => {
    // a plan that adds a package changes the environment on every later merge: the baseline failure must still be
    // recognised when its signature set is unchanged, and an extra failure line must still fail
    const flag = path.join(root, "dep-change-new-failure");
    const GROWS = `sh -c 'echo FAIL other issue; test -f ${flag} && echo FAIL brought by the new package; exit 1'`;
    const { build } = await makeBuild("dep-change", { verification: [FAIL, GROWS, PASS] });
    const first = await runMerge(build);
    assert.equal(first.recorded.preexisting.length, 2); assert.deepEqual(first.recorded.failing, []);
    await gate(build);
    // the baseline was taken before the plan's dependency change: give its rows a receipt with other dependencies
    const state = read(build.state_file);
    const old = state.environments[state.verification_baseline.checks[0].environment_ref];
    const changed = { ...old, dependencies: { ...old.dependencies, "package.json": "0".repeat(64) }, fingerprint: "f".repeat(64) };
    state.environments.baselinedeps0000 = changed;
    for (const c of state.verification_baseline.checks) c.environment_ref = "baselinedeps0000";
    write(build.state_file, state);
    write(flag, "x");
    const retried = await runMerge(build, await call("retry_wave_verification", { run_id: build.run_id }));
    assert.notEqual(retried.result.verification[0].environment.fingerprint, changed.fingerprint, "the environment differs from the baseline's");
    assert.deepEqual(retried.recorded.preexisting.map((p) => p.cmd), [FAIL], "the unchanged failure is the baseline's");
    assert.deepEqual(retried.recorded.failing.map((f) => f.cmd), [GROWS], "a new failure line still fails");
    fs.rmSync(flag);
  });
  await test("a baseline row's receipt reaches the runner: baseline_environment in a delta check's manifest row", async () => {
    const { build } = await makeBuild("manifest");
    const first = await runMerge(build);
    const toolchain = first.result.baseline[0].environment.toolchain_fingerprint;
    assert.ok(toolchain && toolchain !== first.result.baseline[0].environment.fingerprint, "a new row's receipt carries a toolchain fingerprint of its own");
    // a fix task for the failing command holds a delta check (delta_of: its index in the plan's Verification list)
    const state = read(build.state_file), template = state.tasks[0];
    state.tasks.push({ ...template, id: "T-2", status: "done", resolution: undefined, local_checks: [{ ac: null, cmd: FAIL, delta_of: 0 }] }); state.task_seq = 2; write(build.state_file, state);
    const retry = await call("retry_wave_verification", { run_id: build.run_id });
    const manifest = read(retry.manifest_file);
    const row = manifest.checks.local.find((c) => c.cmd === FAIL);
    assert.ok(row, "the delta check is in the manifest");
    assert.equal(row.baseline_environment, toolchain);
    assert.equal(row.baseline_environment_kind, "toolchain");
    assert.equal(row.baseline_complete, true); assert.ok(row.baseline_sigs.length > 0);
    const second = await runMerge(build, retry);
    assert.equal(second.recorded.all_checks_passed, true);
    const stored = read(build.state_file).waves[0].merge.local_checks.find((c) => c.cmd === FAIL);
    assert.equal(stored.delta_ok, true); assert.equal(stored.baseline_environment, toolchain); assert.equal(stored.baseline_environment_kind, "toolchain");
  });
  await test("an unreadable dependency tree in the baseline's receipt marks its delta checks incomplete", async () => {
    const { build } = await makeBuild("incomplete");
    await runMerge(build);
    const state = read(build.state_file), template = state.tasks[0];
    const ref = state.verification_baseline.checks[0].environment_ref;
    state.environments[ref].dependencies.traversal_complete = false;
    state.tasks.push({ ...template, id: "T-2", status: "done", resolution: undefined, local_checks: [{ ac: null, cmd: FAIL, delta_of: 0 }] }); state.task_seq = 2; write(build.state_file, state);
    const row = read((await call("retry_wave_verification", { run_id: build.run_id })).manifest_file).checks.local.find((c) => c.cmd === FAIL);
    assert.equal(row.baseline_complete, false);
  });
  await test("a tracker with inline receipts keeps working: drift, delta judgment, retry, close", async () => {
    const { build } = await makeBuild("legacy");
    const first = await runMerge(build);
    const old = legacy(build.state_file);
    assert.ok(envKeys(old.waves).length === 3 && envKeys(old.verification_baseline).length === 2 && old.environments === undefined && rowsOf(old).every((r) => r.environment?.fingerprint && !r.environment_ref));
    await gate(build);
    const cwd = old.waves.at(-1).merge.verification[0].cwd;
    write(path.join(cwd, "package.json"), { name: "environment-drift" });
    await assert.rejects(call("close_impl_run", { run_id: build.run_id, outcome: "complete" }), /environment changed/);
    fs.rmSync(path.join(cwd, "package.json"));
    // a retry keeps the legacy merge as attempt 1 (inline, as written) and judges the Verification command against the legacy baseline
    const retry = await call("retry_wave_verification", { run_id: build.run_id });
    const second = await runMerge(build, retry);
    assert.equal(second.recorded.all_checks_passed, true); assert.equal(second.recorded.preexisting.length, 1);
    const state = read(build.state_file), w = state.waves[0];
    assert.equal(w.verification_attempts.length, 1);
    assert.ok(mergeRows(w.verification_attempts[0].merge).every((r) => r.environment?.fingerprint && !r.environment_ref), "the old attempt is left as written");
    assert.ok(state.verification_baseline.checks.every((r) => r.environment?.fingerprint && !r.environment_ref), "the old baseline is left as written");
    assert.ok(mergeRows(w.merge).every((r) => /^[0-9a-f]{16}$/.test(r.environment_ref) && r.environment === undefined), "new rows are interned");
    assert.equal(Object.keys(state.environments).length, 1);
    assert.deepEqual(state.environments[w.merge.verification[0].environment_ref], first.result.verification[0].environment);
    // an old inline row and a new interned row are compared by the same fingerprint
    assert.equal(state.environments[w.merge.verification[0].environment_ref].fingerprint, w.verification_attempts[0].merge.verification[0].environment.fingerprint);
    await gate(build);
    await call("close_impl_run", { run_id: build.run_id, outcome: "complete" });
  });
  await test("a workspace run hands the runner the baseline's receipt inline (attribution_baseline)", async () => {
    const W = path.join(root, "ws"); for (const r of ["api", "web"]) mkrepo(path.join(W, r));
    write(path.join(W, ".spec-workspace.json"), { id: "acme" });
    const plan = path.join(W, ".claude", "specs", "feat.plan.md");
    write(plan, `# feat\n> Status: APPROVED by user on 2026-11-10\n\n## Repos\n- \`api\` — the backend\n- \`web\` — the frontend\n\n## Steps\n1. **Keep the readme.** Files: \`README.md\`.\n   Repo: api\n   Depends on: none\n\n## AC trace table\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [api] \`test -f README.md\` |\n\n## Verification\n- [api] \`${FAIL}\`\n- [web] \`${PASS}\`\n`);
    const build = await call("create_impl_run", { plan_path: plan, workspace: W, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } });
    await call("resolve_task", { run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "existing behavior" });
    await call("route_wave", { run_id: build.run_id, candidates: [] });
    const first = await runMerge(build);
    assert.equal(first.recorded.all_checks_passed, true); assert.equal(first.recorded.preexisting.length, 1);
    const stored = read(build.state_file);
    assert.deepEqual(envKeys(stored.waves), []); assert.deepEqual(envKeys(stored.verification_baseline), []);
    assert.ok(rowsOf(stored).every((r) => /^[0-9a-f]{16}$/.test(r.environment_ref)));
    const retry = await call("retry_wave_verification", { run_id: build.run_id });
    const manifest = read(retry.manifest_file);
    const entry = Object.values(manifest.attribution_baseline)[0];
    assert.ok(entry, "the failing baseline command is handed to the runner");
    assert.equal(entry.environment.fingerprint, first.result.baseline.find((b) => b.exit !== 0).environment.fingerprint);
    assert.equal(entry.environment_ref, undefined);
    const second = await runMerge(build, retry);
    assert.equal(second.recorded.all_checks_passed, true);
  });
  console.log(`${passed} passed, 0 failed`);
} finally { fs.rmSync(root, { recursive: true, force: true }); }
