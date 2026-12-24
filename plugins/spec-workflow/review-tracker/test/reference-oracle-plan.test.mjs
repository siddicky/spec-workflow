import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  initContractEnv,
  makeRepo,
  installFakeDocker,
  createNewRulesBuild,
  execRules,
  runtimeFor,
  drivers,
  read,
  write,
  refused,
  contractPlanText,
} from "./helpers/contract-fixture.mjs";

const { root, stateDir } = initContractEnv("rt-reference-oracle-plan-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const { parsePlan } = await import("../server/impl.mjs");
const call = drivers(tools).call;

const PREVIEW = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "skills", "spec-flow", "scripts", "preview_plan.mjs");

const ORACLE_BULLET =
  "- AC-4: reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; min cases 200; interface price(order) in src/price.mjs";
const ENTRIES = [
  {
    ac: "AC-4",
    step: 2,
    files: ["src/ref/price.mjs", "test/oracle/price.oracle.mjs"],
    corpus: "test/oracle/corpus/price/",
    min_cases: 200,
    interface: "price(order) in src/price.mjs",
  },
];
const NOT_DEPENDING = "reference oracle AC-4: step 3 delivers AC-4 and does not depend on step 2";
const BAD_COMMAND =
  'reference oracle AC-4: check command must be exactly "node <harness>" or "python3 <harness>" with a reference file as the harness';
const CLAIMS = ["AC-4", "T-2"];

function oraclePlan({ depends = [2], cmd = "node test/oracle/price.oracle.mjs", section = ["## Reference oracles", "", ORACLE_BULLET, ""] } = {}) {
  return contractPlanText({
    steps: [
      { n: 2, files: ["src/ref/price.mjs", "test/oracle/price.oracle.mjs"] },
      { n: 3, files: ["src/price.mjs"], depends },
    ],
    acs: [{ ac: "AC-4", step: 3, tag: "[behavioral_test] [new]", cmd }],
    extra: section ? section.join("\n") : "",
  });
}

let seq = 0;
function setup(label, planOpts) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "oracle.plan.md");
  write(planFile, oraclePlan(planOpts));
  return { dir, repo, planFile };
}

function preview(planFile, repo) {
  const ran = spawnSync(process.execPath, [PREVIEW, planFile, repo], { encoding: "utf8", env: { ...process.env }, timeout: 60000 });
  assert.equal(ran.status, 0, ran.stderr);
  return JSON.parse(ran.stdout);
}

const createCall = (repo, planFile) => ({
  plan_path: planFile,
  repo,
  path_env: process.env.PATH,
  qa_mcp_servers: { playwright: null },
  runtime: runtimeFor(CLAIMS),
});

const trackerOf = (repo) => path.join(repo, ".spec-ralph", "tracker.json");

test("P-1.4 a well-formed section is stored on the run, marks the reference task and is shown by the preview", async () => {
  const { dir, repo, planFile } = setup("valid");
  await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(CLAIMS) });
  const s = read(trackerOf(repo));
  assert.deepEqual(s.reference_oracles, ENTRIES);
  assert.deepEqual(s.reference_freeze, {});
  const t2 = s.tasks.find((t) => t.id === "T-2");
  const t3 = s.tasks.find((t) => t.id === "T-3");
  assert.equal(t2.reference_for, "AC-4");
  assert.equal(Object.hasOwn(t3, "reference_for"), false);

  const shown = preview(planFile, repo);
  assert.deepEqual(shown.reference_oracles, ENTRIES);
  assert.deepEqual(shown.problems.filter((p) => p.startsWith("reference oracle")), []);
});

test("P-1.4 a production step that does not depend on the reference step refuses creation, and preflight and preview list it", async () => {
  const { repo, planFile } = setup("no-depends", { depends: [] });
  const pre = await call("preflight_impl_run", createCall(repo, planFile));
  assert.equal(pre.ready, false);
  assert.ok(pre.problems.includes(NOT_DEPENDING), JSON.stringify(pre.problems));

  const err = await refused(call("create_impl_run", createCall(repo, planFile)));
  assert.match(err, /build preflight failed/);
  assert.ok(err.includes(NOT_DEPENDING), err);
  assert.equal(fs.existsSync(trackerOf(repo)), false);

  const shown = preview(planFile, repo);
  assert.ok(shown.problems.includes(NOT_DEPENDING), JSON.stringify(shown.problems));
});

test("P-1.4 an oracle AC whose check is a runner refuses creation with the check-command message, and the preview lists it", async () => {
  const { repo, planFile } = setup("npm", { cmd: "npm run oracle" });
  const err = await refused(call("create_impl_run", createCall(repo, planFile)));
  assert.match(err, /build preflight failed/);
  assert.ok(err.includes(BAD_COMMAND), err);
  assert.equal(fs.existsSync(trackerOf(repo)), false);

  const shown = preview(planFile, repo);
  assert.ok(shown.problems.includes(BAD_COMMAND), JSON.stringify(shown.problems));
});

test("a malformed oracle bullet refuses creation with its parse message", async () => {
  const bullet = ORACLE_BULLET.replace("min cases 200", "seed 3");
  const { repo, planFile } = setup("unknown-field", { section: ["## Reference oracles", "", bullet, ""] });
  const err = await refused(call("create_impl_run", createCall(repo, planFile)));
  assert.match(err, /build preflight failed/);
  assert.ok(err.includes("reference oracle AC-4: unknown field seed"), err);
  assert.equal(fs.existsSync(trackerOf(repo)), false);
});

test("P-1.4 a plan with no Reference oracles section stores reference_oracles [] and marks no task", async () => {
  const { dir, repo, planFile } = setup("none", { section: null });
  await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(CLAIMS) });
  const s = read(trackerOf(repo));
  assert.deepEqual(s.reference_oracles, []);
  assert.deepEqual(s.reference_freeze, {});
  assert.equal(s.tasks.some((t) => Object.hasOwn(t, "reference_for")), false);

  const shown = preview(planFile, repo);
  assert.deepEqual(shown.reference_oracles, []);
});

test("parsePlan validates oracles against the AC row's check command and every span of its cell", () => {
  const repo = path.join(root, "parse-only");
  fs.mkdirSync(repo, { recursive: true });
  const parse = (text) => parsePlan(text, process.env.PATH, repo);

  const ok = parse(oraclePlan());
  assert.deepEqual(ok.referenceOracles, ENTRIES);
  assert.deepEqual(ok.problems, []);

  const twoSpans = oraclePlan().replace(
    "`node test/oracle/price.oracle.mjs` |",
    "`node test/oracle/price.oracle.mjs` and `node x/other.mjs` |",
  );
  assert.ok(parse(twoSpans).problems.includes("reference oracle AC-4: check cell must hold only the check command"));

  const sharedCommand = oraclePlan({
    section: [
      "## Reference oracles",
      "",
      ORACLE_BULLET,
      "- AC-6: reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/b/`; interface price(order) in src/price.mjs",
      "",
    ],
  }).replace("| AC-4 | 3 | [behavioral_test] [new] `node test/oracle/price.oracle.mjs` |", "| AC-4 | 3 | [behavioral_test] [new] `node test/oracle/price.oracle.mjs` |\n| AC-6 | 3 | [behavioral_test] [new] `node test/oracle/price.oracle.mjs` |");
  assert.ok(parse(sharedCommand).problems.includes("reference oracle AC-6: check command is shared with oracle AC-4"));

  const refFileOnProduction = oraclePlan().replace("Files: `src/price.mjs`", "Files: `src/price.mjs`, `src/ref/price.mjs`");
  assert.ok(parse(refFileOnProduction).problems.includes("reference oracle AC-4: step 3 delivers AC-4 and lists reference file src/ref/price.mjs"));

  const none = parse(oraclePlan({ section: null }));
  assert.deepEqual(none.referenceOracles, []);
  assert.equal(none.tasks.some((t) => Object.hasOwn(t, "reference_for")), false);
});

test("an oracle whose files omit the reference implementation refuses creation with one problem", async () => {
  const harnessOnly = ORACLE_BULLET.replace("`src/ref/price.mjs`, ", "");
  const FILES_INCOMPLETE = `reference oracle AC-4: files must name the reference implementation and the harness in "${harnessOnly}"`;
  const { repo, planFile } = setup("harness-only", { section: ["## Reference oracles", "", harnessOnly, ""] });
  const parsed = parsePlan(fs.readFileSync(planFile, "utf8"), process.env.PATH, repo);
  assert.deepEqual(parsed.problems.filter((p) => p.startsWith("reference oracle")), [FILES_INCOMPLETE]);
  assert.deepEqual(parsed.referenceOracles, []);

  const err = await refused(call("create_impl_run", createCall(repo, planFile)));
  assert.match(err, /build preflight failed/);
  assert.ok(err.includes(FILES_INCOMPLETE), err);
  assert.equal(fs.existsSync(trackerOf(repo)), false);
});
