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

const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-contract-docs-")));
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
const PLAN_FORMAT = readDoc(path.join(REPO, "docs", "plan-format.md"));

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

function section(text, heading) {
  const level = heading.match(/^#+/)[0].length;
  const lines = text.split(/\r?\n/);
  let fence = null;
  const starts = [];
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
    if (line.trim() === heading) starts.push(i);
  }
  assert.equal(starts.length, 1, `expected exactly one "${heading}" heading`);
  let end = lines.length;
  fence = null;
  for (let i = starts[0] + 1; i < lines.length; i++) {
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
    if (m && m[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(starts[0] + 1, end).join("\n");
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

function lineStarting(text, prefix, { trim = false } = {}) {
  const hits = outsideFenceLines(text).filter((l) => (trim ? l.trimStart() : l).startsWith(prefix));
  assert.equal(hits.length, 1, `expected exactly one line starting ${JSON.stringify(prefix)}`);
  return hits[0];
}

function paragraphStarting(text, prefix) {
  const lines = outsideFenceLines(text);
  const starts = lines.flatMap((l, i) => (l.startsWith(prefix) ? [i] : []));
  assert.equal(starts.length, 1, `expected exactly one paragraph starting ${JSON.stringify(prefix)}`);
  let end = starts[0] + 1;
  while (end < lines.length && lines[end].trim() !== "") end++;
  return lines.slice(starts[0], end).join("\n");
}

function extractFencedBlocks(text) {
  const lines = text.split(/\r?\n/);
  const blocks = [];
  let fence = null;
  let body = [];
  for (const line of lines) {
    if (fence) {
      if (isFenceClose(line, fence)) {
        blocks.push({ info: fence.info, body: body.join("\n") });
        fence = null;
        body = [];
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

function checkInterviewTemplateContracts(docText) {
  const sec4 = section(docText, "## 4. Spec");
  const templateBlocks = extractFencedBlocks(sec4).filter((b) => b.body.includes("# <Title>"));
  assert.equal(templateBlocks.length, 1, "section 4 has one spec template fence");
  const acSection = section(templateBlocks[0].body, "## Acceptance criteria");
  const lines = acSection.split(/\r?\n/);
  const acIndices = [];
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
    if (/^\s*(?:[-*+]\s+)?AC-\d+\b/.test(line)) acIndices.push(i);
  }
  assert.ok(acIndices.length >= 1, "template ## Acceptance criteria has at least one AC-<n> line");
  for (let k = 0; k < acIndices.length; k++) {
    const from = acIndices[k] + 1;
    const to = k + 1 < acIndices.length ? acIndices[k + 1] : lines.length;
    const slice = lines.slice(from, to).join("\n");
    const contractBlocks = extractFencedBlocks(slice).filter((b) => b.info === "contract");
    assert.ok(contractBlocks.length >= 1, `AC at line ${acIndices[k]} has a fenced contract block before the next AC`);
    for (const key of ["ac:", "requires:", "ensures:", "invariants:", "assumes:"]) {
      assert.ok(contractBlocks[0].body.includes(key), `contract block under AC lacks ${key}`);
    }
  }
}

test("P-10.1 spec-interview template has a fenced contract block under every AC in section 4", () => {
  checkInterviewTemplateContracts(INTERVIEW);
  const sec4 = section(INTERVIEW, "## 4. Spec");
  assert.ok(sec4.includes("R<n>") && sec4.includes("E<n>") && sec4.includes("I<n>"), "section 4 names R<n>/E<n>/I<n> clause ids");
  assert.ok(sec4.includes("verify: {E1: review}"), "section 4 shows optional verify: {E1: review}");
  const movedOutside = INTERVIEW.replace(/```contract[\s\S]*?```\n/, "") + "\n```contract\nac: AC-1\nrequires:\n  R1: x\nensures:\n  E1: y\ninvariants:\n  I1: z\nassumes:\n  - A-1\n```\n";
  assert.throws(() => checkInterviewTemplateContracts(movedOutside), assert.AssertionError);
});

test("P-10.2 spec-ralplan Pins bullet cites contract clauses and AC trace check runs contract-check.mjs", () => {
  const pinsBullet = lineStarting(RALPLAN, "- **`## Pins`:**");
  for (const token of ["[AC-", "every ensures and invariant clause", "no test:"]) {
    assert.ok(pinsBullet.includes(token), `Pins bullet lacks ${token}`);
  }
  const tracePara = paragraphStarting(RALPLAN, "**AC trace check");
  assert.ok(
    tracePara.includes('node "${CLAUDE_SKILL_DIR}/../../review-tracker/bin/contract-check.mjs"'),
    "AC trace check paragraph invokes contract-check.mjs via CLAUDE_SKILL_DIR",
  );
  assert.ok(
    tracePara.includes("does not offer Approve while it exits non-zero"),
    "AC trace check paragraph withholds Approve while contract-check.mjs exits non-zero",
  );
});

test("P-10.3 spec-ralph Contract obligations section and never-under-auto list document contract rules", () => {
  const sec = section(RALPH, "### Contract obligations");
  for (const token of [
    "impl_status.contract_obligations",
    "pending",
    "stale",
    "contract obligations outstanding",
    "has no contract block",
    "contract_changes",
    "`close_impl_run` refuses `complete` while any contract obligation is neither `satisfied` nor `operator_accepted`.",
    "A new build whose spec has an AC without a contract block is refused at creation.",
    "`approve_contract_change` is operator only: never call it under `--auto` or from a decider session.",
  ]) {
    assert.ok(sec.includes(token), `### Contract obligations lacks ${token}`);
  }
  const autoLine = lineStarting(RALPH, "- `auto`");
  assert.ok(autoLine.includes("answer_plan_hold"), "auto line lists answer_plan_hold");
  assert.ok(autoLine.includes("approve_contract_change"), "auto line lists approve_contract_change");
});

test("P-10.4 spec-flow preflight, stage-3 brief, and hard safety stops document acceptance contracts", () => {
  const preflight = paragraphStarting(FLOW, "**Server preflight");
  assert.ok(preflight.includes('"acceptance_contracts"'), 'Server preflight lacks "acceptance_contracts"');
  const stage3Brief = section(FLOW, "## 3. Checkpoint");
  for (const phrase of [
    "contract_obligations",
    "refuses `complete` while any is outstanding",
    "refuses new builds whose spec lacks contract blocks",
    "blocks the build until it is restored in the spec",
    "waits for `approve_contract_change`",
    "is applied at once",
  ]) {
    assert.ok(stage3Brief.includes(phrase), `stage-3 brief lacks ${phrase}`);
  }
  const hardStops = lineStarting(FLOW, "- **Hard safety stops (never auto-answered)", { trim: true });
  assert.ok(hardStops.includes("approve_contract_change"), "Hard safety stops lacks approve_contract_change");
});

test("P-10.5 review-tracker README documents Acceptance contracts (1.33.0) and list_runs advertises 1.43.0 and acceptance_contracts", () => {
  const sec = section(README, "## Acceptance contracts (1.33.0)");
  for (const token of [
    "```contract",
    "requires",
    "ensures",
    "invariants",
    "assumes",
    "verify",
    "id",
    "acceptance_criterion",
    "predicate",
    "dependencies",
    "checker",
    "revision",
    "assumptions",
    "evidence",
    "evidence_class",
    "status",
    "pending",
    "satisfied",
    "violated",
    "stale",
    "inconclusive",
    "blocked",
    "block",
    "pending_approval",
    "needs_justification",
    "permitted",
    "approve_contract_change",
  ]) {
    assert.ok(sec.includes(token), `## Acceptance contracts (1.33.0) lacks ${token}`);
  }
  const listed = tools.list_runs.run({});
  assert.equal(listed.server_version, "1.43.0");
  assert.ok(listed.capabilities.includes("acceptance_contracts"), 'list_runs.capabilities lacks "acceptance_contracts"');
});

test("P-10.6 docs/plan-format.md documents contract blocks and pin citations", () => {
  assert.ok(PLAN_FORMAT.includes("```contract"), "docs/plan-format.md lacks ```contract");
  assert.ok(PLAN_FORMAT.includes("[AC-"), "docs/plan-format.md lacks [AC-");
  assert.ok(section(PLAN_FORMAT, "## Spec: `<slug>.md`").includes("```contract"), "Spec section lacks ```contract");
  assert.ok(section(PLAN_FORMAT, "### Pins").includes("[AC-"), "Pins section lacks [AC-");
});

test("F-022 spec-ralplan section 4 re-runs contract-check.mjs before every Approve, HELD override, --auto approval, and re-ask", () => {
  const sec4 = section(RALPLAN, "## 4. Approval gate");
  const rule = sec4
    .split(/\r?\n\s*\r?\n/)
    .find((para) => para.includes("contract-check.mjs"));
  assert.ok(rule, "## 4. Approval gate has a rule naming contract-check.mjs");
  assert.ok(
    rule.includes('node "${CLAUDE_SKILL_DIR}/../../review-tracker/bin/contract-check.mjs"'),
    "section 4 rule invokes contract-check.mjs via CLAUDE_SKILL_DIR",
  );
  assert.match(rule, /HELD.*override/i, "section 4 rule covers the HELD-gate override");
  assert.ok(rule.includes("--auto"), "section 4 rule covers --auto approval");
  assert.match(rule, /Request changes/i, "section 4 rule covers the re-ask after Request changes");
  assert.match(
    rule,
    /(?:do not|does not|never) offer Approve.*non-zero/i,
    "section 4 rule withholds Approve while contract-check.mjs exits non-zero",
  );
});
