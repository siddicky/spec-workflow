import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { setupTestEnv, initGitRepo } from "./helpers/env.mjs";
import { recipeFor, makeRepo, makeWorkspace, installFakeDocker } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-env-");
after(env.cleanup);

const {
  RECIPE_DIR,
  RECIPE_FILE,
  loadRecipe,
  recordApproval,
  readApprovalRecord,
  approvedRecipe,
  recipeTracked,
  excludeRecipeDir,
  mergedCompose,
} = await import("../server/environment.mjs");
const { approveEnvironment } = await import("../bin/approve-environment.mjs");
const { staticCheck, checkEnvironment } = await import("../bin/check-environment.mjs");
const { rootCommits, importEnvironment } = await import("../bin/import-environment.mjs");

const writeRecipe = (repo, recipe = recipeFor()) => {
  const file = path.join(repo, RECIPE_DIR, RECIPE_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(recipe, null, 2));
  return file;
};

describe("environment recipe loading, approval, and union compose", () => {
  test("loadRecipe validates recipes and detects edits after approval", () => {
    const repo = makeRepo(env.root, "repo-approve", { stateDir: env.stateDir, recipe: "approved" });
    const loaded = loadRecipe(repo);
    assert.deepEqual(loaded.problems, []);
    assert.match(loaded.sha256, /^[0-9a-f]{64}$/);
    assert.ok(readApprovalRecord(env.stateDir, repo));
    assert.equal(approvedRecipe(env.stateDir, repo).sha256, loaded.sha256);

    // Mutate recipe bytes -> approvedRecipe must reject mismatch
    writeRecipe(repo, recipeFor({ setup_cmds: ["echo changed"] }));
    const edited = approvedRecipe(env.stateDir, repo);
    assert.equal(edited.approved, false);
    assert.equal(edited.reason, "hash-differs");
    assert.match(edited.detail, /changed|hash|approv/i);
  });

  test("rejects secret env_file even through a symlink", () => {
    const repo = initGitRepo(path.join(env.root, "repo-secret"));
    fs.writeFileSync(path.join(repo.dir, "real.env"), "TOKEN=secret\n");
    fs.symlinkSync(path.join(repo.dir, "real.env"), path.join(repo.dir, "link.env"));
    excludeRecipeDir(repo.dir);
    writeRecipe(
      repo.dir,
      recipeFor({
        secret_files: ["real.env"],
        compose: { services: { web: { build: { context: "." }, env_file: ["link.env"] } } },
      }),
    );
    const loaded = loadRecipe(repo.dir);
    assert.ok(loaded.problems.length > 0, "symlinked secret env_file must be refused");
  });

  test("mergedCompose combines disjoint workspace services and detects collisions", () => {
    const ok = mergedCompose({
      web: { recipe: recipeFor({ compose: { services: { web: { build: { context: "." } } } }, services: ["web"] }), dir: "web" },
      api: { recipe: recipeFor({ compose: { services: { api: { build: { context: "." } } } }, services: ["api"] }), dir: "api" },
    });
    assert.deepEqual(ok.problems, []);
    assert.deepEqual(Object.keys(ok.compose.services).sort(), ["api", "web"]);

    const clash = mergedCompose({
      a: { recipe: recipeFor(), dir: "a" },
      b: { recipe: recipeFor(), dir: "b" },
    });
    assert.ok(clash.problems.length > 0, "duplicate service name must be reported");
  });

  test("recipeTracked detects tracked recipes and excludeRecipeDir adds .spec-ralph/", () => {
    const repo = initGitRepo(path.join(env.root, "repo-track"));
    excludeRecipeDir(repo.dir);
    assert.equal(recipeTracked(repo.dir), false);
    const exclude = fs.readFileSync(path.join(repo.dir, ".git", "info", "exclude"), "utf8");
    assert.match(exclude, /\.spec-ralph/);
  });
});

describe("approve-environment CLI logic", () => {
  test("refuses non-TTY and wrong hash; approves on matching 8-char prefix", async () => {
    const repo = makeRepo(env.root, "repo-cli-approve", { stateDir: env.stateDir, recipe: "unapproved" });
    const sha = loadRecipe(repo).sha256;
    const capture = () => {
      let text = "";
      return {
        stream: new Writable({ write(c, _e, cb) { text += c.toString(); cb(); } }),
        get: () => text,
      };
    };

    // Non-TTY refused
    const out1 = capture();
    const err1 = capture();
    const nonTty = Readable.from([`${sha.slice(0, 8)}\n`]);
    nonTty.isTTY = false;
    assert.equal(await approveEnvironment({ argv: [repo], stdin: nonTty, stdout: out1.stream, stderr: err1.stream, env: process.env }), 1);
    assert.match(err1.get(), /not a terminal/i);

    // Wrong hash refused
    const out2 = capture();
    const err2 = capture();
    const wrong = Readable.from(["00000000\n"]);
    wrong.isTTY = true;
    assert.equal(await approveEnvironment({ argv: [repo], stdin: wrong, stdout: out2.stream, stderr: err2.stream, env: process.env }), 1);
    assert.equal(readApprovalRecord(env.stateDir, repo), null);

    // Matching hash succeeds
    const out3 = capture();
    const err3 = capture();
    const good = Readable.from([`${sha.slice(0, 8)}\n`]);
    good.isTTY = true;
    assert.equal(await approveEnvironment({ argv: [repo], stdin: good, stdout: out3.stream, stderr: err3.stream, env: process.env }), 0);
    assert.equal(readApprovalRecord(env.stateDir, repo).sha256, sha);
  });
});

describe("check-environment static and trial checks", () => {
  test("staticCheck validates draft without approving; trial checks setup repeatability and approves on pass", async () => {
    const docker = installFakeDocker(env.root, { model: { services: { web: { build: { context: "." } } } } });
    const repo = makeRepo(env.root, "repo-check", {
      stateDir: env.stateDir,
      recipe: "unapproved",
      recipeOverrides: { setup_cmds: ["mkdir -p .tmp-check"] },
    });
    const sha8 = loadRecipe(repo).sha256.slice(0, 8);

    const st = await staticCheck({ repos: { repo }, workspaceRoot: null });
    assert.equal(st.ok, true, JSON.stringify(st));
    assert.equal(readApprovalRecord(env.stateDir, repo), null);

    // Trial with wrong --expect refuses
    const captureOut = () => {
      let buf = "";
      return { stream: new Writable({ write(c, _e, cb) { buf += c.toString(); cb(); } }), json: () => JSON.parse(buf) };
    };
    const badExpect = captureOut();
    const rcBad = await checkEnvironment({
      argv: [repo, "--trial", "--expect", "deadbeef"],
      stdout: badExpect.stream,
      env: process.env,
    });
    assert.equal(rcBad, 1);

    // Trial + approve with repeatable setup succeeds and records approval
    const goodOut = captureOut();
    const rcGood = await checkEnvironment({
      argv: [repo, "--trial", "--expect", sha8, "--approve"],
      stdout: goodOut.stream,
      env: process.env,
    });
    assert.equal(rcGood, 0, JSON.stringify(goodOut.json()));
    assert.ok(readApprovalRecord(env.stateDir, repo));
    assert.ok(docker.calls().length > 0);
  });

  test("staticCheck detects unresolved vars and workspace service clashes", async () => {
    const { ws, repos } = makeWorkspace(env.root, "ws-check", ["a", "b"], {
      stateDir: env.stateDir,
      recipe: "unapproved",
    });
    writeRecipe(repos.a, recipeFor({ compose: { services: { shared: { build: { context: "." }, image: "${MISSING}" } } }, services: ["shared"] }));
    writeRecipe(repos.b, recipeFor({ compose: { services: { shared: { build: { context: "." } } } }, services: ["shared"] }));
    const st = await staticCheck({ repos, workspaceRoot: ws });
    assert.equal(st.ok, false);
    const allProblems = Object.values(st.repos).flatMap((r) => r.problems);
    assert.ok(allProblems.length > 0, JSON.stringify(st));
  });
});

describe("import-environment CLI logic", () => {
  test("imports recipe from sibling checkout sharing root commit without mutating source", () => {
    const src = makeRepo(env.root, "imp-src", { stateDir: env.stateDir, recipe: "approved" });
    const dst = path.join(env.root, "imp-dst");
    fs.cpSync(src, dst, { recursive: true });
    fs.rmSync(path.join(dst, RECIPE_DIR), { recursive: true, force: true });
    const srcBefore = fs.readFileSync(path.join(src, RECIPE_DIR, RECIPE_FILE), "utf8");

    assert.ok(rootCommits(src).length >= 1);
    const out = { text: "", write(s) { this.text += s; } };
    const err = { text: "", write(s) { this.text += s; } };
    const rc = importEnvironment({ argv: [dst, "--from", src], stdout: out, stderr: err, env: process.env });
    assert.equal(rc, 0, err.text);
    assert.ok(fs.existsSync(path.join(dst, RECIPE_DIR, RECIPE_FILE)));
    assert.equal(readApprovalRecord(env.stateDir, dst), null, "imported recipe must start unapproved");
    assert.equal(fs.readFileSync(path.join(src, RECIPE_DIR, RECIPE_FILE), "utf8"), srcBefore);

    // Unrelated repo refused
    const other = initGitRepo(path.join(env.root, "imp-other"), { "x.txt": "different root\n" });
    const rcBad = importEnvironment({ argv: [other.dir, "--from", src], stdout: { write() {} }, stderr: { write() {} }, env: process.env });
    assert.equal(rcBad, 1);
  });
});
