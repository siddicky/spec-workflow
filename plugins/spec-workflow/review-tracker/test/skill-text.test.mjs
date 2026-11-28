// Skill text pins for the harness realignment (plan step 13): the interview, plan-stage and flow skills
// say what the new rules need them to say. These tests read the skill files as text.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const skills = path.resolve(here, "..", "..", "skills");
const read = (name) => fs.readFileSync(path.join(skills, name, "SKILL.md"), "utf8");

// The text of a `## <heading>` section inside a fenced template or a plain document, up to the next `## `.
function section(text, heading) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i]) || /^```/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n");
}

test("P-9.1 the interview's spec template has a Project state section: new or existing work, what exists that the change must fit, limits", () => {
  const text = read("spec-interview");
  const template = text.slice(text.indexOf("# <Title>"));
  const headings = template.split("\n").filter((l) => /^## /.test(l)).map((l) => l.trim());
  const goal = headings.indexOf("## Goal");
  const state = headings.indexOf("## Project state");
  assert.ok(goal >= 0, "template has ## Goal");
  assert.equal(state, goal + 1, "## Project state comes directly after ## Goal");
  const body = section(template, "Project state");
  assert.ok(body, "section body found");
  assert.match(body, /new or existing/i, "asks whether the work is new or existing");
  assert.match(body, /what exists/i, "asks what exists");
  assert.match(body, /must fit/i, "that the change must fit");
  assert.match(body, /limits/i, "asks for the limits");
});

// Sentences of a skill text, one per line break or after `.` / `;` (a `:` does not end one, so a rule that
// introduces itself with "Check ...:" stays whole).
const sentencesOf = (text) => text.split("\n").flatMap((l) => l.split(/(?<=[.;])\s+/));
// A sentence that forbids or withholds: a negation before the verb it governs.
const NEGATION = /\b(do not|don't|never|must not|cannot|can't|not|no|without)\b/i;

// The Project state approval gate has two places, each checked on its own. (a) The entity's own block (its
// bullet in the entities list, up to the next bullet) says the spec is not offered for approval while
// `## Project state` is empty. (b) The approval instruction later in the skill, outside that block, says to
// check `## Project state` first and not to offer the spec while it is empty. Every such sentence must withhold
// approval (a negation before "offer"), and each place needs at least one.
function checkProjectStateGate(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^- \*\*Project state\.?\*\*/i.test(l) && /weight 3|weight-3|\bW\s*3\b/i.test(l));
  assert.ok(start >= 0, "an entity bullet names project state with weight 3");
  let end = start + 1;
  while (end < lines.length && lines[end].trim() !== "" && !/^- /.test(lines[end])) end++;
  const block = lines.slice(start, end).join("\n");
  const outside = [...lines.slice(0, start), ...lines.slice(end)].join("\n");
  const gateSentences = (t) => sentencesOf(t).filter((s) => /project state/i.test(s) && /empty/i.test(s) && /\b(offer|offered)\b/i.test(s) && /approv/i.test(s));
  const noPermission = (s) => assert.doesNotMatch(s, /\b(may|can|could|might|okay to)\b[^.;]*\boffer/i, `the sentence does not permit approval: ${s}`);

  const inBlock = gateSentences(block);
  assert.ok(inBlock.length > 0, "the Project state entity block says the spec is not offered for approval while Project state is empty");
  for (const s of inBlock) {
    assert.match(s, /\bnot offered for approval while\b[^.;]*project state`?\s+is empty\b/i, `the entity block withholds approval: ${s}`);
    noPermission(s);
  }

  const later = gateSentences(outside);
  assert.ok(later.length > 0, "the later approval instruction says not to offer the spec for approval while Project state is empty");
  for (const s of later) {
    assert.match(s, /\bif it is empty\b[^;]*\b(do not|never) offer the spec for approval\b/i, `the approval instruction withholds approval: ${s}`);
    noPermission(s);
  }
}

test("P-9.2 the interview names project state as a weight-3 entity and does not offer the spec for approval while the section is empty", () => {
  checkProjectStateGate(read("spec-interview"));
});

test("P-12.1 the interview skill has no property-pin offer and no `Property pin: yes` marker", () => {
  const text = read("spec-interview");
  assert.doesNotMatch(text, /property[\s-]+pin/i);
  assert.doesNotMatch(text, /Property pin:\s*yes/i);
});

test("P-12.2 the plan-stage skill has no instruction to write a model directory, a property pin or a seam criterion, and points to the guard stage", () => {
  const text = read("spec-ralplan");
  assert.doesNotMatch(text, /property[\s-]+pin/i, "no property pin");
  assert.doesNotMatch(text, /model directory/i, "no model directory");
  assert.doesNotMatch(text, /<slug>\.model\b/, "no .model path");
  assert.doesNotMatch(text, /\[property:/i, "no property marker");
  assert.doesNotMatch(text, /\bseam (criterion|AC|test)\b/i, "no seam criterion");
  assert.doesNotMatch(text, /## Property files/i, "no property files section");
  assert.match(text, /spec-guard/, "points to the guard stage");
});

test("P-12.3 the plan-stage skill tells the author to write a `Builds on:` line per step and not to offer the plan for approval while the preview reports a Builds on warning or problem", () => {
  const text = read("spec-ralplan");
  const sentences = text.split("\n").flatMap((l) => l.split(/(?<=[.:;])\s+/));
  const perStep = sentences.filter((s) => /`Builds on:`/.test(s) && /\b(every|each) step\b/i.test(s));
  assert.ok(perStep.length > 0, "one sentence names `Builds on:` and says every/each step gets one");
  const gate = sentences.filter(
    (s) => /\b(do not|never)\b[^.]*\boffer\b[^.]*\bplan\b[^.]*\bapproval\b[^.]*\b(while|as long as)\b[^.]*\bpreview\b[^.]*\breports?\b/i.test(s) && /`Builds on:`\s+warning/i.test(s) && /`Builds on:`\s+problem/i.test(s),
  );
  assert.ok(gate.length > 0, "one sentence forbids offering the plan for approval while the preview reports a `Builds on:` warning or problem");
});

// The stage-4 row of the flow skill's stage table, as its cells (number, stage, input, output, ...).
function stageFourCells(text) {
  const rows = text.split("\n").filter((l) => /^\|\s*\d+\s*\|/.test(l));
  const nums = rows.map((l) => Number(l.match(/^\|\s*(\d+)\s*\|/)[1]));
  const i3 = nums.indexOf(3);
  const i4 = nums.indexOf(4);
  assert.ok(i3 >= 0 && i4 === i3 + 1, "row 4 directly follows row 3");
  return rows[i4].split("|").map((c) => c.trim()).filter((c, i, a) => i > 0 && i < a.length);
}

function checkStageFourRow(text) {
  const cells = stageFourCells(text);
  assert.match(cells[1], /spec-guard/, "stage cell names spec-guard");
  assert.match(cells[2], /\ba build closed `complete`/, "input: a build closed complete");
  assert.doesNotMatch(cells[2], /\b(not|never|no|before|without|unless|until|yet)\b/i, "input: the build must have closed complete; nothing lets a build run before it");
  assert.match(cells[2], /known issue/i, "input: chosen known issues");
  assert.match(cells[2], /chose|chosen|choose/i, "input: the operator's choice");
  assert.match(cells[3], /(^|[`\s])\.claude\/specs\/<slug>\.guards\.md/, "output: the guards file beside the spec, at .claude/specs/<slug>.guards.md, rooted at .claude/specs/");
}

test("P-17.1 the flow skill's stage table has a spec-guard row after stage 3 with its input and output", () => {
  checkStageFourRow(read("spec-flow"));
});

function checkFinalBrief(text) {
  const start = text.indexOf("then show the final brief");
  assert.ok(start >= 0, "final brief text found");
  const end = text.indexOf("**After the ship", start);
  assert.ok(end > start, "final brief section ends before the fix loop");
  const brief = text.slice(start, end);
  assert.match(brief, /add to the final brief the open known issues of [\s\S]*?as \*\*deferred edge cases\*\*/i, "lists the open known issues as deferred edge cases");
  const offer = sentencesOf(brief).find((s) => /\boffer stage 4\b[^\n]*`\/spec-guard/i.test(s));
  assert.ok(offer, "offers the guard stage");
  assert.doesNotMatch(offer.slice(0, offer.search(/\boffer stage 4\b/i)), NEGATION, "the guard stage is offered, not withheld");
  assert.match(brief, /guard stage starts only on the operator's Go/i, "the guard stage starts only on Go");
  assert.doesNotMatch(text, /property[\s-]+pin/i, "no property-pin brief lines");
}

test("P-17.2 the flow skill's final brief lists the open known issues as deferred edge cases, offers the guard stage and says it starts only on Go", () => {
  checkFinalBrief(read("spec-flow"));
});

// The three pins above must reject a sentence that reverses the rule they pin (applied to the real text in memory).
function reversed(text, edits) {
  let out = text;
  for (const [original, replacement] of edits) {
    assert.ok(out.includes(original), `the rule text exists: ${original}`);
    out = out.replace(original, replacement);
  }
  return out;
}

test("the project state, stage-4 row and final brief pins reject the reversed rule", () => {
  const interview = read("spec-interview");
  const flow = read("spec-flow");
  checkProjectStateGate(interview);
  checkStageFourRow(flow);
  checkFinalBrief(flow);

  const gateReversals = [
    [["The spec is not offered for approval while", "The spec may be offered for approval while"]],
    [["do not offer the spec for approval", "you may offer the spec for approval"]],
    [
      ["The spec is not offered for approval while", "The spec may be offered for approval while"],
      ["do not offer the spec for approval", "you may offer the spec for approval"],
    ],
  ];
  for (const edits of gateReversals) assert.throws(() => checkProjectStateGate(reversed(interview, edits)), assert.AssertionError, JSON.stringify(edits));

  const rowReversals = [
    [["a build closed `complete` and", "a build that has not closed `complete` and"]],
    [["a build closed `complete` and", "a build run before it closed `complete` and"]],
    [["a build closed `complete` and", "a build, with or without closing `complete`, and"]],
  ];
  for (const edits of rowReversals) assert.throws(() => checkStageFourRow(reversed(flow, edits)), assert.AssertionError, JSON.stringify(edits));

  const briefReversals = [
    [["and offer stage 4:", "and do not offer stage 4:"]],
    [["and offer stage 4:", "and never offer stage 4:"]],
    [["and offer stage 4:", "and don't offer stage 4:"]],
  ];
  for (const edits of briefReversals) assert.throws(() => checkFinalBrief(reversed(flow, edits)), assert.AssertionError, JSON.stringify(edits));
});

// ---- spec-environment (plugin 0.23.0)

test("P-25.1 spec-environment writes only after the operator's answer and approves only through the trial", () => {
  const text = read("spec-environment");
  assert.match(text, /^name: spec-environment$/m);
  assert.match(text, /Write it/);
  assert.match(text, /only on \*\*Write it\*\*/, "the file is written only on the operator's answer");
  assert.match(text, /check --trial --expect <sha8> --approve/, "the approving round is the trial");
  assert.match(text, /never runs `approve-environment\.mjs`/i, "it never runs the operator's terminal command");
  assert.match(text, /Never `git add` it/);
  assert.match(text, /A failed trial approves nothing/);
  assert.match(text, /never read a git-ignored env file/i);
});

test("P-25.2 spec-flow lists spec-environment and only offers it; spec-ralph keeps its never-write rule and says a build never approves", () => {
  const flow = read("spec-flow");
  assert.match(flow, /"spec-guard" \| "spec-environment"/, "the Skill list includes it");
  assert.match(flow, /spec-flow itself never writes or approves a recipe/);
  const ralph = read("spec-ralph");
  assert.match(ralph, /Never derive, write, trim or edit a recipe to make a build pass/);
  assert.match(ralph, /A build never approves a recipe/);
  assert.match(ralph, /never runs `check-environment\.mjs --approve`/);
  assert.match(ralph, /\/spec-environment/);
});

// ---- the guard lifecycle: check, maintain, stale guards and affected guards

const lineWith = (text, needle) => {
  const line = text.split("\n").find((l) => l.includes(needle));
  assert.ok(line, `a line contains: ${needle}`);
  return line;
};

test("P-33.1 spec-guard documents create, --check and --maintain, and `guard stale` as a Status it writes", () => {
  const text = read("spec-guard");
  assert.match(text, /`\/spec-guard <slug>`/, "create");
  assert.match(text, /`\/spec-guard <slug> --check`/, "check mode");
  assert.match(text, /`\/spec-guard <slug> --maintain`/, "maintain mode");
  assert.match(text, /guard-maintain\.mjs check <specs dir> <slug> <tracker file>/, "the check command");
  assert.match(text, /guard-maintain\.mjs drift <specs dir> <slug> <tracker file>/, "the drift command");
  assert.match(text, /`guard stale <date>`/, "the Status it writes");
});

test("P-33.2 spec-deep-dive lists `guard stale <date>` among the known-issues Status values and names the next step", () => {
  const line = lineWith(read("spec-deep-dive"), "Status values:");
  assert.match(line, /`guard stale <date>`/);
  assert.match(line, /\/spec-guard <slug> --maintain/);
});

test("P-33.3 spec-ralph's close-out prints the close result's affected_guards and leaves the check to spec-flow's brief", () => {
  const line = lineWith(read("spec-ralph"), "Then print the report path");
  assert.match(line, /`affected_guards`/);
  assert.match(line, /one line each with slug, known issue, property and files, or "none"/);
  assert.match(line, /`\/spec-guard <slug> --check`/);
  assert.match(line, /the build never runs it/);
});

test("P-33.4 spec-ralplan runs guard-manifest.mjs affected on the plan and puts each guard's property into the review context", () => {
  const text = read("spec-ralplan");
  assert.match(text, /node \$\{CLAUDE_SKILL_DIR\}\/\.\.\/spec-guard\/scripts\/guard-manifest\.mjs affected <specs dir> --plan <plan file>/);
  const bullet = lineWith(text, "guard-manifest.mjs affected");
  assert.match(bullet, /before the review/, "before the review");
  assert.match(bullet, /each one's property/, "the property goes to the reviewers");
  assert.match(bullet, /every review prompt's run-specific context/, "into the review prompts");
});

test("P-33.5 spec-flow offers --maintain for a `guard stale` entry and lists affected_guards in the final brief", () => {
  const flow = read("spec-flow");
  const row = lineWith(flow, "with an entry `guard stale <date>`");
  assert.match(row, /\/spec-guard <slug> --maintain/);
  assert.match(lineWith(flow, "with an entry `guard failed <date>: <fix slug>`"), /fix spec through stage 0/);
  assert.match(lineWith(flow, "the code each guard covers is committed"), /uncommitted changes/);
  const brief = flow.slice(flow.indexOf("then show the final brief"), flow.indexOf("**After the ship"));
  assert.match(brief, /the close result's `affected_guards`/);
  assert.match(brief, /open entry whose Status is `guard stale <date>`/);
  assert.match(brief, /offer `\/spec-guard <slug> --check`/);
});
