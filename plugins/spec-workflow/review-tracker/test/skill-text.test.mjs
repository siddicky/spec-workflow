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

// Service status: the plan-stage skill researches a service's status before it asks, asks with the findings,
// offers to message people when the operator is not sure, and leaves the decision with the operator.
function serviceStatusSection(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^### Service status\b/.test(l));
  assert.ok(start >= 0, "the plan-stage skill has a Service status section");
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^##+ /.test(lines[i])) { end = i; break; }
  return lines.slice(start, end).join("\n");
}

function checkServiceStatus(text) {
  const body = serviceStatusSection(text);
  const sentences = sentencesOf(body);
  const research = body.indexOf("Research first");
  const ask = body.indexOf("Ask the operator");
  assert.ok(research >= 0 && ask > research, "research comes before the question");
  assert.match(body, /before any question/i, "research runs before any question");
  for (const source of [/production/i, /meeting notes/i, /\bchat\b/i, /pull requests/i, /other repos/i])
    assert.match(body.slice(research, ask), source, `research names ${source}`);
  assert.match(body.slice(research, ask), /never a write/i, "production is read-only");
  assert.match(body.slice(ask), /with the findings in the question/i, "the question carries the findings");
  for (const option of ["In service", "Retired, calls kept", "Retired, calls removed", "Not sure"])
    assert.ok(body.includes(`**${option}**`), `the question offers ${option}`);
  const message = sentences.filter((s) => /\bmessage\b/i.test(s) && /\bapproves?\b/i.test(s));
  assert.ok(message.length > 0, "a message to a colleague goes only after the operator approves it");
  for (const s of message) assert.match(s, /\bonly after the operator approves\b/i, `the message waits for approval: ${s}`);
  const authority = sentences.filter((s) => /operator's answer/i.test(s) && /authority/i.test(s));
  assert.ok(authority.length > 0, "the operator's answer is the authority");
  assert.match(body, /also against the research/i, "the answer stands against the research");
  assert.match(body, /never write one yourself/i, "the author never writes the answer");
  const gate = sentences.filter((s) => /paid lane/i.test(s) && /\brow\b/i.test(s));
  assert.ok(gate.length > 0, "one sentence ties paid lanes to the rows");
  for (const s of gate) assert.match(s, /\bno paid lane runs while\b/i, `paid lanes wait for the rows: ${s}`);
  assert.match(body, /A retired service never drops an AC/, "a retired service never drops an AC");
}

test("the plan-stage skill settles a service's status by research, then a question with the findings, with the operator's answer as the authority", () => {
  checkServiceStatus(read("spec-ralplan"));
});

test("the service status pins reject the reversed rule", () => {
  const text = read("spec-ralplan");
  const swap = (from, to) => {
    assert.ok(text.includes(from), `fixture text present: ${from}`);
    return text.replace(from, to);
  };
  assert.throws(() => checkServiceStatus(swap("1. **Research first, read-only, before any question.**", "1. **Research first, read-only, after the question.**")));
  assert.throws(() => checkServiceStatus(swap("Each message goes only after the operator approves it", "Each message goes out, and the operator approves it later")));
  assert.throws(() => checkServiceStatus(swap("no paid lane runs while a service", "a paid lane may run while a service")));
  assert.throws(() => checkServiceStatus(swap("4. **The operator's answer is the authority.**", "4. **The research is the authority over the operator's answer.**").replace("also against the research", "unless the research disagrees")));
});
