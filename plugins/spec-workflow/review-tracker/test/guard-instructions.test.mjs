import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { PLUGIN_ROOT, setupTestEnv } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-instructions-");
after(env.cleanup);

const { reviewSkeleton } = await import("../server/prompts.mjs");

const NEVER_A_PASS = "`NOT CHECKED` means unchecked: never report it as a pass.";
const NEVER_CHECK_LESS = "Never shrink a constant, add a constraint, an `ASSUME` or fairness, or drop a rule to make a check pass. Report the change you need instead.";
const EVERY_OTHER_DIRECTIVE = "any directive other than `SPECIFICATION`, `INIT`, `NEXT`, `INVARIANT`, `INVARIANTS`, `CONSTANT`, `CONSTANTS` and `CHECK_DEADLOCK TRUE` is refused";
const REFUSED = [
  "CONSTRAINT", "ACTION_CONSTRAINT", "VIEW", "SYMMETRY", "ALIAS", "POSTCONDITION", "PROPERTY", "CHECK_DEADLOCK FALSE",
  "ASSUME", "ASSUMPTION", "AXIOM", "TLCSet",
];
const RECORD_COMMAND = "node ${CLAUDE_SKILL_DIR}/scripts/guard-record.mjs <specs dir> <slug> ";
const REPORT_COMMAND = "node ${CLAUDE_SKILL_DIR}/scripts/guard-report.mjs <specs dir> <slug> <tracker file>";

const visibleText = (...parts) => fs.readFileSync(path.join(PLUGIN_ROOT, "skills", ...parts), "utf8").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
const includes = (text, part) => assert.ok(text.includes(part), `missing: ${part}`);

function numberedStep(text, title) {
  const lines = text.split("\n");
  const from = lines.findIndex((line) => new RegExp(`^\\d+\\. \\*\\*${title}\\.\\*\\*`).test(line));
  assert.notEqual(from, -1, `no step "${title}"`);
  const length = lines.slice(from + 1).findIndex((line) => /^\S/.test(line));
  return lines.slice(from, length === -1 ? undefined : from + 1 + length).join("\n");
}

for (const file of ["SKILL.md", "property-checks.md"]) {
  test(`P-13.1 ${file} forbids passing by checking less and names every refused construct`, () => {
    const text = visibleText("spec-guard", file);
    for (const sentence of [NEVER_A_PASS, NEVER_CHECK_LESS, EVERY_OTHER_DIRECTIVE]) includes(text, sentence);
    const elsewhere = text.replaceAll(NEVER_A_PASS, "").replaceAll(NEVER_CHECK_LESS, "");
    for (const name of REFUSED) assert.match(elsewhere, new RegExp(`(?<!\\w)${name}(?!\\w)`), `${file} does not name ${name}`);
  });
}

test("P-13.2 the step that records an entry also writes the build's report, whatever the recording ended as", () => {
  const step = numberedStep(visibleText("spec-guard", "SKILL.md"), "Record it");
  includes(step, RECORD_COMMAND);
  const afterRecording = step.slice(step.indexOf(RECORD_COMMAND) + RECORD_COMMAND.length);
  includes(afterRecording, REPORT_COMMAND);
  const saysWhen = afterRecording.split("\n").find((line) => line.includes("every recording that kept an attempt"));
  assert.ok(saysWhen, "the step does not say after which recordings the report is written");
  for (const outcome of ["passed", "failed", "was blocked", "is stale"]) includes(saysWhen, outcome);
});

test("AC-13 the build skill says how to fill every placeholder of a gate prompt", () => {
  const roles = [["verify", false], ["verify", true], ["discover", false], ["attack", false]];
  const skeletons = roles.map(([role, fixOnly]) => reviewSkeleton({ stage: "gate", role, lane: "codex", monotonicGate: true, fixOnly, cheatList: true }));
  const placeholders = new Set(skeletons.flatMap((skeleton) => skeleton.match(/\{\{[A-Z_]+\}\}/g)));
  assert.ok(placeholders.has("{{CHEAT_LIST}}"));
  const [, afterFill] = visibleText("spec-ralph", "SKILL.md").split("Fill every placeholder: ");
  const [list] = afterFill.split("\n");
  for (const placeholder of placeholders) includes(list, `\`${placeholder}\``);
});
