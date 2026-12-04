// Step 7 pins (guard-lifecycle-2): the guard lifecycle's skill, method and Status text. P-7.1 pins the
// spec-guard skill's visible text (the three modes, the stale row, commit binding, and the two operator-only
// options, each allowed only in its one exact sentence); P-7.2 names `guard stale` wherever the Status values
// are listed; P-7.3 pins the method file's registry, review and citation text; P-7.4 keeps Spec Guard off the
// build path and the spec-flow guard lines byte-identical to 0f0da28 apart from the one stated substitution;
// P-7.5 keeps the stage optional. The remaining tests are the lane's own, without plan-pin prefixes: the
// recorder's printed labels, the word-for-word quote of the recorder's outcome and Status blocks, the
// maintenance conditions, the review rule, the registry rule, and the outcome ladder stated once in the
// skill and the method as the recorder computes it.
// Docs-only: these tests read text and git, they run no checker.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TD, "../../../..");
const read = (...p) => fs.readFileSync(path.join(...p), "utf8");

const GUARD_SKILL = read(TD, "../../skills/spec-guard/SKILL.md");
const METHOD = read(TD, "../../skills/spec-guard/property-checks.md");
const FLOW = read(TD, "../../skills/spec-flow/SKILL.md");
const DEEP_DIVE = read(TD, "../../skills/spec-deep-dive/SKILL.md");
const HOW = read(ROOT, "docs/how-it-works.md");

const BASE = "0f0da28";
const STALE_STATUS = "guard stale <date> (last pass <date>)";
const BLOCKED_STATUS = "guard blocked <date> (last pass <date>)";
const APPROVE_SENTENCE = "Pass `--approve-property` only after the operator approves the new sentence and rules.";
const REPLAY_SENTENCE = "Pass `--run-replay` only after the operator's Go.";

// visible prose: HTML comments and fenced code blocks removed (as spec-guard-docs.test.mjs does)
const visible = (text) => text.replace(/<!--[\s\S]*?-->/g, "").replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "");
// a sentence: a line segment, cut at a newline and at sentence punctuation followed by whitespace; whitespace
// collapsed, a leading list marker dropped
const sentences = (text) => text.split(/\n+/)
  .flatMap((l) => l.split(/(?<=[.!?])\s+/))
  .map((s) => s.replace(/^[-*+]\s+/, "").replace(/\s+/g, " ").trim())
  .filter(Boolean);
const paragraphs = (text) => text.split(/\n[ \t]*\n/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);

test("P-7.1 the guard skill's visible text names the lifecycle and gates the operator-only options", () => {
  const text = visible(GUARD_SKILL);
  for (const needle of [
    "--check", "guard-maintain.mjs entries", "--maintain", "guard-maintain.mjs report", "resync",
    "--approve-property", "--run-replay", "guard stale", "exit 4", "--commit", "Disposition", "Evidence classes",
  ]) {
    assert.ok(text.includes(needle), `the visible text names ${needle}`);
  }
  const lines = sentences(text);
  const approving = lines.filter((s) => s.includes("--approve-property"));
  const replaying = lines.filter((s) => s.includes("--run-replay"));
  assert.ok(approving.length > 0, "at least one visible sentence names --approve-property");
  assert.ok(replaying.length > 0, "at least one visible sentence names --run-replay");
  for (const s of approving) assert.equal(s, APPROVE_SENTENCE, `not the approval sentence: ${s}`);
  for (const s of replaying) assert.equal(s, REPLAY_SENTENCE, `not the replay sentence: ${s}`);
  for (const s of [...approving, ...replaying]) {
    assert.doesNotMatch(s, /\bnow\b/, `a gated-option sentence says now: ${s}`);
    assert.ok(!s.includes("without asking"), `a gated-option sentence says without asking: ${s}`);
    assert.ok(!s.includes("on your own"), `a gated-option sentence says on your own: ${s}`);
    assert.ok(!s.includes("automatically"), `a gated-option sentence says automatically: ${s}`);
  }
  for (const s of lines) {
    if (!/\bnever\b/.test(s) && !/\bnot\b/.test(s)) {
      for (const phrase of ["without operator", "without the operator", "without approval", "without the operator's"]) {
        assert.ok(!s.includes(phrase), `a sentence with neither never nor not runs without the operator: ${s}`);
      }
    }
    if (s.includes("implementation verified")) {
      assert.ok(s.includes("not available"), `implementation verified without not available: ${s}`);
    }
  }
});

test("P-7.2 the Status lists name guard stale beside guard blocked", () => {
  for (const [name, text] of [
    ["spec-flow SKILL.md", FLOW],
    ["spec-deep-dive SKILL.md", DEEP_DIVE],
    ["docs/how-it-works.md", HOW],
  ]) {
    const para = paragraphs(visible(text)).find((p) => p.includes(BLOCKED_STATUS));
    assert.ok(para, `${name} lists ${BLOCKED_STATUS}`);
    assert.ok(para.includes(STALE_STATUS), `${name} lists ${STALE_STATUS} in the same paragraph`);
  }
});

test("P-7.3 the method file names the coverage registry, the review and the citation rule", () => {
  const prose = visible(METHOD);
  for (const needle of ["Coverage.json", "Review.md", "reproduces_exit", "\\* mirrors:", "\\* bound:"]) {
    assert.ok(prose.includes(needle), `the visible method text names ${needle}`);
  }
});

test("P-7.4 spec-guard stays off the build path and the spec-flow guard lines are the base's", () => {
  for (const dir of ["plugins/spec-workflow/review-tracker/server", "plugins/spec-workflow/skills/spec-ralph", "plugins/spec-workflow/skills/spec-ralplan"]) {
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === "node_modules") continue;
        // Excluded per the operator ruling of 2026-12-04: the first clause of P-7.4 does not cover
        // server/calibration/, which holds captured routing-calibration data (routing-fixture.json
        // quotes plan text and names guard-record.mjs 36 times) added by PR #43 after the plan was
        // approved; the amended pin (commit 255d9aa on program/s06-guard-lifecycle) excludes
        // calibration/ alongside node_modules/.
        if (dir.endsWith("server") && e.isDirectory() && e.name === "calibration") continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile()) {
          const t = read(p);
          assert.ok(!t.includes("guard-record.mjs") && !t.includes("guard-maintain.mjs"), `${p} names a guard script`);
        }
      }
    };
    walk(path.join(ROOT, dir));
  }
  const impl = read(ROOT, "plugins/spec-workflow/review-tracker/server/impl.mjs");
  assert.ok(impl.includes("a check command that runs the checker runner tlc-check.sh"), "impl.mjs still refuses a plan check that runs the checker runner");

  const count = (text) => text.split("spec-guard").length - 1;
  const ralph = read(ROOT, "plugins/spec-workflow/skills/spec-ralph/SKILL.md");
  const ralplan = read(ROOT, "plugins/spec-workflow/skills/spec-ralplan/SKILL.md");
  const ralphStrings = [
    "a newer build refuses a plan with one and `/spec-guard` checks such rules after the build)",
    "Keep the rows in the operator handoff for optional `/spec-guard` after completion.",
  ];
  const planStrings = ["a known issue; `/spec-guard` checks it after the build closes `complete` (see spec-guard)."];
  assert.equal(count(ralph), ralphStrings.reduce((n, s) => n + count(s), 0), "every spec-guard occurrence in spec-ralph sits in a pinned string");
  assert.equal(count(ralplan), planStrings.reduce((n, s) => n + count(s), 0), "every spec-guard occurrence in spec-ralplan sits in the pinned string");
  for (const s of ralphStrings) assert.ok(ralph.includes(s), `spec-ralph keeps the pinned string verbatim: ${s}`);
  for (const s of planStrings) assert.ok(ralplan.includes(s), `spec-ralplan keeps the pinned string verbatim: ${s}`);

  const baseFlow = execFileSync("git", ["show", `${BASE}:plugins/spec-workflow/skills/spec-flow/SKILL.md`], { encoding: "utf8", cwd: ROOT, maxBuffer: 256 * 1024 * 1024 });
  const OLD = "to `guard blocked <date> (last pass <date>)`; any other Status stays as it was)";
  const NEW = "to `guard blocked <date> (last pass <date>)`, and a recheck whose covered code changed writes `guard stale <date> (last pass <date>)` on an entry whose Status is `guarded`, `guard blocked` or `guard stale`; any other Status stays as it was)";
  const baseLines = baseFlow.split("\n").filter((l) => /guard/i.test(l));
  const nowLines = FLOW.split("\n").filter((l) => /guard/i.test(l));
  const expected = baseLines.map((l) => l.replace(OLD, NEW));
  assert.deepEqual(nowLines, expected, "the spec-flow guard lines are the base's, with only the one stated substitution");
});

test("P-7.5 the guard skill says the stage is optional and never runs from a build", () => {
  const lines = sentences(visible(GUARD_SKILL));
  assert.ok(lines.some((s) => s.includes("optional")), "a sentence says the stage is optional");
  assert.ok(lines.some((s) => /\bnever\b/.test(s) && /\bbuild\b/.test(s)), "a sentence with never and build says when Spec Guard runs");
});

test("the guard skill's visible text names every label the recorder prints", () => {
  const text = visible(GUARD_SKILL);
  // the Disposition forms, dispositionOf in guard-record.mjs
  for (const needle of [
    "`verification drift; next: /spec-guard <slug> --maintain`",
    "`product defect; next: fix spec <slug>-ki-<n> through /spec-flow`",
    "Disposition is `none`",
    // the three lines under `- Evidence classes:`, checkerClass, replayClass and the verifier line
    "`model checked`",
    "`model checked (coverage: none declared; drift not detected)`",
    "`violated`",
    "`blocked`",
    "`stale`",
    "`not run`",
    "`empirically tested (no violation reproduced at <commit>)`",
    "`violated (reproduced at <commit>)`",
    "`inconclusive (<reason>)`",
    "`unavailable (no implementation verifier configured)`",
    // the Status forms, nextStatus in guard-record.mjs
    "`guarded <date>`",
    "`guard failed <date>: <fix slug>`",
    BLOCKED_STATUS,
    STALE_STATUS,
    // the Current result words, renderSection in guard-record.mjs
    "result `pass`",
    "result `failed`",
    "result `blocked`",
    "result `stale`",
  ]) {
    assert.ok(text.includes(needle), `the visible skill text names the recorder label ${needle}`);
  }
  // the operator summary gives an instruction for every outcome the recorder can produce (the "Result of an
  // attempt (exit code)" list in guard-record.mjs), each named in backticks with its exit code
  const after = text.split(/^## After the results\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  const summaryLine = after.split("\n").find((l) => l.includes("Show the operator one line per entry")) ?? "";
  assert.ok(summaryLine, "the After the results list shows the operator one line per entry");
  for (const [outcome, exit] of [
    ["pass", "exit 0"],
    ["failed", "exit 1"],
    ["blocked", "exit 2"],
    ["stale", "exit 4"],
    ["refused", "exit 3"],
    ["not recorded", "exit 2"],
  ]) {
    assert.ok(summaryLine.includes(`\`${outcome}\` (${exit}`), `the operator summary instructs on ${outcome} (${exit}): ${summaryLine}`);
  }
  // every sentence that names the stale Status form carries its condition (nextStatus in guard-record.mjs):
  // which Statuses it replaces and that any other Status stays as it was
  const staleSentences = sentences(text).filter((s) => s.includes(STALE_STATUS));
  assert.ok(staleSentences.length > 0, "a visible sentence names the stale Status form");
  for (const s of staleSentences) {
    assert.ok(s.includes("`guarded <date>`") && s.includes(BLOCKED_STATUS), `the stale Status sentence names the Statuses it replaces: ${s}`);
    assert.ok(s.includes("any other Status stays as it was"), `the stale Status sentence carries its condition: ${s}`);
  }
});

test("the skill quotes the recorder's outcome and Status definitions word for word", () => {
  const codeLines = read(TD, "../../skills/spec-guard/scripts/guard-record.mjs").split("\n");
  const start = codeLines.findIndex((l) => l.includes("Result of an attempt (exit code)"));
  const end = codeLines.findIndex((l) => l.includes("A recording writes ahead"));
  assert.ok(start >= 0 && end > start, "guard-record.mjs states the result of an attempt");
  const statusEnd = codeLines.findIndex((l) => l.includes("export function nextStatus"));
  assert.ok(statusEnd > 0, "guard-record.mjs defines nextStatus");
  const statusComment = [];
  for (let i = statusEnd - 1; i >= 0 && /^\/\//.test(codeLines[i]); i--) statusComment.unshift(codeLines[i]);
  assert.ok(statusComment.length > 0, "the comment above nextStatus exists");
  // word-for-word up to whitespace and code spans: the comment marks, the column alignment and the backticks do not count
  const norm = (s) => s.replace(/`/g, "").replace(/\s+/g, " ").trim();
  const outcomes = norm(codeLines.slice(start, end).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  const statuses = norm(statusComment.map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  const skill = norm(visible(GUARD_SKILL));
  assert.ok(skill.includes(outcomes), `the skill quotes the outcome block word for word: ${outcomes}`);
  assert.ok(skill.includes(statuses), `the skill quotes the Status block word for word: ${statuses}`);
});

test("the maintenance instructions carry the method's and the maintainer's own conditions", () => {
  // folded comparison: the quotes sit mid-sentence in the skill, so capitalization and code spans do not count
  const fold = (s) => s.replace(/`/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const method = fold(visible(METHOD));
  const script = fold(read(TD, "../../skills/spec-guard/scripts/guard-maintain.mjs").split("\n").slice(0, 40).map((l) => l.replace(/^\/\/\s?/, "")).join("\n"));
  const recheck = visible(GUARD_SKILL).split("\n").find((l) => l.startsWith("- **Recheck**"));
  const maintain = visible(GUARD_SKILL).split("\n").find((l) => l.startsWith("- **Maintain**"));
  assert.ok(recheck && maintain, "the skill documents the recheck and maintain modes");

  // the exclusion rule is property-checks.md's own sentence, carried verbatim; a hit that IS a writer of the
  // guarded state is a finding to cover, never an exclusion (review R-5)
  const exclusion = "a hit that is not a writer of this rule goes in excluded_writers with its exact line text and a non-blank reason";
  assert.ok(method.includes(exclusion), "the method states the exclusion rule");
  assert.ok(fold(maintain).includes(exclusion), "the maintain sentence carries the method's exclusion rule verbatim");
  assert.doesNotMatch(maintain, /a new writer is listed in `excluded_writers`/, "the maintain mode excludes no newly detected writer by default");
  assert.ok(/a hit that is a writer of this rule/.test(maintain) && /must be covered, not excluded/.test(maintain), "a writer of the guarded state is a finding to cover, not an exclusion");
  // the unlocated, changed-range and resync conditions are property-checks.md's own sentences
  for (const fragment of [
    "an item the report cannot find anywhere (unlocated) is removed from items and re-added as pending at its new location",
    "a changed item's range is restated in head_lines first",
    "rewrites Coverage.json to the code at HEAD",
  ]) {
    assert.ok(method.includes(fold(fragment)), `the method states: ${fragment}`);
    assert.ok(fold(maintain).includes(fold(fragment)), `the maintain sentence quotes the method verbatim: ${fragment}`);
  }
  // the recheck selection and the resync refusal are guard-maintain.mjs's own words
  const selection = "with an attempt whose result.json has a non-null coverage";
  const refusal = "while the report has an unlocated or new writer line or a changed item without head_lines";
  assert.ok(script.includes(selection), "guard-maintain.mjs states the recheck selection");
  assert.ok(fold(recheck).includes(selection), "the recheck sentence quotes the entries command verbatim");
  assert.ok(script.includes(refusal), "guard-maintain.mjs states the resync refusal");
  assert.ok(fold(maintain).includes(refusal), "the maintain sentence quotes the resync refusal verbatim");

  // the blocked Status cell states nextStatus's current-Status condition (guard-record.mjs): only a Status
  // starting with `guarded ` is demoted; any other Status stays as it was (review N-1)
  const blockedRow = visible(GUARD_SKILL).split("\n").find((l) => /^\| blocked:/.test(l));
  assert.ok(blockedRow, "the result table has a blocked row");
  const statusCell = blockedRow.split("|").map((c) => c.trim())[4];
  assert.ok(statusCell.includes(BLOCKED_STATUS), "the blocked row names the blocked Status");
  assert.ok(statusCell.includes("Status starting with `guarded `"), "the blocked Status names the Status it demotes");
  assert.ok(statusCell.includes("the date of the latest pass in the attempts, or else the date in that Status"), "the blocked row states where the last pass comes from");
  assert.ok(statusCell.includes("else unchanged"), "the blocked row leaves any other Status unchanged");
  assert.doesNotMatch(statusCell, /after a pass/, "a pass is not a precondition of the blocked Status");
});

test("the method's review rule states the recorder's whole Code lookup, fallback included", () => {
  // guard-record.mjs validateReview: the Code file is read with git cat-file blob at each repo's own bound
  // head, the preferred repo first and then every other repo of the revision in order; a row is invalid when
  // no repo has the file or the line is past the end of the file in the first repo that has it; a row needs
  // at least five cells and surplus cells are joined into the Note with "|" (cellsOf splits on unescaped
  // pipes, so an escaped \| inside a cell is part of that cell)
  const code = read(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
  for (const fragment of [
    "const ordered = preferred ? [preferred, ...repos.filter((r) => r !== preferred)] : repos;",
    "cat-file", "blob", "`${r.build_head}:${file}`",
    "if (!found) return invalid(`row ${i} ${file} is not in",
    "is past the end of ${file} at",
    "has ${cells.length} cells, not 5",
    "const note = rest.join(\"|\").trim();",
    "the cells of a Markdown table row, split on unescaped pipes",
  ]) {
    assert.ok(code.includes(fragment), `guard-record.mjs states the recorder side: ${fragment}`);
  }
  // the method page states the same rule, as the recorder applies it, in one place
  const method = visible(METHOD).split(/^## Counterexample review\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  const fold = (s) => s.replace(/`/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const flat = fold(method);
  for (const fragment of [
    "the table has the columns step, action, code, verdict, note, and a row needs at least the five cells",
    "fewer is invalid",
    "whatever follows the fourth cell is joined into the note with |",
    "a \\| inside a cell is a literal | of that cell",
    "the step cell is the row's 1-based number and the action cell is the action name the trace names",
    "a code cell is a repo-relative path:line, with no leading slash and no empty or .. segment",
    "the file is tried with git cat-file blob at the repo's bound head (the revision's build_head)",
    "the preferred repo first, then searched in each of the other repositories of the revision in order",
    "the preferred repo is the replay's repo alias, else repo, else the run's first repo",
    "a row is invalid when no repo has the file, or when the line is past the end of the file in the first repo that has it",
  ]) {
    assert.ok(flat.includes(fold(fragment)), `the method states the recorder's rule: ${fragment}`);
  }
});

test("the method's registry rule states the maintainer's whole item validation, pending included", () => {
  // guard-maintain.mjs validateItems and validate: an ordinary item's lines at synced; a pending item
  // (added for a resync) at HEAD with its own lines and never a head_lines; a restated head_lines range at
  // HEAD; an excluded writer's path a regular file at HEAD; a pending item a finding of the report. The
  // exclusion's outcome is not decided here: the reason flows to guard-record.mjs's outcome ladder, which
  // blocks the attempt (a broken input is never stale)
  const code = read(TD, "../../skills/spec-guard/scripts/guard-maintain.mjs");
  for (const fragment of [
    "added for a resync: validated at HEAD with its own lines",
    "a restated range is validated at HEAD like a pending item: its definition must be there, never reported unlocated",
    "a writer exclusion names a line of the HEAD scan: its (canonical) path must be a regular file at that HEAD",
    "is pending and has head_lines; a pending item's lines are at HEAD",
    "lines.push(`pending ${i.symbol} ${i.head_path}:${i.head_line}`)",
  ]) {
    assert.ok(code.includes(fragment), `guard-maintain.mjs states the maintainer side: ${fragment}`);
  }
  const method = visible(METHOD).split(/^## Coverage\.json\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  const fold = (s) => s.replace(/`/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const flat = fold(method);
  for (const fragment of [
    "an ordinary item's lines is [first, last] at synced",
    "an item marked pending, one re-added for a resync at its new location, is validated with its own lines at head",
    "a pending item carries no head_lines",
    "a changed item's restated range in head_lines is validated at head the same way",
    "an exclusion names a line of the head scan, so its path must be a regular file at head",
    "a path that is missing there is a validation reason: the attempt is blocked, never stale",
    "a registry that cannot be read or validated is a broken input, and the attempt is blocked",
    "it counts as reproduced when it exits reproduces_exit (default 1) and printed replay: reproduced",
    "the pending marker is itself a finding of the report, so the guard stays stale until the next resync clears it",
  ]) {
    assert.ok(flat.includes(fold(fragment)), `the method states the maintainer's rule: ${fragment}`);
  }
});

test("the outcome ladder is stated once in the skill and the method, in the recorder's own order", () => {
  // the ladder is computed in one place, guard-record.mjs: a validation reason blocks; only a clean run with
  // a drift finding is stale; an unpinned checker or a NOT CHECKED run blocks; otherwise the checker decides
  const code = read(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
  for (const fragment of [
    "reason = blockedBefore ?? model.reason ?? coverage.reason ?? null;",
    "outcome = \"stale\";",
    "reason = reason ?? propertyReason ?? revision.reason ?? consistency;",
    "reason = \"unpinned checker\";",
    "if (!reason && parsed.outcome === \"NOT CHECKED\") reason = parsed.reason || \"NOT CHECKED\";",
    "outcome = reason ? \"blocked\" : parsed.outcome === \"holds\" ? \"pass\" : \"failed\";",
  ]) {
    assert.ok(code.includes(fragment), `guard-record.mjs computes the ladder: ${fragment}`);
  }
  const rungs = [
    "a reason from any earlier validation (the model, `Coverage.json`, the property, the revision record, consistency, a missing or unreadable file) makes the attempt `blocked`, exit 2",
    "only when every validation passed and the drift report has a finding is the attempt `stale`, exit 4",
    "an unpinned checker or a runner that printed `NOT CHECKED` makes it `blocked`",
    "otherwise the checker's result decides, `holds` is `pass` and `VIOLATED` is `failed`",
    "Stale is never the outcome of a broken input: a broken input is `blocked`",
  ];
  const fold = (s) => s.replace(/`/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  for (const [name, text] of [["the skill", visible(GUARD_SKILL)], ["the method", visible(METHOD)]]) {
    const flat = fold(text);
    for (const rung of rungs) assert.ok(flat.includes(fold(rung)), `${name} states the ladder rung: ${rung}`);
    assert.equal(flat.split("decides the outcome in one place, in this order").length - 1, 1, `${name} states the ladder in one place`);
  }
});

test("the method's outcome lists are the recorder's own, read back from the scripts", () => {
  // the rule: the stale list is the drift report's findings and nothing else; the blocked list is what
  // returns a reason from coverageState (locateRange and validateItems included) and nothing else. Both
  // lists are pinned here by reading the scripts, so a later change to either fails this test.
  const maintain = read(TD, "../../skills/spec-guard/scripts/guard-maintain.mjs");
  const record = read(TD, "../../skills/spec-guard/scripts/guard-record.mjs");
  const blocked = visible(METHOD).split("\n").find((l) => l.startsWith("- **blocked**:"));
  const stale = visible(METHOD).split("\n").find((l) => l.startsWith("- **stale**:"));
  assert.ok(blocked && stale, "the method states the blocked and stale outcomes");
  const fold = (s) => s.replace(/`/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const flatBlocked = fold(blocked);
  const flatStale = fold(stale);

  // every reason coverageState can return, exactly as the script states them, in file order: an added,
  // removed or reworded reason fails this list
  const region = maintain.slice(maintain.indexOf("function locateRange"), maintain.indexOf("// ---- driftReport ----"));
  const reasons = [...region.matchAll(/return \{ reason: (.+?) \};/g)].map((m) => fold(m[1]));
  assert.deepEqual(reasons, [
    "coverage.json item ${it.symbol}: ${file} not found at ${r8}",
    "coverage.json item ${it.symbol}: definition not found in ${file} at ${r8}",
    "coverage.json item ${it.symbol}: definition is at line ${at}, not ${range[0]}, at ${r8}",
    "coverage.json item ${it.symbol}: lines ${range[0]}-${range[1]} end past the last line of ${file} (${filelines.length}) at ${r8}",
    "v.reason",
    "synced.reason",
    "rn.reason",
    "head.reason",
    "coverage.json excluded_writers ${i}: ${x.path} not found at ${c.head.slice(0, 8)}",
    "\"coverage head must map repo aliases to revisions\"",
    "checked.reason",
    "coverage.json repos.${alias} has no repo path",
    "coverage.json repos.${alias}.synced ${s8} is not a commit of ${alias}",
    "coverage.json repos.${alias}: head is not a revision",
    "coverage.json repos.${alias}: head ${headrev.slice(0, 8)} is not a commit of ${alias}",
    "v.reason",
    "scan.reason",
  ], "coverageState's reason returns are the documented set");
  // the recorder's own coverage reads around coverageState reach the blocked attempt too
  for (const fragment of [
    "`Coverage.json cannot be read: ", "Coverage.json is not valid JSON", "inexactInteger",
    "plain decimal integer", "Coverage.json cannot be evaluated: ", "is missing from the object store",
  ]) {
    const inScript = maintain.includes(fragment) || record.includes(fragment);
    assert.ok(inScript, `a guard script states the coverage read: ${fragment}`);
  }

  // each distinct blocked condition is named in the blocked bullet, in the recorder's own words
  const conditions = [
    ["${file} not found at ${r8}`", "the item's file not found there"],
    ["definition not found in ${file} at ${r8}`", "the definition not found in the file"],
    ["definition is at line ${at}, not ${range[0]}", "the definition not on the range's first line"],
    ["end past the last line of ${file}", "the range ending past the file's last line"],
    ["if (v.reason) return { reason: v.reason };", "a pending item's `lines` at HEAD"],
    ["if (synced.reason) return { reason: synced.reason };", "an ordinary item's `lines` at `synced`"],
    ["if (head.reason) return { reason: head.reason };", "a restated `head_lines` at HEAD"],
    ["if (rn.reason) return { reason: rn.reason };", "a rename lookup that cannot diff"],
    ["excluded_writers ${i}: ${x.path} not found at", "an `excluded_writers` entry whose `path` is not a regular file at HEAD"],
    ["coverage head must map repo aliases to revisions", "a coverage head that does not map repo aliases to revisions"],
    ["if (checked.reason) return { reason: checked.reason };", "is not a valid registry"],
    ["has no repo path", "a repo alias with no repo path"],
    [".synced ${s8} is not a commit of ${alias}", "a `synced` that is not a commit of its repo"],
    [": HEAD is not a revision", "a head that is not a revision"],
    ["is missing from the object store", "a scan that cannot read a file from the object store"],
    ["Coverage.json cannot be evaluated: ", "cannot be evaluated"],
    ["`Coverage.json cannot be read: ", "cannot be read"],
    ["Coverage.json is not valid JSON", "is not valid JSON"],
    ["plain decimal integer", "an integer field that is not a plain decimal integer"],
    ["`Coverage.json repos.${alias}: HEAD ${headRev.slice(0, 8)} is not a commit of", "not a commit of its repo"],
  ];
  for (const [src, doc] of conditions) {
    assert.ok(maintain.includes(src) || record.includes(src), `a guard script states the reason: ${src}`);
    assert.ok(flatBlocked.includes(fold(doc)), `the blocked bullet names the coverage reason: ${doc}`);
  }
  // the one defect this pins both ways (R-11): unlocated is a finding of the drift report, never a reason
  assert.ok(flatStale.includes(fold("an ordinary item whose definition and `synced` body are found nowhere at HEAD (`unlocated`: its range validated at `synced`, so this is drift, not a broken input)")), "the stale bullet states the unlocated finding with its condition");
  assert.ok(!/unlocated|cannot be located/.test(flatBlocked), "the blocked bullet lists no unlocated item");
  const blockedRow = visible(GUARD_SKILL).split("\n").find((l) => /^\| blocked:/.test(l));
  assert.ok(blockedRow, "the skill has a blocked row");
  assert.ok(!/unlocated|cannot be located/.test(fold(blockedRow)), "the skill's blocked row lists no unlocated item");

  // the stale list is the drift report's push lines and nothing else, in file order
  const driftRegion = maintain.slice(maintain.indexOf("export function driftReport"), maintain.indexOf("return { lines, findings"));
  const pushed = [...driftRegion.matchAll(/lines\.push\(`([^`$]+?) \$\{/g)].map((m) => fold(m[1]));
  assert.deepEqual(pushed, ["renamed", "moved", "unlocated", "renamed", "changed", "pending", "new writer"], "the drift report's findings are the documented set");
  for (const [word, doc] of [
    ["changed", "a range whose content changed at head (`changed`"],
    ["moved", "a definition that moved with its `synced` body intact (`moved`"],
    ["renamed", "an item whose path was renamed since `synced` (`renamed`"],
    ["unlocated", "(`unlocated`"],
    ["pending", "a `pending` item still in the registry"],
    ["new writer", "a `new writer` hit outside every covered range and not excluded"],
  ]) {
    assert.ok(flatStale.includes(fold(doc)), `the stale bullet names the drift finding ${word}: ${doc}`);
  }
});
