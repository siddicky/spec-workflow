import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { PLUGIN_ROOT, TRACKER_ROOT, setupTestEnv } from "./helpers/env.mjs";

const env = setupTestEnv("rt-mutation-instructions-");
after(env.cleanup);

const { visibleLines } = await import("../server/impl.mjs");

const NEVER_WEAKEN = "Never weaken a rule or remove a driver's step to get `complete`.";
const GUARD_ARGUMENTS = "scripts/guard-mutate.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex>";
const STATES = {
  complete: [/no change is open or timed out/, /at least one was caught/],
  open: [/noticed by nothing/, /time limit/, /nothing was caught/],
  "not run": [/no result that can be relied on/],
};
const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

const readText = (...parts) => fs.readFileSync(path.join(...parts), "utf8");
const visibleSkill = (...parts) => visibleLines(readText(PLUGIN_ROOT, "skills", ...parts).split("\n"));
const codeSpans = (lines) => lines.flatMap((line) => [...line.matchAll(/`([^`]+)`/g)].map(([, code]) => code));
const onOneLine = (text) => text.replace(/\s+/g, " ").trim();

function someLine(lines, what, ...patterns) {
  assert.ok(lines.some((line) => patterns.every((pattern) => pattern.test(line))), `nothing says ${what}`);
}

for (const file of ["SKILL.md", "property-checks.md"]) {
  test(`P-12.1 ${file} of spec-guard has both commands, the three states and the sentence that forbids weakening`, () => {
    const lines = visibleSkill("spec-guard", file);
    const commands = codeSpans(lines).filter((code) => code.includes(GUARD_ARGUMENTS));
    someLine(commands, "how to change a guard's model", /^node (?!.*--review)/);
    someLine(commands, "how to ask for the review", /^node /, /--review <id>/, /--author <model>/, /--go "<the operator's words>"/);
    someLine(lines, "what the review costs and who allows it", /one paid call/i, /only after the operator's Go/);
    for (const [state, patterns] of Object.entries(STATES)) {
      someLine(lines, `what ${state} means`, new RegExp(`^- \`${state}\` means`), ...patterns);
    }
    assert.ok(lines.some((line) => line.includes(NEVER_WEAKEN)), `missing: ${NEVER_WEAKEN}`);
  });

  test(`P-12.1 ${file} of spec-guard says how a driver logs the other action of one call`, () => {
    someLine(visibleSkill("spec-guard", file), "how the other action is logged",
      /\bother one as refused\b/, /KI-20/, /`needs_reattest`[^.;]*`Record`/, /without a `FLAG` line[^.;]*`FirstMiss`/);
  });
}

test("P-12.2 the spec-ralph skill says what a survivor is, how it is claimed and who confirms the claim", () => {
  const lines = visibleSkill("spec-ralph", "SKILL.md");
  someLine(lines, "what a survivor is", /every check still passes with the change/, /\*\*survivor\*\*/);
  someLine(lines, "where the claims file lies", /<repo>\/\.spec-ralph\/<run8>\/lanes\/L-n\/mutation\/claims\.json/);

  const example = codeSpans(lines).find((code) => code.startsWith('{"claims"'));
  assert.ok(example, "no entry of the claims file is shown");
  const [entry] = JSON.parse(example).claims;
  assert.deepEqual(Object.keys(entry), ["file", "change", "reason"]);
  assert.ok(Object.values(entry).every((value) => value.trim() !== ""));

  someLine(lines, "who confirms a claim", /confirms a claim/, /\battester\b/, /\banother, known model family than every executor\b/);
});

test("P-12.2 the spec-ralph skill says how to turn the changes off, what they cost and when it stops before the build", () => {
  const lines = visibleSkill("spec-ralph", "SKILL.md");
  someLine(lines, "what --mutation off passes and what the changes cost",
    /^- `mutation`/, /`--mutation off` passes `mutation: false`/, /up to 10 minutes more for each iteration whose checks and twins pass/);
  someLine(lines, "when a tracker is too old for --mutation off", /The same stop applies [^.]*`--mutation off` and `capabilities` lacks `"mutation"`/);
});

test("P-12.2 the spec-flow skill offers --mutation off with its cost and shows the setting in the stage 3 brief", () => {
  someLine(visibleSkill("spec-flow", "SKILL.md"), "that the build question offers it", /^2\. \*\*Build:\*\*/, /`--mutation off` \([^)]*10 minutes[^)]*\)/);
  const [, brief = ""] = /^```\n(spec-flow · <slug> · stage [\s\S]*?)^```$/m.exec(readText(PLUGIN_ROOT, "skills", "spec-flow", "SKILL.md")) ?? [];
  someLine(brief.split("\n"), "the setting in the brief", /^Mutation: <stage 3 only: /, /"off"/);
});

test("P-12.3 the MIT notice of pdd-kit stands beside the rules, and the head of the module names it", () => {
  const licence = readText(TRACKER_ROOT, "server", "mutation-rules.LICENSE");
  assert.match(licence, /^Copyright .*GitHub, Inc\.$/m);
  assert.ok(onOneLine(licence).includes(onOneLine(MIT_TEXT)), "the permission text is not whole");

  const lines = readText(TRACKER_ROOT, "server", "mutation-rules.mjs").split("\n");
  const head = lines.slice(0, lines.findIndex((line) => !line.startsWith("//"))).join("\n");
  for (const named of ["githubnext/pdd-kit", "d7d96c71", "mutation-rules.LICENSE"]) assert.ok(head.includes(named), `the head does not name ${named}`);
});
