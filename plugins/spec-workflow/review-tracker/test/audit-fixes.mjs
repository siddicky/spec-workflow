// Regressions for the 2026-11-19 audit, run under the default review contract (1).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { checkResult, checkPassed, failureEvidence, signatureDelta } from "../bin/check-delta.mjs";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-audit-"));
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_JEV_FAKE = "1";
const { tools } = await import("../server/review-tracker.mjs");
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const only = process.argv[2] ? new RegExp(process.argv[2]) : null;
let passed = 0, failed = 0;
const test = async (name, fn) => {
  if (only && !only.test(name)) return;
  try { await fn(); passed++; console.log(`PASS: ${name}`); } catch (e) { failed++; console.log(`FAIL: ${name}\n  ${String(e.stack ?? e).split("\n").slice(0, 4).join("\n  ")}`); }
};
const call = async (name, args) => tools[name].run(args);
const git = (repo, ...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const SNAP = "a".repeat(8) + "0123456789abcdef".repeat(2) + "b".repeat(24);
let seq = 0;
// one review lane, returned with the given output; returns the run
const reviewed = async (output, { snapshot = SNAP, lanes = ["codex"], cycle_cap = 3 } = {}) => {
  const name = `r${++seq}`;
  const run = await call("create_run", { name, lanes, base_dir: path.join(root, name), snapshot, confirmation_scope: "full", cycle_cap });
  const prompt = path.join(root, `${name}.md`); write(prompt, "review");
  const a = await call("assign_task", { run_id: run.run_id, lane: lanes[0], prompt_file: prompt });
  write(a.output_file, typeof output === "function" ? output(snapshot) : output);
  await call("record_result", { run_id: run.run_id, lane: lanes[0] });
  return run;
};
const line = (findings, rev = SNAP) => `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: rev, findings })}`;
const major = (id, extra = {}) => ({ local_id: id, severity: "MAJOR", description: `claim ${id}`, evidence: "file:1", scope_kind: "requirement", scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output", ...extra });
try {
  await test("#2 SPEC_FLOW_REVIEW parses in the formats models emit", async () => {
    const J = JSON.stringify({ schema_version: 1, reviewed_revision: SNAP, findings: [] });
    const P = JSON.stringify({ schema_version: 1, reviewed_revision: SNAP, findings: [] }, null, 2);
    const variants = {
      plain: `SPEC_FLOW_REVIEW ${J}\nVERDICT: SHIP\n`,
      backticked: `\`SPEC_FLOW_REVIEW ${J}\`\nVERDICT: SHIP\n`,
      bullet: `- SPEC_FLOW_REVIEW ${J}\nVERDICT: SHIP\n`,
      pretty: `SPEC_FLOW_REVIEW ${P}\nVERDICT: SHIP\n`,
      prefixspace: ` SPEC_FLOW_REVIEW ${J}\nVERDICT: SHIP\n`,
      crlf: `SPEC_FLOW_REVIEW ${J}\r\nVERDICT: SHIP\r\n`,
      bold: `**SPEC_FLOW_REVIEW** ${J}\nVERDICT: SHIP\n`,
      fenced: `SPEC_FLOW_REVIEW\n\`\`\`json\n${P}\n\`\`\`\nVERDICT: SHIP\n`,
      short_sha: `SPEC_FLOW_REVIEW ${J.replace(SNAP, SNAP.slice(0, 12))}\nVERDICT: SHIP\n`,
      prompt_echo_then_real: `Emit SPEC_FLOW_REVIEW {"schema_version":1,"findings":[...]}\nSPEC_FLOW_REVIEW ${J}\nVERDICT: SHIP\n`,
    };
    for (const [k, text] of Object.entries(variants)) {
      const run = await reviewed(text);
      assert.equal((await call("gate_status", { run_id: run.run_id })).gate, "OPEN", k);
    }
    for (const [k, text] of Object.entries({ tiny_prefix: `SPEC_FLOW_REVIEW ${J.replace(SNAP, SNAP.slice(0, 5))}\nVERDICT: SHIP\n`, other_rev: `SPEC_FLOW_REVIEW ${J.replace(SNAP, "f".repeat(64))}\nVERDICT: SHIP\n` })) {
      const run = await reviewed(text);
      assert.equal((await call("gate_status", { run_id: run.run_id })).gate, "HELD", k);
    }
  });
  await test("#1 reconcile maps a lane's MAJOR to a MINOR ledger finding only with realism evidence, never for stakes", async () => {
    const run = await reviewed(`${line([major("A"), major("B"), major("S", { scope_kind: "stakes", scope_ref: "data loss" }), major("U"), major("D")])}\nVERDICT: FIX-FIRST (5 must-fix)\n`);
    const minor = await call("ledger_add", { run_id: run.run_id, lane: "codex", severity: "MINOR", description: "edge case", evidence: "file:1" });
    await assert.rejects(call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions: [{ local_id: "A", disposition: "new", finding_id: minor.id, evidence: "same claim" }] }), /downgrade_evidence|realism/);
    await call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions: [{ local_id: "A", disposition: "new", finding_id: minor.id, evidence: "same claim", downgrade_evidence: "EDGE: needs a crash between two calls, not routine" }] });
    const crit = await call("ledger_add", { run_id: run.run_id, lane: "codex", severity: "CRITICAL", description: "worse", evidence: "file:1", scope_kind: "requirement", scope_ref: "AC-1", trigger: "t", consequence: "c" });
    await call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions: [{ local_id: "U", disposition: "new", finding_id: crit.id, evidence: "raised on review" }] });
    const minor2 = await call("ledger_add", { run_id: run.run_id, lane: "codex", severity: "MINOR", description: "stakes edge", evidence: "file:1" });
    await assert.rejects(call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions: [{ local_id: "S", disposition: "new", finding_id: minor2.id, evidence: "x", downgrade_evidence: "rare" }] }), /stakes/);
    await assert.rejects(call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions: [{ local_id: "D", disposition: "deferred", evidence: "known issue" }] }), /deferred|downgrade/);
    const out = await call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions: [{ local_id: "D", disposition: "deferred", evidence: "known issue: trigger, signal, fix", downgrade_evidence: "EDGE: volume past stated scale" }] });
    const risks = JSON.stringify(out.retained_risks);
    assert.match(risks, /"A"/); assert.match(risks, /"D"/); assert.doesNotMatch(risks, /"U"/);
  });
  await test("#3 FIX-FIRST count that differs from the structured list can be repaired with evidence", async () => {
    const run = await reviewed(`${line([major("A")])}\nVERDICT: FIX-FIRST (2 must-fix)\n`);
    assert.equal((await call("next_action", { run_id: run.run_id })).phase, "reconcile");
    const review_result = { schema_version: 1, reviewed_revision: SNAP, findings: [major("A")] };
    await assert.rejects(call("reconcile_review", { run_id: run.run_id, lane: "codex", review_result }), /count/);
    await call("reconcile_review", { run_id: run.run_id, lane: "codex", review_result, count_mismatch_evidence: "prose lists one defect twice; the structured line is complete", resolutions: [{ local_id: "A", disposition: "rejected", evidence: "reproduction disproves claim" }] });
    assert.notEqual((await call("next_action", { run_id: run.run_id })).phase, "reconcile");
  });
  await test("next_cycle refuses while a returned review is unreconciled", async () => {
    const run = await reviewed(`${line([{ local_id: "M1", severity: "MINOR", description: "nit", evidence: "file:2" }])}\nVERDICT: SHIP\n`);
    await assert.rejects(call("next_cycle", { run_id: run.run_id, snapshot: "r2" }), /reconcil/);
    await call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions: [{ local_id: "M1", disposition: "deferred", evidence: "known nit" }] });
    await call("next_cycle", { run_id: run.run_id, snapshot: "r2" });
  });
  await test("local_id named like an Object.prototype member is not pre-reconciled", async () => {
    for (const id of ["constructor", "toString", "hasOwnProperty"]) {
      const run = await reviewed(`${line([{ local_id: id, severity: "MINOR", description: "nit", evidence: "file:2" }])}\nVERDICT: SHIP\n`);
      assert.equal((await call("gate_status", { run_id: run.run_id })).gate, "HELD", id);
      await call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions: [{ local_id: id, disposition: "deferred", evidence: "known nit" }] });
      assert.equal((await call("gate_status", { run_id: run.run_id })).gate, "OPEN", id);
    }
    const run = await reviewed(`${line([{ local_id: "__proto__", severity: "MINOR", description: "nit", evidence: "file:2" }])}\nVERDICT: SHIP\n`);
    assert.equal((await call("gate_status", { run_id: run.run_id })).gate, "HELD");
  });
  await test("#5 runner classification and adapters: no false behavioral tag, plain go and dotnet summaries count", () => {
    const cases = [
      ["test -f vitest.config.ts", "", true], ["test -f pytest.ini", "", true], ["grep -q jest package.json", "", true],
      ["go test ./...", "ok  \tgithub.com/x/y\t0.003s\nok  \tgithub.com/x/z\t0.004s\n", true],
      ["go test ./...", "ok  \tgithub.com/x/y\t(cached)\n", true],
      ["go test -v ./...", "=== RUN   TestA\n--- PASS: TestA (0.00s)\nPASS\nok  \tgithub.com/x/y\t0.003s\n", true],
      ["go test ./...", "ok  \tgithub.com/x/y\t0.003s [no tests to run]\n?   \tgithub.com/x/z\t[no test files]\n", false],
      ["dotnet test", "Passed!  - Failed:     0, Passed:     5, Skipped:     0, Total:     5, Duration: 10 ms - x.dll (net8.0)\n", true],
      ["dotnet test", "Passed!  - Failed:     0, Passed:     0, Skipped:     2, Total:     2, Duration: 10 ms - x.dll (net8.0)\n", false],
      ["npx jest", "Tests:       1 skipped, 4 passed, 5 total\n", true],
      ["npx vitest run", " Test Files  1 passed (1)\n      Tests  1 skipped | 3 passed (4)\n", true],
    ];
    for (const [cmd, output, valid] of cases) {
      const log = path.join(root, "adapter.log"); write(log, output);
      const r = checkResult({ cmd, ac: "AC-1" }, { exit: 0, log }, { revision: "r1" });
      assert.equal(checkPassed(r), valid, `${cmd} :: ${output.slice(0, 40)} -> ${JSON.stringify(r)}`);
      if (!valid) assert.ok(r.acceptance_reason, `${cmd}: reason surfaced`);
    }
    const log = path.join(root, "opaque.log"); write(log, "opaque output\n");
    const r = checkResult({ cmd: "npm test" }, { exit: 0, log });
    assert.equal(checkPassed(r), false); assert.match(r.acceptance_reason, /adapter|runner/);
  });
  await test("failureSignatures keeps plain failure lines next to compiler diagnostics", () => {
    const base = path.join(root, "l-base.log"), cur = path.join(root, "l-cur.log");
    const ts = "src/a.ts(1,2): error TS2322: Type 'string' is not assignable to type 'number'.\n";
    write(base, `${ts} FAIL tests/x.test.ts\n  AssertionError: expected 1 to be 2\n`);
    write(cur, `${ts} FAIL tests/x.test.ts\n  AssertionError: expected 1 to be 2\n FAIL tests/y.test.ts\n  Error: boom in new test\n`);
    assert.ok(signatureDelta(failureEvidence(base).sigs, failureEvidence(cur).sigs).length >= 2);
    assert.equal(signatureDelta(failureEvidence(base).sigs, failureEvidence(base).sigs).length, 0);
  });
  const makeRepo = (name) => {
    const repo = path.join(root, name); fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "fixture");
    write(path.join(repo, "README.md"), "base"); git(repo, "add", "."); git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", "base");
    return repo;
  };
  await test("#4 plan defect recorded under contract 1 for a [new] AC check that passes on base", async () => {
    const repo = makeRepo("plandefect");
    const plan = path.join(root, "plandefect.plan.md");
    write(plan, "# fixture\n> Status: APPROVED by user\n\n## Steps\n\n1. **Add newfile.** Files: `NEWFILE`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [behavioral_test] [new] `test -f README.md` |\n\n## Verification\n\n- `test -f README.md`\n");
    const b = await call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null } });
    await call("route_wave", { run_id: b.run_id, candidates: [{ task_id: "T-1" }] });
    const a1 = await call("assign_lane_iteration", { run_id: b.run_id, task_id: "T-1" });
    const checks = read(path.join(path.dirname(a1.out_dir), "checks.json"));
    assert.equal(checks[0].behavior, "new");
    const head = git(repo, "rev-parse", "HEAD");
    write(path.join(a1.out_dir, "result.json"), { iter: 1, executor_exit: 0, committed: true, base_sha: head, head_sha: head, checks: [], all_passed: true, setup: [], base_checks: [{ ac: "AC-1", cmd: "test -f README.md", exit: 0, behavior: "new" }] });
    await call("record_lane_iteration", { run_id: b.run_id, lane_id: a1.lane_id, jev: false, jev_skip_reason: "fixture" });
    const st = await call("impl_status", { run_id: b.run_id });
    assert.equal(st.plan_defects?.length, 1, JSON.stringify(st.plan_defects));
  });
  await test("Claude executor advisor defaults to Opus, with explicit override and disable", async () => {
    for (const [label, adv, expected] of [["custom", "adv-model-1", "adv-model-1"], ["default", undefined, "claude-opus-5-5"], ["disabled", null, null]]) {
      const repo = makeRepo(`advisor-${label}`);
      const plan = path.join(root, `advisor-${label}.plan.md`);
      write(plan, "# fixture\n> Status: APPROVED by user\n\n## Steps\n\n1. **Add newfile.** Files: `NEWFILE`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [new] `test -f NEWFILE` |\n\n## Verification\n\n- `test -f NEWFILE`\n");
      const b = await call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, executor: "claude", ...(adv !== undefined ? { executor_advisor_model: adv } : {}) });
      await call("route_wave", { run_id: b.run_id, candidates: [{ task_id: "T-1" }] });
      const a = await call("assign_lane_iteration", { run_id: b.run_id, task_id: "T-1" });
      if (expected) assert.ok(a.command.includes(`'--executor-advisor-model' '${expected}'`), a.command);
      else assert.doesNotMatch(a.command, /--executor-advisor-model/);
    }
    await assert.rejects(call("create_impl_run", { plan_path: "/nonexistent", repo: root, path_env: process.env.PATH, executor_advisor_model: "bad model;" }), /executor_advisor_model|plan/);
  });
  await test("#7 setup output survives the baseline reset and setup runs after the merge", async () => {
    const repo = makeRepo("setup-after-merge");
    const plan = path.join(root, "setup.plan.md");
    write(plan, "# fixture\n> Status: APPROVED by user\n\n## Steps\n\n1. **Preserve existing readme.** Files: `README.md`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] `test -f README.md` |\n\n## Verification\n\n- `test -f setup-out.txt`\n");
    const build = await call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: ["sh -c 'echo ok > setup-out.txt'"], qa_mcp_servers: { playwright: null } });
    await call("resolve_task", { run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "existing behavior" });
    await call("route_wave", { run_id: build.run_id, candidates: [] });
    const a = await call("assign_wave_merge", { run_id: build.run_id });
    const r = spawnSync("/bin/sh", ["-c", a.command], { encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    const recorded = await call("record_wave_merge", { run_id: build.run_id });
    assert.equal(recorded.all_checks_passed, true, JSON.stringify(read(a.result_path).verification));
  });
  await test("review: a later example or a mid-sentence mention cannot replace the real structured review", async () => {
    const real = line([major("A")]);
    const empty = line([]);
    let run = await reviewed(`${real}\nFor reference the format is:\n${empty}\nVERDICT: FIX-FIRST (1 must-fix)\n`);
    assert.equal((await call("gate_status", { run_id: run.run_id })).gate, "HELD");
    assert.match(JSON.stringify(read(run.tracker_file).lanes.codex.results[0].review_reconciliation), /several different/);
    run = await reviewed(`I would normally write ${empty} here.\n${real}\nVERDICT: FIX-FIRST (1 must-fix)\n`);
    assert.equal(read(run.tracker_file).lanes.codex.results[0].review_reconciliation.findings.length, 1);
    run = await reviewed(`SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: "deadbeef", findings: [] })}\nVERDICT: SHIP\n`, { snapshot: "deadbeef-draft" });
    assert.equal((await call("gate_status", { run_id: run.run_id })).gate, "HELD");
  });
  await test("#1 a duplicate that raised the defect's severity reconciles without downgrade evidence", async () => {
    const name = `dup${++seq}`;
    const run = await call("create_run", { name, lanes: ["codex", "claude"], base_dir: path.join(root, name), snapshot: SNAP, confirmation_scope: "full" });
    for (const [lane, sev] of [["codex", "MAJOR"], ["claude", "CRITICAL"]]) {
      const prompt = path.join(root, `${name}-${lane}.md`); write(prompt, "review");
      const a = await call("assign_task", { run_id: run.run_id, lane, prompt_file: prompt });
      write(a.output_file, `${line([major("X", { severity: sev })])}\nVERDICT: FIX-FIRST (1 must-fix)\n`);
      await call("record_result", { run_id: run.run_id, lane });
    }
    const scope = { scope_kind: "requirement", scope_ref: "AC-1", trigger: "t", consequence: "c", evidence: "file:1" };
    const f = await call("ledger_add", { run_id: run.run_id, lane: "codex", severity: "MAJOR", description: "claim", ...scope });
    await call("ledger_add", { run_id: run.run_id, lane: "claude", severity: "CRITICAL", description: "claim", duplicate_of: f.id, ...scope });
    await call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions: [{ local_id: "X", disposition: "new", finding_id: f.id, evidence: "same" }] });
    await call("reconcile_review", { run_id: run.run_id, lane: "claude", resolutions: [{ local_id: "X", disposition: "duplicate", finding_id: f.id, evidence: "same defect" }] });
  });
  await test("next_action asks for approve_review_scope, not apply_consensus, for corroborated new scope", async () => {
    const name = `scope${++seq}`;
    const run = await call("create_run", { name, lanes: ["codex", "claude"], base_dir: path.join(root, name), snapshot: SNAP, confirmation_scope: "full" });
    const claim = major("N", { scope_kind: "new_scope", scope_ref: "proposal-1" });
    for (const lane of ["codex", "claude"]) {
      const prompt = path.join(root, `${name}-${lane}.md`); write(prompt, "review");
      const a = await call("assign_task", { run_id: run.run_id, lane, prompt_file: prompt });
      write(a.output_file, `${line([claim])}\nVERDICT: FIX-FIRST (1 must-fix)\n`);
      await call("record_result", { run_id: run.run_id, lane });
    }
    const scope = { scope_kind: "new_scope", scope_ref: "proposal-1", trigger: "t", consequence: "c", evidence: "file:1" };
    const f = await call("ledger_add", { run_id: run.run_id, lane: "codex", severity: "MAJOR", description: "claim", ...scope });
    await call("ledger_add", { run_id: run.run_id, lane: "claude", severity: "MAJOR", description: "claim", duplicate_of: f.id, ...scope });
    await call("reconcile_review", { run_id: run.run_id, lane: "codex", resolutions: [{ local_id: "N", disposition: "new", finding_id: f.id, evidence: "same" }] });
    await call("reconcile_review", { run_id: run.run_id, lane: "claude", resolutions: [{ local_id: "N", disposition: "duplicate", finding_id: f.id, evidence: "same" }] });
    let next = await call("next_action", { run_id: run.run_id });
    const tools = next.now.map((s) => s.tool);
    assert.ok(tools.includes("approve_review_scope"), JSON.stringify(next.now));
    assert.ok(!tools.includes("apply_consensus"), JSON.stringify(next.now));
    await call("approve_review_scope", { run_id: run.run_id, finding_id: f.id, evidence: "operator accepted the extension" });
    next = await call("next_action", { run_id: run.run_id });
    assert.ok(next.now.some((s) => s.tool === "apply_consensus"), JSON.stringify(next.now));
    await call("apply_consensus", { run_id: run.run_id });
    assert.equal(read(run.tracker_file).findings.find((x) => x.id === f.id).disposition, "ADOPTED");
  });
  await test("#5 wrapped runners stay behavioral; list-only go runs, MTP dotnet and truncation", () => {
    for (const cmd of ["env CI=1 pytest -qq", "npx --no-install jest --silent", "pnpm dlx vitest run --silent", "cd web && npm test"]) {
      const log = path.join(root, "w.log"); write(log, "");
      assert.equal(checkResult({ cmd }, { exit: 0, log }).check_kind, "behavioral_test", cmd);
    }
    for (const cmd of ["grep -q 'go test' README.md", "test -f jest.config.js && cat pytest.ini"]) {
      const log = path.join(root, "w.log"); write(log, "");
      assert.equal(checkResult({ cmd }, { exit: 0, log }).check_kind, "static_assertion", cmd);
    }
    const log = path.join(root, "go-list.log"); write(log, "TestA\nTestB\nok  \tgithub.com/x/y\t0.002s\n");
    assert.equal(checkPassed(checkResult({ cmd: "go test -list . ./..." }, { exit: 0, log })), false);
    write(log, "Test run summary: Passed! - bin/x.dll (net9.0|arm64)\n  total: 4\n  failed: 0\n  succeeded: 4\n  skipped: 0\n  duration: 1s\n");
    assert.equal(checkPassed(checkResult({ cmd: "dotnet test" }, { exit: 0, log })), true);
    const many = Array.from({ length: 199 }, (_, n) => `src/w${n}.ts(1,1): warning TS6133: unused ${n}`).join("\n");
    write(log, `${many}\nFAIL base\npanic: new failure\n`);
    assert.equal(failureEvidence(log).truncated, true);
    const json = path.join(root, "pretty.json");
    write(json, JSON.stringify({ meta: Object.fromEntries(Array.from({ length: 30 }, (_, n) => [`k${n}`, n])), failure: "boom" }, null, 2));
    assert.ok(failureEvidence(json).sigs.some((s) => s.includes("failure")));
  });
} finally { fs.rmSync(root, { recursive: true, force: true }); }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
