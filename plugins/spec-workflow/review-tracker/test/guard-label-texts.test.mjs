import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PLUGIN_ROOT } from "./helpers/env.mjs";

const read = (...parts) => fs.readFileSync(path.join(PLUGIN_ROOT, ...parts), "utf8").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
const SKILL = ["SKILL.md", read("skills", "spec-guard", "SKILL.md")];
const METHOD = ["property-checks.md", read("skills", "spec-guard", "property-checks.md")];
const GUARD_TEXTS = [SKILL, METHOD];
const DEEP_DIVE = ["spec-deep-dive", read("skills", "spec-deep-dive", "SKILL.md")];
const FLOW = ["spec-flow", read("skills", "spec-flow", "SKILL.md")];
const HOW_IT_WORKS = ["how-it-works.md", read("..", "..", "docs", "how-it-works.md")];
const RUNNER_HEADER = ["tlc-check.sh", read("skills", "spec-guard", "scripts", "tlc-check.sh").split("\nset -u")[0].replace(/\n# */g, " ")];

test("P-2.4 every text that lists the Statuses says beside `guarded (model only)` that the model was not compared with the code", () => {
  for (const [name, text] of [...GUARD_TEXTS, DEEP_DIVE, FLOW, HOW_IT_WORKS]) {
    assert.ok(text.split("\n").some((line) => line.includes("guarded (model only)") && line.includes("not compared with the code")), name);
  }
  for (const [name, text] of [SKILL, DEEP_DIVE]) assert.ok(text.includes("(last failure <date>: <fix slug>)"), name);
});

test("P-7.5 the guard texts show --go with every --approve-property and say whose words it takes", () => {
  for (const [name, text] of GUARD_TEXTS) {
    const shown = text.split("--approve-property").slice(1);
    assert.ok(shown.length > 0, `${name} shows no --approve-property`);
    for (const after of shown) assert.ok(after.startsWith(" <token> --go \"<the operator's words>\""), `${name}: --approve-property${after.slice(0, 40)}`);
    assert.ok(text.split("\n").some((line) => ["copied from the operator", "never written by you", "not a proof"].every((part) => line.includes(part))), name);
  }
});

test("P-8.2 the guard texts and the runner's header say that with more than one rule every rule needs its own file", () => {
  for (const [name, text] of [...GUARD_TEXTS, RUNNER_HEADER]) {
    assert.match(text, /more than one rule[^.\n]*(?:every|each) rule/i, name);
    assert.doesNotMatch(text, /each further rule/i, name);
    const sentences = text.split(/\n|(?<=\.)\s+/).filter((sentence) => /more than one rule/i.test(sentence));
    assert.ok(sentences.some((sentence) => /(?:every|each) rule/i.test(sentence) && /Broken\.<\w+>\.cfg/.test(sentence) && /beside `?Broken\.cfg/.test(sentence)), name);
  }
});

test("P-9.1 no guard text names an implementation verifier", () => {
  for (const [name, text] of [...GUARD_TEXTS, HOW_IT_WORKS]) assert.doesNotMatch(text, /implementation verifi/i, name);
});
