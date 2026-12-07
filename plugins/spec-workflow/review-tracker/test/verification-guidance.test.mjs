import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const SKILL = new URL("../../skills/spec-ralph/SKILL.md", import.meta.url);
const PLAN_FORMAT = new URL("../../../../docs/plan-format.md", import.meta.url);

function visibleText(markdown) {
  const withoutComments = markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const kept = [];
  let fence = null;
  for (const line of withoutComments.split("\n")) {
    const content = line.replace(/^(?:\s*>)*\s*(?:(?:[-*+]|\d+[.)])\s+)*/, "");
    const marker = /^(`{3,}|~{3,})/.exec(content);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !content.slice(marker[0].length).trim()) fence = null;
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    kept.push(line);
  }
  return kept.join("\n");
}

function sentences(markdown) {
  return visibleText(markdown)
    .split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.) )/)
    .map((block) => block.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean)
    .flatMap((block) => block.split(/(?<=[.!?])\s+(?=\S)/));
}

const DISPOSITIONS = ["ready", "baseline-captured", "deferred", "blocked"];
const named = (sentence) => DISPOSITIONS.filter((d) => sentence.includes(`\`${d}\``));

const DISPOSITION_ACTIONS = {
  ready: (s) => /nothing to do/i.test(s),
  "baseline-captured": (s) => /nothing to do/i.test(s) && /failures are the baseline/i.test(s) && /only new ones count/i.test(s),
  deferred: (s) => /nothing to do/i.test(s) && /runs once the named step lands/i.test(s),
  blocked: (s) => /fix the reason it names/i.test(s),
};

const FIX_VERB = /\b(fix|correct|repair|resolve)\w*/i;
const FIXES_NON_BLOCKED = (s) =>
  FIX_VERB.test(s) && (named(s).some((d) => d === "baseline-captured" || d === "deferred") || /\bnot `ready`|every (verification )?item\b(?! with `ok: false`)|every reported blocker/i.test(s));

function dispositionGuidance(markdown) {
  const all = sentences(markdown);
  const problems = [];
  const credited = [];
  for (const disposition of DISPOSITIONS) {
    const hit = all.find((s) => named(s).length === 1 && named(s)[0] === disposition && DISPOSITION_ACTIONS[disposition](s));
    if (hit) credited.push(hit);
    else problems.push(`no sentence names \`${disposition}\` with its action`);
  }
  if (visibleText(markdown).includes("preflight_verification: true")) problems.push("still says `preflight_verification: true`");
  for (const s of all.filter(FIXES_NON_BLOCKED)) problems.push(`tells the supervisor to fix an item that is not blocked: ${s}`);
  return { problems, credited };
}

function bypassGuidance(markdown) {
  const all = sentences(markdown);
  const problems = [];
  const credited = [];
  const reason = all.find((s) => s.includes("`preflight_bypass_reason`") && /only in the operator's (own )?words/i.test(s) && /never on an unattended run/i.test(s));
  if (reason) credited.push(reason);
  else problems.push("no sentence passes `preflight_bypass_reason` only in the operator's words and never on an unattended run");
  const propose = all.find((s) => /\bnever proposes? a bypass\b/i.test(s));
  if (propose) credited.push(propose);
  else problems.push("no sentence says the supervisor never proposes a bypass");
  return { problems, credited };
}

function planFormatGuidance(markdown) {
  const all = sentences(markdown);
  const required = {
    "the `after step` suffix": (s) => /`after step N/.test(s) && /suffix/i.test(s) && /\bwait/i.test(s),
    "producer inference from `Files:`": (s) => /`Files:`/.test(s) && /\bproducer\b/i.test(s) && /deferred/i.test(s),
    "deferred checks being absolute": (s) => /deferred/i.test(s) && /\babsolute(ly)?\b/i.test(s) && /never (by delta|against a baseline)|no baseline/i.test(s),
    "`SPEC_RALPH_CHANGED_FILES`": (s) => s.includes("`SPEC_RALPH_CHANGED_FILES`"),
    "a check waiting on a later service (F-084)": (s) => /service a later step adds/i.test(s) && /cannot be probed at the base/i.test(s) && /manual check/i.test(s) && /operator reason/i.test(s),
  };
  const problems = [];
  const credited = [];
  for (const [label, matches] of Object.entries(required)) {
    const hit = all.find(matches);
    if (hit) credited.push(hit);
    else problems.push(`does not document ${label}`);
  }
  return { problems, credited };
}

const read = (url) => readFileSync(url, "utf8");

test("P-18.1 spec-ralph ties each preflight disposition to its action and never says to fix a baseline-captured or deferred item", () => {
  assert.deepEqual(dispositionGuidance(read(SKILL)).problems, []);
});

test("P-18.2 spec-ralph passes preflight_bypass_reason only in the operator's words, never unattended, and never proposes a bypass", () => {
  assert.deepEqual(bypassGuidance(read(SKILL)).problems, []);
});

test("P-18.3 plan-format documents the after-step suffix, producer inference, absolute deferred checks, SPEC_RALPH_CHANGED_FILES and the later-service case", () => {
  assert.deepEqual(planFormatGuidance(read(PLAN_FORMAT)).problems, []);
});

function hideCredited(markdown, credited, wrap) {
  let copy = markdown;
  for (const sentence of credited) {
    assert.ok(copy.includes(sentence), `credited sentence is not contiguous in the source: ${sentence}`);
    copy = copy.split(sentence).join("");
  }
  return `${copy}\n${wrap(credited.join("\n\n"))}\n`;
}

test("P-18.4 each guidance check fails when its sentences appear only inside an HTML comment or only inside a fenced code block", () => {
  const cases = [
    ["P-18.1", dispositionGuidance, read(SKILL)],
    ["P-18.2", bypassGuidance, read(SKILL)],
    ["P-18.3", planFormatGuidance, read(PLAN_FORMAT)],
  ];
  const wrappers = {
    "HTML comment": (body) => `<!--\n${body}\n-->`,
    "fenced code block": (body) => `\`\`\`markdown\n${body}\n\`\`\``,
  };
  for (const [pin, check, source] of cases) {
    const { problems, credited } = check(source);
    assert.deepEqual(problems, [], `${pin} must pass on the real file before its hidden copies mean anything`);
    for (const [where, wrap] of Object.entries(wrappers)) {
      const hidden = hideCredited(source, credited, wrap);
      for (const sentence of credited) assert.ok(hidden.includes(sentence), `${pin} ${where} copy lost a sentence`);
      assert.notDeepEqual(check(hidden).problems, [], `${pin} passed with its sentences only inside a ${where}`);
    }
  }
});

test("the falsifying example: telling the supervisor to fix every item that is not ready fails P-18.1", () => {
  const skill = read(SKILL);
  const falsified = `${skill}\n\nFix every item that is not \`ready\` before creation.\n`;
  assert.ok(dispositionGuidance(falsified).problems.some((p) => p.startsWith("tells the supervisor to fix")));
});
