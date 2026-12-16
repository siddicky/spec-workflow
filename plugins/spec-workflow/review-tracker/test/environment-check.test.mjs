// bin/check-environment.mjs: the static check of a drafted recipe, the trial, and --approve (spec-environment). In-process,
// with the fake docker (test/fixtures/fake-docker/docker). Every directory is under os.tmpdir() (tmpRoot).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { tmpRoot, write, git, makeRepo, makeWorkspace, installFakeDocker } from "./helpers/realign.mjs";
import { approvedRecipe, readPassRecord, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { checkEnvironment } from "../bin/check-environment.mjs";

const root = tmpRoot("rt-env-check-");
const stateDir = path.join(root, "state");
const originalPath = process.env.PATH;
const dock = installFakeDocker(root, {});
test.after(() => { process.env.PATH = originalPath; fs.rmSync(root, { recursive: true, force: true }); });

// run the command in-process -> { code, json, err }
async function run(argv, env = { ...process.env, REVIEW_TRACKER_STATE_DIR: stateDir }) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const chunks = [];
  const errs = [];
  stdout.on("data", (c) => chunks.push(c));
  stderr.on("data", (c) => errs.push(c));
  const code = await checkEnvironment({ argv, stdout, stderr, env });
  const text = Buffer.concat(chunks).toString("utf8");
  return { code, json: text ? JSON.parse(text) : null, err: Buffer.concat(errs).toString("utf8") };
}
const recipeFile = (repo) => path.join(repo, RECIPE_DIR, RECIPE_FILE);
const repoOf = (name, opts = {}) => makeRepo(root, name, { stateDir, recipe: "unapproved", ...opts });
const sha8 = (repo) => run([repo]).then((r) => r.json.repos.repo.sha8);
const subs = (name) => dock.calls().filter((c) => c.sub === name).length;

test("static: a valid unapproved recipe passes, runs no recipe command and starts nothing", async () => {
  dock.setControl({});
  const marker = path.join(root, "ran-1");
  const repo = repoOf("static-ok", { recipeOverrides: { setup_cmds: [`touch ${marker}`] } });
  const before = subs("up");
  const r = await run([repo]);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.equal(r.json.mode, "static");
  assert.equal(r.json.repos.repo.approved, false);
  assert.equal(r.json.repos.repo.sha8.length, 8);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(subs("up"), before);
  assert.ok(subs("config") >= 1);
  assert.equal(git(repo, "worktree", "list", "--porcelain").split("worktree ").length, 2, "no worktree left behind");
});

test("static: the file's own problems are reported", async () => {
  const repo = repoOf("static-invalid", { recipeOverrides: { services: ["nope"] } });
  const r = await run([repo]);
  assert.equal(r.code, 1);
  assert.ok(r.json.repos.repo.problems.length);
});

test("static: a missing recipe is a problem", async () => {
  const repo = repoOf("static-none", { recipe: "none" });
  const r = await run([repo]);
  assert.equal(r.code, 1);
  assert.equal(r.json.repos.repo.exists, false);
});

test("static: a deploy-time rule the file check accepts is reported, with no up recorded", async () => {
  dock.setControl({ model: { services: { web: { build: { context: "." }, privileged: true } } } });
  const repo = repoOf("static-deploy-rule");
  const before = subs("up");
  const r = await run([repo]);
  assert.equal(r.code, 1);
  assert.match(r.json.repos.repo.problems.join("\n"), /a deployment would refuse this recipe.*project-scoped/);
  assert.equal(subs("up"), before);
  dock.setControl({});
});

test("static: a ${VAR} left in the Compose model is a problem", async () => {
  const repo = repoOf("static-var", { recipeOverrides: { compose: { services: { web: { build: { context: "." }, environment: { PGPASSWORD: "${PGPASSWORD:?}" } } } } } });
  const r = await run([repo]);
  assert.equal(r.code, 1);
  assert.match(r.json.repos.repo.problems.join("\n"), /\$\{/);
});

test("static: HEAD that is not the tip of base_branch is a problem", async () => {
  const repo = repoOf("static-head");
  git(repo, "checkout", "-q", "-b", "other");
  write(path.join(repo, "x.txt"), "x\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "x");
  const r = await run([repo]);
  assert.equal(r.code, 1);
  assert.match(r.json.repos.repo.problems.join("\n"), /not the tip of main/);
});

test("static: uncommitted tracked changes are a warning, an image-only listed service is a warning", async () => {
  dock.setControl({ model: { services: { web: { build: { context: "." } }, db: { image: "postgres:16" } } } });
  const repo = repoOf("static-warn", { recipeOverrides: { compose: { services: { web: { build: { context: "." } }, db: { image: "postgres:16" } } }, services: ["web", "db"] } });
  write(path.join(repo, "README.md"), "changed\n");
  const r = await run([repo]);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  const warnings = r.json.repos.repo.warnings.join("\n");
  assert.match(warnings, /uncommitted changes/);
  assert.match(warnings, /service db neither builds/);
  assert.doesNotMatch(warnings, /service web neither builds/);
  dock.setControl({});
});

test("static: {context, dockerfile_inline} passes", async () => {
  const compose = { services: { app: { build: { context: ".", dockerfile_inline: "FROM node:22\nCOPY . /app\nRUN cd /app && npm ci\n" } } } };
  dock.setControl({ model: compose });
  const repo = repoOf("static-inline", { recipeOverrides: { compose, services: ["app"] } });
  const r = await run([repo]);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.deepEqual(r.json.repos.repo.warnings, []);
  dock.setControl({});
});

test("static: a workspace service name clash fails", async () => {
  const { ws, repos } = makeWorkspace(root, "ws-clash", ["a", "b"], { stateDir, recipe: "unapproved" });
  for (const alias of ["a", "b"]) write(recipeFile(repos[alias]), JSON.parse(fs.readFileSync(recipeFile(repos[alias]), "utf8")) && { version: 1, base_branch: "main", compose: { services: { web: { build: { context: "." } } } }, services: ["web"] });
  const r = await run(["--workspace", ws]);
  assert.equal(r.code, 1);
  assert.match(JSON.stringify(r.json), /service name web is defined by both/);
});

test("static: a workspace of two valid recipes passes and prints the workspace hash", async () => {
  dock.setControl({ model: { services: { "web-a": { build: { context: "." } }, "web-b": { build: { context: "." } } } } });
  const { ws } = makeWorkspace(root, "ws-ok", ["a", "b"], { stateDir, recipe: "unapproved" });
  const r = await run(["--workspace", ws]);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.match(r.json.workspace_sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(r.json.repos).sort(), ["a", "b"]);
});

test("static: a linked worktree resolves to the main checkout", async () => {
  dock.setControl({});
  const repo = repoOf("static-linked");
  const linked = path.join(root, "static-linked-wt");
  git(repo, "worktree", "add", "-q", "--detach", linked, "HEAD");
  const r = await run([linked]);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.equal(r.json.repos.repo.recipe_path, recipeFile(repo));
  assert.match(r.json.repos.repo.note, /linked worktree/);
});

test("static: a linked worktree is judged by its own HEAD, not the main checkout's", async () => {
  dock.setControl({});
  const repo = repoOf("static-linked-head");
  const linked = path.join(root, "static-linked-head-wt");
  git(repo, "checkout", "-q", "-b", "side");
  write(path.join(repo, "side.txt"), "side\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "side");
  git(repo, "worktree", "add", "-q", linked, "main");
  const onTip = await run([linked]);
  assert.equal(onTip.code, 0, JSON.stringify(onTip.json));
  assert.doesNotMatch(onTip.json.repos.repo.problems.join("\n"), /not the tip/);
  write(path.join(linked, "README.md"), "changed in the worktree\n");
  assert.match((await run([linked])).json.repos.repo.warnings.join("\n"), /uncommitted changes/);
  git(linked, "checkout", "-q", "README.md");
  git(linked, "checkout", "-q", "--detach", "HEAD~0");
  write(path.join(linked, "y.txt"), "y\n");
  git(linked, "add", ".");
  git(linked, "commit", "-qm", "y");
  git(repo, "checkout", "-q", "main");
  const offTip = await run([linked]);
  assert.equal(offTip.code, 1);
  assert.match(offTip.json.repos.repo.problems.join("\n"), /not the tip of main/);
});

test("usage: --approve without --trial, --trial without --expect, no repo, several repos without --workspace", async () => {
  for (const argv of [["x", "--approve"], ["x", "--trial"], [], ["a", "b"], ["x", "--nope"]]) {
    const r = await run(argv);
    assert.equal(r.code, 2, argv.join(" "));
  }
});

test("trial: runs setup, tools and one deployment, stops it, and records no approval and no pass", async () => {
  dock.setControl({});
  const marker = path.join(root, "trial-ran");
  const repo = repoOf("trial-ok", { recipeOverrides: { setup_cmds: [`echo x >> ${marker}`], tools: [{ name: "t", argv: ["/bin/sh", "-c", "true"] }] } });
  const ups = subs("up");
  const downs = subs("down");
  const r = await run([repo, "--trial", "--expect", await sha8(repo)]);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.equal(fs.readFileSync(marker, "utf8"), "x\nx\n", "a trial runs setup twice in the same worktree (idempotence check)");
  assert.ok(r.json.environment.some((x) => x.kind === "setup_rerun" && x.ok));
  assert.equal(subs("up"), ups + 1);
  assert.equal(subs("down"), downs + 1);
  assert.equal(approvedRecipe(stateDir, repo).approved, false);
  assert.equal(readPassRecord(stateDir, repo), null);
  assert.equal(r.json.approved, undefined);
});

test("trial: a wrong --expect and an invalid recipe run nothing", async () => {
  const marker = path.join(root, "trial-nothing");
  const repo = repoOf("trial-wrong", { recipeOverrides: { setup_cmds: [`touch ${marker}`] } });
  const wrong = await run([repo, "--trial", "--expect", "deadbeef"]);
  assert.equal(wrong.code, 1);
  const bad = repoOf("trial-bad", { recipeOverrides: { services: ["nope"], setup_cmds: [`touch ${marker}`] } });
  const invalid = await run([bad, "--trial", "--expect", "deadbeef"]);
  assert.equal(invalid.code, 1);
  assert.equal(fs.existsSync(marker), false);
});

test("trial --approve: a full pass records the approval of exactly the trialled hash and excludes the recipe dir", async () => {
  dock.setControl({});
  const repo = repoOf("approve-ok");
  fs.writeFileSync(path.join(repo, ".git", "info", "exclude"), "");
  const sha = await sha8(repo);
  const r = await run([repo, "--trial", "--expect", sha, "--approve"]);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.deepEqual(r.json.approved, ["repo"]);
  const a = approvedRecipe(stateDir, repo);
  assert.equal(a.approved, true);
  assert.ok(a.sha256.startsWith(sha));
  assert.equal(readPassRecord(stateDir, repo), null, "no preflight pass record");
  assert.match(fs.readFileSync(path.join(repo, ".git", "info", "exclude"), "utf8"), /\/\.spec-ralph\//);
});

test("trial --approve: a failed item records nothing (setup, tool, service)", async () => {
  dock.setControl({});
  const setup = repoOf("approve-setup", { recipeOverrides: { setup_cmds: ["exit 3"] } });
  const tool = repoOf("approve-tool", { recipeOverrides: { tools: [{ name: "t", argv: ["/bin/sh", "-c", "exit 4"] }] } });
  for (const repo of [setup, tool]) {
    const r = await run([repo, "--trial", "--expect", await sha8(repo), "--approve"]);
    assert.equal(r.code, 1);
    assert.equal(approvedRecipe(stateDir, repo).approved, false);
  }
  dock.setControl({ ps: [{ ID: "c1", Service: "web", State: "exited", Health: "" }] });
  const svc = repoOf("approve-service");
  const r = await run([svc, "--trial", "--expect", await sha8(svc), "--approve"]);
  assert.equal(r.code, 1);
  assert.equal(approvedRecipe(stateDir, svc).approved, false);
  dock.setControl({});
});

test("trial --approve: a workspace with one failing repo approves none; both passing approves both", async () => {
  dock.setControl({ model: { services: { "web-a": { build: { context: "." } }, "web-b": { build: { context: "." } } } } });
  const { ws, repos } = makeWorkspace(root, "ws-approve", ["a", "b"], { stateDir, recipe: "unapproved", perRepo: { b: { recipeOverrides: { compose: { services: { "web-b": { build: { context: "." } } } }, services: ["web-b"], setup_cmds: ["exit 1"] } } } });
  const expectFor = async () => (await run(["--workspace", ws])).json;
  let st = await expectFor();
  const expect = (j) => Object.entries(j.repos).map(([alias, v]) => `${alias}:${v.sha8}`).join(",");
  const failed = await run(["--workspace", ws, "--trial", "--expect", expect(st), "--approve"]);
  assert.equal(failed.code, 1);
  assert.equal(approvedRecipe(stateDir, repos.a).approved, false);
  assert.equal(approvedRecipe(stateDir, repos.b).approved, false);
  write(recipeFile(repos.b), { version: 1, base_branch: "main", compose: { services: { "web-b": { build: { context: "." } } } }, services: ["web-b"] });
  st = await expectFor();
  const ok = await run(["--workspace", ws, "--trial", "--expect", expect(st), "--approve"]);
  assert.equal(ok.code, 0, JSON.stringify(ok.json));
  assert.deepEqual(ok.json.approved, ["a", "b"]);
  assert.equal(approvedRecipe(stateDir, repos.a).approved, true);
  assert.equal(approvedRecipe(stateDir, repos.b).approved, true);
});

test("trial --approve: a recipe edited during the trial is not approved", async () => {
  dock.setControl({});
  const repo = repoOf("approve-race", { recipeOverrides: { setup_cmds: ["true"] } });
  const sha = await sha8(repo);
  // the setup command of the trial rewrites the recipe file of the checkout
  const edited = { version: 1, base_branch: "main", compose: { services: { web: { build: { context: "." } } } }, services: ["web"], setup_cmds: ["true", "echo edited"] };
  const body = JSON.parse(fs.readFileSync(recipeFile(repo), "utf8"));
  body.setup_cmds = [`cp ${path.join(root, "edited-recipe.json")} ${recipeFile(repo)}`];
  write(path.join(root, "edited-recipe.json"), edited);
  write(recipeFile(repo), body);
  const r = await run([repo, "--trial", "--expect", (await run([repo])).json.repos.repo.sha8, "--approve"]);
  assert.equal(r.code, 1, JSON.stringify(r.json));
  assert.equal(approvedRecipe(stateDir, repo).approved, false);
  assert.ok(sha);
});

test("trial --approve: a git-tracked recipe is refused", async () => {
  dock.setControl({});
  const repo = repoOf("approve-tracked");
  git(repo, "add", "-f", `${RECIPE_DIR}/${RECIPE_FILE}`);
  git(repo, "commit", "-qm", "track the recipe");
  const r = await run([repo, "--trial", "--expect", await sha8(repo), "--approve"]);
  assert.equal(r.code, 1);
  assert.match(JSON.stringify(r.json), /git tracks the recipe file/);
  assert.equal(approvedRecipe(stateDir, repo).approved, false);
});

test("bin/check-environment.mjs never writes a pass record and records an approval only on the trial path", () => {
  const text = fs.readFileSync(new URL("../bin/check-environment.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(text, /writePassRecord/);
  assert.equal((text.match(/recordApproval\(/g) ?? []).length, 1);
});

test("trial: a setup command that fails on its second run in the same worktree fails the trial with a clear message", async () => {
  dock.setControl({});
  // plain mkdir: passes on a fresh tree, fails once the directory exists (the shape of cp -n on macOS)
  const repo = repoOf("trial-rerun", { files: { ".gitignore": "/gen/\n" }, recipeOverrides: { setup_cmds: ["mkdir gen"] } });
  const r = await run([repo, "--trial", "--expect", await sha8(repo), "--approve"]);
  assert.equal(r.code, 1, JSON.stringify(r.json));
  const first = r.json.environment.find((x) => x.kind === "setup_cmd");
  const rerun = r.json.environment.find((x) => x.kind === "setup_rerun");
  assert.equal(first.ok, true);
  assert.equal(rerun.ok, false);
  assert.match(rerun.detail, /setup is not idempotent: a second run in the same worktree failed/);
  assert.equal(approvedRecipe(stateDir, repo).approved, false, "nothing approved");
});
