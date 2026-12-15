import { test } from "node:test";
import assert from "node:assert/strict";
import child from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { tmpRoot, makeRepo, git } from "./helpers/realign.mjs";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";
import { deploymentStore } from "../server/orbstack.mjs";
import { approvedRecipe } from "../server/environment.mjs";
import { classifyRun, evidenceDigest, RECEIPT_REPRO_KEYS } from "../server/repro-evidence.mjs";
import { runSet, openRisks } from "../server/repro-container.mjs";
import { runnerOrScriptMissingReason, nonRunReason } from "../bin/check-delta.mjs";

const NODE_CMD = "node --test tests/repro.test.mjs";
const PYTEST_CMD = "python -m pytest tests/repro.test.mjs";

const TODO_TAP = `TAP version 13
# Subtest: a
ok 1 - a # TODO
  ---
  duration_ms: 0.248125
  type: 'test'
  ...
# Subtest: b
ok 2 - b # SKIP
  ---
  duration_ms: 0.069875
  type: 'test'
  ...
1..2
# tests 2
# suites 0
# pass 0
# fail 0
# cancelled 0
# skipped 1
# todo 1
# duration_ms 46.23
`;
const TIMEOUT_TAP = `TAP version 13
# Subtest: slow
not ok 1 - slow
  ---
  duration_ms: 51.10575
  type: 'test'
  location: '/app/tests/repro.test.mjs:4:25'
  failureType: 'testTimeoutFailure'
  error: 'test timed out after 50ms'
  code: 'ERR_TEST_FAILURE'
  ...
1..1
# tests 1
# suites 0
# pass 0
# fail 0
# cancelled 1
# skipped 0
# todo 0
# duration_ms 1050.331834
`;
const HOOK_TAP = `TAP version 13
# Subtest: t
not ok 1 - t
  ---
  duration_ms: 0.29975
  type: 'test'
  location: '/app/tests/repro.test.mjs:5:73'
  failureType: 'hookFailed'
  error: 'hook boom'
  code: 'ERR_TEST_FAILURE'
  ...
1..1
# tests 1
# suites 0
# pass 0
# fail 1
# cancelled 0
# skipped 0
# todo 0
# duration_ms 58.614542
`;
const FILE_FAILURE_TAP = `TAP version 13
not ok 1 - /app/tests/repro.test.mjs
  ---
  duration_ms: 3.1
  type: 'file'
  error: 'boom'
  ...
1..1
`;
const PASS_AND_FILE_FAILURE_TAP = `TAP version 13
# Subtest: a
ok 1 - a
  ---
  duration_ms: 0.2
  type: 'test'
  ...
not ok 2 - /app/tests/repro.test.mjs
  ---
  duration_ms: 3.1
  type: 'file'
  error: 'boom'
  ...
1..2
`;

const PASS_TAP = `TAP version 13
# Subtest: a
ok 1 - a
  ---
  duration_ms: 0.2
  type: 'test'
  ...
1..1
# tests 1
# suites 0
# pass 1
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 5.1
`;
const LEGACY_SUMMARY_TAP = TODO_TAP.slice(0, TODO_TAP.indexOf("# tests")) + "# tests 2\n# pass 0\n# fail 0\n# cancelled 0\n";

const flagged = (run) => classifyRun({ phase: "validate", monotonicGate: true, ...run });

test("P-1.1 unflagged classifyRun returns the exact legacy shape with no unresolved_kind", () => {
  assert.deepStrictEqual(classifyRun({ phase: "validate", cmd: PYTEST_CMD, exit: 5, text: "no tests ran in 0.01s" }),
    { class: "unresolved", reason: 'no tests ran ("no tests ran")', executed: 0 });
  assert.deepStrictEqual(classifyRun({ phase: "validate", cmd: NODE_CMD, exit: 1, text: "Error: Cannot find module 'x'" }),
    { class: "unresolved", reason: "no machine-readable Node test report", executed: 0 });
  assert.deepStrictEqual(classifyRun({ phase: "fix", cmd: PYTEST_CMD, exit: 0, text: "1 passed, 1 failed in 0.12s" }),
    { class: "unresolved", reason: "test report does not agree with exit status", executed: 1 });
  assert.deepStrictEqual(classifyRun({ phase: "validate", cmd: PYTEST_CMD, exit: 5, text: "no tests ran", reportReadError: true }),
    { class: "unresolved", reason: 'no tests ran ("no tests ran")', executed: 0 });
});

test("P-1.1 runnerOrScriptMissingReason sees a missing runner behind a zero-tests phrase", () => {
  const log = "/usr/bin/python: No module named pytest\nno tests ran";
  assert.match(nonRunReason(log), /^no tests ran/);
  assert.equal(runnerOrScriptMissingReason(log), 'runner not found ("/usr/bin/python: No module named pytest")');
  assert.equal(runnerOrScriptMissingReason("no tests ran in 0.01s"), null);
  assert.match(runnerOrScriptMissingReason('npm error Missing script: "test"'), /^missing package script/);
});

test("P-7.2 flagged overlap traps classify fail-closed as infra", () => {
  const cases = {
    "Node testTimeoutFailure (cancelled 1)": { cmd: NODE_CMD, exit: 1, text: "", report: TIMEOUT_TAP },
    "Node hookFailed": { cmd: NODE_CMD, exit: 1, text: "", report: HOOK_TAP },
    "header-only Node TAP": { cmd: NODE_CMD, exit: 0, text: "", report: "TAP version 13\n" },
    "Node TAP plan with missing entries": { cmd: NODE_CMD, exit: 0, text: "", report: "TAP version 13\n1..1\n" },
    "missing report + Cannot find module": { cmd: NODE_CMD, exit: 1, text: "Error: Cannot find module 'left-pad'" },
    "missing report + ECONNREFUSED": { cmd: NODE_CMD, exit: 1, text: "Error: connect ECONNREFUSED 127.0.0.1:5432" },
    "missing report + EACCES": { cmd: NODE_CMD, exit: 1, text: "Error: EACCES: permission denied, open '/app/out'" },
    "missing report + EACCES + # tests 0": { cmd: NODE_CMD, exit: 1, text: "Error: EACCES: permission denied, open '/app/out'\n# tests 0" },
    "clean empty TAP + EACCES + # tests 0": { cmd: NODE_CMD, exit: 1, text: "Error: EACCES: permission denied, open '/app/out'\n# tests 0", report: TODO_TAP },
    "non-Node EACCES + # tests 0": { cmd: PYTEST_CMD, exit: 1, text: "PermissionError: [Errno 13] EACCES\n# tests 0" },
    "parsed Node TAP with wrappers, executed 0": { cmd: NODE_CMD, exit: 1, text: "", report: FILE_FAILURE_TAP },
    "parsed Node TAP with wrappers, executed 1 mismatch": { cmd: NODE_CMD, exit: 1, text: "", report: PASS_AND_FILE_FAILURE_TAP },
    "non-Node mismatch with exit 1": { cmd: PYTEST_CMD, exit: 1, text: "1 passed in 0.01s" },
    "report read error": { cmd: PYTEST_CMD, exit: 5, text: "no tests ran in 0.01s", reportReadError: true },
    "missing report + unknown stderr": { cmd: NODE_CMD, exit: 1, text: "something odd happened" },
    "node test file not found": { cmd: NODE_CMD, exit: 1, text: "Could not find '/app/tests/repro.test.mjs'" },
    "python test file not found": { cmd: "python tests/repro.py", exit: 2, text: "python: can't open file '/app/tests/repro.py': [Errno 2] No such file or directory" },
    "python -m pytest missing module": { cmd: PYTEST_CMD, exit: 1, text: "/usr/bin/python: No module named pytest" },
    "missing runner + no tests ran": { cmd: PYTEST_CMD, exit: 1, text: "/usr/bin/python: No module named pytest\nno tests ran" },
    "missing shell runner": { cmd: "sh tests/run.sh tests/repro.test.mjs", exit: 2, text: "sh: 1: tests/run.sh: not found" },
    "script file not found": { cmd: "deno run tests/repro.test.mjs", exit: 1, text: "Error: Cannot find module '/app/tests/repro.test.mjs'\n  code: 'MODULE_NOT_FOUND',\n  requireStack: []" },
    "missing package script": { cmd: "npm run repro tests/repro.test.mjs", exit: 1, text: 'npm error Missing script: "repro"' },
    "timed out": { cmd: PYTEST_CMD, exit: null, killed: true, text: "no tests ran" },
    "exit 137": { cmd: PYTEST_CMD, exit: 137, text: "no tests ran" },
    "Node TAP cut off before the summary": { cmd: NODE_CMD, exit: 0, text: "", report: TODO_TAP.slice(0, TODO_TAP.indexOf("# tests")) },
    "Node TAP with an unresolved file subtest": { cmd: NODE_CMD, exit: 1, text: "", report: "TAP version 13\n1..0\n# Subtest: tests/repro.test.mjs\n" },
    "OSC-styled missing module beside clean TAP": { cmd: NODE_CMD, exit: 1, text: "\x1b]8;;file:///app\x07Error: Cannot find module 'left-pad'\x1b]8;;\x07", report: TODO_TAP },
    "colored ECONNREFUSED beside clean TAP": { cmd: NODE_CMD, exit: 1, text: "\x1b[1;31mError: connect \x1b[0mECONNREFUSED 127.0.0.1:5432", report: TODO_TAP },
    "unknown error code beside clean empty Node TAP, exit 1": { cmd: NODE_CMD, exit: 1, text: "Error: listen EADDRINUSE: address already in use :::3000", report: TODO_TAP },
    "missing fixture beside clean empty Node TAP, exit 1": { cmd: NODE_CMD, exit: 1, text: "Error: ENOENT: no such file or directory, open '/app/fixture.json'", report: TODO_TAP },
    "zero-test console line beside clean empty Node TAP, exit 1": { cmd: NODE_CMD, exit: 1, text: "no tests ran", report: TODO_TAP },
    "carriage-return progress hiding a missing runner": { cmd: PYTEST_CMD, exit: 1, text: "collecting...\r/usr/bin/python: No module named pytest\nno tests ran" },
    "Node TAP with # suites cut off before # duration_ms": { cmd: NODE_CMD, exit: 0, text: "", report: TODO_TAP.slice(0, TODO_TAP.indexOf("# duration_ms")) },
    "Node TAP with a summary line out of order": { cmd: NODE_CMD, exit: 0, text: "", report: TODO_TAP.replace("# pass 0\n# fail 0", "# fail 0\n# pass 0") },
    "reporter refusal quoted by a failing test title, no report": { cmd: NODE_CMD, exit: 1, text: "✖ --test-reporter must match the number of specified '--test-reporter-destination' (0.2ms)\nℹ fail 1" },
    "CR progress hiding a missing oracle": { cmd: PYTEST_CMD, exit: 4, text: "collecting...\rERROR: not found: tests/repro.py::test_x\nno tests ran" },
    "pytest deselection beside a collection error": { cmd: PYTEST_CMD + " -k none", exit: 2, text: "collected 2 items / 1 error / 2 deselected / 0 selected\nERROR collecting tests/repro.py" },
    "pytest deselection beside a shared-library import failure": { cmd: PYTEST_CMD + " -k none", exit: 2, text: "E   ImportError: libx.so: cannot open shared object file\n2 deselected / 0 selected" },
    "Node mismatch: passing TAP, exit 1, unexplained stderr": { cmd: NODE_CMD, exit: 1, text: "Error: listen EADDRINUSE: address already in use :::3000", report: PASS_TAP },
  };
  for (const [name, run] of Object.entries(cases)) {
    const result = flagged(run);
    assert.equal(result.class, "unresolved", name);
    assert.equal(result.unresolved_kind, "infra", `${name}: ${JSON.stringify(result)}`);
  }
});

test("P-7.2 flagged affirmative test-shape evidence classifies as test_shape", () => {
  const cases = {
    "clean all-TODO/skipped Node TAP with # cancelled 0": { cmd: NODE_CMD, exit: 0, text: "", report: TODO_TAP },
    "pytest exit 5 no tests ran": { cmd: PYTEST_CMD, exit: 5, text: "no tests ran in 0.01s" },
    "pytest every test deselected": { cmd: PYTEST_CMD, exit: 5, text: "collected 3 items / 3 deselected / 0 selected" },
    "non-Node mismatch with exit 0": { cmd: PYTEST_CMD, exit: 0, text: "1 passed, 1 failed in 0.12s" },
    "clean all-skipped Node TAP, nonzero wrapper exit, no other output": { cmd: NODE_CMD + "; exit 1", exit: 1, text: "", report: TODO_TAP },
    "clean all-skipped Node TAP beside a skipped title quoting EACCES": { cmd: NODE_CMD, exit: 1, text: "﹣ handles EACCES (0.2ms) # SKIP\nℹ tests 2\nℹ skipped 1\nℹ todo 1", report: TODO_TAP },
    "Node TAP summary without # suites that reaches # cancelled": { cmd: NODE_CMD, exit: 0, text: "", report: LEGACY_SUMMARY_TAP },
    "Node mismatch: passing TAP, exit 1, no other output": { cmd: NODE_CMD, exit: 1, text: "", report: PASS_TAP },
  };
  for (const [name, run] of Object.entries(cases)) {
    const result = flagged(run);
    assert.equal(result.class, "unresolved", name);
    assert.equal(result.unresolved_kind, "test_shape", `${name}: ${JSON.stringify(result)}`);
  }
});

const NODE26_SUITE_TEXT = `▶ suite EACCES
  ﹣ a (0.196042ms) # SKIP
  ﹣ b (0.030042ms) # SKIP
✔ suite EACCES (0.568083ms)
ℹ tests 2
ℹ suites 1
ℹ pass 0
ℹ fail 0
ℹ cancelled 0
ℹ skipped 2
ℹ todo 0
ℹ duration_ms 46.656041
`;
const NODE26_SUITE_TAP = `TAP version 13
# Subtest: suite EACCES
    # Subtest: a
    ok 1 - a # SKIP
      ---
      duration_ms: 0.196042
      type: 'test'
      ...
    # Subtest: b
    ok 2 - b # SKIP
      ---
      duration_ms: 0.030042
      type: 'test'
      ...
    1..2
ok 1 - suite EACCES
  ---
  duration_ms: 0.568083
  type: 'suite'
  ...
1..1
# tests 2
# suites 1
# pass 0
# fail 0
# cancelled 0
# skipped 2
# todo 0
# duration_ms 46.656041
`;

test("P-7.2 Node 26 all-skipped describe output: a suite title quoting EACCES is not a diagnostic", () => {
  for (const exit of [0, 1]) {
    const result = flagged({ cmd: NODE_CMD, exit, text: NODE26_SUITE_TEXT, report: NODE26_SUITE_TAP });
    assert.deepStrictEqual([result.class, result.unresolved_kind], ["unresolved", "test_shape"], `exit ${exit}`);
  }
});

test("P-7.2 flagged classifyRun leaves resolved classes without unresolved_kind", () => {
  const passed = flagged({ cmd: PYTEST_CMD, exit: 0, text: "1 passed in 0.01s" });
  assert.deepStrictEqual(passed, { class: "refuted", executed: 1 });
});

const oraclePath = "tests/repro.test.mjs";
const oracleBytes = Buffer.from(`import test from "node:test";
import assert from "node:assert/strict";
test("check", () => assert.equal(1, 2));
`);

async function storeFixture(t) {
  const root = tmpRoot("monotonic-repro-");
  const stateDir = path.join(root, "state");
  const dock = installVmapDocker(root, {});
  const repo = makeRepo(root, "repo", { stateDir, files: { [oraclePath]: "// tracked\n" } });
  const head = git(repo, "rev-parse", "HEAD");
  const target = { key: "lane:fixture", repos: [{ alias: "repo", dir: repo, rel: ".", head }], heads: { ".": head } };
  const approved = approvedRecipe(stateDir, repo);
  assert.ok(approved.approved);
  const recipe = { ...approved.recipe, environment_sha256: approved.sha256 };
  const store = deploymentStore(stateDir);
  const run = `i-${randomUUID()}`;
  const contentFile = path.join(root, "oracle.bin");
  fs.writeFileSync(contentFile, oracleBytes);
  const sha = evidenceDigest(oracleBytes);
  t.after(async () => { await store.cleanup(run); dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });
  const deploy = (_s, tgt, { overlay }) => store.start(run, tgt, { approved: recipe, overlay });
  const args = { requested_heads: target.heads, environment_sha256: approved.sha256, cmd: PYTEST_CMD, service: "web",
    task: "T-1", id: "R-1", phase: "validate", attempt: { lane: "L-1", iter: 1, attempt_id: "a" }, oracle: { path: oraclePath, sha256: sha } };
  const rep = { id: "R-1", file: oraclePath, content_sha256: sha, content_file: contentFile, cmd: PYTEST_CMD };
  return { root, dock, repo, head, target, recipe, store, run, deploy, args, rep };
}

const PYTEST_EXIT_5 = { when: "sh -c", stdout: "collected 0 items\n\nno tests ran in 0.01s\n", status: 5 };
const REPORT_NOT_A_DIRECTORY = { when: "cat -- /tmp/sr-node-report", stderr: "cat: /tmp/sr-node-report-x/report.tap: Not a directory\n", status: 1 };
const REPORT_PERMISSION_DENIED = { when: "cat -- /tmp/sr-node-report", stderr: "cat: /tmp/sr-node-report-x/report.tap: Permission denied\n", status: 1 };
const REPORT_READER_NOT_STARTED = { when: "cat -- /tmp/sr-node-report", stderr: "OCI runtime exec failed: exec: \"cat\": no such file or directory\n", status: 126 };

test("P-7.2 unflagged OrbStack receipts keep the exact legacy repro keys", async (t) => {
  const h = await storeFixture(t);
  const started = await h.deploy(null, h.target, { overlay: [{ path: oraclePath, bytes: oracleBytes }] });
  h.dock.setControl({ exec: [PYTEST_EXIT_5] });
  const { receipt } = await h.store.runRepro(h.run, { ...h.args, deployment_id: started.deployment_id });
  const legacyRepro = (executed) => ({ task: "T-1", id: "R-1", oracle_path: oraclePath, oracle_sha256: evidenceDigest(oracleBytes),
    phase: "validate", attempt: h.args.attempt, class: "unresolved", executed });
  assert.deepStrictEqual(receipt.repro, legacyRepro(0));
  assert.deepStrictEqual(Object.keys(receipt.repro), RECEIPT_REPRO_KEYS);
  assert.deepStrictEqual(JSON.parse(h.store.evidenceBytes(h.run, receipt.evidence_id)).repro, legacyRepro(0));
  const blocked = h.store.blockedRepro(h.run, { ...h.args, reason: "fixture blocked", unresolved_kind: "infra" }).receipt;
  assert.deepStrictEqual(blocked.repro, legacyRepro(0));
  assert.deepStrictEqual(Object.keys(blocked.repro), RECEIPT_REPRO_KEYS);
  const stored = JSON.parse(h.store.evidenceBytes(h.run, blocked.evidence_id));
  assert.deepStrictEqual(stored.repro, legacyRepro(0));
  assert.equal(stored.reason, "fixture blocked");
});

test("P-7.2 flagged pytest exit 5 with a cleanly absent report persists test_shape; ENOTDIR on the report persists infra", async (t) => {
  const h = await storeFixture(t);
  const started = await h.deploy(null, h.target, { overlay: [{ path: oraclePath, bytes: oracleBytes }] });
  const input = { ...h.args, deployment_id: started.deployment_id, monotonic_gate: true };
  h.dock.setControl({ exec: [PYTEST_EXIT_5] });
  const clean = await h.store.runRepro(h.run, input);
  assert.equal(clean.receipt.repro.unresolved_kind, "test_shape", JSON.stringify(clean.receipt));
  assert.equal(JSON.parse(h.store.evidenceBytes(h.run, clean.receipt.evidence_id)).repro.unresolved_kind, "test_shape");
  h.dock.setControl({ exec: [REPORT_NOT_A_DIRECTORY, PYTEST_EXIT_5] });
  const unreadable = await h.store.runRepro(h.run, input);
  assert.equal(unreadable.receipt.repro.unresolved_kind, "infra", JSON.stringify(unreadable.receipt));
  for (const failure of [REPORT_PERMISSION_DENIED, REPORT_READER_NOT_STARTED]) {
    h.dock.setControl({ exec: [failure, PYTEST_EXIT_5] });
    const { receipt } = await h.store.runRepro(h.run, input);
    assert.equal(JSON.parse(h.store.evidenceBytes(h.run, receipt.evidence_id)).repro.unresolved_kind, "infra", failure.stderr);
  }
  const blocked = h.store.blockedRepro(h.run, { ...h.args, monotonic_gate: true, reason: "fixture blocked", unresolved_kind: "infra" }).receipt;
  assert.equal(JSON.parse(h.store.evidenceBytes(h.run, blocked.evidence_id)).repro.unresolved_kind, "infra");
});

const runSetState = (h, extra = {}) => ({ run_id: h.run, repro_container: { service: "web", reason: null }, check_timeout_sec: 60,
  claim_check_ceiling_sec: 60, test_paths: [], ...extra });
const cleanGit = (h) => (_dir, args) => (args[0] === "rev-parse" ? h.head : "");

test("P-7.2 runSet threads the flag through OrbStack: pytest exit 5 is test_shape, unflagged runs keep the legacy shape", async (t) => {
  const h = await storeFixture(t);
  h.dock.setControl({ exec: [PYTEST_EXIT_5] });
  const common = { task: "T-1", target: h.target, reps: [h.rep], phase: "validate", attempt: h.args.attempt, outDir: h.root,
    store: h.store, git: cleanGit(h), deploy: h.deploy, environmentHash: h.recipe.environment_sha256 };
  const [flaggedRun] = await runSet({ ...common, s: runSetState(h, { monotonic_gate: true }) });
  assert.equal(flaggedRun.class, "unresolved");
  assert.equal(flaggedRun.unresolved_kind, "test_shape", JSON.stringify(flaggedRun));
  const [legacy] = await runSet({ ...common, s: runSetState(h) });
  const receipt = JSON.parse(h.store.evidenceBytes(h.run, legacy.evidence_id));
  assert.deepStrictEqual(legacy, {
    id: "R-1", evidence_id: receipt.evidence_id, receipt_sha256: legacy.receipt_sha256, oracle_sha256: h.rep.content_sha256,
    heads: h.target.heads, attempt: h.args.attempt, phase: "validate", class: "unresolved", reason: receipt.reason, log_file: legacy.log_file,
  });
  assert.deepStrictEqual(Object.keys(receipt.repro), RECEIPT_REPRO_KEYS);
});

function recordingStore() {
  const blocked = [];
  return {
    blocked,
    blockedRepro: (_run, input) => {
      blocked.push(input);
      return { receipt: { evidence_id: "E-x", source: { heads: input.requested_heads }, reason: input.reason,
        repro: { oracle_sha256: input.oracle.sha256, class: "unresolved", ...(input.monotonic_gate === true && input.unresolved_kind ? { unresolved_kind: input.unresolved_kind } : {}) } }, receipt_sha256: "x" };
    },
    runRepro: async () => { throw new Error("container exec failed"); },
    stop: async () => {},
  };
}

test("P-7.2 runSet blocked runs: cmdProblem is command_shape, environment failures are infra, unflagged carry no kind", async (t) => {
  const h = await storeFixture(t);
  const good = h.rep;
  const scenarios = [
    { name: "dirty worktree", git: () => "dirty", rep: good, kind: "infra" },
    { name: "no service", git: cleanGit(h), rep: good, s: { repro_container: { service: null, reason: "no reproduction service" } }, kind: "infra" },
    { name: "stored bytes mismatch", git: cleanGit(h), rep: { ...good, content_sha256: "0".repeat(64) }, kind: "infra" },
    { name: "deployment failure", git: cleanGit(h), rep: good, deploy: async () => { throw new Error("compose up failed"); }, kind: "infra" },
    { name: "command does not name its oracle", git: cleanGit(h), rep: { ...good, cmd: "python -m pytest" }, kind: "command_shape" },
  ];
  for (const sc of scenarios) {
    for (const flag of [true, false]) {
      const store = recordingStore();
      const [result] = await runSet({ s: runSetState(h, { ...(flag ? { monotonic_gate: true } : {}), ...(sc.s ?? {}) }), task: "T-1",
        target: h.target, reps: [sc.rep], phase: "validate", attempt: h.args.attempt, outDir: h.root, store, git: sc.git,
        deploy: sc.deploy ?? (async () => { throw new Error("no deploy in this scenario"); }), environmentHash: h.recipe.environment_sha256 });
      assert.equal(result.class, "unresolved", sc.name);
      if (flag) {
        assert.equal(store.blocked[0].monotonic_gate, true, sc.name);
        assert.equal(store.blocked[0].unresolved_kind, sc.kind, sc.name);
        assert.equal(result.unresolved_kind, sc.kind, sc.name);
      } else {
        assert.equal(Object.hasOwn(store.blocked[0], "unresolved_kind"), false, sc.name);
        assert.equal(Object.hasOwn(store.blocked[0], "monotonic_gate"), false, sc.name);
        assert.equal(Object.hasOwn(result, "unresolved_kind"), false, sc.name);
      }
    }
  }
});

test("P-8.2 openRisks lists a converged unresolved repro once, as its note", () => {
  const risks = openRisks({ tasks: [{ id: "T-1",
    repros: [{ id: "R-1", status: "unresolved", unresolved_reason: "no tests ran", converged_note_id: "N-1" },
      { id: "R-2", status: "unresolved", unresolved_reason: "infrastructure failure" }],
    repro_notes: [{ id: "N-1", from_lane: "L-1", why: "R-1 converged unresolved" }] }], lanes: [] });
  assert.deepStrictEqual(risks.map((r) => [r.kind, r.id]), [["unresolved", "R-2"], ["not_kept", "N-1"]]);
});

const node = "node --test tests/repro.test.mjs";
const pytest = "python -m pytest tests/repro.py";
const refusal = "--test-reporter must match the number of specified '--test-reporter-destination'";
const title = "handles EACCES opening cache";
const tap = [
  "TAP version 13", "# Subtest: " + title, "ok 1 - " + title + " # SKIP",
  "  ---", "  duration_ms: 0.2", "  type: 'test'", "  ...",
  "1..1", "# tests 1", "# suites 0", "# pass 0", "# fail 0",
  "# cancelled 0", "# skipped 1", "# todo 0", "# duration_ms 8.2", "",
].join("\n");
const boundaryCases = [
  ["complete all-skipped TAP with a normal nonzero wrapper exit",
    { cmd: node + "; exit 1", exit: 1, text: "", report: tap }, "test_shape"],
  ["TAP ends after its first summary line", { cmd: node, exit: 0, report: tap.split("# suites")[0] }, "infra"],
  ["TAP ends before its cancellation and skip totals", { cmd: node, exit: 0, report: tap.split("# cancelled")[0] }, "infra"],
  ["a skipped spec title quoting EACCES", { cmd: node, exit: 0, report: tap,
    text: "﹣ " + title + " (0.2ms) # SKIP\nℹ tests 1\nℹ skipped 1" }, "test_shape"],
  ["a test title quoting a reporter refusal, with no side report", { cmd: node, exit: 1,
    text: "✖ " + refusal + " (0.2ms)\nℹ tests 1\nℹ fail 1" }, "infra"],
  ["a CR-delimited missing runner before a zero-test line", { cmd: pytest, exit: 1,
    text: "collecting tests ... \r/usr/bin/python: No module named pytest\nno tests ran" }, "infra"],
  ["a CR-delimited missing oracle before a zero-test line", { cmd: pytest, exit: 4,
    text: "collecting tests ... \rERROR: not found: tests/repro.py::test_missing\nno tests ran" }, "infra"],
  ["pytest deselection with a collection failure loading a shared library", { cmd: pytest + " -k unmatched", exit: 2,
    text: "collected 2 items / 1 error / 2 deselected / 0 selected\n"
      + "ERROR collecting tests/repro.py\n"
      + "E   ImportError: libfixture.so: cannot open shared object file: No such file or directory\n"
      + "====== 2 deselected, 1 error in 0.05s ======" }, "infra"],
];
for (const [name, input, expected] of boundaryCases) {
  test("P-7.2 " + name, () => {
    const result = classifyRun({ phase: "validate", monotonicGate: true, ...input });
    assert.deepEqual([result.class, result.unresolved_kind], ["unresolved", expected]);
  });
}

test("P-7.2 refuses an OCI report-read failure even when it mentions ENOENT", async (t) => {
  const file = "tests/repro.py";
  const sha = "a".repeat(64);
  const deployment = "b".repeat(32);
  const failure = "OCI runtime exec failed: exec /usr/bin/cat: no such file or directory";
  const run = "i-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const receipts = new Map();
  const originalExec = child.execFile;

  t.after(() => {
    t.mock.restoreAll();
    child.execFile = originalExec;
    syncBuiltinESMExports();
  });

  function execFile() {}
  execFile[promisify.custom] = async (_bin, args) => {
    if (args.includes("ps")) return { stdout: '[{"Service":"web","State":"running"}]' };
    if (args.includes("sha256sum")) return { stdout: sha + "\n" };
    if (args.includes("cat")) {
      throw Object.assign(new Error(failure), { code: 127, stderr: failure, killed: false });
    }
    if (args.includes("sh")) {
      throw Object.assign(new Error("pytest exited 5"), { code: 5, stdout: "no tests ran\n" });
    }
    return { stdout: "" };
  };
  child.execFile = execFile;
  syncBuiltinESMExports();

  const { deploymentStore: ociStore } = await import("../server/orbstack.mjs?oci-report-read");
  t.mock.method(fs, "readFileSync", (name) => {
    if (name.endsWith("deployment.json")) return JSON.stringify({
      project: "fixture", status: "ready", deployment_id: deployment,
      environment_sha256: sha, overlay: { [file]: sha },
    });
    if (name.endsWith("compose.json")) return "{}";
    return Buffer.from(receipts.get(name));
  });
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "writeFileSync", (name, bytes) => receipts.set(name, bytes));
  t.mock.method(fs, "renameSync", (from, to) => {
    receipts.set(to, receipts.get(from));
    receipts.delete(from);
  });

  const store = ociStore("/unused");
  const { receipt } = await store.runRepro(run, {
    deployment_id: deployment,
    monotonic_gate: true,
    cmd: "pytest tests/repro.py",
    oracle: { path: file, sha256: sha },
    service: "web",
    phase: "validate",
    task: "T-3",
    id: "R-1",
  });
  const saved = JSON.parse(store.evidenceBytes(run, receipt.evidence_id));
  assert.equal(saved.repro.class, "unresolved");
  assert.equal(saved.repro.unresolved_kind, "infra");
});

const file = "tests/repro.py";
const sha = "a".repeat(64);
const deployment = "b".repeat(32);
const run = "i-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const reportReadCases = [
  ["GNU cat reports the report absent", (report) => Object.assign(new Error("cat failed"),
    { code: 1, killed: false, stderr: `cat: ${report}: No such file or directory\n` }), "test_shape"],
  ["BusyBox cat reports the report absent", (report) => Object.assign(new Error("cat failed"),
    { code: 1, killed: false, stderr: `cat: can't open '${report}': No such file or directory\n` }), "test_shape"],
  ["the report read times out", () => Object.assign(new Error("cat timed out"),
    { code: null, killed: true, signal: "SIGKILL", stderr: "" }), "infra"],
  ["cat reports a different file absent", () => Object.assign(new Error("cat failed"),
    { code: 1, killed: false, stderr: "cat: /tmp/other/report.tap: No such file or directory\n" }), "infra"],
];

let readFailure;
const originalExec = child.execFile;
function execFile() {}
execFile[promisify.custom] = async (_bin, args) => {
  if (args.includes("ps")) return { stdout: '[{"Service":"web","State":"running"}]' };
  if (args.includes("sha256sum")) return { stdout: sha + "\n" };
  const cat = args.indexOf("cat");
  if (cat >= 0) throw readFailure(args[cat + 2]);
  if (args.includes("sh")) throw Object.assign(new Error("pytest exited 5"), { code: 5, stdout: "no tests ran\n" });
  return { stdout: "" };
};
child.execFile = execFile;
syncBuiltinESMExports();
const { deploymentStore: reportReadStore } = await import("../server/orbstack.mjs?report-read");
child.execFile = originalExec;
syncBuiltinESMExports();

for (const [name, failure, kind] of reportReadCases) {
  test(`P-7.2 pytest exit 5 when ${name} persists ${kind}`, async (t) => {
    readFailure = failure;
    const receipts = new Map();
    t.mock.method(fs, "readFileSync", (target) => {
      if (target.endsWith("deployment.json")) return JSON.stringify({
        project: "fixture", status: "ready", deployment_id: deployment,
        environment_sha256: sha, overlay: { [file]: sha },
      });
      if (target.endsWith("compose.json")) return "{}";
      return Buffer.from(receipts.get(target));
    });
    t.mock.method(fs, "mkdirSync", () => {});
    t.mock.method(fs, "writeFileSync", (target, bytes) => receipts.set(target, bytes));
    t.mock.method(fs, "renameSync", (from, to) => { receipts.set(to, receipts.get(from)); receipts.delete(from); });
    const store = reportReadStore("/unused");
    const { receipt } = await store.runRepro(run, {
      deployment_id: deployment, monotonic_gate: true, cmd: "pytest tests/repro.py",
      oracle: { path: file, sha256: sha }, service: "web", phase: "validate", task: "T-3", id: "R-1",
    });
    const saved = JSON.parse(store.evidenceBytes(run, receipt.evidence_id));
    assert.equal(saved.repro.class, "unresolved");
    assert.equal(saved.repro.unresolved_kind, kind);
  });
}

{
  const pytestCmd = "pytest tests/test_x.py";
  const todoTap = `TAP version 13
# Subtest: a
ok 1 - a # TODO
  ---
  duration_ms: 0.2
  type: 'test'
  ...
1..1
# tests 1
# suites 0
# pass 0
# fail 0
# cancelled 0
# skipped 0
# todo 1
# duration_ms 5.1
`;
  const diagnostics = {
    "Node errno": "Error: listen EADDRINUSE: address already in use :::8080",
    "Python traceback": "Traceback (most recent call last):\n  File \"conftest.py\", line 3\nOSError: [Errno 98] Address already in use",
    "bare errno code": "listen EADDRINUSE :::8080",
    "lowercase error line": "error: database is locked",
    "fatal line": "fatal: not a git repository",
  };
  const controls = {
    "pytest exit 5, no tests ran": { cmd: pytestCmd, exit: 5, text: "no tests ran in 0.01s" },
    "pytest every test deselected": { cmd: pytestCmd, exit: 5, text: "collected 3 items / 3 deselected / 0 selected" },
    "non-Node mismatch, exit 0": { cmd: pytestCmd, exit: 0, text: "1 passed, 1 failed in 0.12s" },
    "clean all-TODO Node TAP, exit 0": { cmd: NODE_CMD, exit: 0, text: "", report: todoTap },
  };

  test("P-7.2 clean zero-test and mismatch controls stay test_shape", () => {
    for (const [name, run] of Object.entries(controls)) assert.equal(flagged(run).unresolved_kind, "test_shape", name);
  });

  test("P-7.2 the same runs with an unexplained error line in their diagnostics are infra", () => {
    for (const [name, run] of Object.entries(controls)) {
      for (const [label, diagnostic] of Object.entries(diagnostics)) {
        const text = run.text ? `${run.text}\n${diagnostic}` : diagnostic;
        assert.equal(flagged({ ...run, text }).unresolved_kind, "infra", `${name} + ${label}`);
      }
    }
  });
}

for (const skippedTitle of ["handles hookFailed", "describes failureType: metadata"]) {
  test(`P-7.2 a clean all-skipped TAP whose title quotes ${skippedTitle.split(" ").pop()} is test_shape`, () => {
    const report = `TAP version 13
# Subtest: ${skippedTitle}
ok 1 - ${skippedTitle} # SKIP
1..1
# tests 1
# pass 0
# fail 0
# cancelled 0
# skipped 1
`;
    assert.equal(flagged({ cmd: NODE_CMD, exit: 0, report }).unresolved_kind, "test_shape");
  });
}

test("P-7.2 a deselected file has a preliminary zero plan and a final file entry", () => {
  const report = `TAP version 13
1..0
# Subtest: tests/repro.test.mjs
ok 1 - tests/repro.test.mjs
  ---
  type: 'file'
  ...
1..1
# tests 1
# pass 1
# fail 0
# cancelled 0
`;
  assert.equal(flagged({ cmd: NODE_CMD, exit: 0, text: report, report }).unresolved_kind, "test_shape");
});

{
  const skippedReport = `TAP version 13
ok 1 - disabled # SKIP
1..1
# tests 1
# pass 0
# fail 0
# cancelled 0
# skipped 1
`;
  const coloredModuleCases = [
    ["CommonJS", "\x1b[31mError: Cannot find module 'fixture-dependency'\x1b[0m"],
    ["ESM", "\x1b[31mError [ERR_MODULE_NOT_FOUND]: Cannot find package 'fixture-dependency'\x1b[0m"],
  ];
  for (const [name, text] of coloredModuleCases) {
    test(`P-7.2 a colored ${name} missing module beside clean all-skipped TAP is infra`, () => {
      const result = flagged({ cmd: NODE_CMD, exit: 1, text, report: skippedReport });
      assert.equal(result.class, "unresolved");
      assert.equal(result.unresolved_kind, "infra");
    });
  }
}

for (const diagnostic of ["ERROR: file or directory not found: tests/repro.py", "No test files found"]) {
  test(`P-7.2 a missing oracle (${diagnostic}) behind a masked exit is infra`, () => {
    const result = flagged({ cmd: "pytest tests/repro.py || true", exit: 0, text: diagnostic + "\n1 passed, 1 failed in 0.01s" });
    assert.equal(result.class, "unresolved");
    assert.equal(result.unresolved_kind, "infra");
  });
}

for (const [name, report] of [
  ["only the preliminary plan reached disk", "TAP version 13\n1..0\n"],
  ["the file subtest has no result", "TAP version 13\n1..0\n# Subtest: tests/repro.test.mjs\n"],
]) {
  test(`P-7.2 a name-filtered Node run where ${name} is infra`, () => {
    const result = flagged({ cmd: "node --test --test-name-pattern=absent tests/repro.test.mjs", exit: 1, text: "", report });
    assert.equal(result.class, "unresolved");
    assert.equal(result.unresolved_kind, "infra");
  });
}

for (const [name, tail] of [
  ["incomplete", "1..2\n"],
  ["cancelled", `not ok 2 - stopped
  ---
  type: 'test'
  failureType: 'testTimeoutFailure'
  ...
1..2
# cancelled 1
`],
  ["hook failure", `not ok 2 - hook
  ---
  type: 'test'
  failureType: 'hookFailed'
  ...
1..2
`],
]) {
  test(`P-7.2 a ${name} TAP after a passing test outranks a # tests 0 line as infra`, () => {
    const report = "TAP version 13\nok 1 - first test passed\n" + tail;
    const result = flagged({ cmd: NODE_CMD, exit: 1, report, text: "# tests 0" });
    assert.equal(result.class, "unresolved");
    assert.equal(result.unresolved_kind, "infra");
  });
}
