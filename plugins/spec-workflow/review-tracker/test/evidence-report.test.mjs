import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { evidenceByClass, assumptionsExport } from "../server/evidence-report.mjs";

const TITLES = [
  "Established by tracker-run checks",
  "Supported by reviewer judgment",
  "Accepted by the operator",
  "Checked within bounded models",
  "Environmental assumptions still unverified",
  "Outside verification scope",
  "Not established",
];

const OBLIGATIONS = [
  { id: "AC-1.E1", status: "satisfied", evidence_class: "machine", revision: "h1", carried: true },
  { id: "AC-1.E2", status: "satisfied", evidence_class: "reviewer_judgment", revision: "h2" },
  { id: "AC-2.E1", status: "stale", evidence_class: "machine", revision: "h1", reason: "last verified at h1, current head is h2" },
  { id: "AC-3.E1", status: "blocked", evidence_class: null, reason: "assumption A-1 violated" },
];

const ASSUMPTIONS = [
  { id: "A-1", claim: "the host has docker", check: "docker info", status: "unverified", reason: "no tracker-run result yet", evidence: [], affects: ["AC-1.E1"] },
  { id: "A-3", claim: null, status: "undefined", reason: null, evidence: [], affects: ["AC-2.E1"] },
];

function section(lines, title) {
  const start = lines.indexOf(`### ${title}`);
  assert.ok(start >= 0, `missing ### ${title}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("### "));
  return (end < 0 ? rest : rest.slice(0, end)).filter((l) => l !== "");
}

test("P-8.1 buckets each obligation in exactly one class and writes the seven titled sub-sections", () => {
  const { buckets, lines } = evidenceByClass({ obligations: OBLIGATIONS, assumptions: [], waivedChecks: [], attestOnlyTasks: [], noTestAcs: [] });
  assert.deepEqual(Object.keys(buckets), ["machine", "reviewer_judgment", "operator_accepted", "bounded_models", "unverified_assumptions", "outside_scope", "not_established"]);
  assert.deepEqual(buckets.machine.map((o) => o.id), ["AC-1.E1"]);
  assert.deepEqual(buckets.reviewer_judgment.map((o) => o.id), ["AC-1.E2"]);
  assert.deepEqual(buckets.not_established.map((o) => o.id), ["AC-2.E1", "AC-3.E1"]);
  assert.deepEqual(buckets.bounded_models, []);
  for (const { id } of OBLIGATIONS) {
    const holders = ["machine", "reviewer_judgment", "not_established"].filter((k) => buckets[k].some((o) => o.id === id));
    assert.equal(holders.length, 1, `${id} in ${holders}`);
  }

  assert.equal(lines[0], "## Evidence by class");
  const headings = lines.filter((l) => l.startsWith("### "));
  assert.deepEqual(headings, TITLES.map((t) => `### ${t}`));
  assert.deepEqual(section(lines, "Checked within bounded models"), ["none (spec-guard evidence is not part of the build report)"]);
  assert.deepEqual(section(lines, "Established by tracker-run checks"), ["- AC-1.E1 (revision h1, carried)"]);
  assert.deepEqual(section(lines, "Supported by reviewer judgment"), ["- AC-1.E2 (revision h2)"]);
  assert.deepEqual(section(lines, "Accepted by the operator"), ["none"]);
  assert.deepEqual(section(lines, "Not established"), [
    "- AC-2.E1: stale — last verified at h1, current head is h2",
    "- AC-3.E1: blocked — assumption A-1 violated",
  ]);
  assert.deepEqual(section(lines, "Environmental assumptions still unverified"), ["none"]);
  assert.deepEqual(section(lines, "Outside verification scope"), ["none"]);
});

test("P-8.1 a stale machine obligation is not established by tracker-run checks", () => {
  const { buckets, lines } = evidenceByClass({ obligations: [OBLIGATIONS[2]] });
  assert.deepEqual(buckets.machine, []);
  assert.deepEqual(section(lines, "Established by tracker-run checks"), ["none"]);
  assert.equal(section(lines, "Not established").length, 1);
});

test("P-8.2 lists unverified assumptions and outside-scope items in order", () => {
  const { buckets, lines } = evidenceByClass({
    obligations: [],
    assumptions: ASSUMPTIONS,
    waivedChecks: [{ ac: "AC-4", cmd: "npm test -- ac4", from: "T-4", by: "T-4" }],
    attestOnlyTasks: ["T-5"],
    noTestAcs: [{ ac: "AC-6", reason: "docs only" }],
  });
  assert.deepEqual(buckets.unverified_assumptions, [{ id: "A-1", claim: "the host has docker", reason: "no tracker-run result yet", affects: ["AC-1.E1"] }]);
  assert.deepEqual(buckets.outside_scope, [
    { kind: "waived_check", ac: "AC-4", cmd: "npm test -- ac4" },
    { kind: "attest_only", task: "T-5" },
    { kind: "no_test", ac: "AC-6", reason: "docs only" },
    { kind: "undefined_assumption", id: "A-3", affects: ["AC-2.E1"] },
  ]);

  assert.deepEqual(section(lines, "Environmental assumptions still unverified"), ["- A-1: the host has docker — no tracker-run result yet; affects AC-1.E1"]);
  const outside = section(lines, "Outside verification scope");
  assert.equal(outside.length, 4);
  assert.match(outside[0], /AC-4/);
  assert.match(outside[1], /T-5/);
  assert.match(outside[2], /AC-6/);
  assert.match(outside[3], /^- A-3\b.*affects AC-2\.E1$/);
  for (const title of ["Established by tracker-run checks", "Supported by reviewer judgment", "Not established"]) assert.deepEqual(section(lines, title), ["none"]);
});

test("P-8.3 assumptionsExport keeps id, claim, status, evidence and affects in order", () => {
  const evidence = [{ wave: 1, head_sha: "h1", cmd: "docker info", exit: 0 }];
  const assumptions = [{ ...ASSUMPTIONS[0], evidence }, ASSUMPTIONS[1]];
  assert.deepEqual(assumptionsExport({ revision: "h2", assumptions }), {
    revision: "h2",
    assumptions: [
      { id: "A-1", claim: "the host has docker", status: "unverified", evidence, affects: ["AC-1.E1"] },
      { id: "A-3", claim: null, status: "undefined", evidence: [], affects: ["AC-2.E1"] },
    ],
  });
});

test("P-8.1 multiline fields stay on their item's line and add no sub-section", () => {
  const { lines } = evidenceByClass({
    obligations: [{ id: "AC-2.E1", status: "inconclusive", evidence_class: "machine", reason: "runner unavailable\ncheck timed out" }],
    assumptions: [{ ...ASSUMPTIONS[0], claim: "the host has docker\n\n### Supported environments\nlocal engine only", reason: "infrastructure error:\nsocket missing" }],
    waivedChecks: [{ ac: "AC-4", cmd: "npm ci &&\nnpm test" }],
    noTestAcs: [{ ac: "AC-6", reason: "docs only\nno runtime change" }],
  });
  const physical = lines.join("\n").split(/\r?\n/);
  assert.deepEqual(physical.filter((l) => l.startsWith("### ")), TITLES.map((t) => `### ${t}`));
  assert.deepEqual(section(physical, "Not established"), ["- AC-2.E1: inconclusive — runner unavailable check timed out"]);
  assert.deepEqual(section(physical, "Environmental assumptions still unverified"), [
    "- A-1: the host has docker ### Supported environments local engine only — infrastructure error: socket missing; affects AC-1.E1",
  ]);
  const outside = section(physical, "Outside verification scope");
  assert.equal(outside.length, 2);
  assert.match(outside[0], /^- AC-4: .*npm ci && npm test/);
  assert.match(outside[1], /^- AC-6: .*docs only no runtime change$/);
});

test("P-8.2 a waived command with backticks renders literally", () => {
  const require = createRequire(new URL("../server/package.json", import.meta.url));
  const markdown = new (require("markdown-it"))();
  const cmd = "sh `pwd`/check.sh";
  const { lines } = evidenceByClass({ waivedChecks: [{ ac: "AC-4", cmd }] });
  const entry = markdown.parse(lines.join("\n"), {}).find(({ type, content }) => type === "inline" && content.startsWith("AC-4:"));
  const code = entry.children.find(({ type }) => type === "code_inline");
  assert.equal(code?.content, cmd);
});
