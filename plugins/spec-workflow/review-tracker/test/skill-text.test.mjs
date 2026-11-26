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

test("P-9.2 the interview names project state as a weight-3 entity and does not offer the spec for approval while the section is empty", () => {
  const text = read("spec-interview");
  const entity = text.split("\n").find((l) => /project state/i.test(l) && /weight 3|weight-3|\bW\s*3\b/i.test(l));
  assert.ok(entity, "a line names project state with weight 3");
  const gate = text.split("\n").filter((l) => /project state/i.test(l) && /empty/i.test(l) && /(not|never)[^.]*offer/i.test(l) && /approv/i.test(l));
  assert.ok(gate.length > 0, "a line says the spec is not offered for approval while Project state is empty");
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

test("P-17.1 the flow skill's stage table has a spec-guard row after stage 3 with its input and output", () => {
  const text = read("spec-flow");
  const rows = text.split("\n").filter((l) => /^\|\s*\d+\s*\|/.test(l));
  const nums = rows.map((l) => Number(l.match(/^\|\s*(\d+)\s*\|/)[1]));
  const i3 = nums.indexOf(3);
  const i4 = nums.indexOf(4);
  assert.ok(i3 >= 0 && i4 === i3 + 1, "row 4 directly follows row 3");
  const row = rows[i4];
  const cells = row.split("|").map((c) => c.trim()).filter((c, i, a) => i > 0 && i < a.length);
  assert.match(cells[1], /spec-guard/, "stage cell names spec-guard");
  assert.match(cells[2], /complete/, "input: a build closed complete");
  assert.match(cells[2], /known issue/i, "input: chosen known issues");
  assert.match(cells[2], /chose|chosen|choose/i, "input: the operator's choice");
  assert.match(cells[3], /(^|[`\s])\.claude\/specs\/<slug>\.guards\.md/, "output: the guards file beside the spec, at .claude/specs/<slug>.guards.md, rooted at .claude/specs/");
});

test("P-17.2 the flow skill's final brief lists the open known issues as deferred edge cases, offers the guard stage and says it starts only on Go", () => {
  const text = read("spec-flow");
  const start = text.indexOf("then show the final brief");
  assert.ok(start >= 0, "final brief text found");
  const end = text.indexOf("**After the ship", start);
  assert.ok(end > start, "final brief section ends before the fix loop");
  const brief = text.slice(start, end);
  assert.match(brief, /add to the final brief the open known issues of [\s\S]*?as \*\*deferred edge cases\*\*/i, "lists the open known issues as deferred edge cases");
  assert.match(brief, /\boffer stage 4\b[^\n]*`\/spec-guard/i, "offers the guard stage");
  assert.match(brief, /guard stage starts only on the operator's Go/i, "the guard stage starts only on Go");
  assert.doesNotMatch(text, /property[\s-]+pin/i, "no property-pin brief lines");
});
