import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evidenceByClass,
  boundedModelsSection,
  BOUNDED_MODELS_TITLE,
  BOUNDED_MODELS_LABEL,
} from "../server/evidence-report.mjs";

const SECTIONS = [
  ["### Established by tracker-run checks", "Label: Tested"],
  ["### Supported by reviewer judgment", "Label: Trusted"],
  ["### Accepted by the operator", "Label: Trusted"],
  ["### Checked within bounded models", "Label: Checked within bounds"],
  ["### Environmental assumptions still unverified", "Label: Trusted"],
  ["### Outside verification scope", "Label: Not applicable"],
  ["### Not established", "Label: Not established"],
];
const NONE_RECORDED = "none recorded (guards run after the build closes; /spec-guard writes their results here)";

const FILLED = {
  obligations: [
    { id: "AC-1.E1", status: "satisfied", evidence_class: "machine", revision: 1 },
    { id: "AC-2.E1", status: "satisfied", evidence_class: "reviewer_judgment", revision: 1 },
    { id: "AC-3.E1", status: "operator_accepted", revision: 1, reason: "accepted" },
    { id: "AC-4.E1", status: "blocked", reason: "no evidence" },
  ],
  assumptions: [{ id: "A-1", status: "unverified", claim: "clock is monotonic", affects: ["AC-1.E1"] }],
  waivedChecks: [{ ac: "AC-5", cmd: "npm test" }],
  attestOnlyTasks: ["T-2"],
  noTestAcs: [{ ac: "AC-6", reason: "docs only" }],
};

const sectionPairs = (lines) => lines.flatMap((line, i) => (line.startsWith("### ") ? [[line, lines[i + 1]]] : []));
const labelLines = (lines) => lines.filter((line) => line.startsWith("Label:"));

test("P-15.1 each of the seven sections has its old title followed by its label line, in the old order, also when empty", () => {
  assert.deepEqual(sectionPairs(evidenceByClass().lines), SECTIONS);
  assert.deepEqual(sectionPairs(evidenceByClass(FILLED).lines), SECTIONS);
});

test("P-15.2 no Label line contains Proven", () => {
  const checkedEntry = { id: "KI-2", checked: true, rules: ["NoDouble"], bounds: "MaxAttempts = 2", commit: "a".repeat(40) };
  const labels = [
    ...labelLines(evidenceByClass().lines),
    ...labelLines(evidenceByClass(FILLED).lines),
    ...labelLines(boundedModelsSection([checkedEntry])),
  ];
  assert.equal(labels.length, 15);
  for (const label of labels) assert.doesNotMatch(label, /proven/i);
});

test("the bounded-models section at close reads none recorded", () => {
  const expected = ["### Checked within bounded models", "Label: Checked within bounds", "", NONE_RECORDED];
  assert.deepEqual(boundedModelsSection([]), expected);
  const { lines } = evidenceByClass(FILLED);
  const start = lines.indexOf(expected[0]);
  assert.deepEqual(lines.slice(start, start + 5), [...expected, ""]);
});

test("the bounded-models renderer lists checked and not checked entries under the exported title and label", () => {
  assert.equal(BOUNDED_MODELS_TITLE, "Checked within bounded models");
  assert.equal(BOUNDED_MODELS_LABEL, "Checked within bounds");
  const lines = boundedModelsSection([
    { id: "KI-2", checked: true, rules: ["NoDouble", "Bounded"], bounds: "MaxAttempts = 2", commit: "0123456789abcdef0123456789abcdef01234567" },
    { id: "KI-3", checked: false, why: "failed" },
    { id: "KI-4", why: "blocked (no java)" },
  ]);
  assert.deepEqual(lines.slice(3), [
    "- KI-2: checked: NoDouble, Bounded; bounds MaxAttempts = 2; at 0123456789ab",
    "- KI-3: not checked: failed",
    "- KI-4: not checked: blocked (no java)",
  ]);
});

test("text from an entry stays on one line and cannot start a heading", () => {
  const lines = boundedModelsSection([
    { id: "KI-2", checked: true, rules: ["rule\n## Proof"], bounds: "N = 1\r\n## Proof", commit: "abc" },
    { id: "KI-3", checked: false, why: "stale (\n## Proof)" },
  ]);
  const headings = lines.flatMap((line) => line.split(/\r?\n|\r/)).filter((line) => line.startsWith("#"));
  assert.deepEqual(headings, ["### Checked within bounded models"]);
});
