import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { cleanChildEnv, initGitRepo, PLUGIN_ROOT, REPO_ROOT } from "./helpers/env.mjs";

const SCRIPTS = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts");
const { orderAttempts } = await import(path.join(SCRIPTS, "guard-record.mjs"));

const SPECS = path.join(".claude", "specs");
const GUARDS = path.join(SPECS, "monotonic-gate-convergence.guards");
const EVIDENCE = path.join(REPO_ROOT, SPECS, "monotonic-gate-convergence.guards.evidence");
const GUARD_IDS = ["KI-2", "KI-14", "KI-20"];
const APPROVED_CONSTANTS = { "KI-20": { DemoteUnanswered: '"always"' } };

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-connected-guards-")));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const modelDirIn = (repo, id) => path.join(repo, GUARDS, id);
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

function driftReport(modelDir, repo) {
  const run = spawnSync(process.execPath, [path.join(SCRIPTS, "guard-maintain.mjs"), "report", modelDir, "--repo", `repo=${repo}`], {
    env: cleanChildEnv(), encoding: "utf8",
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

function syncTo(modelDir, commit) {
  const file = path.join(modelDir, "Coverage.json");
  const coverage = readJson(file);
  coverage.repos.repo.synced = commit;
  fs.writeFileSync(file, JSON.stringify(coverage, null, 2));
}

function isGitCheckout(dir) {
  const top = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { env: cleanChildEnv(), encoding: "utf8" });
  return top.status === 0 && fs.realpathSync(top.stdout.trim()) === fs.realpathSync(dir);
}

describe("P-9.1 the drift report has no finding for the three guards", () => {
  const checkout = isGitCheckout(REPO_ROOT);

  test("in this checkout, from the commits the coverage lists name", { skip: checkout ? false : "this tree is no git checkout" }, (t) => {
    t.diagnostic("drift checked in this checkout, against the synced commits");
    for (const id of GUARD_IDS) {
      const modelDir = modelDirIn(REPO_ROOT, id);
      assert.deepEqual(driftReport(modelDir, REPO_ROOT), { status: 0, output: "drift: 0 finding(s)\n" }, id);

      const unknown = path.join(root, `${id}-unknown-commit`);
      fs.cpSync(modelDir, unknown, { recursive: true });
      syncTo(unknown, "0".repeat(40));
      const report = driftReport(unknown, REPO_ROOT);
      assert.equal(report.status, 2, `${id}: ${report.output}`);
      assert.doesNotMatch(report.output, /drift: 0/);
    }
  });

  test("in a temporary repo made from this tree", (t) => {
    t.diagnostic("drift checked in a temporary repo made from this tree");
    const repo = initGitRepo(path.join(root, "tree"));
    fs.cpSync(path.join(REPO_ROOT, "plugins"), path.join(repo.dir, "plugins"), { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, GUARDS), path.join(repo.dir, GUARDS), { recursive: true });
    repo.git("add", "--force", "plugins", ".claude");
    repo.git("commit", "-qm", "this tree");
    for (const id of GUARD_IDS) {
      const modelDir = modelDirIn(repo.dir, id);
      syncTo(modelDir, repo.head());
      assert.deepEqual(driftReport(modelDir, repo.dir), { status: 0, output: "drift: 0 finding(s)\n" }, id);
    }
  });
});

describe("P-9.2 each guard holds, and is violated without its guard", () => {
  for (const id of GUARD_IDS) {
    test(id, () => {
      const pin = `P-${id.slice("KI-".length)}.1`;
      const javaTmp = path.join(root, `${id}-java`);
      fs.mkdirSync(javaTmp);
      // TLC unpacks its standard modules into java.io.tmpdir, where TLC runs of the same machine disturb each other.
      const env = cleanChildEnv({ JAVA_TOOL_OPTIONS: `-Djava.io.tmpdir=${javaTmp}` });
      for (const hook of ["TLC_CMD", "TLC_EVIDENCE_DIR"]) delete env[hook];
      const run = spawnSync("sh", [path.join(SCRIPTS, "tlc-check.sh"), pin, modelDirIn(REPO_ROOT, id)], { env, encoding: "utf8" });
      const output = `${run.stdout}${run.stderr}`;
      const lines = run.stdout.trim().split("\n");
      assert.equal(lines.at(-1), `${pin}: holds`, output);
      assert.equal(run.status, 0, output);
      assert.match(run.stdout, /^tlc-check: checker jar sha256 \S+ pinned yes /m);
      assert.ok(lines.some((line) => line.startsWith(`${pin}: broken config violates rule `)), output);
    });
  }
});

describe("P-9.3 the description, the rules and the constants are those of the latest decided attempt", () => {
  const latestDecided = (id) => orderAttempts(fs.readdirSync(path.join(EVIDENCE, id)))
    .map((name) => ({ dir: path.join(EVIDENCE, id, name), result: readJson(path.join(EVIDENCE, id, name, "result.json")) }))
    .findLast(({ result }) => ["pass", "failed"].includes(result.outcome) && result.checker?.pinned === true)?.result;
  const constantsOf = (lines) => Object.fromEntries(lines.map((line) => line.split("=").map((part) => part.trim())).filter((pair) => pair.length === 2));
  const ruleText = (module, name) => module.slice(module.indexOf(`\n${name} ==`) + 1).split(/\n(?:[ \t]*\n|=)/)[0];

  for (const id of GUARD_IDS) {
    test(id, () => {
      const recorded = latestDecided(id);
      assert.ok(recorded, `${id} has a decided attempt`);
      const read = (file) => fs.readFileSync(path.join(modelDirIn(REPO_ROOT, id), file), "utf8");
      const rules = read("Rules.tla");
      const normal = read("Normal.cfg").split("\n");

      assert.equal(sha256(read("Property.md")), recorded.property.sha256);
      assert.equal(sha256(rules), recorded.model.find((file) => file.path === "Rules.tla").sha256, "a rule may use any definition of Rules.tla");
      assert.deepEqual(
        normal.filter((line) => /^INVARIANTS?\b/.test(line)).flatMap((line) => line.trim().split(/\s+/).slice(1)),
        recorded.property.rules.map((rule) => rule.name),
      );
      for (const rule of recorded.property.rules) assert.equal(sha256(ruleText(rules, rule.name)), rule.definition_sha256, rule.name);
      assert.deepEqual(constantsOf(normal), { ...constantsOf(recorded.bounds), ...APPROVED_CONSTANTS[id] });
      assert.equal(sha256(read("Broken.cfg")), recorded.configs["Broken.cfg"]);
    });
  }
});
