import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..");
const PLUGIN = path.resolve(RT, "..");
const REPO = path.resolve(PLUGIN, "..", "..");

const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-tracker-fixes-docs-")));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(tmpRoot, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(RT, "companions");

const { tools } = await import("../server/review-tracker.mjs");

const OPERATOR_ACCEPTED = '`operator_accepted` means that the operator accepted or waived a step of the clause that no reviewer judged FIXED. It does not block `complete`, it never counts as reviewer judgment, and the report lists it under "Accepted by the operator".';
const FLAG_RULE = "A check command counts as running a flagged test file when any command in the line names it, quoted or not, from the folder that the literal `cd` commands before it lead to; when that folder is unclear, a word with the same file name counts, and a glob, a directory or a package script is not matched.";
const NEITHER = "neither `satisfied` nor `operator_accepted`";
const OLD_RULES = ["six buckets", "obligation is not `satisfied`", "every obligation not `satisfied`"];

const read = (...parts) => fs.readFileSync(path.join(...parts), "utf8");
const json = (...parts) => JSON.parse(read(...parts));
const collapse = (text) => text.replace(/\s+/g, " ").trim();

function visibleLines(text) {
  const out = [];
  let fence = null;
  for (const line of text.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/)) {
    const mark = line.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
      out.push("");
    } else if (mark && !(mark[1][0] === "`" && mark[2].includes("`"))) {
      fence = mark[1];
      out.push("");
    } else {
      out.push(line);
    }
  }
  return out;
}

function onlyIndex(lines, matches, what) {
  const hits = lines.flatMap((line, i) => (matches(line) ? [i] : []));
  assert.equal(hits.length, 1, `expected exactly one ${what}`);
  return hits[0];
}

function section(lines, heading) {
  const start = onlyIndex(lines, (line) => line.trim() === heading, `"${heading}" heading`);
  const level = heading.match(/^#+/)[0].length;
  const length = lines.slice(start + 1).findIndex((line) => (line.match(/^(#+)\s/)?.[1].length ?? Infinity) <= level);
  return collapse(lines.slice(start + 1, length === -1 ? undefined : start + 1 + length).join("\n"));
}

function paragraph(lines, prefix) {
  const start = onlyIndex(lines, (line) => line.startsWith(prefix), `paragraph starting ${prefix}`);
  const length = lines.slice(start).findIndex((line) => !line.trim());
  return collapse(lines.slice(start, length === -1 ? undefined : start + length).join("\n"));
}

const ACCEPTANCE = "(?:operator[- ]accepted|accepted by the operator|the operator (?:has )?accept(?:s|ed))";
const JUDGMENT = "\\breview(?:er)?(?:[ _]|'s )judge?ment\\b";
const CREDITS = [
  new RegExp(`${ACCEPTANCE}.*(?<!\\b(?:not|never) )\\b(?:is|are|counts?|reads?|gives?)\\b(?:(?!\\b(?:not|never|no)\\b).)*${JUDGMENT}`, "i"),
  new RegExp(`\\blane counts when\\b.*${ACCEPTANCE}`, "i"),
  /\bordinary operator-accepted lane\b/i,
];

const creditedRulings = (lines) => lines.join("\n").split(/\n\s*\n/)
  .flatMap((block) => collapse(block).split(/(?<=\.)\s+(?=[^a-z])/))
  .filter((sentence) => CREDITS.some((credit) => credit.test(sentence)));

function assertRulesStated(lines, { reviewText, contractText, reportText }) {
  const all = collapse(lines.join("\n"));
  assert.ok(reviewText.includes(OPERATOR_ACCEPTED), "the operator_accepted sentences stand word for word");
  assert.ok(contractText.includes(FLAG_RULE), "the flagged test file sentence stands word for word");
  assert.ok(contractText.includes("operator_accepted"), "the contract section names operator_accepted");
  assert.ok(reportText.includes("Accepted by the operator"), "the report text names its group");
  for (const old of OLD_RULES) assert.ok(!all.includes(old), `still says ${old}`);
  assert.ok(all.split(NEITHER).length - 1 >= 2, `says "${NEITHER}" at least twice`);
  assert.deepEqual(creditedRulings(lines), [], "an operator-accepted lane is credited as a review judgment");
}

function assertSkill(text) {
  const lines = visibleLines(text);
  assertRulesStated(lines, {
    reviewText: paragraph(lines, "**Review obligations.**"),
    contractText: section(lines, "### Contract obligations"),
    reportText: paragraph(lines, "**Report.**"),
  });
}

function assertReadme(text) {
  const lines = visibleLines(text);
  const ledger = section(lines, "## Evidence ledger (1.35.0)");
  assertRulesStated(lines, {
    reviewText: ledger,
    contractText: section(lines, "## Acceptance contracts (1.33.0)"),
    reportText: ledger,
  });
}

test("P-8.1 the spec-ralph skill and the tracker README state operator_accepted, its report group and the flag rule, and no old rule", () => {
  const skill = read(PLUGIN, "skills", "spec-ralph", "SKILL.md");
  const readme = read(RT, "README.md");
  assertSkill(skill);
  assertReadme(readme);

  for (const stale of [
    "A lane counts when its last attestation is FIXED, or when it is a no-change re-judge lane the operator accepted.",
    "An ordinary operator-accepted lane that made changes is not a review judgment.",
    "An operator-accepted re-judge lane with no change counts as reviewer judgment.",
    "A re-judge lane the operator accepted gives the clause `reviewer_judgment`.",
    "`Not established` holds every obligation not `satisfied`.",
  ]) {
    assert.throws(() => assertSkill(`${skill}\n\n${stale}\n`), assert.AssertionError, `skill: ${stale}`);
    assert.throws(() => assertReadme(`${readme}\n\n${stale}\n`), assert.AssertionError, `README: ${stale}`);
  }
  assert.throws(() => assertSkill(skill.replace(OPERATOR_ACCEPTED, `<!-- ${OPERATOR_ACCEPTED} -->`)), assert.AssertionError);
  assert.throws(() => assertReadme(readme.replace(FLAG_RULE, `<!-- ${FLAG_RULE} -->`)), assert.AssertionError);
});

function knownIssueStatus(spec, id) {
  const rows = read(REPO, ".claude", "specs", `${spec}.known-issues.md`).split(/\r?\n/)
    .filter((line) => line.startsWith("|"))
    .map((line) => line.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim()));
  const statusAt = rows[0].indexOf("Status");
  assert.ok(statusAt >= 0, `${spec} has a Status column`);
  const hits = rows.filter((cells) => cells[0] === id);
  assert.equal(hits.length, 1, `${spec} has one ${id} row`);
  assert.equal(hits[0].length, rows[0].length, `${spec} ${id} has every column`);
  return hits[0][statusAt];
}

test("P-8.2 the four fixed known-issues rows name the spec that fixed them and the two unfixed ones stay open", () => {
  for (const [spec, id, fixedBy] of [
    ["reference-oracle", "KI-27", "fixed by rattle-s5-tracker-fixes"],
    ["acceptance-contracts", "KI-11", "fixed by rattle-s5-tracker-fixes"],
    ["acceptance-contracts", "KI-22", "fixed by rattle-s5-tracker-fixes"],
    ["acceptance-contracts", "KI-8", "fixed by evidence-ledger"],
  ]) {
    const status = knownIssueStatus(spec, id);
    assert.ok(status.includes(fixedBy), `${spec} ${id}: ${status}`);
  }
  assert.equal(knownIssueStatus("reference-oracle", "KI-28"), "open");
  assert.equal(knownIssueStatus("acceptance-contracts", "KI-12"), "open");
});

test("P-8.3 the manifests and the marketplace entry read 0.43.0, list_runs returns 1.43.0, and the plugin README has the release on top", () => {
  for (const manifest of [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", ".antigravity-plugin/plugin.json", "plugin.json"]) {
    assert.equal(json(PLUGIN, manifest).version, "0.43.0", manifest);
  }
  const entry = json(REPO, ".claude-plugin", "marketplace.json").plugins.find((plugin) => plugin.name === "spec-workflow");
  assert.equal(entry.version, "0.43.0", "the marketplace entry");
  assert.equal(tools.list_runs.run({}).server_version, "1.43.0");

  const lines = visibleLines(read(PLUGIN, "README.md"));
  const release = onlyIndex(lines, (line) => /^## 0\.43\.0(?:\s|$)/.test(line), "## 0.43.0 section");
  const previous = onlyIndex(lines, (line) => /^## 0\.42\.1(?:\s|$)/.test(line), "## 0.42.1 section");
  assert.ok(release < previous, "## 0.43.0 stands above ## 0.42.1");
  const next = lines.findIndex((line, i) => i > release && line.startsWith("## "));
  assert.match(lines.slice(release, next).join("\n"), /tracker 1\.43\.0\b/);
});

const DEPENDENCIES = {
  server: {
    direct: ["@typesafe-ai/sdk", "acorn", "ajv", "markdown-it", "picomatch", "sh-syntax", "yaml"],
    installed: ["@typesafe-ai/sdk", "acorn", "ajv", "argparse", "entities", "fast-deep-equal", "fast-uri", "json-schema-traverse", "linkify-it", "markdown-it", "mdurl", "picomatch", "punycode.js", "require-from-string", "sh-syntax", "uc.micro", "yaml"],
  },
  test: { direct: ["fast-check"], installed: ["fast-check", "pure-rand"] },
};
const OTHER_DEPENDENCY_FIELDS = ["devDependencies", "optionalDependencies", "peerDependencies", "bundleDependencies", "bundledDependencies"];

test("P-8.4 the server and test packages and their lockfiles hold exactly the dependencies they had", () => {
  for (const [folder, { direct, installed }] of Object.entries(DEPENDENCIES)) {
    const { "": root, ...packages } = json(RT, folder, "package-lock.json").packages;
    for (const [name, manifest] of [[`${folder}/package.json`, json(RT, folder, "package.json")], [`${folder}/package-lock.json root`, root]]) {
      assert.deepEqual(Object.keys(manifest.dependencies).sort(), direct, `${name} dependencies`);
      for (const field of OTHER_DEPENDENCY_FIELDS) assert.ok(!(field in manifest), `${name} has ${field}`);
    }
    assert.deepEqual(Object.keys(packages).sort(), installed.map((name) => `node_modules/${name}`).sort(), `${folder}/package-lock.json packages`);
  }
});
