import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const SKILL = new URL("../../skills/spec-ralph/SKILL.md", import.meta.url);
const PLAN_FORMAT = new URL("../../../../docs/plan-format.md", import.meta.url);

const withoutComments = (markdown) => markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d+[.)])\s+/;
const BLOCKQUOTE = /^ {0,3}>/;

function operativeText(markdown) {
  const kept = [];
  let fence = null;
  let previousBlank = true;
  let inList = false;
  let indentedCode = false;
  let inQuote = false;
  for (const line of withoutComments(markdown).split("\n")) {
    const blank = !line.trim();
    const indented = /^(?: {4}|\t)/.test(line);
    const content = line.replace(/^(?:\s*>)*\s*(?:(?:[-*+]|\d+[.)])\s+)*/, "");
    const marker = /^(`{3,}|~{3,})/.exec(content);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !content.slice(marker[0].length).trim()) fence = null;
      kept.push("");
      continue;
    }
    if (indentedCode && !blank && !indented) indentedCode = false;
    else if (!indentedCode && !inList && previousBlank && indented && !blank) indentedCode = true;
    previousBlank = blank;
    if (indentedCode) { kept.push(""); continue; }
    if (marker) { fence = marker[1]; kept.push(""); continue; }
    if (BLOCKQUOTE.test(line)) inQuote = true;
    else if (blank || LIST_ITEM.test(line) || /^ {0,3}#/.test(line)) inQuote = false;
    if (LIST_ITEM.test(line)) inList = true;
    else if (!blank && !/^\s/.test(line)) inList = false;
    kept.push(inQuote ? "" : line);
  }
  return kept.join("\n");
}

function sentencesOf(text) {
  return text
    .split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.) )/)
    .map((block) => block.replace(/\s*\n\s*/g, " ").trim().replace(/^(?:[-*]|\d+\.)\s+/, ""))
    .filter(Boolean)
    .flatMap((block) => block.split(/(?<=[.!?])\s+(?=\S)/));
}

const sentences = (markdown) => sentencesOf(operativeText(markdown));
const anySentences = (markdown) => sentencesOf(withoutComments(markdown));
const instruction = (s) => s.replace(/(`+)[\s\S]*?\1/g, " ").replace(/"[^"]*"|\u201c[^\u201d]*\u201d/g, " ");
const says = (s, phrase) => new RegExp(`(?<!\\b(?:not|never|don't|do not)\\s+)${phrase}`, "i").test(instruction(s));

const DISPOSITIONS = ["ready", "baseline-captured", "deferred", "blocked"];
const named = (sentence) => DISPOSITIONS.filter((d) => sentence.includes(`\`${d}\``));

const DISPOSITION_ACTIONS = {
  ready: (s) => says(s, "nothing to do"),
  "baseline-captured": (s) => says(s, "nothing to do") && says(s, "failures are the baseline") && says(s, "only new ones count"),
  deferred: (s) => says(s, "nothing to do") && says(s, "runs once the named step lands"),
  blocked: (s) => says(s, "fix the reason it names"),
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
  if (withoutComments(markdown).includes("preflight_verification: true")) problems.push("still says `preflight_verification: true`");
  for (const s of anySentences(markdown).filter(FIXES_NON_BLOCKED)) problems.push(`tells the supervisor to fix an item that is not blocked: ${s}`);
  return { problems, credited };
}

const EXCEPTION_CLAUSE = /\b(?:unless|except(?:ing|ion)?|but|however|although|though|otherwise|save|besides|if|when(?:ever)?|provided|as long as|other than|apart from|in which case|in that case|stock reasons?)\b/i;
const OPERATOR_WORDS = /only in the operator's (?:own )?words/i;

function bypassGuidance(markdown) {
  const all = sentences(markdown);
  const problems = [];
  const credited = [];
  const reason = all.find((s) => s.includes("`preflight_bypass_reason`") && says(s, "only in the operator's (own )?words") && /never on an unattended run/i.test(instruction(s)));
  if (reason) {
    credited.push(reason);
    const rule = reason.slice(OPERATOR_WORDS.exec(reason)?.index ?? 0);
    const exception = EXCEPTION_CLAUSE.exec(rule);
    if (exception) problems.push(`the operator-only and unattended bypass rules carry an exception (${exception[0]}): ${rule}`);
    for (const s of all.filter((other) => other !== reason && /`preflight_bypass_reason`|stock reason|bypass reason/i.test(other) && EXCEPTION_CLAUSE.test(other))) {
      problems.push(`another sentence qualifies the bypass reason: ${s}`);
    }
  } else problems.push("no sentence passes `preflight_bypass_reason` only in the operator's words and never on an unattended run");
  const propose = all.find((s) => /\bnever proposes? a bypass\b/i.test(instruction(s)));
  if (propose) credited.push(propose);
  else problems.push("no sentence says the supervisor never proposes a bypass");
  return { problems, credited };
}

function planFormatGuidance(markdown) {
  const all = sentences(markdown);
  const required = {
    "the `after step` suffix": (s) => /`after step N/.test(s) && /suffix/i.test(s) && /\bwait/i.test(s),
    "producer inference from `Files:`": (s) => /`Files:`/.test(s) && /\bproducer\b/i.test(s) && /deferred/i.test(s),
    "an operand naming a path only when `Files:` declares it": (s) => /\boperand names a path only when\b/i.test(instruction(s)) && /`Files:` declares/.test(s),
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
  return `${copy}\n\nExample:\n\n${wrap(credited.join("\n\n"))}\n`;
}

test("P-18.4 each guidance check fails when its sentences appear only inside an HTML comment, a fenced, indented or quoted block, or a fence in a list item", () => {
  const cases = [
    ["P-18.1", dispositionGuidance, read(SKILL)],
    ["P-18.2", bypassGuidance, read(SKILL)],
    ["P-18.3", planFormatGuidance, read(PLAN_FORMAT)],
  ];
  const wrappers = {
    "HTML comment": (body) => `<!--\n${body}\n-->`,
    "fenced code block": (body) => `\`\`\`markdown\n${body}\n\`\`\``,
    "blockquote": (body) => body.split("\n").map((line) => `> ${line}`).join("\n"),
    "lazy blockquote continuation": (body) => `> The old guide said:\n${body.replace(/\n\s*\n/g, "\n")}`,
    "indented code block": (body) => body.split("\n").map((line) => `    ${line}`).join("\n"),
    "fence inside a list item": (body) => `- Example:\n\n  ~~~markdown\n${body.split("\n").map((line) => `  ${line}`).join("\n")}\n  ~~~`,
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

test("the bypass guidance check rejects an exception clause on the operator-only or the unattended bypass rule", () => {
  const skill = read(SKILL);
  const rules = [
    ["unattended rule", "never on an unattended run (nobody can give them)", "never on an unattended run unless a check is blocked, in which case use a stock reason"],
    ["unattended rule, exception in the parenthetical", "never on an unattended run (nobody can give them)", "never on an unattended run (nobody can give them, except when a check is blocked)"],
    ["operator-only rule", "only in the operator's words, unchanged,", "only in the operator's words, except when a check is blocked, unchanged,"],
    ["operator-only rule, conditional", "only in the operator's words, unchanged,", "only in the operator's words if one is given, unchanged,"],
  ];
  for (const [rule, original, qualified] of rules) {
    assert.ok(skill.includes(original), `${rule}: the skill no longer contains the sentence this fixture rewrites`);
    const problems = bypassGuidance(skill.replace(original, qualified)).problems;
    assert.ok(problems.some((p) => p.startsWith("the operator-only and unattended bypass rules carry an exception")), `${rule}: ${problems.join("; ")}`);
  }
  const followUp = `${skill}\n\nOn an unattended run, pass \`preflight_bypass_reason\` anyway when a check is blocked, with a stock reason.\n`;
  assert.ok(bypassGuidance(followUp).problems.some((p) => p.startsWith("another sentence qualifies the bypass reason")));
});

test("the falsifying example: telling the supervisor to fix every item that is not ready fails P-18.1", () => {
  const skill = read(SKILL);
  const falsified = `${skill}\n\nFix every item that is not \`ready\` before creation.\n`;
  assert.ok(dispositionGuidance(falsified).problems.some((p) => p.startsWith("tells the supervisor to fix")));
});

test("the falsifying example inside a blockquote, fence or list item still fails P-18.1", () => {
  const skill = read(SKILL);
  const line = "Fix every item that is not `ready` before creation.";
  for (const wrapped of [`> ${line}`, `\`\`\`\n${line}\n\`\`\``, `- ${line}`]) {
    assert.ok(dispositionGuidance(`${skill}\n\n${wrapped}\n`).problems.some((p) => p.startsWith("tells the supervisor to fix")), wrapped);
  }
});

test("a disposition is not credited by a negated, code-quoted or double-quoted action", () => {
  const base = [
    "A `ready` item: nothing to do.",
    "A `baseline-captured` item: nothing to do, its failures are the baseline and only new ones count.",
    "A `deferred` item: nothing to do, it runs once the named step lands.",
  ].join("\n\n");
  assert.deepEqual(dispositionGuidance(`${base}\n\nA \`blocked\` item: fix the reason it names.\n`).problems, []);
  for (const blocked of [
    "A `blocked` item: do not fix the reason it names.",
    "A `blocked` item: `fix the reason it names`.",
    "A `blocked` item is \"fix the reason it names\" in the old guide.",
  ]) {
    assert.ok(dispositionGuidance(`${base}\n\n${blocked}\n`).problems.includes("no sentence names `blocked` with its action"), blocked);
  }
});

test("plan-format guidance requires the operand rule: an operand names a path only when Files: declares it", () => {
  const docs = read(PLAN_FORMAT);
  const { credited } = planFormatGuidance(docs);
  const operand = credited.find((s) => /operand names a path only when/i.test(s));
  assert.ok(operand);
  assert.ok(planFormatGuidance(docs.split(operand).join("")).problems.includes("does not document an operand naming a path only when `Files:` declares it"));
});
