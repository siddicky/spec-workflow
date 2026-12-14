import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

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
const cases = [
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
for (const [name, input, expected] of cases) {
  test("P-7.2 " + name, () => {
    const result = classifyRun({ phase: "validate", monotonicGate: true, ...input });
    assert.deepEqual([result.class, result.unresolved_kind], ["unresolved", expected]);
  });
}
