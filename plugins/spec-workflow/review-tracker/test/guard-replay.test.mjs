import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createReplayGuard } from "./helpers/replay-guard.mjs";
import { cleanChildEnv, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-replay-");
after(env.cleanup);

const COMMAND = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts/guard-replay.mjs");
const guard = createReplayGuard(path.join(env.root, "repo"));
const { repo, specsDir, slug, id, modelDir, conformanceDir } = guard;
const inRepo = (name) => path.join(repo.dir, name);
const inFolder = (name) => path.join(conformanceDir, name);
const resultsDir = inFolder("results");
const read = (file) => fs.readFileSync(file, "utf8");
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

function replaced(text, before, after) {
  assert.equal(text.split(before).length, 2, `${before} is there once`);
  return text.replace(before, () => after);
}

function runCommand(args, extraEnv = {}) {
  const run = spawnSync(process.execPath, [COMMAND, ...args], { cwd: env.root, encoding: "utf8", env: cleanChildEnv(extraEnv) });
  return { exit: run.status, lastLine: run.stdout.trimEnd().split("\n").at(-1), stderr: run.stderr };
}
const replay = (commit, extraEnv) => runCommand([specsDir, slug, id, modelDir, "--commit", commit], extraEnv);

const resultNames = () => (fs.existsSync(resultsDir) ? fs.readdirSync(resultsDir).sort() : []);
const latestResult = () => JSON.parse(read(path.join(resultsDir, resultNames().at(-1))));

function snapshot(dir) {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name)).sort();
  return Object.fromEntries(files.map((file) => [path.relative(dir, file), fs.readFileSync(file, "base64")]));
}

function withFile(file, content, work) {
  const original = fs.readFileSync(file);
  if (content === null) fs.rmSync(file);
  else fs.writeFileSync(file, content);
  try {
    work();
  } finally {
    fs.writeFileSync(file, original);
  }
}

const DRIVER = read(inFolder("driver.mjs"));
const VIEW = JSON.parse(read(inFolder("replay.json")));
const SPEND = read(inRepo("src/spend.mjs"));
const DEFECT = replaced(SPEND, "account.left -= amount;", "account.left -= amount === 3 ? 2 : amount;");
const THIRD = replaced(SPEND, "return true;", "return false;");

const commitA = repo.head();
const runsAtA = guard.drive(120);
fs.writeFileSync(inRepo("src/spend.mjs"), DEFECT);
repo.git("commit", "-qam", "Handle the amount 3 differently");
const commitB = repo.head();
const runsAtB = guard.drive(120);
fs.writeFileSync(inRepo("src/spend.mjs"), THIRD);

const REFILL = read(inRepo("src/refill.mjs"));
const digestsWith = (spend) => ({
  model: sha256(JSON.stringify(fs.readdirSync(modelDir).sort().map((name) => ({ path: name, sha256: sha256(fs.readFileSync(path.join(modelDir, name))) })))),
  driver: sha256(JSON.stringify([["driver.mjs", sha256(read(inFolder("driver.mjs")))]])),
  view: sha256(read(inFolder("replay.json"))),
  edit: sha256(read(inFolder("edit.json"))),
  code: { "src/refill.mjs": sha256(REFILL), "src/spend.mjs": sha256(spend) },
});

function actionCounts(runs) {
  const count = (action, isRefused) => runs.flat().filter((line) => line.action === action && Boolean(line.refused) === isRefused).length;
  return Object.fromEntries(["Refill", "Spend"].map((name) => [name, { taken: count(name, false), refused: count(name, true) }]));
}

const agreeing = { ...replay(commitA), result: latestResult(), files: snapshot(resultsDir) };
const disagreeing = { ...replay(commitB), result: latestResult(), files: snapshot(resultsDir) };

test("P-1.2 a replay that agrees exits 0, and one that disagrees exits 1 and names the first rejected run and its line", () => {
  assert.deepEqual([agreeing.exit, agreeing.lastLine], [0, "agrees"], agreeing.stderr);
  assert.deepEqual([disagreeing.exit, disagreeing.lastLine], [1, 'disagrees: run 2, line 2: the model cannot take Spend with {"amount":3}'], disagreeing.stderr);
});

test("P-1.6 the code of the asked commit is run, not that of HEAD or of the working copy", () => {
  assert.equal(read(inRepo("src/spend.mjs")), THIRD);
  assert.deepEqual([agreeing.result.verdict, agreeing.result.commit], ["agrees", commitA]);
  assert.equal(agreeing.result.digests.code["src/spend.mjs"], sha256(SPEND));
  assert.deepEqual([disagreeing.result.verdict, disagreeing.result.commit], ["disagrees", commitB]);
  assert.equal(disagreeing.result.digests.code["src/spend.mjs"], sha256(DEFECT));
});

test("P-1.4 the result of an agreeing replay says what was run and what it was made from", () => {
  const { verdict, reason, date, commit, facts, digests } = agreeing.result;
  assert.deepEqual([verdict, reason, commit, facts.runs], ["agrees", null, commitA, 120]);
  assert.equal(agreeing.result.repo, fs.realpathSync(repo.dir));
  assert.ok(Math.abs(Date.now() - Date.parse(date)) < 10 * 60 * 1000, date);
  assert.deepEqual(facts.actions, actionCounts(runsAtA));
  assert.deepEqual(facts.controls.changed_logs, { left: "rejected", refills: "rejected", Level: "rejected" });
  assert.equal(facts.controls.guard_removed.outcome, "rejected");
  assert.deepEqual(digests, digestsWith(SPEND));
});

test("P-1.7 the result of a replay that did not agree is stored in full", () => {
  const { verdict, reason, commit, facts, digests } = disagreeing.result;
  assert.equal(`${verdict}: ${reason}`, disagreeing.lastLine);
  assert.deepEqual([verdict, commit, facts.runs, facts.different_runs], ["disagrees", commitB, 120, 120]);
  assert.deepEqual(facts.actions, actionCounts(runsAtB));
  assert.deepEqual(facts.first_rejected, { run: 2, line: 2 });
  assert.deepEqual(facts.controls, { changed_logs: "not run", guard_removed: "not run" });
  assert.deepEqual(digests, digestsWith(DEFECT));

  const driver = replaced(DRIVER, "Math.floor(run / STEPS.length ** n)", "Math.floor(((run - 1) % 99) / STEPS.length ** n)");
  withFile(inFolder("driver.mjs"), driver, () => {
    let fewRuns;
    withFile(inRepo("src/spend.mjs"), SPEND, () => { fewRuns = guard.drive(120); });
    const { exit, lastLine } = replay(commitA);
    const few = latestResult();
    assert.deepEqual([exit, lastLine], [2, `not established: ${few.reason}`]);
    assert.match(few.reason, /\b99\b/);
    assert.deepEqual([few.verdict, few.commit, few.facts.runs, few.facts.different_runs], ["not established", commitA, 120, 99]);
    assert.deepEqual(few.facts.actions, actionCounts(fewRuns));
    assert.equal(few.facts.first_rejected, null);
    assert.deepEqual(few.facts.controls, { changed_logs: "not run", guard_removed: "not run" });
    assert.deepEqual(few.digests, digestsWith(SPEND));
    assert.deepEqual(Object.keys(few).sort(), Object.keys(disagreeing.result).sort());
  });
});

test("P-1.5 every replay adds a file, whose id comes after a later one than the clock's, and changes none", () => {
  const afterThree = snapshot(resultsDir);
  assert.equal(Object.keys(afterThree).length, 3);
  for (const earlier of [agreeing.files, disagreeing.files]) for (const [name, content] of Object.entries(earlier)) assert.equal(afterThree[name], content, name);
  for (const name of Object.keys(afterThree)) assert.match(name, /^\d{8}T\d{6}Z-\d{3}\.json$/);

  fs.copyFileSync(path.join(resultsDir, resultNames()[0]), path.join(resultsDir, "29990101T000000Z-007.json"));
  const before = snapshot(resultsDir);
  withFile(inFolder("driver.mjs"), "process.exit(1);\n", () => assert.equal(replay(commitA).exit, 2));
  const { "29990101T000000Z-008.json": added, ...others } = snapshot(resultsDir);
  assert.ok(added);
  assert.deepEqual(others, before);
});

test("F-021 a claim is there while the driver runs, and gone when the result is stored, whatever the verdict", () => {
  for (const run of [agreeing, disagreeing]) for (const name of Object.keys(run.files)) assert.match(name, /\.json$/);

  const seen = path.join(env.root, "claims-seen");
  const driver = `import fs from "node:fs";
const results = ${JSON.stringify(resultsDir)};
const claims = fs.readdirSync(results).filter((name) => name.endsWith(".claim"));
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(claims.map((name) => JSON.parse(fs.readFileSync(results + "/" + name, "utf8")))));
process.exit(7);
`;
  withFile(inFolder("driver.mjs"), driver, () => {
    const { exit, lastLine } = replay(commitB);
    assert.deepEqual([exit, lastLine], [2, "not established: the driver ended with exit 7"]);
  });
  const [claim, ...others] = JSON.parse(read(seen));
  assert.deepEqual([claim.commit, claim.repo, others], [commitB, fs.realpathSync(repo.dir), []]);
  assert.ok(Math.abs(Date.now() - Date.parse(claim.date)) < 10 * 60 * 1000, claim.date);
  assert.deepEqual(resultNames().filter((name) => !name.endsWith(".json")), []);
});

const started = path.join(env.root, "driver-started");
const MARKING_DRIVER = `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(started)}, "");\n${DRIVER}`;

function assertRefused(run, pattern) {
  const before = snapshot(specsDir);
  const { exit, stderr } = run();
  assert.equal(exit, 3, stderr);
  assert.match(stderr, pattern);
  assert.equal(fs.existsSync(started), false, "the driver was started");
  assert.deepEqual(snapshot(specsDir), before);
}

test("P-1.3 without a whole view, a driver or an edit nothing is run or written", () => {
  const { view, ...withoutView } = VIEW;
  const causes = [
    ["replay.json", null, /no replay\.json/],
    ["driver.mjs", null, /no driver/],
    ["edit.json", null, /no edit\.json/],
    ["replay.json", JSON.stringify({ ...VIEW, colour: "red" }), /unknown key colour/],
    ["replay.json", JSON.stringify(withoutView), /has no view/],
  ];
  withFile(inFolder("driver.mjs"), MARKING_DRIVER, () => {
    for (const [name, content, pattern] of causes) withFile(inFolder(name), content, () => assertRefused(() => replay(commitA), pattern));
  });
});

test("P-1.3 a driver that is not at the path of the command is missing, also when the commit has a file there", () => {
  const withDriver = (...driver) => JSON.stringify({ ...VIEW, driver });
  const missing = [
    ["node", "tooling/driver.mjs"],
    ["node", "--import=tooling/driver.mjs"],
    ["node", path.join(env.root, "driver.mjs")],
    ["node", pathToFileURL(path.join(env.root, "driver.mjs")).href],
  ];
  withFile(inFolder("driver.mjs"), MARKING_DRIVER, () => {
    for (const driver of missing) withFile(inFolder("replay.json"), withDriver(...driver), () => assertRefused(() => replay(commitA), /no driver/));
  });

  fs.mkdirSync(inRepo("tooling"));
  fs.writeFileSync(inRepo("tooling/driver.mjs"), MARKING_DRIVER);
  repo.git("add", "tooling/driver.mjs");
  repo.git("commit", "-qm", "Add a file at the path of the driver", "--", "tooling/driver.mjs");
  withFile(inFolder("replay.json"), withDriver("node", "tooling/driver.mjs"), () => assertRefused(() => replay(repo.head()), /no driver/));
});

test("the command may name the driver by a relative path, an absolute one or a URL, also after an equals sign", () => {
  const file = inFolder("driver.mjs");
  const url = pathToFileURL(file).href;
  const commands = [["./driver.mjs"], [file], ["--import", url, "-"], ["--import=./driver.mjs", "-"], [`--import=${url}`, "-"]];
  withFile(file, "process.exit(7);\n", () => {
    for (const words of commands) {
      withFile(inFolder("replay.json"), JSON.stringify({ ...VIEW, driver: ["node", ...words] }), () => {
        const { exit, lastLine } = replay(commitA);
        assert.deepEqual([exit, lastLine], [2, "not established: the driver ended with exit 7"], words.join(" "));
      });
    }
  });
});

test("an entry, a coverage list, a commit or a checker that does not fit is refused, and nothing is run or written", () => {
  const aside = repo.git("commit-tree", `${commitA}^{tree}`, "-m", "A commit outside the history");
  const coverageFile = path.join(modelDir, "Coverage.json");
  const coverage = JSON.parse(read(coverageFile));
  const twoRepos = JSON.stringify({ ...coverage, repos: { ...coverage.repos, other: { synced: commitA } } });
  withFile(inFolder("driver.mjs"), MARKING_DRIVER, () => {
    withFile(path.join(specsDir, "demo.known-issues.md"), "# Known issues\n", () => assertRefused(() => replay(commitA), /KI-1 is not in the known-issues file/));
    withFile(coverageFile, null, () => assertRefused(() => replay(commitA), /no Coverage\.json/));
    withFile(coverageFile, twoRepos, () => assertRefused(() => replay(commitA), /more than one repo/));
    assertRefused(() => replay(commitA.slice(0, 12)), /not 40 hex digits/);
    assertRefused(() => replay("HEAD"), /not 40 hex digits/);
    assertRefused(() => replay("0".repeat(40)), /not a commit/);
    assertRefused(() => replay(aside), /not an ancestor of HEAD/);
    assertRefused(() => runCommand([specsDir, slug, id, modelDir]), /not 40 hex digits/);
    assertRefused(() => replay(commitA, { TLA2TOOLS_JAR: path.join(env.root, "no.jar") }), /no pinned checker/);
  });
});

test("a replay during which the driver's file changed does not agree", () => {
  const driver = `${DRIVER}\nconst fs = await import("node:fs");\nfs.appendFileSync(${JSON.stringify(inFolder("driver.mjs"))}, "// later\\n");\n`;
  withFile(inFolder("driver.mjs"), driver, () => {
    const { exit, lastLine } = replay(commitA);
    assert.deepEqual([exit, lastLine], [2, "not established: the driver changed during the replay"]);
    assert.equal(latestResult().facts.controls.guard_removed.outcome, "rejected");
  });
});

test("F-016 a model that is edited while the driver runs and put back before the end does not agree", () => {
  const file = path.join(modelDir, "Budget.tla");
  const wide = read(file);
  const strict = replaced(wide, "left # Limit", "left \\in 1..(Limit - 1)");
  const starts = path.join(env.root, "driver-starts");
  const driver = `import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(starts)}, "x");
const start = fs.readFileSync(${JSON.stringify(starts)}, "utf8").length;
const { atime, mtime } = fs.statSync(${JSON.stringify(file)});
if (start === 1) fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(wide)});
if (start === 2) fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(strict)});
fs.utimesSync(${JSON.stringify(file)}, atime, mtime);
${DRIVER}`;
  withFile(file, strict, () => {
    withFile(inFolder("driver.mjs"), driver, () => {
      const { exit, lastLine } = replay(commitA);
      assert.ok(read(starts).length >= 2, "the edit was undone");
      assert.equal(read(file), strict);
      assert.deepEqual([exit, lastLine], [2, "not established: the model changed during the replay"]);
    });
  });
});

test("F-016 a write that leaves the conformance folder as it was is noticed too", () => {
  const extra = JSON.stringify(inFolder("extra.mjs"));
  const view = JSON.stringify(inFolder("replay.json"));
  const writes = {
    "the view": `fs.writeFileSync(${view}, fs.readFileSync(${view}));`,
    "the conformance folder": `fs.writeFileSync(${extra}, ""); fs.unlinkSync(${extra});`,
  };
  for (const [part, write] of Object.entries(writes)) {
    withFile(inFolder("driver.mjs"), `import fs from "node:fs";\n${write}\nprocess.exit(7);\n`, () => {
      const { exit, lastLine } = replay(commitA);
      assert.deepEqual([exit, lastLine], [2, `not established: ${part} changed during the replay`]);
    });
  }
});

test("a folder that holds the model folder or the conformance folder and is exchanged and put back is noticed", () => {
  const parents = {
    "the folder that holds the model folder": path.dirname(modelDir),
    "the folder that holds the conformance folder": path.dirname(conformanceDir),
  };
  for (const [part, parent] of Object.entries(parents)) {
    const [here, aside] = [parent, `${parent}-aside`].map((dir) => JSON.stringify(dir));
    const exchange = `import fs from "node:fs";
fs.renameSync(${here}, ${aside});
fs.mkdirSync(${here});
fs.rmdirSync(${here});
fs.renameSync(${aside}, ${here});
process.exit(7);
`;
    withFile(inFolder("driver.mjs"), exchange, () => {
      const { exit, lastLine } = replay(commitA);
      assert.deepEqual([exit, lastLine], [2, `not established: ${part} changed during the replay`]);
    });
  }
});

test("a new file in the conformance folder or the model folder of another guard does not disturb a replay", () => {
  const others = [conformanceDir, modelDir].map((dir) => path.join(path.dirname(dir), "KI-2"));
  for (const dir of others) fs.mkdirSync(dir);
  const files = others.map((dir) => path.join(dir, "new.json"));
  const driver = `import fs from "node:fs";\nfor (const file of ${JSON.stringify(files)}) fs.writeFileSync(file, "");\nprocess.exit(7);\n`;
  withFile(inFolder("driver.mjs"), driver, () => {
    const { exit, lastLine } = replay(commitA);
    assert.deepEqual([exit, lastLine], [2, "not established: the driver ended with exit 7"]);
  });
  for (const file of files) assert.ok(fs.existsSync(file), file);
  for (const dir of others) fs.rmSync(dir, { recursive: true });
});

test("F-021 without a claim the driver is not started", () => {
  const aside = `${resultsDir}-aside`;
  fs.renameSync(resultsDir, aside);
  fs.writeFileSync(resultsDir, "not a folder");
  withFile(inFolder("driver.mjs"), MARKING_DRIVER, () => {
    const { exit, lastLine } = replay(commitA);
    assert.equal(exit, 2);
    assert.match(lastLine, /^not established: the result could not be written: /);
  });
  assert.equal(fs.existsSync(started), false, "the driver was started");
  fs.rmSync(resultsDir);
  fs.renameSync(aside, resultsDir);
});

test("--repo names the repo of the code, and a result that cannot be written is never an agreement", () => {
  const elsewhere = path.join(env.root, "elsewhere");
  fs.cpSync(specsDir, elsewhere, { recursive: true });
  const results = path.join(elsewhere, "demo.conformance", "KI-1", "results");
  fs.rmSync(results, { recursive: true });
  fs.writeFileSync(results, "not a folder");
  const args = [elsewhere, slug, id, path.join(elsewhere, "demo.guards", "KI-1"), "--commit", commitA];
  assert.equal(runCommand(args).exit, 3);
  const { exit, lastLine } = runCommand([...args, "--repo", repo.dir]);
  assert.equal(exit, 2);
  assert.match(lastLine, /^not established: the result could not be written: /);
  assert.equal(read(results), "not a folder");
});
