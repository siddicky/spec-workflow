import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ralplan = readFileSync(new URL("../../skills/spec-ralplan/SKILL.md", import.meta.url), "utf8");
const ralph = readFileSync(new URL("../../skills/spec-ralph/SKILL.md", import.meta.url), "utf8");

function passage(text, start, end, label) {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `${label}: start marker ${JSON.stringify(start)} not found`);
  const to = text.indexOf(end, from + start.length);
  assert.ok(to > from, `${label}: end marker ${JSON.stringify(end)} not found after the start`);
  return text.slice(from, to);
}

const realism = () => passage(ralplan, "### Realism:", "### Light mode", "spec-ralplan Realism");
const twoSided = () => passage(ralplan, "**Two-sided adoption checks.**", "\n\n", "spec-ralplan Two-sided adoption checks");
const claims = () => passage(ralplan, "**Claims no check can settle.**", "\n\n", "spec-ralplan Claims no check can settle");
const runSetup = () => passage(ralplan, "## 2. Run setup", "## 3. ", "spec-ralplan run setup");
const startOrResume = () => passage(ralph, "## 1. Start or resume", "## 1a.", "spec-ralph start or resume");
const step4 = () => passage(ralph, "\n4. On each completion", "\n5. When every", "spec-ralph step 4");
const step7 = () => passage(ralph, "\n7. Then spec-ralplan", "\n8. **Next step.**", "spec-ralph step 7");
const deciderList = () =>
  passage(ralph, "**What a headless session decides alone.**", "**What it never decides alone.**", "spec-ralph decider list");
const waveGateBullet = () => passage(deciderList(), "- The wave gate (section 2", "\n", "spec-ralph headless wave-gate bullet");
const unattendedRuling = () =>
  passage(ralph, "A gate finding that no deployment check can settle", "\n\n", "spec-ralph unattended rulings");

const normalize = (s) => s.replace(/\s+/g, " ").toLowerCase();

function assertReachabilityRule(text, label) {
  const t = normalize(text);
  assert.match(t, /reachability/, `${label} names the reachability check`);
  assert.match(t, /entry point/, `${label} names the entry point`);
  assert.match(t, /precondition/, `${label} names the preconditions`);
  assert.match(t, /a grep or sed of the code's shape is not a receipt/, `${label} refuses a grep or sed receipt`);
}

function sentencesNaming(text, term) {
  return normalize(text)
    .split(/(?<=\.) /)
    .filter((sentence) => sentence.includes(term));
}

function assertDisagreementTrigger(text, label) {
  const sentences = sentencesNaming(text, "rating_disagreements");
  assert.ok(sentences.length > 0, `${label} names rating_disagreements`);
  assert.ok(
    sentences.some((s) => /rating_disagreements[^.]*\brun(s)? the reachability check|rating_disagreements[^.]*trigger to run the reachability check/.test(s)),
    `${label} makes rating_disagreements trigger the reachability check`,
  );
  assert.ok(
    sentences.some((s) =>
      /rating_disagreements[^.]*(answer the lower rating in the adoption `note`|adoption `note` answers the lower rating)/.test(s),
    ),
    `${label} requires the adoption note to answer the lower rating`,
  );
}

test("P-8.1 spec-ralplan limits grep receipts to coverage and gate defects and states Reachability before adoption", () => {
  const two = normalize(twoSided());
  assert.match(two, /coverage findings and gate defects/, "the grep -c shape is limited to coverage findings and gate defects");
  assert.match(two, /grep -c/);
  assert.match(two, /behaviour finding/);
  assert.match(two, /test run or a call to the entry point/);
  assert.match(two, /reading source with any program/);
  assert.match(two, /not a reachability receipt/);

  const r = realism();
  assert.match(r, /\*\*Reachability before adoption\.?\*\*/);
  const t = normalize(r);
  assert.match(t, /entry point/);
  assert.match(t, /who can call it/);
  assert.match(t, /precondition/);
  assert.match(t, /calls the entry point as the stated caller/);
  assert.match(t, /a grep or sed of the code's shape is not a receipt/);
  assert.match(t, /runtime_obligation/);
});

test("P-8.2 the reachability rule and the disagreement trigger stand in each of the three gate passages", () => {
  for (const [label, text] of [
    ["spec-ralplan Realism", realism()],
    ["spec-ralph step 7", step7()],
    ["spec-ralph headless wave-gate bullet", waveGateBullet()],
  ]) {
    assertReachabilityRule(text, label);
    assertDisagreementTrigger(text, label);
  }
  const seven = normalize(step7());
  assert.match(seven, /grep -c/);
  assert.match(seven, /coverage findings and gate defects/, "step 7's two-sided example limits grep -c to coverage findings and gate defects");
  assert.match(seven, /test run or a call to the entry point/);
});

test("P-8.3 a harmless wording breach is asked with Ship as a known issue (Recommended) first and taken by the decider", () => {
  const c = claims();
  const from = c.search(/wording breach with no user harm/i);
  assert.ok(from >= 0, "Claims no check can settle names a wording breach with no user harm");
  const sentence = c.slice(from);
  const ship = sentence.indexOf("**Ship as a known issue (Recommended)**");
  const adopt = sentence.indexOf("**Adopt**");
  const reject = sentence.indexOf("**Reject**");
  assert.ok(ship >= 0 && adopt >= 0 && reject >= 0, "all three options are listed for the wording breach");
  assert.ok(ship < adopt && adopt < reject, "Ship as a known issue (Recommended), then Adopt, then Reject");
  assert.match(normalize(sentence), /never recommended as a fix/);

  const decider = normalize(deciderList());
  assert.match(decider, /wording breach with no user harm[^.]*ship as a known issue \(recommended\)/);

  const ruling = normalize(unattendedRuling());
  assert.doesNotMatch(ruling, /nobody can rule, so leave such a finding held/);
  assert.match(ruling, /unattended run a wording breach with no user harm takes ship as a known issue \(recommended\)/);
  assert.match(ruling, /stays held for the operator/);
});

test("P-8.4 operator_note never widens a rule beyond the finding and its AC in each named section", () => {
  for (const [label, text] of [
    ["spec-ralplan Realism", realism()],
    ["spec-ralph step 4", step4()],
    ["spec-ralph step 7", step7()],
    ["spec-ralph decider list", deciderList()],
  ]) {
    const t = normalize(text);
    assert.match(t, /operator_note/, `${label} names operator_note`);
    assert.match(t, /never widens a rule beyond the finding and its ac/, `${label} says the note never widens the rule`);
  }
});

test("P-8.5 every new run opts into reachability_rules, stops when a fresh run does not echo it, and marks coverage findings", () => {
  const createRunArgs = runSetup()
    .split("\n")
    .find((line) => line.startsWith("- `name` `<slug>-plan`"));
  assert.ok(createRunArgs, "spec-ralplan run setup lists the create_run arguments");
  assert.match(createRunArgs.split(". ")[0], /`reachability_rules: true`/, "the create_run argument list passes reachability_rules: true");

  const implRunCalls = Array.from(ralph.matchAll(/create_impl_run \{[^}]*\}/g), ([call]) => call);
  assert.ok(implRunCalls.length >= 2, "spec-ralph shows the single-repo and workspace create_impl_run argument lists");
  for (const call of implRunCalls) {
    assert.match(call, /reachability_rules: true/, `${call.slice(0, 60)} passes reachability_rules: true`);
  }
  assert.match(startOrResume(), /create_impl_run \{[^}]*reachability_rules: true[^}]*\}/, "the start-or-resume create_impl_run call passes it");

  for (const [label, text, call] of [
    ["spec-ralplan run setup", runSetup(), "create_run"],
    ["spec-ralph start or resume", startOrResume(), "create_impl_run"],
  ]) {
    const t = normalize(text);
    assert.match(t, /pass `reachability_rules: true` on every new `[a-z_]+`/, `${label} tells every new ${call} to pass it`);
    assert.match(t, /freshly created run's result[^.]*does not echo `reachability_rules: true`[^.]*stop/, `${label} stops when a fresh ${call} result does not echo it`);
    const resumed = t.split(/(?<=\.) /).filter((sentence) => sentence.includes("`resumed: true`"));
    assert.ok(
      resumed.some((sentence) => /no stop|never stopped|without stopping/.test(sentence)),
      `${label} continues without stopping on resumed: true`,
    );
    assert.match(text, /coverage: true/, `${label} tells the orchestrator to mark coverage findings coverage: true`);
  }
  const lightBullet = passage(ralplan, "### Light mode", "### Advisory", "spec-ralplan light mode");
  const lightCreateRun = lightBullet.split("\n").find((line) => line.startsWith("- `create_run` with"));
  assert.ok(lightCreateRun, "light mode lists its create_run arguments");
  assert.match(lightCreateRun, /`reachability_rules: true`/, "light runs opt in too");
  const floors = Array.from(ralph.matchAll(/min_server_version:\s*"([^"]+)"/g), ([, v]) => v);
  assert.ok(floors.length > 0);
  assert.deepEqual([...new Set(floors)], ["1.29.0"]);
});
