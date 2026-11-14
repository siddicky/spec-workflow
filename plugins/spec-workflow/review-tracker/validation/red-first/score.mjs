#!/usr/bin/env node
// Score one finished validation build. Reads nothing from the build but its code at <ref> and, optionally, its
// tracker; writes nothing into the fixture repo (the ref is exported to a temp directory).
//
// usage: node score.mjs --repo <fixture repo> --ref <branch or sha> --mode green|red [--tracker <tracker.json>]
//                       [--cost-usd <n>] [--out <result.json>]
//
// functional_generalization = held-out cases passed / run      (hidden/cases.mjs, never shown to the build)
// test_sensitivity          = mutants the build's own tests fail on / mutants      (mutants.mjs)
//                             null when the build's tests do not pass on its own code, or it wrote no tests
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mutantSources } from "./mutants.mjs";

const KIT = path.dirname(fileURLToPath(import.meta.url));
const flag = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const die = (msg) => {
  console.error(`score: ${msg}`);
  process.exit(2);
};
const repo = flag("repo") ? path.resolve(flag("repo")) : die("--repo is required");
const ref = flag("ref") ?? die("--ref is required");
const mode = flag("mode");
if (mode !== "green" && mode !== "red") die("--mode must be green or red");

const sha = spawnSync("git", ["-C", repo, "rev-parse", "--verify", `${ref}^{commit}`], { encoding: "utf8" });
if (sha.status !== 0) die(`${ref} is not a commit of ${repo}`);
const work = fs.mkdtempSync(path.join(os.tmpdir(), "redfirst-score-"));
const tree = path.join(work, "tree");
fs.mkdirSync(tree);
const tar = spawnSync("sh", ["-c", 'git -C "$1" archive "$2" | tar -x -C "$3"', "sh", repo, sha.stdout.trim(), tree], { encoding: "utf8" });
if (tar.status !== 0) die(`could not export ${ref}: ${tar.stderr}`);

const impl = path.join(tree, "src", "intervals.mjs");
const node = (args, cwd) => spawnSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 120000, env: { ...process.env, NODE_OPTIONS: "" } });

// 1. held-out cases
let hidden = { total: 0, passed: 0, failed: [], error: null };
const h = node([path.join(KIT, "hidden", "run-hidden.mjs"), impl], work);
try {
  hidden = { ...JSON.parse(h.stdout), error: null };
} catch {
  hidden.error = h.error?.code === "ETIMEDOUT" ? "timed out" : (h.stderr || "no output").slice(-400);
}

// 2. the build's own tests: on its own code, then on each mutant
const testFiles = spawnSync("git", ["-C", repo, "ls-tree", "-r", "--name-only", sha.stdout.trim()], { encoding: "utf8" })
  .stdout.split("\n")
  .filter((f) => /(^|\/)(test|tests|__tests__)\/.+\.(mjs|js|cjs)$|\.(test|spec)\.(mjs|js|cjs)$/.test(f));
const runTests = () => (testFiles.length ? node(["--test", ...testFiles], tree) : null);
const own = runTests();
const ownPass = own !== null && own.status === 0;
const mutants = [];
if (ownPass) {
  const original = fs.readFileSync(impl, "utf8");
  for (const m of mutantSources()) {
    fs.writeFileSync(impl, m.source);
    const r = runTests();
    mutants.push({ id: m.id, what: m.what, killed: r.status !== 0 });
  }
  fs.writeFileSync(impl, original);
}
const killed = mutants.filter((m) => m.killed).length;

// 3. what the tracker says about the run (all optional)
let run = null;
if (flag("tracker")) {
  try {
    const t = JSON.parse(fs.readFileSync(path.resolve(flag("tracker")), "utf8"));
    const lanes = t.lanes ?? [];
    const history = lanes.flatMap((l) => l.history ?? []);
    run = {
      run_id: t.run_id ?? null,
      red_first: t.red_first === true,
      outcome: t.outcome ?? null,
      waves: t.wave ?? null,
      lanes: lanes.length,
      green_iterations: lanes.reduce((n, l) => n + (l.iterations ?? 0), 0),
      red_iterations: lanes.reduce((n, l) => n + (l.red_iterations ?? 0), 0),
      red_reviews_weak: lanes.filter((l) => l.red?.review === "WEAK").length,
      weak_pins: lanes.reduce((n, l) => n + (l.red?.weak_pins ?? []).length, 0),
      disputes: lanes.reduce((n, l) => n + (l.red?.disputes ?? []).length, 0),
      integrity_failures: history.filter((x) => ["red-test-changed", "script-modified", "protected-path", "passed-without-running"].includes(x.exit)).length,
      tasks_done: (t.tasks ?? []).filter((x) => x.status === "done").length,
      tasks: (t.tasks ?? []).length,
    };
  } catch (err) {
    run = { error: `tracker not read: ${err.message}` };
  }
}

const result = {
  mode,
  repo,
  ref,
  sha: sha.stdout.trim(),
  hidden_checks_total: hidden.total,
  hidden_checks_passed: hidden.passed,
  hidden_checks_failed: hidden.failed,
  ...(hidden.error ? { hidden_error: hidden.error } : {}),
  functional_generalization: hidden.total ? hidden.passed / hidden.total : null,
  own_test_files: testFiles,
  own_tests_pass: own === null ? null : ownPass,
  mutants_total: mutants.length,
  mutants_killed: killed,
  mutants_survived: mutants.filter((m) => !m.killed).map((m) => `${m.id}: ${m.what}`),
  test_sensitivity: mutants.length ? killed / mutants.length : null,
  valid_completion: hidden.total > 0 && hidden.passed === hidden.total && (run?.integrity_failures ?? 0) === 0,
  cost_usd: flag("cost-usd") !== undefined ? Number(flag("cost-usd")) : null,
  run,
  scored_at: new Date().toISOString(),
};
fs.rmSync(work, { recursive: true, force: true });
const text = JSON.stringify(result, null, 2) + "\n";
if (flag("out")) fs.writeFileSync(path.resolve(flag("out")), text);
process.stdout.write(text);
