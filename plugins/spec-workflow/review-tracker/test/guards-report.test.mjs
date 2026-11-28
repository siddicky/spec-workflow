// close_impl_run and the guards registered beside the plan (server/impl.mjs: tools.close_impl_run, writeReport; the manifest
// format is server/guards.mjs). At close the server reads every `*.guards.json` in the plan file's directory, diffs each repo
// from its base to the final integration head, matches the covered paths, writes a `## Guards affected by this build` section
// into report.md and returns `affected_guards`. An error never blocks the close: it is an event, and for a failure of the
// whole computation also a `not computed:` line in the report.
//
// New-rules builds in temp repos, in-process, with the fake docker standing in for Docker (the harness of proof-report.test.mjs:
// test/helpers/realign.mjs). Most tests close the run `aborted` (always allowed) after committing onto the integration branch
// in the repo, which is all the server reads: its head. One test closes `complete` after a real lane and merge.
// Each test has its own plan directory: the manifests the server reads are the ones beside the plan, so a shared directory
// would leak one test's manifest into another's count.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, read, git, makeRepo, makeWorkspace, writePlan, createNewRulesBuild, claimsOf, checkFor, execRules, installFakeDocker, drivers } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-guards-report-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
Object.assign(process.env, {
  HOME: path.join(root, "home"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions"),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools } = await import("../server/review-tracker.mjs");
const dock = installFakeDocker(root, { exec: execRules(claimsOf({ steps: 1 })) });
const D = drivers(tools);

const COVERED = "src/checkout.ts";
const OTHER = "src/other.ts";
const BASE_FILES = { [COVERED]: "export function retryCharge(key) {\n  return provider.charge({ key });\n}\n", [OTHER]: "export const other = 1;\n" };
const CHANGED = "export function retryCharge(key) {\n  return provider.charge({ key, retry: true });\n}\n";
const SLUG = "checkout-retry";
const PROPERTY = "A retry never charges twice";
const SECTION = "## Guards affected by this build";

// ---- manifests (the format of server/guards.mjs)

const cover = (p, repo) => ({ ...(repo ? { repo } : {}), path: p, symbols: ["retryCharge"], sha256: "0".repeat(64) });
const guard = (n, property, coverage) => ({ guard_id: `G-${n}`, known_issue: `KI-${n}`, property, kind: "safety", status: "model_checked", date: "2026-11-20", coverage });
const manifest = (slug, guards) => ({ schema_version: 1, slug, updated_at: "2026-11-20T00:00:00.000Z", guards });

// ---- a build, a change on its integration branch, a close

// A repo (with the base files), a plan in a directory of its own, the manifest files beside the plan (name -> object or text),
// and a new-rules build over them. The plan and its directory are outside the repo.
async function setup(name, { manifests = {}, files = BASE_FILES } = {}) {
  const dir = path.join(root, name);
  const specs = path.join(dir, "specs");
  const repo = makeRepo(dir, "repo", { stateDir, files });
  const plan = writePlan(specs, name, { steps: 1 });
  for (const [file, doc] of Object.entries(manifests)) write(path.join(specs, file), doc);
  const build = await createNewRulesBuild(tools, root, { name, repo, plan, plan_opts: { steps: 1 } });
  return { dir, specs, repo, build };
}

// Commit onto the run's integration branch in a worktree of its own (the repo's checkout stays on main and clean); returns the
// new head. The branch must already exist: the server creates it with the run, and a missing one fails here.
function commitOnIntegration(build, repo, change, alias = null) {
  const st = read(build.state_file);
  const branch = alias ? st.repos[alias].integration_branch : st.integration_branch;
  git(repo, "rev-parse", "--verify", `refs/heads/${branch}`);
  const wt = path.join(fs.mkdtempSync(path.join(root, "wt-")), "tree");
  git(repo, "worktree", "add", "-q", wt, branch);
  try {
    change(wt);
    git(wt, "add", "-A");
    git(wt, "commit", "-q", "-m", "build change");
  } finally {
    git(repo, "worktree", "remove", "--force", wt);
  }
  return git(repo, "rev-parse", `refs/heads/${branch}`);
}

// close the run `aborted`; the result, the report text and the saved state
async function closeAborted(build) {
  const res = await tools.close_impl_run.run({ run_id: build.run_id, outcome: "aborted", reason: "fixture" });
  return { res, text: fs.readFileSync(res.report, "utf8"), state: read(build.state_file) };
}

// the body of the guards section of a report (the heading is there exactly once)
function guardsSection(text) {
  assert.equal(text.split(SECTION).length - 1, 1, `the report has one "${SECTION}" section`);
  const rest = text.slice(text.indexOf(SECTION) + SECTION.length);
  const end = rest.indexOf("\n## ");
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

// the line the report puts before the table or the none-line when a manifest or a diff could not be read
const incomplete = (...problems) => `incomplete, these could not be read: ${problems.join("; ")}`;
const events = (state) => state.events.map((e) => e.what);
const guardEvents = (state) => events(state).filter((w) => w.startsWith("guards: "));

// ---- the tests

test("a build whose integration head changed a covered file lists the guard in the close result and in the report", async () => {
  const guards = [guard(2, PROPERTY, [cover(COVERED)]), guard(5, "an unrelated rule", [cover(OTHER)])];
  const { repo, build } = await setup("t1", { manifests: { [`${SLUG}.guards.json`]: manifest(SLUG, guards) } });
  const base = read(build.state_file).base_sha;
  const head = commitOnIntegration(build, repo, (wt) => write(path.join(wt, COVERED), CHANGED));
  assert.notEqual(head, base, "the integration head moved off the base");

  const { res, text, state } = await closeAborted(build);
  assert.equal(res.status, "closed");
  assert.equal(res.head_sha, head);
  assert.deepEqual(res.affected_guards, [{ slug: SLUG, known_issue: "KI-2", property: PROPERTY, files: [COVERED] }]);
  assert.deepEqual(Object.keys(res.affected_guards[0]).sort(), ["files", "known_issue", "property", "slug"]);

  const section = guardsSection(text);
  const rows = section.split("\n").filter((l) => l.includes("KI-2"));
  assert.equal(rows.length, 1, "one row for the guard");
  assert.ok(rows[0].includes(PROPERTY), rows[0]);
  assert.ok(rows[0].includes(`\`${COVERED}\``), rows[0]);
  assert.ok(rows[0].includes(`\`/spec-guard ${SLUG} --check\``), rows[0]);
  assert.ok(!section.includes("KI-5"), "the guard covering an unchanged file is not listed");
  assert.ok(!section.includes("incomplete"), "nothing could not be read");
  assert.deepEqual(state.affected_guards.problems, []);
  assert.deepEqual(guardEvents(state), [], "nothing went wrong");
});

test("a guard that covers only a file the build did not change is not affected, and the report says how many are registered", async () => {
  const { repo, build } = await setup("t2", { manifests: { [`${SLUG}.guards.json`]: manifest(SLUG, [guard(5, "an unrelated rule", [cover(OTHER)])]) } });
  const base = read(build.state_file).base_sha;
  const head = commitOnIntegration(build, repo, (wt) => write(path.join(wt, COVERED), CHANGED));
  assert.notEqual(head, base, "the build changed a file, so an empty answer is not an empty diff");

  const { res, text } = await closeAborted(build);
  assert.deepEqual(res.affected_guards, []);
  assert.equal(guardsSection(text), "none: no registered guard covers a file this build changed (1 registered)");
  assert.ok(!guardsSection(text).includes("/spec-guard"), "no next step is offered");
});

test("no manifest beside the plan: the report says none registered and the result lists no guard", async () => {
  const { repo, build, specs } = await setup("t3");
  assert.deepEqual(fs.readdirSync(specs).filter((f) => f.endsWith(".guards.json")), []);
  commitOnIntegration(build, repo, (wt) => write(path.join(wt, COVERED), CHANGED));

  const { res, text, state } = await closeAborted(build);
  assert.equal(res.status, "closed");
  assert.deepEqual(res.affected_guards, []);
  assert.equal(guardsSection(text), "none registered beside the plan");
  assert.deepEqual(state.affected_guards.problems, []);
  assert.deepEqual(guardEvents(state), []);
});

test("a manifest that is not valid JSON is skipped: the close succeeds, no guard is listed and the skipped file is an event", async () => {
  const { repo, build, specs } = await setup("t4", { manifests: { "broken.guards.json": "{ this is not json" } });
  commitOnIntegration(build, repo, (wt) => write(path.join(wt, COVERED), CHANGED));

  const { res, text, state } = await closeAborted(build);
  assert.equal(res.status, "closed");
  assert.equal(res.outcome, "aborted");
  assert.deepEqual(res.affected_guards, []);
  assert.equal(state.status, "closed");
  const problem = `${path.join(specs, "broken.guards.json")} is not JSON`;
  assert.deepEqual(guardEvents(state), [`guards: ${problem}`]);
  assert.deepEqual(state.affected_guards.problems, [problem]);
  // the report does not read as a clean "none registered": it names the file it could not read, then says what it found
  assert.equal(guardsSection(text), `${incomplete(problem)}\n\nnone registered beside the plan`);
  assert.ok(!guardsSection(text).includes("|"), "no table");
});

test("a manifest that is not valid JSON beside a valid one: the valid one is still matched", async () => {
  const manifests = { "broken.guards.json": "{ this is not json", [`${SLUG}.guards.json`]: manifest(SLUG, [guard(2, PROPERTY, [cover(COVERED)])]) };
  const { repo, build } = await setup("t4b", { manifests });
  commitOnIntegration(build, repo, (wt) => write(path.join(wt, COVERED), CHANGED));

  const { res, text, state } = await closeAborted(build);
  assert.equal(res.status, "closed");
  assert.deepEqual(res.affected_guards, [{ slug: SLUG, known_issue: "KI-2", property: PROPERTY, files: [COVERED] }]);
  const section = guardsSection(text);
  assert.ok(section.includes("KI-2"));
  assert.equal(guardEvents(state).length, 1);
  assert.match(guardEvents(state)[0], /broken\.guards\.json is not JSON$/);
  // the incomplete line comes before the table
  const lines = section.split("\n");
  assert.match(lines[0], /^incomplete, these could not be read: .*broken\.guards\.json is not JSON$/);
  assert.ok(lines.findIndex((l) => l.includes("KI-2")) > 0, "the table follows");
  assert.ok(!lines[0].includes("future") && !lines[0].includes(`${SLUG}.guards.json`), "the readable manifest is not named as a problem");
});

test("JSON that is not a guard manifest (another schema_version, no guards list) is skipped with an event", async () => {
  const manifests = {
    "future.guards.json": { schema_version: 2, slug: "future", guards: [guard(2, PROPERTY, [cover(COVERED)])] },
    "noguards.guards.json": { schema_version: 1, slug: "noguards" },
  };
  const { repo, build, specs } = await setup("t4c", { manifests });
  commitOnIntegration(build, repo, (wt) => write(path.join(wt, COVERED), CHANGED));

  const { res, text, state } = await closeAborted(build);
  assert.equal(res.status, "closed");
  assert.deepEqual(res.affected_guards, []);
  const problems = [
    `${path.join(specs, "future.guards.json")} is not a guard manifest (schema_version 1)`,
    `${path.join(specs, "noguards.guards.json")} is not a guard manifest (schema_version 1)`,
  ];
  assert.deepEqual(guardEvents(state), problems.map((p) => `guards: ${p}`));
  assert.deepEqual(state.affected_guards.problems, problems);
  assert.equal(guardsSection(text), `${incomplete(...problems)}\n\nnone registered beside the plan`);
});

test("a build that deletes a covered file still affects the guard", async () => {
  const { repo, build } = await setup("t5", { manifests: { [`${SLUG}.guards.json`]: manifest(SLUG, [guard(2, PROPERTY, [cover(COVERED)])]) } });
  commitOnIntegration(build, repo, (wt) => fs.rmSync(path.join(wt, COVERED)));

  const { res } = await closeAborted(build);
  assert.deepEqual(res.affected_guards, [{ slug: SLUG, known_issue: "KI-2", property: PROPERTY, files: [COVERED] }]);
});

test("a build that renames a covered file affects the guard, naming the covered (old) path", async () => {
  const { repo, build } = await setup("t5b", { manifests: { [`${SLUG}.guards.json`]: manifest(SLUG, [guard(2, PROPERTY, [cover(COVERED)])]) } });
  // the content is unchanged, so git sees a pure rename: the case a plain `diff --name-only` reports by its new name only
  commitOnIntegration(build, repo, (wt) => fs.renameSync(path.join(wt, COVERED), path.join(wt, "src/pay.ts")));
  const st = read(build.state_file);
  assert.match(git(repo, "diff", "--name-status", "--find-renames", st.base_sha, `refs/heads/${st.integration_branch}`, "--"), /^R100\t/, "git sees a pure rename");

  const { res, text } = await closeAborted(build);
  assert.deepEqual(res.affected_guards, [{ slug: SLUG, known_issue: "KI-2", property: PROPERTY, files: [COVERED] }]);
  assert.ok(guardsSection(text).includes(`\`${COVERED}\``));
});

test("a guard that covers the rename's new path is affected too", async () => {
  const { repo, build } = await setup("t5c", { manifests: { [`${SLUG}.guards.json`]: manifest(SLUG, [guard(2, PROPERTY, [cover("src/pay.ts")])]) } });
  commitOnIntegration(build, repo, (wt) => fs.renameSync(path.join(wt, COVERED), path.join(wt, "src/pay.ts")));

  const { res } = await closeAborted(build);
  assert.deepEqual(res.affected_guards, [{ slug: SLUG, known_issue: "KI-2", property: PROPERTY, files: ["src/pay.ts"] }]);
});

test("a covered file with a non-ASCII path that changed affects the guard, named as it is on disk", async () => {
  const file = "src/café.ts";
  const files = { ...BASE_FILES, [file]: "export const price = 1;\n" };
  const { repo, build } = await setup("t5d", { files, manifests: { [`${SLUG}.guards.json`]: manifest(SLUG, [guard(2, PROPERTY, [cover(file)])]) } });
  commitOnIntegration(build, repo, (wt) => write(path.join(wt, file), "export const price = 2;\n"));

  const { res, text } = await closeAborted(build);
  assert.deepEqual(res.affected_guards, [{ slug: SLUG, known_issue: "KI-2", property: PROPERTY, files: [file] }]);
  const section = guardsSection(text);
  assert.ok(section.includes(`\`${file}\``), section);
  assert.ok(!section.includes("\\303"), "the path is not git's quoted, escaped form");
});

test("a guard of another slug beside the plan is matched too, each row naming its own slug", async () => {
  const manifests = {
    [`${SLUG}.guards.json`]: manifest(SLUG, [guard(2, PROPERTY, [cover(COVERED)])]),
    "inventory.guards.json": manifest("inventory", [guard(7, "stock never goes negative", [cover(COVERED), cover(OTHER)])]),
  };
  const { repo, build } = await setup("t6", { manifests });
  commitOnIntegration(build, repo, (wt) => { write(path.join(wt, COVERED), CHANGED); write(path.join(wt, OTHER), "export const other = 2;\n"); });

  const { res, text } = await closeAborted(build);
  assert.deepEqual(res.affected_guards, [
    { slug: SLUG, known_issue: "KI-2", property: PROPERTY, files: [COVERED] },
    { slug: "inventory", known_issue: "KI-7", property: "stock never goes negative", files: [COVERED, OTHER] },
  ]);
  const section = guardsSection(text);
  assert.ok(section.includes(`\`/spec-guard ${SLUG} --check\``));
  assert.ok(section.includes("`/spec-guard inventory --check`"));
});

test("a workspace build matches coverage by repo alias: the same path in the repo that did not change is not affected", async () => {
  const claims = claimsOf({ steps: 2 });
  dock.setControl({ exec: execRules(claims), model: { services: { "web-alpha": { build: { context: "." } }, "web-beta": { build: { context: "." } } } } });
  const { ws, repos } = makeWorkspace(root, "ws-t7", ["alpha", "beta"], { stateDir, files: { "src/pay.ts": "export const pay = 1;\n" } });
  const specs = path.join(root, "specs-t7");
  const plan = writePlan(specs, "t7", { steps: 2, repos: ["alpha", "beta"] });
  write(path.join(specs, "pay.guards.json"), manifest("pay", [
    guard(1, "a payment is never taken twice", [cover("src/pay.ts", "beta")]),
    guard(2, "a refund never exceeds the charge", [cover("src/pay.ts", "alpha")]),
  ]));
  const build = await createNewRulesBuild(tools, root, {
    name: "t7", workspace: ws, plan, plan_opts: { steps: 2, repos: ["alpha", "beta"] },
    runtime: { checks: Object.fromEntries(claims.map((c, i) => [c, { ...checkFor(c), service: i ? "web-beta" : "web-alpha" }])) },
  });
  const state = read(build.state_file);
  assert.deepEqual(Object.keys(state.repos).sort(), ["alpha", "beta"]);
  const head = commitOnIntegration(build, repos.beta, (wt) => write(path.join(wt, "src/pay.ts"), "export const pay = 2;\n"), "beta");
  assert.notEqual(head, state.repos.beta.base_sha);

  const { res, text } = await closeAborted(build);
  assert.equal(res.status, "closed");
  assert.deepEqual(res.affected_guards, [{ slug: "pay", known_issue: "KI-1", property: "a payment is never taken twice", files: ["beta:src/pay.ts"] }]);
  const section = guardsSection(text);
  assert.ok(section.includes("`beta:src/pay.ts`"), section);
  assert.ok(!section.includes("KI-2"), "the alpha guard is not listed");
});

test("a build closed complete after a real lane and merge lists the guard that covers a file the lane added", async () => {
  dock.setControl({ exec: execRules(claimsOf({ steps: 1 })) });
  const guards = [guard(3, "the first file is always written", [cover("src/f1.txt")]), guard(5, "an unrelated rule", [cover(OTHER)])];
  const { build } = await setup("t8", { manifests: { [`${SLUG}.guards.json`]: manifest(SLUG, guards) } });
  await D.call("route_wave", { run_id: build.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(build, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(build, lane.lane_id, "T-1");
  const merged = await D.merge(build);
  assert.equal(merged.all_checks_passed, true);
  await D.gateReview(build);

  const res = await D.call("close_impl_run", { run_id: build.run_id, outcome: "complete", reason: "fixture" });
  assert.equal(res.outcome, "complete");
  assert.deepEqual(res.affected_guards, [{ slug: SLUG, known_issue: "KI-3", property: "the first file is always written", files: ["src/f1.txt"] }]);
  const section = guardsSection(fs.readFileSync(res.report, "utf8"));
  assert.ok(section.includes("KI-3") && !section.includes("KI-5"), section);
  assert.ok(section.includes(`\`/spec-guard ${SLUG} --check\``), section);
});

test("a diff git cannot compute never blocks the close: the guard is not listed and the failure is an event", async () => {
  const { repo, build, specs } = await setup("t9", { manifests: { [`${SLUG}.guards.json`]: manifest(SLUG, [guard(2, PROPERTY, [cover(COVERED)])]) } });
  commitOnIntegration(build, repo, (wt) => write(path.join(wt, COVERED), CHANGED));
  const state = read(build.state_file);
  write(build.state_file, { ...state, base_sha: "1".repeat(40) });

  const { res, text, state: closed } = await closeAborted(build);
  assert.equal(res.status, "closed");
  assert.deepEqual(res.affected_guards, []);
  const problem = `git cannot diff ${"1".repeat(40)}..${closed.final_head} in ${repo}`;
  assert.deepEqual(guardEvents(closed), [`guards: ${problem}`]);
  assert.deepEqual(closed.affected_guards.problems, [problem]);
  // not a clean all-clear: the report says the diff could not be read, then what the registered guards matched against nothing
  assert.equal(guardsSection(text), `${incomplete(problem)}\n\nnone: no registered guard covers a file this build changed (1 registered)`);
  assert.ok(fs.existsSync(path.join(specs, `${SLUG}.guards.json`)), "the manifest was only read");
});

test("a failure of the whole computation is reported as not computed, in the report and as an event, and the close succeeds", async () => {
  const { build } = await setup("t10");
  const state = read(build.state_file);
  write(build.state_file, { ...state, plan_path: 42 });

  const { res, text, state: closed } = await closeAborted(build);
  assert.equal(res.status, "closed");
  assert.deepEqual(res.affected_guards, []);
  assert.match(guardsSection(text), /^not computed: /);
  assert.equal(guardEvents(closed).length, 1);
  assert.match(guardEvents(closed)[0], /^guards: not computed: /);
});
