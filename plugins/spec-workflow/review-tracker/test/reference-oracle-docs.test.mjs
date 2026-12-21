import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..");
const PLUGIN = path.resolve(RT, "..");

const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-reference-oracle-docs-")));
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(tmpRoot, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(RT, "companions");

const { tools } = await import("../server/review-tracker.mjs");

const stripHtmlComments = (text) => String(text).replace(/<!--[\s\S]*?-->/g, "");
const readDoc = (absPath) => stripHtmlComments(fs.readFileSync(absPath, "utf8"));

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

function section(text, heading) {
  const level = heading.match(/^#+/)[0].length;
  const lines = text.split(/\r?\n/);
  const headings = headingLines(lines);
  const starts = headings.filter((h) => h.text === heading);
  assert.equal(starts.length, 1, `expected exactly one "${heading}" heading`);
  const next = headings.find((h) => h.index > starts[0].index && h.level <= level);
  return lines.slice(starts[0].index + 1, next ? next.index : lines.length).join("\n");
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

function checkRalplanSection(doc) {
  const oracles = section(doc, "### Reference oracles");
  assertIncludesAll(oracles, [
    "## Reference oracles",
    "reference step",
    "REFERENCE AC-n: cases=",
    "REFERENCE AC-n: holds",
    "COUNTEREXAMPLE",
    "fast-check",
    "Hypothesis",
    "min cases",
    "does not deliver",
    "pricing",
    "state transitions",
    "pagination and filtering",
    "scheduling",
    "permission rules",
    "data transformations",
    "node <harness>",
    "python3 <harness>",
  ], "spec-ralplan's ### Reference oracles");

  const blocks = fencedBlocks(oracles);
  const node = blocks.filter((b) => b.body.includes("fast-check"));
  const python = blocks.filter((b) => b.body.includes("from hypothesis import"));
  assert.equal(node.length, 1, "one fenced fast-check harness sketch");
  assert.equal(python.length, 1, "one fenced Hypothesis harness sketch");
  for (const [name, block] of [["fast-check", node[0]], ["Hypothesis", python[0]]]) {
    assertIncludesAll(block.body, ["REFERENCE", "cases=", "seed=", "corpus=", "holds", "COUNTEREXAMPLE"], `the ${name} sketch`);
  }
}

function checkReadmeSection(doc) {
  const oracles = section(doc, "## Reference oracles");
  assertIncludesAll(oracles, [
    "reference_freeze",
    "oracle digest",
    "corpus",
    "evidence_method",
    "property_tested",
    '"reference_oracles"',
    "not landed",
    "counterexample <path>",
    "reference files changed during the check",
    "reference digest differs from the frozen one",
    "no holds line",
    "no seed",
    "ran <N> cases, needs <K>",
    "corpus <C> of <D> cases replayed",
    "frozen reference <path>",
    "is append-only",
  ], "README's ## Reference oracles");
}

test("P-7.1 spec-ralplan's Reference oracles section gives the plan format, the reference step rule, the protocol and both harness sketches", () => {
  checkRalplanSection(RALPLAN);

  const headingOnly = RALPLAN.replace(/^### Reference oracles\n[\s\S]*?(?=^#{1,3} )/m, "### Reference oracles\n\n");
  assert.notEqual(headingOnly, RALPLAN, "the section body was found to strip");
  assert.throws(() => checkRalplanSection(headingOnly), assert.AssertionError);
});

test("P-7.2 spec-ralph, spec-flow's stage-3 paragraph and the README document the freeze, strict credit and the judgment reasons", () => {
  const ralph = section(RALPH, "### Reference oracles");
  assertIncludesAll(ralph, [
    "attester vendor",
    "frozen reference",
    "append-only",
    "property_tested",
    "counterexample",
    "approve_protected_edit",
  ], "spec-ralph's ### Reference oracles");

  const contract = paragraphStarting(FLOW, "**Contract obligations (stage 3 only).**");
  assertIncludesAll(contract, ["property tested", "cases", "seed", "reference"], "spec-flow's stage-3 contract paragraph");

  checkReadmeSection(README);
  const noReasons = README.replace(/^.*ran <N> cases, needs <K>.*$/m, "");
  assert.notEqual(noReasons, README, "the judgment reasons line was found to strip");
  assert.throws(() => checkReadmeSection(noReasons), assert.AssertionError);
});

test("P-7.3 list_runs advertises reference_oracles beside evidence_ledger and acceptance_contracts at the release the release test pins", () => {
  const releaseTest = fs.readFileSync(path.join(HERE, "release.test.mjs"), "utf8");
  const pinned = releaseTest.match(/SERVER_VERSION[^\n]*, "(\d+\.\d+\.\d+)"\);/)?.[1];
  assert.ok(pinned, "release.test.mjs pins a SERVER_VERSION");

  const listed = tools.list_runs.run({});
  for (const capability of ["reference_oracles", "evidence_ledger", "acceptance_contracts"]) {
    assert.ok(listed.capabilities.includes(capability), `capabilities lack ${JSON.stringify(capability)}`);
  }
  assert.equal(listed.server_version, pinned);
});
