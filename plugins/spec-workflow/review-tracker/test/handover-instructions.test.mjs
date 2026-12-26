import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { PLUGIN_ROOT, REPO_ROOT, setupTestEnv } from "./helpers/env.mjs";

const env = setupTestEnv("rt-handover-instructions-");
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const { visibleLines } = await import("../server/impl.mjs");

const FIXED_IN = "0.46.1";
const FIXED_ISSUES = ["KI-4", "KI-5", "KI-6", "KI-35"];
const LOST_TEST_CASES = {
  "a done task": /in favour of a task that is already done/i,
  "a held lane": /in favour of a task whose lane is held/i,
  "a lane under its last review": /in favour of a task whose lane waits for its review/i,
};
const AVOID_THE_CALL = /\b(?:do not|don't|never|avoid)\b[^.]*\bclos(?:e|ing) a task\b[^.]*\bway/i;

const readText = (...parts) => fs.readFileSync(path.join(...parts), "utf8");
const readJson = (...parts) => JSON.parse(readText(...parts));
const visible = (...parts) => visibleLines(readText(...parts).split("\n"));
const cellsOf = (line) => line.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim());

function section(lines, heading) {
  const from = lines.findIndex((line) => line.startsWith(heading));
  assert.notEqual(from, -1, `no heading ${heading}`);
  const sameOrHigherHeading = new RegExp(`^#{1,${heading.indexOf(" ")}} `);
  const length = lines.slice(from + 1).findIndex((line) => sameOrHigherHeading.test(line));
  return lines.slice(from + 1, length === -1 ? undefined : from + 1 + length);
}

function onlyLine(lines, pattern) {
  const found = lines.filter((line) => pattern.test(line));
  assert.equal(found.length, 1, `${found.length} lines match ${pattern}`);
  return found[0];
}

const ralphSkill = visible(PLUGIN_ROOT, "skills", "spec-ralph", "SKILL.md");
const releases = visible(PLUGIN_ROOT, "README.md");

for (const file of ["SKILL.md", "property-checks.md"]) {
  test(`P-7.1 ${file} of spec-guard no longer describes the lost test as an open defect`, () => {
    const text = visible(PLUGIN_ROOT, "skills", "spec-guard", file).join("\n");
    assert.doesNotMatch(text, /known defect beside KI-14/i);
    for (const [name, described] of Object.entries(LOST_TEST_CASES)) assert.doesNotMatch(text, described, name);
    assert.doesNotMatch(text, AVOID_THE_CALL);
  });
}

test("P-7.1 the spec-ralph skill names each receiver that is refused an open test, and a way out for each", () => {
  const rows = section(ralphSkill, "### Resolving tasks that will not run").filter((line) => line.startsWith("|")).map(cellsOf);
  const waysOut = (receiver) => {
    const found = rows.filter(([first]) => receiver.test(first));
    assert.equal(found.length, 1, `${found.length} rows match ${receiver}`);
    return found[0].at(-1);
  };
  for (const way of ["`on_base`", "`waived`", "open task"]) assert.ok(waysOut(/^done$/).includes(way), way);
  assert.ok(waysOut(/lane is `held`/).includes("`answer_plan_hold`"));
  assert.ok(waysOut(/workspace build.*`running`/).includes("`record_lane_iteration`"));
  assert.ok(waysOut(/workspace build.*`interrupted`/).includes("`assign_lane_iteration`"));
  const underReview = waysOut(/workspace build.*`attesting`/);
  for (const way of ["`record_lane_attest`", "`reset_lane`"]) assert.ok(underReview.includes(way), way);
});

test("P-7.1 the spec-ralph skill says that an agreed check has to fail once, before the first try", () => {
  const rule = onlyLine(ralphSkill, /pass `review_rule` to `assign_lane_iteration`/);
  assert.match(rule, /has to fail once[^.]*before the executor of the first try/);
});

test("P-7.1 the README names the release that fixed the defect and no longer tells the reader to avoid the call", () => {
  const entry = onlyLine(section(releases, "## 0.46.0 "), /\*\*Known defect/);
  assert.ok(entry.startsWith(`- **Known defect, fixed in ${FIXED_IN}.**`), entry.slice(0, 80));
  assert.doesNotMatch(entry, AVOID_THE_CALL);
  assert.doesNotMatch(entry, /until it is fixed/i);
});

test("P-7.2 KI-4, KI-5, KI-6 and KI-35, and no other row, are fixed by handover-fixes", () => {
  const rows = readText(REPO_ROOT, ".claude", "specs", "pdd-trace-replay.known-issues.md")
    .split("\n").filter((line) => /^\| KI-\d+ \|/.test(line)).map(cellsOf);
  const fixed = rows.filter((cells) => cells.at(-1).includes("handover-fixes"));
  assert.deepEqual(fixed.map(([id]) => id), FIXED_ISSUES);
  for (const cells of fixed) assert.match(cells.at(-1), /^fixed by handover-fixes on \d{4}-\d{2}-\d{2}$/, cells[0]);
});

test("P-7.2 the release that fixed the defect has notes, and the newest notes name the versions that ship", async () => {
  const headings = releases.filter((line) => /^## \d/.test(line));
  assert.equal(headings.filter((line) => line.startsWith(`## ${FIXED_IN} `)).length, 1);
  const [, plugin, tracker] = headings[0].match(/^## (\S+) .*\(review-tracker (\S+)\)$/);
  const manifests = ["", ".claude-plugin", ".codex-plugin", ".antigravity-plugin"];
  assert.deepEqual(manifests.map((dir) => readJson(PLUGIN_ROOT, dir, "plugin.json").version), manifests.map(() => plugin));
  const entry = readJson(REPO_ROOT, ".claude-plugin", "marketplace.json").plugins.find(({ name }) => name === "spec-workflow");
  assert.equal(entry.version, plugin);
  assert.ok(entry.description.includes(`(tracker ${tracker})`), entry.description);
  assert.equal((await tools.list_runs.run({})).server_version, tracker);
});
