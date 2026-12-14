import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

const PYTEST_CMD = "pytest tests/test_x.py";
const NODE_CMD = "node --test tests/repro.test.mjs";
const TODO_TAP = `TAP version 13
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
const DIAGNOSTICS = {
  "Node errno": "Error: listen EADDRINUSE: address already in use :::8080",
  "Python traceback": "Traceback (most recent call last):\n  File \"conftest.py\", line 3\nOSError: [Errno 98] Address already in use",
  "bare errno code": "listen EADDRINUSE :::8080",
  "lowercase error line": "error: database is locked",
  "fatal line": "fatal: not a git repository",
};
const kind = (run) => classifyRun({ phase: "validate", monotonicGate: true, ...run }).unresolved_kind;

const controls = {
  "pytest exit 5, no tests ran": { cmd: PYTEST_CMD, exit: 5, text: "no tests ran in 0.01s" },
  "pytest every test deselected": { cmd: PYTEST_CMD, exit: 5, text: "collected 3 items / 3 deselected / 0 selected" },
  "non-Node mismatch, exit 0": { cmd: PYTEST_CMD, exit: 0, text: "1 passed, 1 failed in 0.12s" },
  "clean all-TODO Node TAP, exit 0": { cmd: NODE_CMD, exit: 0, text: "", report: TODO_TAP },
};

test("P-7.2 clean zero-test and mismatch controls stay test_shape", () => {
  for (const [name, run] of Object.entries(controls)) assert.equal(kind(run), "test_shape", name);
});

test("P-7.2 the same runs with an unexplained error line in their diagnostics are infra", () => {
  for (const [name, run] of Object.entries(controls)) {
    for (const [label, diagnostic] of Object.entries(DIAGNOSTICS)) {
      const text = run.text ? `${run.text}\n${diagnostic}` : diagnostic;
      assert.equal(kind({ ...run, text }), "infra", `${name} + ${label}`);
    }
  }
});
