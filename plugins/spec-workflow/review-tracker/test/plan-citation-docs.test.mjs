import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { PLUGIN_ROOT, REPO_ROOT, TRACKER_ROOT, cleanChildEnv, initGitRepo, setupTestEnv } from "./helpers/env.mjs";

const origNodeTestContext = process.env.NODE_TEST_CONTEXT;
const env = setupTestEnv("rt-plan-citation-docs-");
// Node reads NODE_TEST_CONTEXT when registering the first hook or test; keep the runner's value.
if (origNodeTestContext !== undefined) process.env.NODE_TEST_CONTEXT = origNodeTestContext;
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const { visibleLines } = await import("../server/impl.mjs");

const VERDICT_RULE = "In a plan review, a fix for a finding with no pin is judged from the plan text too: FIXED, PARTIAL and NOT-FIXED each cite a line of the plan as it stands now (`plan:<line>`) and need no receipt.";
const ADOPTION_RULE = "A finding recorded with `coverage: true` can be adopted on such a citation; a finding about how code behaves still needs a receipt or a pin.";
const RECEIPT_EXCEPTION = "In a plan review, a fix verdict on a finding with no pin and the adoption of a finding marked `coverage: true` take a plan line (`plan:<line>`) and no receipt.";
const FIXED_BY = "fixed by rattle-s6-tracker-fixes (0.44.0 / 1.44.0)";
const SKILL_MINIMUM = "1.53.0";
const OPEN_ITEMS = [
  "a try that ends normally can leave a hidden process",
  "a builder whose runner was killed goes on running",
  "can end an unrelated process that has the same inherited tag",
  "can end an unrelated process that got a recorded process id",
];

const readText = (...parts) => fs.readFileSync(path.join(...parts), "utf8");
const readJson = (...parts) => JSON.parse(readText(...parts));
const visible = (...parts) => visibleLines(readText(...parts).split("\n"));
const includes = (text, sentence) => assert.ok(text.includes(sentence), `missing: ${sentence}`);
const excludes = (text, sentence) => assert.ok(!text.includes(sentence), `still there: ${sentence}`);

const skill = visible(PLUGIN_ROOT, "skills", "spec-ralplan", "SKILL.md");
const trackerReadme = visible(TRACKER_ROOT, "README.md").join("\n");

function section(lines, heading) {
  const from = lines.indexOf(heading);
  assert.notEqual(from, -1, `no heading ${heading}`);
  const sameOrHigherHeading = new RegExp(`^#{1,${heading.indexOf(" ")}} `);
  const length = lines.slice(from + 1).findIndex((line) => sameOrHigherHeading.test(line));
  return lines.slice(from + 1, length === -1 ? undefined : from + 1 + length);
}

function numberedStep(lines, n) {
  const from = lines.findIndex((line) => line.startsWith(`${n}. `));
  assert.notEqual(from, -1, `no step ${n}`);
  const length = lines.slice(from + 1).findIndex((line) => /^\d+\. /.test(line));
  return lines.slice(from, length === -1 ? undefined : from + 1 + length).join("\n");
}

function onlyLine(lines, matches) {
  const found = lines.filter(matches);
  assert.equal(found.length, 1);
  return found[0];
}

test("P-7.1 the skill states the plan-line rule where fixes are judged and findings are adopted", () => {
  const evidence = section(skill, "## Local deployment evidence").join("\n");
  const attestStep = numberedStep(section(skill, "### Combo and adversary"), 6);
  for (const text of [evidence, attestStep]) {
    includes(text, VERDICT_RULE);
    includes(text, ADOPTION_RULE);
  }
});

test("P-7.1 every passage of the skill that asks for a receipt first names the exception", () => {
  const receiptFirst = skill.filter((line) => line.includes("**Receipt first on a runtime run.**"));
  assert.equal(receiptFirst.length, 2);
  const passages = [
    ...receiptFirst,
    onlyLine(skill, (line) => line.startsWith("Open findings as hypotheses")),
    numberedStep(section(skill, "### Combo and adversary"), 3),
  ];
  for (const passage of passages) includes(passage, RECEIPT_EXCEPTION);
});

test("P-7.1 the skill limits the replay of the adoption receipt to a FIXED that cites a receipt", () => {
  const twoSided = onlyLine(skill, (line) => line.startsWith("**Two-sided adoption checks.**"));
  includes(twoSided, "A FIXED verdict that cites a receipt instead of a plan line replays the adoption receipt");
  excludes(twoSided, "For a finding adopted on a receipt, not for one bound to a plan pin");
});

test("P-7.1 the tracker README states the plan-line rule and no longer the old one", () => {
  for (const sentence of [
    VERDICT_RULE,
    ADOPTION_RULE,
    "A FIXED by citation says that the plan as it stands answers the finding. It does not make the build verify a behaviour; only a pin does.",
    "It counts while the cited lines stand: when a later plan revision edits or removes one, the finding needs a new verdict; a change elsewhere in the plan is not noticed.",
    "a FIXED attestation that cites a receipt replays it",
  ]) includes(trackerReadme, sentence);
  excludes(trackerReadme, "Findings without a pin keep their receipt rules");
  excludes(trackerReadme, "a FIXED attestation replays it");
});

test("P-7.1 the attest tool says what a plan-line verdict needs", () => {
  const { description } = tools.attest;
  includes(description, "In a plan review, FIXED, PARTIAL and NOT-FIXED on a finding with no pin cite plan:<line>, need no receipt, and need snapshot = the sha256 of the plan the lane read.");
  includes(description, "a FIXED that cites a receipt cites a replay");
  excludes(description, "On a runtime run FIXED cites a replay");
});

test("P-7.2 the five known issues, and no other row of their files, name this spec as their fix", () => {
  const fixedHere = (spec) => readText(REPO_ROOT, ".claude", "specs", `${spec}.known-issues.md`)
    .split("\n")
    .filter((line) => /^\| KI-\d+ \|/.test(line))
    .map((line) => line.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim()))
    .filter((cells) => cells.at(-1).includes("rattle-s6-tracker-fixes"))
    .map((cells) => [cells[0], cells.at(-1)]);
  assert.deepEqual(fixedHere("rattle-s5-tracker-fixes"), [["KI-6", FIXED_BY], ["KI-7", FIXED_BY], ["KI-8", FIXED_BY]]);
  assert.deepEqual(fixedHere("reference-oracle"), [["KI-28", FIXED_BY]]);
  assert.deepEqual(fixedHere("acceptance-contracts"), [["KI-12", FIXED_BY]]);
});

test("P-14.1 the manifests, the marketplace entry, the server, the release notes and the skills agree on the version", async () => {
  for (const dir of ["", ".claude-plugin", ".codex-plugin", ".antigravity-plugin"]) {
    assert.equal(readJson(PLUGIN_ROOT, dir, "plugin.json").version, "0.54.1", dir || "plugin root");
  }
  const entry = readJson(REPO_ROOT, ".claude-plugin", "marketplace.json").plugins.find((plugin) => plugin.name === "spec-workflow");
  assert.equal(entry.version, "0.54.1");
  includes(entry.description, "(tracker 1.53.1)");
  const { server_version } = await tools.list_runs.run({});
  assert.equal(server_version, "1.53.1");
  assert.equal(readJson(TRACKER_ROOT, "server", "package.json").version, server_version);
  const lock = readJson(TRACKER_ROOT, "server", "package-lock.json");
  assert.deepEqual([lock.version, lock.packages[""].version], [server_version, server_version]);
  const releases = visible(PLUGIN_ROOT, "README.md").filter((line) => /^## \d/.test(line));
  assert.match(releases[0], /^## 0\.54\.1 .*\(review-tracker 1\.53\.1\)$/);
  assert.match(releases[1], /^## 0\.54\.0 /);
  for (const name of ["spec-ralplan", "spec-ralph", "spec-flow"]) {
    const minimums = readText(PLUGIN_ROOT, "skills", name, "SKILL.md").match(/\b1\.5\d\.\d+/g);
    assert.deepEqual([...new Set(minimums)], [SKILL_MINIMUM], name);
  }
});

test("P-14.1 each of the three skills asks for the version and the effect_surface capability before it creates a run", async () => {
  const { capabilities } = await tools.list_runs.run({});
  for (const capability of ["effect_surface", "reachable_tests"]) assert.ok(capabilities.includes(capability), capability);
  for (const [name, preflight] of [
    ["spec-ralplan", /`capabilities` is missing [^.]*`"effect_surface"`[^.]*, do not call `create_run`/],
    ["spec-ralph", /`capabilities` is missing [^.]*`"effect_surface"`[^.]*, do not call `create_impl_run`/],
    ["spec-flow", /`capabilities` must include [^.]*`"effect_surface"`/],
  ]) {
    const text = readText(PLUGIN_ROOT, "skills", name, "SKILL.md");
    includes(text, `min_server_version: "${SKILL_MINIMUM}"`);
    assert.match(text, preflight, name);
  }
});

test("P-4.1 the 0.54.1 release notes and the known issues name the four open items", () => {
  const readme = visible(PLUGIN_ROOT, "README.md");
  const notes = section(readme, readme.find((line) => line.startsWith("## 0.54.1 "))).join("\n");
  const knownIssues = section(visible(TRACKER_ROOT, "KNOWN-ISSUES.md"), "## A new worktree for a new try (tracker 1.53.1)").join("\n");
  for (const item of OPEN_ITEMS) {
    includes(notes, item);
    includes(knownIssues, item);
  }
  includes(notes, "`reset_lane`");
});

const SPECS = path.join(".claude", "specs");
const GUARDS = [
  ...["KI-2", "KI-14", "KI-20"].map((id) => path.join(SPECS, "monotonic-gate-convergence.guards", id)),
  path.join(SPECS, "build-close-fixes.guards", "KI-2"),
];

function driftReport(repo, guard) {
  const script = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts", "guard-maintain.mjs");
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, "report", path.join(repo, guard), "--repo", `repo=${repo}`], {
    env: cleanChildEnv(), encoding: "utf8",
  });
  return { status, output: `${stdout}${stderr}` };
}

function isGitCheckout(dir) {
  const { status, stdout } = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { env: cleanChildEnv(), encoding: "utf8" });
  return status === 0 && fs.realpathSync(stdout.trim()) === fs.realpathSync(dir);
}

test("P-14.1 the four guards bound to the tracker's code have no drift", () => {
  const noDrift = { status: 0, output: "drift: 0 finding(s)\n" };
  if (isGitCheckout(REPO_ROOT)) {
    for (const guard of GUARDS) assert.deepEqual(driftReport(REPO_ROOT, guard), noDrift, guard);
  }

  const repo = initGitRepo(path.join(env.root, "tree"));
  for (const part of ["plugins", ...GUARDS]) fs.cpSync(path.join(REPO_ROOT, part), path.join(repo.dir, part), { recursive: true });
  repo.git("add", "--force", "plugins", ".claude");
  repo.git("commit", "-qm", "this tree");
  for (const guard of GUARDS) {
    const file = path.join(repo.dir, guard, "Coverage.json");
    const coverage = readJson(file);
    coverage.repos.repo.synced = repo.head();
    fs.writeFileSync(file, JSON.stringify(coverage));
    assert.deepEqual(driftReport(repo.dir, guard), noDrift, guard);
  }
});

test("P-7.4 the server gains no dependency and the tests have no package of their own", () => {
  const dependencies = ["@typesafe-ai/sdk", "@xmldom/xmldom", "acorn", "ajv", "markdown-it", "picomatch", "sh-syntax", "yaml"];
  const manifest = readJson(TRACKER_ROOT, "server", "package.json");
  const locked = readJson(TRACKER_ROOT, "server", "package-lock.json").packages[""];
  assert.deepEqual(Object.keys(manifest.dependencies).sort(), dependencies);
  assert.deepEqual(locked.dependencies, manifest.dependencies);
  for (const kind of ["devDependencies", "optionalDependencies", "peerDependencies"]) {
    assert.equal(manifest[kind], undefined, kind);
    assert.equal(locked[kind], undefined, kind);
  }
  assert.equal(fs.existsSync(path.join(TRACKER_ROOT, "test", "package.json")), false);
});
