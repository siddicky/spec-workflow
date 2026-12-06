// Skill text pins for the verification-map section of spec-environment (plan step 7, P-9.1 to P-9.5).
// These tests read the skill file as text.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const skills = path.resolve(here, "..", "..", "skills");
const read = (name) => fs.readFileSync(path.join(skills, name, "SKILL.md"), "utf8");
const HEADING = "## Verification maps (--verification)";

const stripNonProse = (text) => text.replace(/<!--[\s\S]*?-->/g, "").replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "");

// The new section, up to the next `## ` heading, with HTML comments and fenced code blocks removed.
function verificationSection(text) {
  const clean = stripNonProse(text);
  const start = clean.indexOf(`\n${HEADING}\n`);
  assert.ok(start >= 0, `the skill has a "${HEADING}" section`);
  const rest = clean.slice(start + 1 + HEADING.length);
  const next = rest.search(/^## /m);
  return next < 0 ? rest : rest.slice(0, next);
}

// The `--maintain` text: from the maintain heading to the next heading of the same or a higher level.
function maintainText(section) {
  const m = /^### Maintain[^\n]*\n/m.exec(section);
  assert.ok(m, "the section has a Maintain part");
  const rest = section.slice(m.index + m[0].length);
  const next = rest.search(/^#{1,3} /m);
  return next < 0 ? rest : rest.slice(0, next);
}

test("P-9.1 the section names --verification and writes the map only on Write it, never git adds it, never runs inside a build", () => {
  const text = read("spec-environment");
  const section = verificationSection(text);
  assert.match(text, /^argument-hint: .*\[--verification \[--feature <id>\] \[--maintain\]\]/m, "argument-hint lists the mode");
  assert.match(section, /--verification/);
  assert.match(section, /Write `\.spec-ralph\/verification\/` only on \*\*Write it\*\*/);
  assert.match(section, /never `git add` it/);
  assert.match(section, /never inside a build/);
  // Operator gating: each rule holds in its stated form and fails in its reversed or negated form.
  assert.match(section, /when spec-flow starts it after the operator's Go\b/, "verification starts only after the operator's Go");
  assert.doesNotMatch(section, /before the operator's Go/i, "no form starts verification before the operator's Go");
  // The skill states the Go rule twice (opening paragraph and section); both must hold, and neither may be reversed anywhere in the file.
  assert.equal(stripNonProse(text).match(/when spec-flow starts it after the operator's Go\b/g)?.length, 2, "both Go sentences say after the operator's Go");
  assert.doesNotMatch(stripNonProse(text), /(?:before|without|ahead of) the operator's Go/i, "no sentence starts a skill run before the operator's Go");
  assert.match(section, /, never inside a build\./, "never inside a build is a prohibition");
  assert.doesNotMatch(section, /(?<!never )inside a build/i, "no sentence permits running inside a build");
  assert.doesNotMatch(section, /(?<!never )`git add`/i, "git add appears only under never");
  assert.doesNotMatch(section, /(?<!only )on \*\*Write it\*\*(?!\s*·)/, "writing is gated only on Write it");
  assert.match(section, /\*\*Write it\*\* · \*\*Change\*\* · \*\*Stop\*\*/);
  assert.match(section, /needs an approved recipe first/);
});

test("P-9.2 credit comes only from a passing run: verify-map run --feature --approve --expect, and a failed run credits nothing", () => {
  const section = verificationSection(read("spec-environment"));
  assert.match(section, /verify-map\.mjs run <repo> --feature <id> --approve --expect <sha8>/);
  assert.match(section, /verify-map\.mjs check <repo>/);
  assert.match(section, /Credit comes only from a passing run/);
  assert.match(section, /A failed run credits nothing/);
  assert.match(section, /Never edit a map to make a run pass/);
  assert.match(section, /never read evidence files into chat beyond their names and hashes/i);
});

test("P-9.3 --maintain branches in order; product_defect never edits the procedure; only procedure_drift drafts a revision", () => {
  const maintain = maintainText(verificationSection(read("spec-environment")));
  // A branch is its whole span: the top-level list item plus every continuation line and nested bullet up to the next top-level item.
  const branches = [];
  for (const line of maintain.split("\n")) {
    if (/^[-*] /.test(line)) branches.push(line);
    else if (branches.length > 0) branches[branches.length - 1] += `\n${line}`;
  }
  const keys = ["`product_defect`", "`procedure_drift`", "`environment_blocked`", "`instance_mismatch`", "`unclassified` or `pass`"];
  assert.equal(branches.length, keys.length, "exactly five branches");
  keys.forEach((key, i) => assert.ok(branches[i].replace(/^[-*] /, "").startsWith(key), `branch ${i + 1} is ${key}: ${branches[i]}`));
  const [defect, drift] = branches;
  assert.match(defect, /report the defect/);
  assert.match(defect, /never edit the procedure/i);
  const without = defect.replace(/never edit the procedure/gi, "");
  for (const word of [/edit/i, /write/i, /revise/i, /Write it/]) assert.doesNotMatch(without, word, `the product_defect branch has no ${word}`);
  assert.match(drift, /draft a revision/);
  assert.match(drift, /\*\*Write it\*\*/);
  assert.match(drift, /re-run and re-credit/);
  branches.forEach((b, i) => { if (i !== 1) assert.doesNotMatch(b, /draft a revision/, `branch ${i + 1} drafts nothing`); });
  assert.match(branches[2], /\/spec-environment --revise/);
  assert.match(branches[3], /report it and stop/);
  assert.match(branches[4], /report it and stop\. Never edit the procedure/);
});

test("P-9.4 every assertion of P-25.1 and P-25.2 in skill-text.test.mjs still matches the edited skills", () => {
  const text = read("spec-environment");
  assert.match(text, /^name: spec-environment$/m);
  assert.match(text, /Write it/);
  assert.match(text, /only on \*\*Write it\*\*/);
  assert.match(text, /check --trial --expect <sha8> --approve/);
  assert.match(text, /never runs `approve-environment\.mjs`/i);
  assert.match(text, /Never `git add` it/);
  assert.match(text, /A failed trial approves nothing/);
  assert.match(text, /never read a git-ignored env file/i);
  const flow = read("spec-flow");
  assert.match(flow, /"spec-guard" \| "spec-environment"/);
  assert.match(flow, /spec-flow itself never writes or approves a recipe/);
  const ralph = read("spec-ralph");
  assert.match(ralph, /Never derive, write, trim or edit a recipe to make a build pass/);
  assert.match(ralph, /A build never approves a recipe/);
  assert.match(ralph, /never runs `check-environment\.mjs --approve`/);
  assert.match(ralph, /\/spec-environment/);
});

test("P-9.5 Input says --verification runs only the Verification maps section and an approved recipe does not stop it; every verify-map command carries <repo>", () => {
  const text = stripNonProse(read("spec-environment"));
  const input = text.slice(text.indexOf("\n## Input\n"), text.indexOf("\n## Flow\n"));
  assert.ok(input.length > 0, "Input comes before Flow");
  assert.match(input, /`--verification` runs only the section Verification maps \(--verification\) below: Flow steps 1-6 do not apply to it, and an approved recipe does not stop it, since it is that mode's precondition\.\s*$/);
  const section = verificationSection(read("spec-environment"));
  // Every mention of the script is a full command: executable path before it, subcommand and <repo> after it.
  const PREFIX = "node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/";
  const mentions = [...section.matchAll(/verify-map\.mjs/g)];
  const commands = [...section.matchAll(/node \$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/review-tracker\/bin\/verify-map\.mjs [a-z]+ <repo>(?= |$|[`.,;])/gm)];
  assert.ok(mentions.length >= 3, "the section has verify-map commands");
  assert.equal(commands.length, mentions.length, `every verify-map.mjs mention is a full "${PREFIX}verify-map.mjs <subcommand> <repo>" command`);
  for (const sub of ["check", "run"]) assert.ok(commands.some(([c]) => c.includes(`verify-map.mjs ${sub} <repo>`)), `the section has a full ${sub} command`);
  assert.ok(section.includes("node ${CLAUDE_SKILL_DIR}/../../review-tracker/bin/verify-map.mjs check <repo>"));
});

test("authoring asks the repo first and holds every procedure to the proof standards", () => {
  const section = verificationSection(read("spec-environment"));
  for (const part of ["**Surface:**", "**Drive:**", "**Observe:**", "**Isolate:**"]) assert.ok(section.includes(part), `Survey covers ${part}`);
  assert.match(section, /ask the operator only what the code cannot show/);
  assert.match(section, /top three to five user-facing features/);
  assert.match(section, /drives the real user path, never an internal setter or a test-only endpoint/);
  assert.match(section, /checks each side effect/);
  assert.match(section, /The procedure is never weakened to pass\./);
  assert.match(maintainText(section), /With no `--feature`, `--maintain` covers the whole map/);
  assert.match(maintainText(section), /it is never written here\./);
});

test("spec-flow briefs the maps and spec-ralph's QA pass runs credited features without crediting them", () => {
  const flow = read("spec-flow");
  assert.match(flow, /\*\*Verification maps\*\* \(stage 3\): .*verify-map\.mjs status <repo>.*never a blocker/);
  assert.match(flow, /\*\*Verification maps after a build\.\*\*/);
  const ralph = read("spec-ralph");
  assert.match(ralph, /verify-map\.mjs run <repo> --feature <id> --rev <merged head>/);
  assert.match(ralph, /A build never edits, approves or credits a map \(no `--approve`\), and never writes one\./);
  assert.match(ralph, /`product_defect` is a bug and goes back to routing/);
});
