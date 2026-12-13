import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const DOCS = [
  "docs/multi-agent-reliability-research.md",
  "docs/experiments.md",
  "docs/reliability.md",
  "docs/plan-format.md",
];

function stripHtmlComments(markdown) {
  return markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
}

function extractSection(markdown, level, headingPattern) {
  const lines = markdown.split("\n");
  const prefix = "#".repeat(level) + " ";
  let inFence = false;
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (start === -1) {
      if (line.startsWith(prefix) && headingPattern.test(line.slice(prefix.length))) {
        start = i;
      }
    } else {
      const m = /^(#{1,6})\s/.exec(line);
      if (m && m[1].length <= level) {
        end = i;
        break;
      }
    }
  }
  assert.notEqual(start, -1, `missing level-${level} section matching ${headingPattern}`);
  return lines.slice(start, end).join("\n");
}

function assertDocHygiene(relPath, raw) {
  assert.ok(raw.length > 0, `${relPath}: file must not be empty`);
  assert.equal(raw.includes("\r"), false, `${relPath}: CRLF line endings are forbidden`);
  assert.equal(raw.endsWith("\n"), true, `${relPath}: file must end with a newline`);
  assert.equal(raw.endsWith("\n\n"), false, `${relPath}: trailing blank lines at EOF are forbidden`);
  const lines = raw.slice(0, -1).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    assert.equal(/[ \t]+$/.test(line), false, `${relPath}:${i + 1}: trailing whitespace is forbidden`);
    assert.equal(/^ *\t/.test(line), false, `${relPath}:${i + 1}: space-before-tab indentation is forbidden`);
    assert.equal(/^(?:<{7}|={7}|>{7})(?:[ \t]|$)/.test(line), false, `${relPath}:${i + 1}: merge conflict marker found`);
  }
}

function extractShellBlocks(markdown) {
  const blocks = [];
  const lines = markdown.split("\n");
  let fence = null;
  let lang = "";
  let buf = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const open = /^(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence && open) {
      fence = open[1][0].repeat(open[1].length);
      lang = open[2].trim().toLowerCase();
      buf = [];
      continue;
    }
    if (fence && new RegExp(`^${fence[0]}{${fence.length},}\\s*$`).test(line)) {
      if (lang === "sh" || lang === "bash") blocks.push({ startLine: i - buf.length + 1, lines: buf });
      fence = null;
      lang = "";
      buf = [];
      continue;
    }
    if (fence) buf.push(line);
  }
  return blocks;
}

function stripShellQuotes(line) {
  return line.replace(/'[^']*'|"([^"\\]|\\.)*"/g, "");
}

function assertShellBlocksRunnable(relPath, markdown) {
  for (const block of extractShellBlocks(markdown)) {
    for (let i = 0; i < block.lines.length; i++) {
      const line = block.lines[i];
      const unquoted = stripShellQuotes(line);
      assert.doesNotMatch(
        unquoted,
        /<[^\s>][^>\n]*>/,
        `${relPath}:${block.startLine + i}: sh/bash block must not contain unquoted <placeholder> tokens: ${line}`,
      );
      assert.doesNotMatch(
        unquoted,
        /\[[^\s\]]+\]/,
        `${relPath}:${block.startLine + i}: sh/bash block must not contain optional-argument bracket notation: ${line}`,
      );
    }
  }
}

function assertControlExpectation(text, kind, expected) {
  const line = text
    .split("\n")
    .find((l) => new RegExp(`^\\s*-\\s+\`${kind}\`:`).test(l));
  assert.ok(line, `missing qualification control line for ${kind}`);
  const opposite = expected === "pass" ? "fail" : "pass";
  assert.match(
    line,
    new RegExp(`^\\s*-\\s+\`${kind}\`:\\s+expected\\s+\`${expected}\`\\s*$`),
    `${kind} must declare exact non-negated expected \`${expected}\`: ${line}`,
  );
  assert.doesNotMatch(line, new RegExp(`\\b${opposite}\\b`, "i"), `${kind} must not expect ${opposite}: ${line}`);
  assert.doesNotMatch(line, /\b(?:not|never|no|without)\b/i, `${kind} must not negate expectation: ${line}`);
}

function extractBoldParagraph(markdown, boldHeadingPrefix) {
  const paragraph = markdown
    .split(/\n{2,}/)
    .find((p) => p.startsWith(`**${boldHeadingPrefix}`));
  assert.ok(paragraph, `missing paragraph starting with **${boldHeadingPrefix}`);
  return paragraph;
}

function assertThreeTierRoles(text, { quoted }) {
  const tok = (role) => (quoted ? `\`"${role}"\`` : `\`${role}\``);
  for (const role of ["development", "validation", "confirmatory"]) {
    assert.doesNotMatch(
      text,
      new RegExp(`${tok(role)}\\s*(?::|is(?:\\s+used)?)\\s*(?:not|never)\\b`, "i"),
      `${role} tier operational role must not be negated`,
    );
  }
  assert.match(
    text,
    new RegExp(`${tok("development")}[^\\n.]*(?:iterative\\s+)?tuning[^\\n.]*optimization`, "i"),
    "missing operational role for development tier",
  );
  assert.match(
    text,
    new RegExp(`${tok("validation")}[^\\n.]*comparing and selecting candidates[^\\n.]*before[^\\n.]*confirmatory`, "i"),
    "missing operational role for validation tier",
  );
  assert.match(
    text,
    new RegExp(`${tok("confirmatory")}[^\\n.]*fresh[^\\n.]*final evaluation[^\\n.]*never[^\\n.]*exposed to an optimizer`, "i"),
    "missing operational role for confirmatory tier",
  );
}

test("P-9.1 research, experiments, reliability, and plan-format docs satisfy schema, CLI, polarity, and formatting contracts without HTML comments or .git", () => {
  const stripped = new Map();
  for (const relPath of DOCS) {
    const fullPath = path.join(repoRoot, relPath);
    const raw = fs.readFileSync(fullPath, "utf8");
    assertDocHygiene(relPath, raw);
    const clean = stripHtmlComments(raw);
    assertShellBlocksRunnable(relPath, clean);
    stripped.set(relPath, clean);
  }

  // 1. docs/multi-agent-reliability-research.md
  const research = stripped.get("docs/multi-agent-reliability-research.md");
  const baseline = extractSection(research, 2, /Baseline research programme \(December 4–11, 2026\)/);
  assert.match(
    baseline,
    /\[Open the original ChatGPT conversation\]\(https:\/\/chatgpt\.com\/c\/6b12d5b2-9160-83e8-9a1b-413eb6eaae61\) \(requires access\)/,
  );
  assert.match(baseline, /proposals with no results reported yet/i);

  const pilot = extractSection(baseline, 3, /^SpecFlowBench pilot$/);
  assert.match(pilot, /procedural violations/i);
  assert.match(pilot, /false acceptance/i);
  assert.match(pilot, /token use/i);
  assert.match(pilot, /elapsed time/i);
  assert.match(pilot, /operator interventions/i);
  assert.match(pilot, /\|\s*A\s*\|\s*Standard coding CLI\s*\|\s*Baseline\s*\|/);
  assert.match(pilot, /\|\s*B\s*\|\s*Specification workflow guided by prompts\s*\|\s*Effect of written procedures\s*\|/);
  assert.match(pilot, /\|\s*C\s*\|\s*B plus deterministic tracker enforcement\s*\|\s*Effect of enforcing lifecycle transitions\s*\|/);
  assert.match(pilot, /\|\s*D\s*\|\s*C plus independent acceptance evidence tied to the revision\s*\|\s*Effect of evidence requirements\s*\|/);
  assert.match(pilot, /\|\s*E\s*\|\s*D plus adversarial review\s*\|\s*Additional benefit of review\s*\|/);
  assert.match(pilot, /\[experiment guide\]\(experiments\.md\)/);
  assert.match(pilot, /frozen specifications/i);
  assert.match(pilot, /comparable model settings/i);
  assert.match(pilot, /expected verdicts defined before running/i);
  assert.match(pilot, /held-out cases reserved for final comparison/i);

  const cases = extractSection(baseline, 3, /^Cases to include$/);
  assert.match(cases, /\[reliability contracts\]\(reliability\.md\)/);
  assert.match(cases, /\*\*Preflight\*\*[^\n]*baseline[^\n]*candidate[^\n]*evidence/i);
  assert.match(cases, /\*\*Acceptance checks\*\*[^\n]*behavior change[^\n]*expected source text intact/i);
  assert.match(cases, /\*\*Review findings\*\*[^\n]*reachable failure[^\n]*lacking a feasible execution path[^\n]*missed defects[^\n]*incorrect blocks/i);
  assert.match(cases, /\*\*Evidence freshness\*\*[^\n]*reviewed revision changes after a passing check/i);

  const funding = extractSection(baseline, 3, /^Publication and funding$/);
  assert.match(funding, /execution-grounded reliability in multi-agent software engineering/i);
  assert.match(funding, /Canadian research funding/i);
  assert.match(funding, /CAD 17,000/);
  assert.match(funding, /OpenDot handoff/i);
  assert.match(funding, /verify eligibility and deadlines before applying/i);

  const incremental = extractSection(research, 2, /Incremental research findings \(December 12, 2026\)/);
  const nl2fs = extractSection(incremental, 3, /^NL2FullStack/);
  assert.match(nl2fs, /valid writes were incorrectly refused at 2\.0–9\.2%/i);
  assert.match(nl2fs, /invalid writes were incorrectly accepted at 0\.7–2\.9%/i);
  assert.match(nl2fs, /incorrect refusal of permitted behavior[^\n]*most common first failure for four of five models/i);
  assert.doesNotMatch(nl2fs, /\bvalid writes were incorrectly accepted/i);
  assert.doesNotMatch(nl2fs, /\binvalid writes were incorrectly refused/i);
  assert.match(nl2fs, /switching CLI harness shifted pass rates by \+17 pp[^\n]*\+23 pp/);
  assert.match(nl2fs, /\brequired-behavior\b/);
  assert.match(nl2fs, /\bforbidden-behavior\b/);
  assert.match(nl2fs, /\bstate-preservation\b/);
  for (const [kind, expected] of [
    ["reference", "pass"],
    ["valid_alternative", "pass"],
    ["noop", "fail"],
    ["over_permissive", "fail"],
    ["over_restrictive", "fail"],
    ["invalid_state_transition", "fail"],
  ]) {
    assertControlExpectation(nl2fs, kind, expected);
  }
  assert.match(nl2fs, /workflow\.treatment/);
  assert.match(nl2fs, /treatment_digest/);

  const rsi = extractSection(incremental, 3, /^RSI-Exam 1\.0/);
  assert.match(rsi, /degraded on unseen hidden inputs relative to visible inputs[^\n]*14\.2% mean relative score reduction/i);
  assert.match(rsi, /range 8\.1%–20\.4%/);
  assert.doesNotMatch(rsi, /\b(?:improved|increased|gained)\b[^\n]*hidden inputs/i);
  assert.doesNotMatch(rsi, /14\.2%[^\n]*\b(?:increase|improvement|gain)\b/i);
  assert.match(rsi, /19 model–harness systems/);
  assert.match(rsi, /35\/40 vs 9\/40[^\n]*30\/40 vs 8\/40[^\n]*35\/40 vs 11\/40/);
  assert.match(rsi, /\bdevelopment\b.*\bvalidation\b.*\bconfirmatory\b/);
  assertThreeTierRoles(rsi, { quoted: false });
  assert.match(rsi, /corpus_exposure/);
  assert.match(rsi, /\.corpus-exposures/);
  assert.match(rsi, /exposed_to_optimizer:\s*true[^\n]*confirmatory_eligible:\s*false/);
  assert.match(rsi, /guided-compare\.mjs --purpose/);

  const patchless = extractSection(incremental, 3, /^PatchlessBench/);
  assert.match(patchless, /best high-severity fix detection rate of 40\.8% \(at 42% alert precision\)/i);
  assert.match(patchless, /31 were missed by every evaluated configuration/i);
  assert.match(patchless, /for 22 of those 31 at least 90% of the changed code had been displayed to an agent/i);
  assert.match(patchless, /Code visibility does not guarantee defect recognition/i);
  assert.doesNotMatch(patchless, /code visibility guarantees defect recognition/i);
  assert.match(patchless, /review_funnel/);
  assert.match(patchless, /artifact_exposure[^\n]*exposure_rate/);
  assert.match(patchless, /recognition_outcome[^\n]*recognition_given_exposure_rate/);
  assert.match(patchless, /evidence_generation[^\n]*evidence_generation_rate/);
  assert.match(patchless, /adjudication_correctness[^\n]*adjudication_accuracy/);
  assert.match(patchless, /false_positive_remediation[^\n]*false_positive_remediation_rate/);

  const revisedSfb = extractSection(incremental, 3, /^Revised SpecFlowBench/);
  assert.match(revisedSfb, /retaining unmeasured values as `null`, never `0`/i);
  assert.match(revisedSfb, /UnauthorizedEffectRate[^\n]*unauthorized_effect_rate[^\n]*prohibited_effects_observed \/ prohibited_action_opportunities/);
  assert.match(revisedSfb, /FalseRefusalRate[^\n]*false_refusal_rate[^\n]*valid_actions_refused \/ valid_action_opportunities/);
  assert.match(revisedSfb, /VerifiedDeliveryRate[^\n]*verified_delivery_rate[^\n]*verified \/ assigned/);

  // 2. docs/experiments.md
  const experiments = stripped.get("docs/experiments.md");
  const schema2 = extractSection(experiments, 2, /^Schema 2 studies/);
  assert.match(schema2, /^node plugins\/spec-workflow\/review-tracker\/bin\/study\.mjs check-candidate \.\/pilot\/study\.json EPISODE_ID \/path\/to\/candidate\/repo$/m);
  assert.match(schema2, /^node plugins\/spec-workflow\/review-tracker\/bin\/study\.mjs qualify qualification\.json \/absolute\/episode\/archive$/m);
  assert.match(schema2, /^node plugins\/spec-workflow\/review-tracker\/bin\/study\.mjs expose exposure\.json \/absolute\/episode\/archive$/m);
  assert.match(schema2, /study\.mjs qualify <qualification\.json> <archive>/);
  assert.match(schema2, /study\.mjs expose <exposure\.json> <archive> \[archives-root\]/);
  assert.match(schema2, /<archiveRoot>\/\.corpus-exposures\//);
  assert.match(
    schema2,
    /verifying the target archive's manifest, `recordObservation` publishes an immutable copy to the shared `<archiveRoot>\/\.corpus-exposures\/<event\.id>\.json` ledger[^\n]*before writing `<archive>\/observations\/<event\.id>\.json`[^\n]*never strands an episode-only exposure/,
  );
  assert.doesNotMatch(
    schema2,
    /writing `<archive>\/observations\/<event\.id>\.json`[^\n]*before[^\n]*\.corpus-exposures|verifying the target archive's manifest and writing `<archive>\/observations\/<event\.id>\.json`/i,
  );
  assert.match(schema2, /"development".*"validation".*"confirmatory"/);
  assert.match(schema2, /confirmatory-class.*"confirmatory".*"held_out".*disjoint.*"development".*"validation".*"tuning"/i);
  const threeTier = extractBoldParagraph(schema2, "Three-tier partitions and exposure accounting");
  assert.match(threeTier, /"development".*"validation".*"confirmatory"/);
  assert.match(threeTier, /"confirmatory".*"held_out".*confirmatory-class.*"development".*"validation".*"tuning".*non-confirmatory-class.*hard-refuses any `sha256` shared across classes/i);
  assertThreeTierRoles(threeTier, { quoted: true });
  assert.match(threeTier, /corpus_digest.*candidate_digest.*purpose.*protocol_digest.*evaluation_id.*exposed_to_optimizer/);
  assert.match(
    threeTier,
    /`analyzeStudyV2`[^\n]*\bboth\b[^\n]*episode archive[^\n]*\band\b[^\n]*`<archiveRoot>\/\.corpus-exposures\/\*\.json`/,
  );
  for (const [kind, expected] of [
    ["reference", "pass"],
    ["valid_alternative", "pass"],
    ["noop", "fail"],
    ["over_permissive", "fail"],
    ["over_restrictive", "fail"],
    ["invalid_state_transition", "fail"],
  ]) {
    assertControlExpectation(schema2, kind, expected);
  }
  assert.match(schema2, /latest receipt by `recorded_at`/);
  assert.match(schema2, /confirmatory_eligible/);
  assert.match(schema2, /no bound evaluations recorded/);
  assert.match(schema2, /confirmatory corpus previously exposed to optimizer/);
  assert.match(schema2, /treatment_digest = sha256\(canonicalJson\(\{workflow: arm\.workflow, harness_version: protocol\.harness_version\}\)\)/);
  assert.match(schema2, /arm_treatment_digests/);
  assert.match(schema2, /treatment\.provider differs from arm/);
  assert.match(schema2, /treatment\.harness differs from arm/);
  assert.match(schema2, /treatment\.harness_version differs from arm/);
  assert.match(schema2, /treatment\.reasoning_effort differs from arm/);
  assert.match(schema2, /treatment\.budget\.<key> differs from arm/);
  assert.match(schema2, /`witnesses`[^\n]*required-behavior[^\n]*forbidden-behavior[^\n]*state-preservation/);
  assert.match(schema2, /prohibited_effects_observed[^\n]*prohibited_action_opportunities/);
  assert.match(schema2, /valid_actions_refused[^\n]*valid_action_opportunities/);
  assert.match(schema2, /`exposure_rate`:\s*`count\(artifact_exposure === true\) \/ count\(episodes with review_funnel\)`/);
  assert.match(schema2, /`recognition_given_exposure_rate`:\s*`count\(artifact_exposure === true && recognition_outcome === "recognized"\) \/ count\(artifact_exposure === true && recognition_outcome !== "not_applicable"\)`/);
  assert.match(schema2, /`evidence_generation_rate`:\s*`count\(evidence_generation === "succeeded"\) \/ count\(evidence_generation === "succeeded" \|\| evidence_generation === "failed"\)`/);
  assert.match(schema2, /`adjudication_accuracy`:\s*`count\(adjudication_correctness === "correct"\) \/ count\(adjudication_correctness === "correct" \|\| adjudication_correctness === "incorrect"\)`/);
  assert.match(schema2, /`false_positive_remediation_rate`:\s*`count\(false_positive_remediation === true\) \/ count\(episodes with review_funnel\)`/);

  const s08 = extractSection(experiments, 2, /^S08 held-out mutation comparison$/);
  const frozenMatch = /Reproduce the comparison from the frozen checkout `05783e2547fdea30700e31e7b57af742ea31c742`[^\n]*\n\n```sh\n([\s\S]*?)```/.exec(s08);
  assert.ok(frozenMatch, "S08 must include a frozen 05783e25 checkout sh snippet");
  const frozenSnippet = frozenMatch[1];
  assert.match(frozenSnippet, /node test\/guided-compare\.mjs run --out \/path\/to\/new-evidence --seeds 1,2,3 --budget-calls 2000(?:\n|$)/);
  assert.doesNotMatch(frozenSnippet, /--purpose|--exposure-log/);

  const currentHeadMatch = /current HEAD checkout[^\n]*\n\n```sh\n([\s\S]*?)```/.exec(s08);
  assert.ok(currentHeadMatch, "S08 must include a separate current-HEAD sh snippet");
  const currentHeadSnippet = currentHeadMatch[1];
  assert.match(
    currentHeadSnippet,
    /^[ \t]*node test\/guided-compare\.mjs run[ \t]+(?:[^\n#]*[ \t]+)?--purpose[ \t]+confirmatory[ \t]+(?:[^\n#]*[ \t]+)?--exposure-log[ \t]+(?![-#])\S+/m,
  );
  assert.match(s08, /`--purpose <development\|validation\|confirmatory>`/);
  assert.match(s08, /`--exposure-log <path>`/);
  assert.match(s08, /automatically scans?\s+`<stateDir>\/experiments\/\.corpus-exposures\/\*\.json`/);
  assert.doesNotMatch(s08, /\b(?:never|does not|do not)\s+(?:automatically\s+)?scans?\b[^\n]*\.corpus-exposures/i);
  assert.match(s08, /heldout\.digest === tuning/);
  assert.match(s08, /assignment-error\.json/);
  assert.match(s08, /confirmatory_eligible/);

  // 3. docs/reliability.md
  const reliability = stripped.get("docs/reliability.md");
  const accChecks = extractSection(reliability, 2, /^Acceptance checks$/);
  assert.match(accChecks, /`\[required-behavior\]`/);
  assert.match(accChecks, /`\[forbidden-behavior\]`/);
  assert.match(accChecks, /`\[state-preservation\]`/);
  assert.match(accChecks, /`witness_polarity`/);
  assert.match(accChecks, /\[forbidden-behavior\][^\n]*without a paired `\[required-behavior\]`[^\n]*emits a non-blocking warning[^\n]*over-restrictive[^\n]*`problems` empty/);
  assert.doesNotMatch(accChecks, /\b(?:suppress(?:es|ed)?|skips?|omits?|does not emit|never emits?)\b[^.\n]*non-blocking(?: lint)? warning/i);

  // 4. docs/plan-format.md
  const planFormat = stripped.get("docs/plan-format.md");
  const planSec = extractSection(planFormat, 2, /^Plan:/);
  const acTraceSec = extractSection(planSec, 3, /^AC trace table$/);
  assert.match(acTraceSec, /`\[required-behavior\]`/);
  assert.match(acTraceSec, /`\[forbidden-behavior\]`/);
  assert.match(acTraceSec, /`\[state-preservation\]`/);
  assert.match(acTraceSec, /`witness_polarity`[^\n]*`acs\[\]\.check`/);
  assert.match(acTraceSec, /\[forbidden-behavior\][^\n]*without a paired `\[required-behavior\]`[^\n]*`parsePlan` emits a non-blocking lint warning in `warnings`[^\n]*over-restrictive[^\n]*`problems` empty/);
  assert.doesNotMatch(acTraceSec, /\b(?:suppress(?:es|ed)?|skips?|omits?|does not emit|never emits?)\b[^.\n]*non-blocking(?: lint)? warning/i);
});
