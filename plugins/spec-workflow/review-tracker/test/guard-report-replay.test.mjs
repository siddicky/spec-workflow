import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { cleanChildEnv, initGitRepo, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";
import { evidenceByClass } from "../server/evidence-report.mjs";
import { addResult, claimReplay } from "../../skills/spec-guard/scripts/replay-results.mjs";

const env = setupTestEnv("rt-guard-report-replay-");
after(env.cleanup);

const SCRIPTS = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts");
const RECORDER_PATH = "plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs";
const RECORDER_MODEL = path.resolve(PLUGIN_ROOT, "../../.claude/specs/guard-integrity.guards/KI-69");
const RUN_ID = "i-00000001-aaaa-4bbb-8ccc-000000000001";
const FIRST_REPLAY = "20261225T120000Z-001";
const SECOND_REPLAY = "20261225T120000Z-002";
const AGREES = "; the model agrees with the code (120 runs); mutation: not run";
const NOT_COMPARED = "; the model was not compared with the code at this commit; mutation: not run";
const disagreesIn = (id, replay) => `- ${id}: not checked: the model disagrees with the code; the model disagrees with the code (replay ${replay}); mutation: not run`;

const read = (file) => fs.readFileSync(file, "utf8");
const readJson = (file) => JSON.parse(read(file));
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const short = (sha) => sha.slice(0, 12);

const realJava = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, "java")).find((file) => fs.existsSync(file));
assert.ok(realJava, "there is no java");
const bin = path.join(env.root, "bin");
const checkerTmp = path.join(env.root, "checker-tmp");
fs.mkdirSync(bin);
fs.mkdirSync(checkerTmp);
fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh
[ "$1" = -version ] && exec "${realJava}" "$@"
own=$(mktemp -d "${checkerTmp}/run.XXXXXX") || exit 1
exec "${realJava}" "-Djava.io.tmpdir=$own" "$@"
`, { mode: 0o755 });

function runScript(name, args) {
  const childEnv = cleanChildEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}` });
  for (const variable of ["TLC_CMD", "TLC_FORCE_CONTAINER", "GUARD_RECORD_NOW"]) delete childEnv[variable];
  const done = spawnSync(process.execPath, [path.join(SCRIPTS, name), ...args], { cwd: env.root, encoding: "utf8", env: childEnv });
  assert.equal(done.status, 0, done.stdout + done.stderr);
  return done.stdout;
}

/** A build of `slug` that closed `complete`, with its tracker file and its report outside the repo. */
function closedBuild(name, { slug, specsDir, repos }) {
  const stateRoot = path.join(env.root, `${name}-state`);
  const trackerFile = path.join(stateRoot, "tracker.json");
  const reportFile = path.join(stateRoot, "report.md");
  fs.mkdirSync(stateRoot);
  fs.writeFileSync(reportFile, `# spec-ralph report: ${slug}\n\n- run: ${RUN_ID}\n\n${evidenceByClass().lines.join("\n")}\n`);
  const closeAt = (heads) => writeJson(trackerFile, {
    run_id: RUN_ID, slug, status: "closed", outcome: "complete", layout: 3, state_root: stateRoot,
    repos: Object.fromEntries(Object.entries(repos).map(([alias, dir]) => [alias, { path: dir }])), final_heads: heads,
  });
  const lines = () => {
    runScript("guard-report.mjs", [specsDir, slug, trackerFile]);
    const [, section] = read(reportFile).split("### Checked within bounded models\n");
    return section.split("\n### ")[0].split("\n").filter((line) => line.startsWith("- "));
  };
  return { trackerFile, closeAt, lines };
}

const onlyName = (dir) => {
  const names = fs.readdirSync(dir);
  assert.equal(names.length, 1);
  return names[0];
};

/** A recorded pass and a replay that agreed, both made by the real scripts on the commit that the build closed at. */
const recorded = (() => {
  const guard = createReplayGuard(path.join(env.root, "recorded"));
  const { repo, specsDir, slug, id, modelDir, conformanceDir } = guard;
  const build = closedBuild("recorded", { slug, specsDir, repos: { repo: repo.dir } });
  const beforeFinal = repo.head();
  repo.git("commit", "-q", "--allow-empty", "-m", "The last fix of the build");
  const finalHead = repo.head();
  build.closeAt({ repo: finalHead });
  runScript("guard-record.mjs", [specsDir, slug, id, modelDir, build.trackerFile]);
  runScript("guard-replay.mjs", [specsDir, slug, id, modelDir, "--commit", finalHead]);

  const resultsDir = path.join(conformanceDir, "results");
  const entryDir = path.join(specsDir, "demo.guards.evidence", id);
  const attemptFile = path.join(entryDir, onlyName(entryDir), "result.json");
  const result = readJson(path.join(resultsDir, onlyName(resultsDir)));
  return { ...guard, build, beforeFinal, finalHead, resultsDir, attemptFile, attempt: readJson(attemptFile), result, linesAfterReplay: build.lines() };
})();

const { repo, build, resultsDir, conformanceDir, modelDir, beforeFinal, finalHead } = recorded;
const agreementAt = (commit) => ({ ...recorded.result, commit });
const disagreementAt = (commit) => ({
  ...recorded.result, commit, verdict: "disagrees", reason: "run 4, line 3: the model cannot take Refill with {}",
  facts: { ...recorded.result.facts, first_rejected: { run: 4, line: 3 } },
});
const notEstablishedAt = (commit) => ({ ...recorded.result, commit, verdict: "not established", reason: "the driver ended with exit 7" });
const checkedAt = (commit, ending, id = "KI-1") =>
  `- ${id}: checked${ending === AGREES ? "" : " in the model only"}: NeverOverdrawn; bounds Limit = 4, MaxRefills = 3, CheckFunds = TRUE; at ${short(commit)}${ending}`;
const checked = (ending) => checkedAt(finalHead, ending);
const coverageChanged = `- KI-1: not checked: Coverage.json changed since the recording; record it again${NOT_COMPARED}`;

function storeReplays(...results) {
  fs.rmSync(resultsDir, { recursive: true, force: true });
  results.forEach((result, n) => writeJson(path.join(resultsDir, `20261225T120000Z-00${n + 1}.json`), result));
}
function linesWith(...results) {
  storeReplays(...results);
  return build.lines();
}
function withChange(file, change, check) {
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, change(original.toString("utf8")));
  try {
    check();
  } finally {
    fs.writeFileSync(file, original);
  }
}
const appendByte = (text) => `${text} `;
const withAttempt = (change, check) => withChange(recorded.attemptFile, () => JSON.stringify({ ...recorded.attempt, ...change }), check);

/** The commit that `files` make on top of the final head. The checkout is back at the final head afterwards. */
function commitAfterFinal(files) {
  for (const [file, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(repo.dir, file), text);
    repo.git("add", "-f", "--", file);
  }
  repo.git("commit", "-qm", "A later commit");
  const later = repo.head();
  repo.git("checkout", "-q", finalHead);
  return later;
}

test("P-7.2 a recorded pass whose replay ran on the build's final head says that the model agrees with the code", () => {
  assert.equal(recorded.result.verdict, "agrees");
  assert.equal(recorded.result.commit, finalHead);
  assert.deepEqual(recorded.linesAfterReplay, [checked(AGREES)]);
});

test("P-7.2 a replay on a later commit agrees whatever else that commit changed outside the covered files", () => {
  const specsOnly = commitAfterFinal({ ".claude/specs/later.md": "later\n" });
  const withSource = commitAfterFinal({ ".claude/specs/later.md": "later\n", "src/other.mjs": "export const other = 1;\n" });
  assert.deepEqual(linesWith(agreementAt(specsOnly)), [checked(AGREES)]);
  assert.deepEqual(linesWith(agreementAt(withSource)), [checked(AGREES)]);
});

test("P-7.2 a replay on the commit before the final head counts only while the covered files are the same", () => {
  assert.deepEqual(linesWith(agreementAt(beforeFinal)), [checked(AGREES)]);

  const fixed = commitAfterFinal({ "src/spend.mjs": `// fixed\n${read(path.join(repo.dir, "src/spend.mjs"))}` });
  storeReplays(agreementAt(finalHead));
  build.closeAt({ repo: fixed });
  try {
    const sameCovered = `; the covered code is the same as in the build (${short(fixed)})`;
    assert.deepEqual(build.lines(), [checkedAt(finalHead, NOT_COMPARED).replace("; the model", `${sameCovered}; the model`)]);
    withAttempt({ repos: [{ ...recorded.attempt.repos[0], head: fixed }] }, () => {
      assert.deepEqual(build.lines(), [checkedAt(fixed, NOT_COMPARED)]);
      assert.deepEqual(linesWith(agreementAt(fixed)), [checkedAt(fixed, NOT_COMPARED)], "the digests are of the code before the fix");
    });
  } finally {
    build.closeAt({ repo: finalHead });
  }
});

test("P-7.2 an agreement no longer counts when the driver, the view or the edit changed since", () => {
  storeReplays(agreementAt(finalHead));
  for (const name of ["driver.mjs", "replay.json", "edit.json"]) {
    withChange(path.join(conformanceDir, name), appendByte, () => assert.deepEqual(build.lines(), [checked(NOT_COMPARED)], name));
  }
  assert.deepEqual(build.lines(), [checked(AGREES)]);
});

test("P-7.2 an agreement is about the code at the final head, not about the files in the checkout", () => {
  storeReplays(agreementAt(finalHead));
  withChange(path.join(repo.dir, "src/spend.mjs"), appendByte, () => assert.deepEqual(build.lines(), [checked(AGREES)]));
});

test("P-7.2 a later replay on the same head that ended with not established leaves the model not compared", () => {
  assert.deepEqual(linesWith(agreementAt(finalHead), notEstablishedAt(finalHead)), [checked(NOT_COMPARED)]);
  assert.deepEqual(linesWith(notEstablishedAt(finalHead), agreementAt(finalHead)), [checked(AGREES)]);
  assert.deepEqual(linesWith(), [checked(NOT_COMPARED)]);
});

test("P-7.2 an entry whose replay disagreed is not checked, whatever its latest attempt says", () => {
  assert.deepEqual(linesWith(disagreementAt(finalHead)), [disagreesIn("KI-1", FIRST_REPLAY)]);
  assert.deepEqual(linesWith(agreementAt(finalHead), disagreementAt(beforeFinal)), [disagreesIn("KI-1", SECOND_REPLAY)]);

  storeReplays(disagreementAt(finalHead), notEstablishedAt(finalHead));
  const assertDisagrees = (what) => assert.deepEqual(build.lines(), [disagreesIn("KI-1", FIRST_REPLAY)], what);
  for (const outcome of ["failed", "blocked", "stale"]) withAttempt({ outcome, reason: "why" }, () => assertDisagrees(outcome));
  withChange(recorded.attemptFile, () => "{", () => assertDisagrees("the attempt cannot be read"));
  withChange(path.join(modelDir, "Coverage.json"), () => "{", () => assertDisagrees("Coverage.json cannot be read"));

  fs.rmSync(resultsDir, { recursive: true });
  fs.writeFileSync(resultsDir, "");
  assert.deepEqual(build.lines(), [disagreesIn("KI-1", "unknown")]);
});

test("P-7.2 an entry whose replay has not finished or could not save its result is not checked until a later replay agrees", () => {
  const unfinished = `- KI-1: not checked: a replay has not finished or could not save its result${NOT_COMPARED}`;
  const summary = () => runScript("guard-report.mjs", [recorded.specsDir, recorded.slug, build.trackerFile]);
  assert.deepEqual(linesWith(agreementAt(finalHead)), [checked(AGREES)]);
  const claim = claimReplay(conformanceDir, { commit: finalHead, repo: repo.dir, date: new Date().toISOString() });

  assert.deepEqual(build.lines(), [unfinished]);
  assert.match(summary(), /\(0 checked, 0 checked in the model only, 1 not checked\)/);
  withAttempt({ outcome: "failed" }, () => assert.deepEqual(build.lines(), [`- KI-1: not checked: failed${NOT_COMPARED}`]));

  addResult(conformanceDir, agreementAt(finalHead));
  assert.ok(fs.existsSync(claim), "the claim is still there");
  assert.deepEqual(build.lines(), [checked(AGREES)]);
  assert.match(summary(), /\(1 checked, 0 checked in the model only, 0 not checked\)/);
});

test("P-7.2 an open disagreement comes before the claim of a replay that has not finished", () => {
  storeReplays(disagreementAt(finalHead));
  claimReplay(conformanceDir, { commit: finalHead, repo: repo.dir, date: new Date().toISOString() });
  assert.deepEqual(build.lines(), [disagreesIn("KI-1", FIRST_REPLAY)]);
});

test("P-7.2 an agreement counts only for the model that the listed attempt passed with", () => {
  storeReplays(agreementAt(finalHead));
  for (const model_digest of ["0".repeat(64), null, undefined]) {
    withAttempt({ model_digest }, () => assert.deepEqual(build.lines(), [checked(NOT_COMPARED)], String(model_digest)));
  }
  withAttempt({ outcome: "failed" }, () => assert.deepEqual(build.lines(), [`- KI-1: not checked: failed${AGREES}`]));
  withChange(recorded.attemptFile, () => "{", () => assert.deepEqual(build.lines(), [`- KI-1: not checked: the attempt cannot be read${NOT_COMPARED}`]));
});

test("P-7.2 an agreement no longer counts when the model changed since, and counts again when the model is put back", () => {
  storeReplays(agreementAt(finalHead));
  const rules = path.join(modelDir, "Rules.tla");
  const pipe = path.join(modelDir, "pipe");
  const assertNotCompared = (what) => assert.deepEqual(build.lines(), [checked(NOT_COMPARED)], what);
  const assertAgreesAgain = () => assert.deepEqual(build.lines(), [checked(AGREES)]);

  withChange(rules, (text) => text.replace("~Overdrawn", "TRUE"), () => assertNotCompared("a changed rule file"));
  assertAgreesAgain();
  withChange(path.join(modelDir, "Coverage.json"), appendByte, () => assert.deepEqual(build.lines(), [coverageChanged], "Coverage.json with the same paths"));
  assertAgreesAgain();
  withChange(rules, (text) => text, () => {
    fs.rmSync(rules);
    assertNotCompared("a removed rule file");
  });
  assertAgreesAgain();
  assert.equal(spawnSync("mkfifo", [pipe]).status, 0);
  try {
    assertNotCompared("an entry that is no file");
  } finally {
    fs.rmSync(pipe);
  }
  assertAgreesAgain();
});

test("P-7.2 an agreement does not count without the list of the covered files or without the repo that it names", () => {
  storeReplays(agreementAt(finalHead));
  const ofAnotherRepo = (text) => {
    const { repos, items, ...rest } = JSON.parse(text);
    return JSON.stringify({ ...rest, repos: { other: repos.repo }, items: items.map((item) => ({ ...item, repo: "other" })) });
  };
  for (const damage of [() => "{", ofAnotherRepo]) {
    withChange(path.join(modelDir, "Coverage.json"), damage, () => assert.deepEqual(build.lines(), [coverageChanged]));
  }
});

test("P-7.2 replays that cannot be asked never agree and leave the other entries as they are", () => {
  const unprintable = { toString: null };
  storeReplays({ ...disagreementAt(finalHead), facts: { first_rejected: { run: unprintable, line: unprintable } } });
  const other = path.join(recorded.specsDir, "demo.guards.evidence", "KI-2");
  const otherModel = path.join(path.dirname(modelDir), "KI-2");
  fs.cpSync(modelDir, otherModel, { recursive: true });
  writeJson(path.join(other, "20261225T100000Z-001", "result.json"), { ...recorded.attempt, entry: "KI-2" });
  try {
    const [damaged, ...others] = build.lines();
    assert.doesNotMatch(damaged, /the model agrees/);
    assert.deepEqual(others, [checkedAt(finalHead, NOT_COMPARED, "KI-2")]);
  } finally {
    fs.rmSync(other, { recursive: true });
    fs.rmSync(otherModel, { recursive: true });
  }
});

test("P-7.2 in a workspace the repo that Coverage.json names decides, by its own final head", () => {
  const web = initGitRepo(path.join(env.root, "web"));
  const heads = { web: web.head(), repo: finalHead };
  const workspace = closedBuild("workspace", { slug: "demo", specsDir: recorded.specsDir, repos: { web: web.dir, repo: repo.dir } });
  workspace.closeAt(heads);
  withAttempt({ repos: Object.entries(heads).map(([alias, head]) => ({ alias, head })) }, () => {
    storeReplays(agreementAt(finalHead));
    assert.deepEqual(workspace.lines(), [checkedAt(heads.web, AGREES)]);
    storeReplays(agreementAt(heads.web));
    assert.deepEqual(workspace.lines(), [checkedAt(heads.web, AGREES)]);

    const fixed = commitAfterFinal({ "src/spend.mjs": `// fixed\n${read(path.join(repo.dir, "src/spend.mjs"))}` });
    workspace.closeAt({ ...heads, repo: fixed });
    const sameCovered = `; the covered code is the same as in the build (${short(fixed)})`;
    assert.deepEqual(workspace.lines(), [checkedAt(finalHead, NOT_COMPARED).replace("; the model", `${sameCovered}; the model`)]);
  });
});

test("P-7.3 the section and the report say that the recorder's own model agrees only while its report names both as they are", () => {
  const own = initGitRepo(path.join(env.root, "recorder"), { [RECORDER_PATH]: read(path.join(SCRIPTS, "guard-record.mjs")) });
  const specsDir = path.join(own.dir, ".claude", "specs");
  const model = path.join(specsDir, "guard-integrity.guards", "KI-69");
  const conformance = path.join(specsDir, "guard-integrity.conformance", "KI-69", "conformance.json");
  const recorderFile = path.join(own.dir, RECORDER_PATH);
  const line = read(recorderFile).split("\n").indexOf("export function orderAttempts(dirNames) {") + 1;
  assert.ok(line > 0);
  fs.cpSync(RECORDER_MODEL, model, { recursive: true });
  writeJson(path.join(model, "Coverage.json"), {
    schema_version: 1, repos: { repo: { synced: own.head() } },
    items: [{ repo: "repo", path: RECORDER_PATH, symbol: "orderAttempts", definition: "^export function orderAttempts\\(", lines: [line, line] }],
  });
  fs.writeFileSync(path.join(specsDir, "guard-integrity.known-issues.md"), "| ID | Issue | Status |\n|---|---|---|\n| KI-69 | Sample | open |\n");

  const modelFiles = fs.readdirSync(model).sort().map((name) => [name, sha256(fs.readFileSync(path.join(model, name)))]);
  const report = {
    recorder: { path: RECORDER_PATH, sha256: sha256(fs.readFileSync(recorderFile)) },
    model_dir_digest: sha256(JSON.stringify(modelFiles)),
    base: { traces_run: 322 },
    verdict: "conformance tested: 322 traces, 1332/1332 transitions, 0 discrepancies",
  };
  writeJson(conformance, report);
  own.git("add", "-f", ".claude");
  own.git("commit", "-qm", "Add the guard");

  const ownBuild = closedBuild("recorder", { slug: "guard-integrity", specsDir, repos: { repo: own.dir } });
  const reportLine = () => {
    ownBuild.closeAt({ repo: own.head() });
    const lines = ownBuild.lines();
    assert.equal(lines.length, 1);
    return lines[0];
  };
  const recordedLines = () => {
    ownBuild.closeAt({ repo: own.head() });
    runScript("guard-record.mjs", [specsDir, "guard-integrity", "KI-69", model, ownBuild.trackerFile]);
    const inSection = read(path.join(specsDir, "guard-integrity.guards.md")).split("\n").filter((text) => text.startsWith("  - model and code: "));
    assert.equal(inSection.length, 1);
    return { section: inSection[0], report: reportLine() };
  };
  const assertLines = (lines, sectionText, ending) => {
    assert.ok(lines.section.startsWith(`  - model and code: ${sectionText}`), lines.section);
    const verdict = ending === ownAgrees ? "checked" : "checked in the model only";
    assert.ok(lines.report.startsWith(`- KI-69: ${verdict}: NoMasquerade; bounds `), lines.report);
    assert.ok(lines.report.endsWith(`; at ${short(own.head())}${ending}`), lines.report);
  };
  const ownAgrees = "; the model agrees with the code (322 runs); mutation: not run";

  assertLines(recordedLines(), "agreed with the code at ", ownAgrees);

  const notEstablished = "conformance not established: 1331/1332 transitions replayed";
  writeJson(conformance, { ...report, verdict: notEstablished });
  assertLines(recordedLines(), `model not compared with the code: ${notEstablished}`, NOT_COMPARED);
  writeJson(conformance, report);
  assert.ok(reportLine().endsWith(ownAgrees));

  withChange(path.join(model, "Publication.tla"), appendByte, () => {
    assert.ok(reportLine().endsWith(NOT_COMPARED), "the model is no longer the one that passed");
    assertLines(recordedLines(), "no longer current: the model changed since", NOT_COMPARED);
  });

  assertLines(recordedLines(), "agreed with the code at ", ownAgrees);
  fs.appendFileSync(recorderFile, " ");
  own.git("commit", "-qam", "Add one byte to the recorder");
  assert.ok(reportLine().endsWith(NOT_COMPARED), "the final head has another recorder");
  assertLines(recordedLines(), `no longer current: the code file ${RECORDER_PATH} changed since`, NOT_COMPARED);
});
