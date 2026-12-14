import { test } from "node:test";
import assert from "node:assert/strict";
import child from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";
import { classifyRun } from "../server/repro-evidence.mjs";

const PYTEST_CMD = "pytest tests/test_x.py";
const NODE_CMD = "node --test tests/repro.test.mjs";
const SKIPPED_TAP = `TAP version 13
# Subtest: example
ok 1 - example # SKIP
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
# skipped 1
# todo 0
# duration_ms 5.1
`;
const REFUSAL_STDERR = `node:internal/test_runner/utils:301
      throw new ERR_INVALID_ARG_VALUE(
      ^

TypeError [ERR_INVALID_ARG_VALUE]: The argument '--test-reporter' must match the number of specified '--test-reporter-destination'. Received [ 'tap', 'spec' ]
    at parseCommandLine (node:internal/test_runner/utils:301:13)
    at node:internal/main/test_runner:19:17 {
  code: 'ERR_INVALID_ARG_VALUE'
}

Node.js v26.15.0
`;

const kind = (run) => classifyRun({ phase: "validate", monotonicGate: true, ...run }).unresolved_kind;

const controls = {
  "pytest exit 5, no tests ran": { cmd: PYTEST_CMD, exit: 5, text: "no tests ran in 0.01s" },
  "all-skipped Node TAP, exit 0": { cmd: NODE_CMD, exit: 0, text: "", report: SKIPPED_TAP },
  "non-Node mismatch, exit 0": { cmd: PYTEST_CMD, exit: 0, text: "1 passed, 1 failed in 0.12s" },
  "Node reporter refusal": { cmd: NODE_CMD, exit: 1, text: REFUSAL_STDERR, stderr: REFUSAL_STDERR },
};
const stderrDiagnostics = [
  "database is locked",
  "listen tcp :8080: bind: address already in use",
  "upstream request aborted: ERR_SSL_WRONG_VERSION_NUMBER",
  "Error: listen EADDRINUSE: address already in use :::8080",
];
const withStderr = (run, diagnostic) => {
  const stderr = [run.stderr ?? "", diagnostic].filter(Boolean).join("\n");
  return { ...run, stderr, text: [run.text, diagnostic].filter(Boolean).join("\n") };
};

test("P-7.2 clean controls with their stderr passed separately stay test_shape", () => {
  for (const [name, run] of Object.entries(controls)) assert.equal(kind({ stderr: "", ...run }), "test_shape", name);
});

test("P-7.2 an unexplained diagnostic on stderr makes the kind infra", () => {
  for (const [name, run] of Object.entries(controls)) {
    for (const diagnostic of stderrDiagnostics) {
      const result = classifyRun({ phase: "validate", monotonicGate: true, ...withStderr(run, diagnostic) });
      assert.equal(result.class, "unresolved", `${name} + ${diagnostic}`);
      assert.equal(result.unresolved_kind, "infra", `${name} + ${diagnostic}`);
    }
  }
});

test("P-7.2 a Node process warning on stderr is not an unexplained diagnostic", () => {
  const stderr = "(node:4242) ExperimentalWarning: VM Modules is an experimental feature\n(Use `node --trace-warnings ...` to show where the warning was created)";
  assert.equal(kind({ ...controls["pytest exit 5, no tests ran"], stderr }), "test_shape");
});

test("P-7.2 error words on stdout alone are not read as infra", () => {
  const stdoutLines = [
    "EXPECTED output differs",
    "tests/test_x.py:1: PytestCollectionWarning: cannot collect test class 'TestError' because it has a __init__ constructor",
    "reports a validation error without a stack",
  ];
  for (const [name, run] of Object.entries(controls)) {
    for (const line of stdoutLines) {
      assert.equal(kind({ stderr: "", ...run, text: [run.text, line].filter(Boolean).join("\n") }), "test_shape", `${name} + ${line}`);
    }
  }
});

test("P-7.2 unflagged runs carry no unresolved_kind whatever stderr says", () => {
  const result = classifyRun({ phase: "validate", ...withStderr(controls["pytest exit 5, no tests ran"], "database is locked") });
  assert.equal(result.class, "unresolved");
  assert.equal(Object.hasOwn(result, "unresolved_kind"), false);
});

const file = "tests/repro.py";
const sha = "a".repeat(64);
const deployment = "b".repeat(32);
const run = "i-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let commandOutput;
const originalExec = child.execFile;
function execFile() {}
execFile[promisify.custom] = async (_bin, args) => {
  if (args.includes("ps")) return { stdout: '[{"Service":"web","State":"running"}]' };
  if (args.includes("sha256sum")) return { stdout: sha + "\n" };
  const cat = args.indexOf("cat");
  if (cat >= 0) throw Object.assign(new Error("cat failed"), { code: 1, killed: false, stderr: `cat: ${args[cat + 2]}: No such file or directory\n` });
  if (args.includes("sh")) throw Object.assign(new Error("pytest exited 5"), { code: 5, ...commandOutput });
  return { stdout: "" };
};
child.execFile = execFile;
syncBuiltinESMExports();
const { deploymentStore } = await import("../server/orbstack.mjs");
child.execFile = originalExec;
syncBuiltinESMExports();

const containerCases = [
  ["a stderr diagnostic", { stdout: "no tests ran in 0.01s\n", stderr: "database is locked\n" }, "infra"],
  ["stdout-only error words", { stdout: "EXPECTED output differs\nno tests ran in 0.01s\n", stderr: "" }, "test_shape"],
];
for (const [name, output, expected] of containerCases) {
  test(`P-7.2 a container pytest exit 5 with ${name} persists ${expected}`, async (t) => {
    commandOutput = output;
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
    const store = deploymentStore("/unused");
    const { receipt } = await store.runRepro(run, {
      deployment_id: deployment, monotonic_gate: true, cmd: "pytest tests/repro.py",
      oracle: { path: file, sha256: sha }, service: "web", phase: "validate", task: "T-11", id: "R-1",
    });
    const saved = JSON.parse(store.evidenceBytes(run, receipt.evidence_id));
    assert.equal(saved.repro.class, "unresolved");
    assert.equal(saved.repro.unresolved_kind, expected);
  });
}
