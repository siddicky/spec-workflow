import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..");
const PLUGIN = path.resolve(RT, "..");
const REPO = path.resolve(PLUGIN, "..", "..");

const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-evidence-docs-")));
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(tmpRoot, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(RT, "companions");

const { tools } = await import("../server/review-tracker.mjs");

const stripHtmlComments = (text) => String(text).replace(/<!--[\s\S]*?-->/g, "");
const readDoc = (absPath) => stripHtmlComments(fs.readFileSync(absPath, "utf8"));

const INTERVIEW = readDoc(path.join(PLUGIN, "skills", "spec-interview", "SKILL.md"));
const RALPLAN = readDoc(path.join(PLUGIN, "skills", "spec-ralplan", "SKILL.md"));
const RALPH = readDoc(path.join(PLUGIN, "skills", "spec-ralph", "SKILL.md"));
const FLOW = readDoc(path.join(PLUGIN, "skills", "spec-flow", "SKILL.md"));
const README = readDoc(path.join(RT, "README.md"));

function isFenceOpen(line) {
  const m = line.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  if (m[1][0] === "`" && m[2].includes("`")) return null;
  return { ch: m[1][0], len: m[1].length, info: m[2].trim() };
}

function isFenceClose(line, fence) {
  const m = line.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
  return Boolean(m && m[1][0] === fence.ch && m[1].length >= fence.len);
}

function headingLines(lines) {
  const out = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      if (isFenceClose(line, fence)) fence = null;
      continue;
    }
    const open = isFenceOpen(line);
    if (open) {
      fence = open;
      continue;
    }
    const m = line.match(/^(#+)\s/);
    if (m) out.push({ index: i, level: m[1].length, text: line.trim() });
  }
  return out;
}

function sectionBounds(text, heading) {
  const level = heading.match(/^#+/)[0].length;
  const lines = text.split(/\r?\n/);
  const headings = headingLines(lines);
  const starts = headings.filter((h) => h.text === heading);
  assert.equal(starts.length, 1, `expected exactly one "${heading}" heading`);
  const next = headings.find((h) => h.index > starts[0].index && h.level <= level);
  return { lines, start: starts[0].index, end: next ? next.index : lines.length };
}

function section(text, heading) {
  const { lines, start, end } = sectionBounds(text, heading);
  return lines.slice(start + 1, end).join("\n");
}

function outsideFenceLines(text) {
  const out = [];
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      if (isFenceClose(line, fence)) fence = null;
      out.push("");
      continue;
    }
    const open = isFenceOpen(line);
    if (open) {
      fence = open;
      out.push("");
      continue;
    }
    out.push(line);
  }
  return out;
}

function paragraphStarting(text, prefix) {
  const lines = outsideFenceLines(text);
  const starts = lines.flatMap((l, i) => (l.startsWith(prefix) ? [i] : []));
  assert.equal(starts.length, 1, `expected exactly one paragraph starting ${JSON.stringify(prefix)}`);
  let end = starts[0] + 1;
  while (end < lines.length && lines[end].trim() !== "") end++;
  return lines.slice(starts[0], end).join("\n");
}

function fencedBlocks(text) {
  const blocks = [];
  let fence = null;
  let body = [];
  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      if (isFenceClose(line, fence)) {
        blocks.push({ info: fence.info, body: body.join("\n") });
        fence = null;
      } else {
        body.push(line);
      }
      continue;
    }
    const open = isFenceOpen(line);
    if (open) {
      fence = open;
      body = [];
    }
  }
  return blocks;
}

function assertIncludesAll(text, tokens, where) {
  for (const token of tokens) assert.ok(text.includes(token), `${where} lacks ${JSON.stringify(token)}`);
}

function assertInOrder(text, tokens, where) {
  let from = 0;
  for (const token of tokens) {
    const at = text.indexOf(token, from);
    assert.ok(at >= 0, `${where} does not list ${JSON.stringify(token)} after ${JSON.stringify(text.slice(0, from).slice(-40))}`);
    from = at + token.length;
  }
}

function interviewTemplate(docText) {
  const sec4 = section(docText, "## 4. Spec");
  const templates = fencedBlocks(sec4).filter((b) => b.body.includes("# <Title>"));
  assert.equal(templates.length, 1, "section 4 has one spec template fence");
  return templates[0].body;
}

function checkTemplateAssumptions(docText) {
  const template = interviewTemplate(docText);
  const lines = template.split(/\r?\n/);
  const headings = headingLines(lines);
  const assumptionsAt = headings.find((h) => h.text === "## Assumptions")?.index ?? -1;
  const criteriaAt = headings.find((h) => h.text === "## Acceptance criteria")?.index ?? -1;
  assert.ok(assumptionsAt >= 0, "the template has a ## Assumptions section");
  assert.ok(criteriaAt >= 0, "the template has a ## Acceptance criteria section");
  assert.ok(assumptionsAt < criteriaAt, "## Assumptions comes before ## Acceptance criteria");
  const blocks = fencedBlocks(section(template, "## Assumptions")).filter((b) => b.info === "assumptions");
  assert.equal(blocks.length, 1, "## Assumptions holds one fenced assumptions block");
  assert.ok(blocks[0].body.includes("claim:"), "the assumptions block has a claim:");
  assert.match(blocks[0].body, /^A-1:/m, "the assumptions block defines A-1");
}

test("P-9.1 the spec-interview template has a ## Assumptions section with an assumptions block before ## Acceptance criteria", () => {
  checkTemplateAssumptions(INTERVIEW);
  const sec4 = section(INTERVIEW, "## 4. Spec");
  const prose = outsideFenceLines(sec4).join("\n");
  assertIncludesAll(prose, ["assumes", "every wave merge", "double-quoted"], "section 4's prose");

  const outsideTemplate = INTERVIEW.replace(/^## Assumptions\n```assumptions\n[\s\S]*?\n```\n/m, "") +
    "\n## Assumptions\n```assumptions\nA-1:\n  claim: \"x\"\n```\n";
  assert.throws(() => checkTemplateAssumptions(outsideTemplate), assert.AssertionError);

  const commented = INTERVIEW.replace(/^(## Assumptions\n```assumptions\n[\s\S]*?\n```\n)/m, "<!--\n$1-->\n");
  assert.notEqual(commented, INTERVIEW, "the template's assumptions block was found to comment out");
  assert.throws(() => checkTemplateAssumptions(stripHtmlComments(commented)), assert.AssertionError);
});

test("P-9.2 spec-ralph has an Evidence ledger section and spec-ralplan's AC trace check covers assumption checks", () => {
  const ledger = section(RALPH, "### Evidence ledger");
  assertIncludesAll(ledger, [
    "impl_status.assumptions",
    "validated",
    "violated",
    "unverified",
    "undefined",
    "carried",
    "invalidated_by",
    "head_rule",
    "route a new task",
    "resolve_task accepted",
    "Evidence by class",
    "assumptions.json",
  ], "### Evidence ledger");

  const trace = paragraphStarting(RALPLAN, "**AC trace check");
  assertIncludesAll(trace, [
    "every wave merge",
    "assumption_problems",
    "undefined assumption id",
    "warnings",
    "do not block approval",
  ], "the AC trace check paragraph");
});

test("P-9.3 spec-flow's preflight and stage-3 paragraph and the README's Evidence ledger section describe the ledger", () => {
  const preflight = paragraphStarting(FLOW, "**Server preflight");
  assert.ok(preflight.includes('"evidence_ledger"'), 'the server preflight lacks "evidence_ledger"');
  assert.ok(preflight.includes('"acceptance_contracts"'), 'the server preflight lacks "acceptance_contracts"');

  const contract = paragraphStarting(FLOW, "**Contract obligations (stage 3 only).**");
  assertIncludesAll(contract, [
    "impl_status.assumptions",
    "carries across merges",
    "invalidated_by",
    "through the obligations that assume it",
    "Evidence by class",
  ], "spec-flow's stage-3 contract paragraph");

  const ledger = section(README, "## Evidence ledger (1.35.0)");
  assertIncludesAll(ledger, [
    "assumptions",
    "changed_paths",
    "carried",
    "invalidated_by",
    "head rule",
    "reviewer_judgment",
    "Evidence by class",
    "assumptions.json",
    "resolve_task accepted",
    '"evidence_ledger"',
  ], "## Evidence ledger (1.35.0)");

  const contracts = section(README, "## Acceptance contracts (1.33.0)");
  const precedence = contracts.split(/\r?\n/).filter((l) => /precedence/i.test(l));
  assert.equal(precedence.length, 1, "## Acceptance contracts (1.33.0) has one line stating the status precedence");
  assertInOrder(precedence[0], ["hold", "violated assumption", "failure", "infrastructure error", "missing result"], "the status precedence");
});

test("P-9.4 list_runs reports 1.40.0 with evidence_ledger and acceptance_contracts, and every manifest says 0.40.0", () => {
  const listed = tools.list_runs.run({});
  assert.equal(listed.server_version, "1.40.0");
  assert.ok(listed.capabilities.includes("evidence_ledger"), 'capabilities lack "evidence_ledger"');
  assert.ok(listed.capabilities.includes("acceptance_contracts"), 'capabilities lack "acceptance_contracts"');

  const version = (p) => JSON.parse(fs.readFileSync(p, "utf8")).version;
  for (const manifest of [
    path.join(PLUGIN, ".claude-plugin", "plugin.json"),
    path.join(PLUGIN, ".antigravity-plugin", "plugin.json"),
    path.join(PLUGIN, ".codex-plugin", "plugin.json"),
    path.join(PLUGIN, "plugin.json"),
  ]) {
    assert.equal(version(manifest), "0.40.0", path.relative(REPO, manifest));
  }
  const entry = JSON.parse(fs.readFileSync(path.join(REPO, ".claude-plugin", "marketplace.json"), "utf8")).plugins.find((p) => p.name === "spec-workflow");
  assert.equal(entry.version, "0.40.0", "the marketplace entry");
});
