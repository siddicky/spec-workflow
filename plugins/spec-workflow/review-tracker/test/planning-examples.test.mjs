import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { moneyAnswer } from "../server/failure-tables.mjs";

const MarkdownIt = createRequire(new URL("../server/package.json", import.meta.url))("markdown-it");
const MD = new MarkdownIt();
const read = (file) => fs.readFileSync(new URL(`../../../../${file}`, import.meta.url), "utf8");

function specExample(file) {
  const specs = MD.parse(read(file), {}).filter((token) => token.type === "fence" && token.content.includes("\n## Acceptance criteria\n"));
  assert.equal(specs.length, 1, `${file} has one spec example`);
  return specs[0].content;
}

const sectionsOf = (spec) =>
  MD.parse(spec, {}).flatMap((token, i, tokens) =>
    token.type === "heading_open" && token.tag === "h2" && token.level === 0 ? [{ title: tokens[i + 1].content, line: token.map[0] }] : [],
  );

const titlesOf = (spec) => sectionsOf(spec).map(({ title }) => title);

function sectionText(spec, title) {
  const sections = sectionsOf(spec);
  const at = sections.findIndex((section) => section.title === title);
  assert.notEqual(at, -1, `the spec has a ${title} section`);
  return spec.split("\n").slice(sections[at].line, sections[at + 1]?.line).join("\n");
}

const template = () => specExample("plugins/spec-workflow/skills/spec-interview/SKILL.md");

test("P-1.1 the spec template's Stakes lines are read as yes or no, and the owner defaults to the operator", () => {
  const spec = template();
  assert.equal(moneyAnswer(spec.replace("yes | no", "yes")), "yes");
  assert.equal(moneyAnswer(spec.replace("yes | no", "no")), "no");
  const owner = /^- Owner of money, compliance and trust and safety:.*\bdefault: (.+?)>?$/m.exec(sectionText(spec, "Stakes"));
  assert.equal(owner?.[1], "the operator");
});

test("P-8.1 the spec template and the docs example have the same sections, Environment among them", () => {
  const documented = titlesOf(specExample("docs/plan-format.md"));
  const expected = titlesOf(template()).filter((title) => title !== "Trace findings" || documented.includes(title));
  assert.deepEqual(documented, expected);
  assert.ok(documented.includes("Environment"));
});
