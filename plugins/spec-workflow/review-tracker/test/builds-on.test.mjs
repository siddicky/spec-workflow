// The plan rule "what a step builds on" (PD-12): `Builds on:` paths are checked in the base commit's tree (or against the Files of
// a step the citing step depends on), by the plan preview and by `create_impl_run` and its dry run. In-process for the tools,
// the plan preview script as a child process, with the fake docker standing in for Docker. Never calls the old-rules setter.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, write, read, git, makeRepo, makeWorkspace, runtimeFor, execRules, createNewRulesBuild, refused, installFakeDocker, passingPreflight,
} from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const PREVIEW = path.join(TRACKER, "..", "skills", "spec-flow", "scripts", "preview_plan.mjs");
const root = tmpRoot("rt-builds-on-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
const { parsePlan, declaredPaths } = await import("../server/impl.mjs");
installFakeDocker(root, { exec: execRules(Array.from({ length: 4 }, (_, i) => `AC-${i + 1}`)) });

// A plan of the given steps. Step i delivers AC-i (its file exists). `builds`: undefined = no "Builds on:" line, "nothing" =
// `nothing (new)`, else the paths cited. `depends`: step numbers. `repo`: the alias, for a workspace plan.
let counter = 0;
function plan(steps, { repos = null } = {}) {
  const lines = steps.map((s, i) => {
    const n = i + 1;
    return [
      `${n}. **Step ${n}.**`,
      `   Depends on: ${s.depends?.length ? s.depends.map((d) => `step ${d}`).join(", ") : "none"}`,
      ...(s.builds === undefined ? [] : [`   Builds on: ${s.builds === "nothing" ? "nothing (new)" : s.builds.map((p) => `\`${p}\``).join(", ")}`]),
      ...(s.profile ?? []).map((line) => `   ${line}`),
      `   Files: \`${s.file ?? `src/f${n}.txt`}\``,
      ...(repos ? [`   Repo: ${s.repo}`] : []),
    ].join("\n");
  });
  const rows = steps.map((s, i) => `| AC-${i + 1} | ${i + 1} | [static_assertion] [new] \`test -f ${s.file ?? `src/f${i + 1}.txt`}\` |`);
  const reposSection = repos ? `## Repos\n\n${repos.map((a) => `- \`${a}\` — the ${a} repo`).join("\n")}\n\n` : "";
  const file = path.join(root, `bo-${++counter}.plan.md`);
  write(file, `# fixture plan\n> Status: APPROVED by user on 2026-11-20\n\n${reposSection}## Steps\n\n${lines.join("\n\n")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${rows.join("\n")}\n`);
  return file;
}

// the plan preview as a person runs it: JSON on standard output
function preview(planFile, repoOrWorkspace, ...options) {
  const ran = spawnSync(process.execPath, [PREVIEW, planFile, repoOrWorkspace, ...options], { encoding: "utf8", env: { ...process.env }, timeout: 60000 });
  assert.equal(ran.status, 0, ran.stderr);
  return JSON.parse(ran.stdout);
}

const claims = (n) => Array.from({ length: n }, (_, i) => `AC-${i + 1}`);
const callFor = (planFile, where, n) => ({
  plan_path: planFile,
  ...where,
  path_env: process.env.PATH,
  qa_mcp_servers: { playwright: null },
  runtime: runtimeFor(claims(n)),
});
const hasRunDir = (repo) => fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json"));
const mentions = (text, step, p) => new RegExp(`step ${step}\\b[^\\n]*${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text);

test("P-10.1 a Builds on path that is absent everywhere, only untracked in the working directory, or declared only by a step this one does not depend on is a problem in the preview and refuses create_impl_run, naming step and path", async () => {
  const cases = [
    { name: "absent", steps: [{ builds: "nothing" }, { builds: ["docs/nowhere.md"] }], path: "docs/nowhere.md" },
    { name: "untracked", steps: [{ builds: "nothing" }, { builds: ["src/untracked.txt"] }], path: "src/untracked.txt", untracked: true },
    // step 2 cites src/f1.txt, which step 1 declares, but step 2 does not depend on step 1
    { name: "unrelated", steps: [{ builds: "nothing" }, { builds: ["src/f1.txt"], depends: [] }], path: "src/f1.txt" },
  ];
  for (const c of cases) {
    const repo = makeRepo(root, `p101-${c.name}`, { stateDir });
    if (c.untracked) write(path.join(repo, c.path), "not committed\n");
    const planFile = plan(c.steps);
    const out = preview(planFile, repo);
    assert.ok(out.problems.some((p) => mentions(p, 2, c.path)), `${c.name}: preview problems ${JSON.stringify(out.problems)}`);
    assert.equal(out.problems.filter((p) => /Builds on/.test(p)).length, 1, `${c.name}: only step 2 is wrong`);
    const call = callFor(planFile, { repo }, 2);
    const dry = await tools.preflight_impl_run.run(call);
    assert.equal(dry.ready, false);
    assert.ok(dry.problems.some((p) => mentions(p, 2, c.path)), `${c.name}: dry run problems ${JSON.stringify(dry.problems)}`);
    const msg = await refused(tools.create_impl_run.run(call));
    assert.ok(mentions(msg, 2, c.path), `${c.name}: ${msg}`);
    assert.equal(hasRunDir(repo), false, `${c.name}: nothing created`);
  }
});

test("P-10.2 a path a depended-on step declares (directly or through another step) and `nothing (new)` produce no problem and no warning", async () => {
  const repo = makeRepo(root, "p102", { stateDir, files: { "lib/base.txt": "base\n" } });
  const planFile = plan([
    { builds: "nothing" },
    { builds: ["src/f1.txt", "lib/base.txt"], depends: [1] },
    { builds: ["src/f1.txt", "src/f2.txt"], depends: [2] },
  ]);
  const out = preview(planFile, repo);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.warnings.filter((w) => /Builds on/.test(w)), []);
  const dry = await tools.preflight_impl_run.run(callFor(planFile, { repo }, 3));
  assert.deepEqual(dry.problems.filter((p) => /Builds on/.test(p)), []);
  assert.deepEqual(dry.warnings.filter((w) => /Builds on/.test(w)), []);
  const build = await createNewRulesBuild(tools, root, { name: "p102", repo, plan: planFile, plan_opts: { steps: 3 } });
  assert.deepEqual(build.warnings.filter((w) => /Builds on/.test(w)), []);
  assert.deepEqual(read(build.state_file).tasks.map((t) => t.builds_on), [[], ["src/f1.txt", "lib/base.txt"], ["src/f1.txt", "src/f2.txt"]], "stored per task");
});

test("P-10.3 a step with no Builds on line is a warning naming the step in the preview, the dry run and the created build, and the build is not refused", async () => {
  const repo = makeRepo(root, "p103", { stateDir });
  const planFile = plan([{ builds: "nothing" }, {}]);
  const out = preview(planFile, repo);
  assert.equal(out.warnings.filter((w) => /step 2\b.*Builds on/.test(w)).length, 1, JSON.stringify(out.warnings));
  assert.ok(!out.warnings.some((w) => /step 1\b.*Builds on/.test(w)));
  assert.deepEqual(out.problems, []);
  const dry = await tools.preflight_impl_run.run(callFor(planFile, { repo }, 2));
  assert.equal(dry.ready, true, JSON.stringify(dry.problems));
  assert.ok(dry.warnings.some((w) => /step 2\b.*Builds on/.test(w)), JSON.stringify(dry.warnings));
  const build = await createNewRulesBuild(tools, root, { name: "p103", repo, plan: planFile, plan_opts: { steps: 2 } });
  assert.equal(build.resumed, false);
  assert.ok(build.warnings.some((w) => /step 2\b.*Builds on/.test(w)), JSON.stringify(build.warnings));
  assert.ok(!build.warnings.some((w) => /step 1\b.*Builds on/.test(w)));
});

test("P-10.4 two steps whose only shared path is on their Builds on lines are both first-wave candidates and do not declare it", async () => {
  const repo = makeRepo(root, "p104", { stateDir, files: { "lib/shared.txt": "shared\n" } });
  const planFile = plan([{ builds: ["lib/shared.txt"] }, { builds: ["lib/shared.txt"] }]);
  const out = preview(planFile, repo);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.wave_1, ["T-1", "T-2"]);
  const parsed = parsePlan(fs.readFileSync(planFile, "utf8"), process.env.PATH, repo);
  for (const t of parsed.tasks) {
    assert.deepEqual(t.builds_on, ["lib/shared.txt"]);
    assert.ok(!declaredPaths(t.step_text).includes("lib/shared.txt"), `${t.id} declares ${declaredPaths(t.step_text)}`);
  }
  // the routing itself: a build of this plan puts both in its first wave (one lane per task, no shared file)
  const build = await createNewRulesBuild(tools, root, { name: "p104", repo, plan: planFile, plan_opts: { steps: 2 } });
  const wave = await tools.route_wave.run({ run_id: build.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  assert.deepEqual(wave.picked, ["T-1", "T-2"]);
  assert.deepEqual(wave.deferred, []);
  assert.deepEqual(wave.conflicts, []);
});

test("P-10.5 with a branch checked out that has the cited path and a recipe whose base_branch tip does not, the preview reports the problem and names the commit it checked", () => {
  const repo = makeRepo(root, "p105", { stateDir });
  const tip = git(repo, "rev-parse", "main");
  git(repo, "checkout", "-q", "-b", "topic");
  write(path.join(repo, "src", "topic-only.txt"), "only on topic\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "topic");
  assert.notEqual(git(repo, "rev-parse", "HEAD"), tip);
  const out = preview(plan([{ builds: "nothing" }, { builds: ["src/topic-only.txt"] }]), repo);
  assert.ok(out.problems.some((p) => mentions(p, 2, "src/topic-only.txt")), JSON.stringify(out.problems));
  assert.ok(out.problems.some((p) => p.includes(tip)), "the problem names the commit it checked");
  assert.equal(out.builds_on_checked_in.repo.commit, tip);
  assert.match(out.builds_on_checked_in.repo.source, /base_branch main/);
});

test("P-10.6 create_impl_run with a checkout that is not the base branch's tip is refused naming the repo and branch, even when the checkout has the path; the same plan, with the path committed on the base branch and that branch checked out, is created", async () => {
  const repo = makeRepo(root, "p106", { stateDir });
  git(repo, "checkout", "-q", "-b", "topic");
  write(path.join(repo, "src", "topic-only.txt"), "only on topic\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "topic");
  const planFile = plan([{ builds: "nothing" }, { builds: ["src/topic-only.txt"] }]);
  const call = callFor(planFile, { repo }, 2);
  const msg = await refused(tools.create_impl_run.run(call));
  assert.ok(msg.includes(repo), msg);
  assert.match(msg, /not the tip of main/);
  assert.equal(hasRunDir(repo), false);

  // the operator corrects the base: the cited file is committed on main and main is checked out; same repo, same plan, same call
  git(repo, "checkout", "-q", "main");
  write(path.join(repo, "src", "topic-only.txt"), "now on main\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "the cited file, on main");
  assert.equal(git(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  await passingPreflight(tools, root, call);
  const build = await tools.create_impl_run.run(call);
  assert.equal(build.resumed, false);
  assert.ok(hasRunDir(repo), "the run is created");
  assert.equal(git(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main");
});

test("P-10.7 in a two-repo plan a Builds on path is checked in the step's own repo: one only in the other repo's base commit is a problem, one in its own is not", async () => {
  const { ws, repos } = makeWorkspace(root, "ws-p107", ["alpha", "beta"], { stateDir, perRepo: { beta: { files: { "lib/beta-only.txt": "beta\n" } }, alpha: { files: { "lib/alpha-only.txt": "alpha\n" } } } });
  // step 1 (alpha) cites a path only beta has; step 2 (beta) cites its own; step 3 (beta) cites a path only step 1 (alpha) declares
  const planBad = plan([
    { repo: "alpha", builds: ["lib/beta-only.txt"], file: "src/a1.txt" },
    { repo: "beta", builds: ["lib/beta-only.txt"], file: "src/b2.txt" },
    { repo: "beta", builds: ["src/a1.txt"], depends: [1], file: "src/b3.txt" },
  ], { repos: ["alpha", "beta"] });
  const out = preview(planBad, ws);
  assert.ok(out.problems.some((p) => mentions(p, 1, "lib/beta-only.txt") && /alpha/.test(p)), JSON.stringify(out.problems));
  assert.ok(out.problems.some((p) => mentions(p, 3, "src/a1.txt")), "a step of another repo does not satisfy it");
  assert.ok(!out.problems.some((p) => mentions(p, 2, "lib/beta-only.txt")), "its own repo has it");
  assert.deepEqual(Object.keys(out.builds_on_checked_in), ["alpha", "beta"]);
  const call = callFor(planBad, { workspace: ws }, 3);
  const msg = await refused(tools.create_impl_run.run(call));
  assert.ok(mentions(msg, 1, "lib/beta-only.txt"), msg);
  assert.ok(mentions(msg, 3, "src/a1.txt"), msg);
  for (const r of Object.values(repos)) assert.equal(hasRunDir(r), false);

  const planGood = plan([
    { repo: "alpha", builds: ["lib/alpha-only.txt"], file: "src/a1.txt" },
    { repo: "beta", builds: ["lib/beta-only.txt"], file: "src/b2.txt" },
  ], { repos: ["alpha", "beta"] });
  const ok = preview(planGood, ws);
  assert.deepEqual(ok.problems, []);
  const build = await createNewRulesBuild(tools, root, { name: "p107", workspace: ws, plan: planGood, plan_opts: { steps: 2 } });
  assert.equal(build.resumed, false);
});

// Not a plan pin (the plan has P-10.1 to P-10.7): a cited path and a declared path are compared as written, whatever the path looks like.
const SHAPES = [
  ["extensionless", "bin/t10-tool", "tools/t10-tool"],
  ["dotfile", ".t10-gitignore", "cfg/.t10-env.example"],
  // the cited path is a directory: a tree entry of the commit (it holds gen/t10/dir/x.txt), not a regular file
  ["nested directory", "gen/t10/out","gen/t10/dir", "gen/t10/dir/x.txt"],
];
for (const [kind, declared, inTreeOnly, fileToWrite = inTreeOnly] of SHAPES) {
  test(`Builds on table (${kind}) a path on a dependency's Files line, direct or transitive, or present only in the commit tree, satisfies Builds on; one in neither is a problem`, () => {
    const repo = makeRepo(root, `table-${kind.replace(/\W+/g, "")}`, { stateDir, files: { [fileToWrite]: "x\n" } });
    const text = (cited) => [
      "## Steps", "",
      "1. Generate.", "   Depends on: none", "   Builds on: nothing (new)", `   Files: \`${declared}\``, "",
      "2. Direct.", "   Depends on: step 1", `   Builds on: \`${cited}\``, "   Files: `src/a.mjs`", "",
      "3. Transitive.", "   Depends on: step 2", `   Builds on: \`${cited}\``, "   Files: `src/b.mjs`", "",
      "4. Unrelated to step 1.", "   Depends on: none", `   Builds on: \`${inTreeOnly}\``, "   Files: `src/c.mjs`", "",
      "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
      "| AC-1 | 4 | `node --version` |",
    ].join("\n");
    const found = (cited) => parsePlan(text(cited), process.env.PATH, repo, null, "HEAD").problems.filter((p) => /Builds on/.test(p));
    assert.deepEqual(found(declared), [], "declared on the Files line of a dependency (steps 2 and 3)");
    assert.deepEqual(found(inTreeOnly), [], "present only in the commit tree");
    const missing = found(`${declared}-missing`);
    assert.equal(missing.length, 2, "absent everywhere: steps 2 and 3");
    assert.ok(missing.every((p) => /^step [23]:/.test(p)));
    // step 4 does not depend on step 1: its declaration does not count for it
    const fourth = parsePlan(text(inTreeOnly).replace(`Builds on: \`${inTreeOnly}\`\n   Files: \`src/c.mjs\``, `Builds on: \`${declared}\`\n   Files: \`src/c.mjs\``), process.env.PATH, repo, null, "HEAD").problems.filter((p) => /^step 4:/.test(p) && /Builds on/.test(p));
    assert.equal(fourth.length, 1);
  });
}

test("Builds on table (invalid tokens) an empty, absolute or `..` token and prose with no backticked path are problems naming the step and token", () => {
  const repo = makeRepo(root, "table-invalid", { stateDir });
  const problemsFor = (value) => parsePlan([
    "## Steps", "", "1. One.", "   Depends on: none", `   Builds on: ${value}`, "   Files: `src/a.mjs`", "",
    "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|", "| AC-1 | 1 | `node --version` |",
  ].join("\n"), process.env.PATH, repo, null, "HEAD").problems.filter((p) => /Builds on/.test(p));
  for (const [value, token] of [["`/etc/passwd`", "/etc/passwd"], ["`../x/y`", "../x/y"], ["`src/../y`", "src/../y"], ["`  `", ""], ["see the base", "see the base"]]) {
    const found = problemsFor(value);
    assert.equal(found.length, 1, `${value}: ${JSON.stringify(found)}`);
    assert.ok(found[0].startsWith("step 1:") && found[0].includes(token), found[0]);
  }
  assert.deepEqual(problemsFor("nothing (new)"), []);
});

test("Builds on CRLF a P-10 fixture plan with CRLF or lone-CR line endings gives the same problems, warnings, tasks and declared files as its LF copy", () => {
  const repo = makeRepo(root, "table-crlf", { stateDir, files: { "lib/base.txt": "base\n" } });
  const fixtures = [
    // P-10.1: absent, and declared only by a step this one does not depend on
    plan([{ builds: "nothing" }, { builds: ["docs/nowhere.md"] }]),
    plan([{ builds: "nothing" }, { builds: ["src/f1.txt"], depends: [] }]),
    // P-10.2: direct and transitive declarations, `nothing (new)`, a path only in the commit tree
    plan([{ builds: "nothing" }, { builds: ["src/f1.txt", "lib/base.txt"], depends: [1] }, { builds: ["src/f1.txt", "src/f2.txt"], depends: [2] }]),
    // P-10.3: no Builds on line (a warning)
    plan([{}, { builds: "nothing" }]),
    // P-10.4: a shared path only on Builds on lines
    plan([{ builds: ["lib/shared.txt"] }, { builds: ["lib/shared.txt"] }]),
    // a no-files step and invalid tokens
    write(path.join(root, "crlf-extra.plan.md"), [
      "## Steps", "",
      "1. One.", "   Depends on: none", "   Builds on: nothing (new)", "   Files: none", "",
      "2. Two.", "   Depends on: step 1", "   Builds on: `../x/y`, see the base", "   Files: `src/a.mjs`", "",
      "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|", "| AC-1 | 2 | `node --version` |", "",
    ].join("\n")) ?? path.join(root, "crlf-extra.plan.md"),
  ];
  const parse = (text) => {
    const r = parsePlan(text, process.env.PATH, repo, null, "HEAD");
    return { problems: r.problems, warnings: r.warnings, tasks: r.tasks, files: r.tasks.map((t) => declaredPaths(t.step_text)) };
  };
  for (const file of fixtures) {
    const lf = fs.readFileSync(file, "utf8").replace(/\r\n?/g, "\n");
    const expected = parse(lf);
    assert.deepEqual(parse(lf.replace(/\n/g, "\r\n")), expected, `${path.basename(file)}: CRLF`);
    // a lone CR is content, not a line terminator: a plan whose only separators are lone CRs is one line, which is a plan problem
    const lone = parse(lf.replace(/\n/g, "\r"));
    assert.notDeepEqual(lone, expected, `${path.basename(file)}: lone CR is not LF`);
    assert.ok(lone.problems.some((p) => p.startsWith("plan has no numbered top-level steps")), `${path.basename(file)}: lone CR: ${JSON.stringify(lone.problems)}`);
  }
  // a CR or tab inside a backticked token stays a problem (the terminator is removed, the token is not trimmed)
  const tokenProblems = parsePlan(["## Steps", "", "1. One.", "   Depends on: none", "   Builds on: `src/a.mjs\t`", "   Files: `src/a.mjs`", "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|", "| AC-1 | 1 | `node --version` |", ""].join("\r\n"), process.env.PATH, repo, null, "HEAD").problems.filter((p) => /Builds on/.test(p));
  assert.equal(tokenProblems.length, 1);
});


test("the preview and saved build agree on an indented step profile", async () => {
  const repo = makeRepo(root, "scoped-profile", { stateDir });
  const planFile = plan([{ builds: "nothing", profile: ["Verification profile: feature", "- behavior: AC-1"] }, { builds: "nothing" }]);
  const out = preview(planFile, repo, "--contested");
  assert.deepEqual(out.problems, []);
  assert.equal(out.planning_profile.review.mode, "combo");
  assert.equal(out.engineering_task_profiles["T-1"].claims.behavior, "AC-1");
  const build = await createNewRulesBuild(tools, root, { name: "scoped-profile", repo, plan: planFile, plan_opts: { steps: 2 } });
  assert.deepEqual(read(build.state_file).engineering_task_profiles, out.engineering_task_profiles);
});
