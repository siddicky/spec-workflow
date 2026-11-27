// Environment recipe, approval record and approval command (server/environment.mjs, bin/approve-environment.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { approvedRecipe, loadRecipe, mergedCompose, recipePath, readPassRecord, writePassRecord, deletePassRecord, reservePassGeneration } from "../server/environment.mjs";
import { approveEnvironment, stateDirFor } from "../bin/approve-environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(HERE, "../server");
const COMMAND = path.join(HERE, "../bin/approve-environment.mjs");

const sh = (cwd, ...args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `rt-env-${prefix}-`));

// a git repo; `ignore` is the content of its .gitignore (none when null)
function makeRepo({ ignore = ".spec-ralph/\n.env\n" } = {}) {
  const repo = fs.realpathSync(tmp("repo"));
  sh(repo, "init", "-q");
  if (ignore !== null) fs.writeFileSync(path.join(repo, ".gitignore"), ignore);
  fs.writeFileSync(path.join(repo, "README.md"), "x\n");
  sh(repo, "add", "-A");
  sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  return repo;
}

const validRecipe = () => ({
  version: 1,
  base_branch: "main",
  setup_cmds: ["npm ci"],
  compose: { services: { db: { image: "postgres:16", healthcheck: { test: ["CMD", "true"] } }, web: { image: "node:22", volumes: [".:/app"] } } },
  services: ["db", "web"],
  tools: [{ name: "unit", argv: ["npm", "test"] }],
  secret_files: [".env"],
});

function writeRecipe(repo, recipe, { raw } = {}) {
  const file = path.join(repo, ".spec-ralph", "environment.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, raw ?? JSON.stringify(recipe, null, 2));
  return file;
}

// drive the command with fake streams; typed is what the operator types; tty is whether stdin is a terminal
async function run(repo, stateDir, { typed = "", tty = true, argv = [repo] } = {}) {
  const stdin = new PassThrough();
  stdin.isTTY = tty;
  const out = [];
  const errs = [];
  const sink = (into) => ({ write: (s) => { into.push(String(s)); return true; } });
  const done = approveEnvironment({ argv, stdin, stdout: sink(out), stderr: sink(errs), env: { REVIEW_TRACKER_STATE_DIR: stateDir } });
  stdin.write(typed);
  stdin.end();
  const code = await done;
  return { code, out: out.join(""), err: errs.join("") };
}

const hashOf = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const records = (stateDir) => {
  const dir = path.join(stateDir, "environments");
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

test("P-6.1 typing the first 8 characters of the hash writes a record with the file's SHA-256, and approvedRecipe returns the recipe", async () => {
  const repo = makeRepo();
  const stateDir = tmp("state");
  const file = writeRecipe(repo, validRecipe());
  const hash = hashOf(file);
  const before = approvedRecipe(stateDir, repo);
  assert.equal(before.approved, false);
  assert.equal(before.reason, "no-record");
  const r = await run(repo, stateDir, { typed: `${hash.slice(0, 8)}\n` });
  assert.equal(r.code, 0, r.err);
  const names = records(stateDir);
  assert.equal(names.length, 1);
  const record = JSON.parse(fs.readFileSync(path.join(stateDir, "environments", names[0]), "utf8"));
  assert.equal(record.sha256, hash);
  assert.equal(record.repo, repo);
  assert.ok(!Number.isNaN(Date.parse(record.approved_at)));
  const got = approvedRecipe(stateDir, repo);
  assert.equal(got.approved, true);
  assert.equal(got.sha256, hash);
  assert.deepEqual(got.recipe, validRecipe());
  assert.equal(recipePath(repo), file);
  // what the operator is shown
  for (const want of ["db, web", "unit: npm test", "npm ci", ".env", hash]) assert.ok(r.out.includes(want), `output shows ${want}`);
});

test("the state directory follows the launcher's rule", () => {
  assert.equal(stateDirFor({ REVIEW_TRACKER_STATE_DIR: "/a/b", XDG_STATE_HOME: "/x" }), "/a/b");
  assert.equal(stateDirFor({ XDG_STATE_HOME: "/x", HOME: "/h" }), "/x/review-tracker");
  assert.equal(stateDirFor({ HOME: "/h" }), "/h/.local/state/review-tracker");
});

test("P-6.2 a standard input that is not a terminal, or text that does not match, writes no record and exits non-zero", async () => {
  const repo = makeRepo();
  const stateDir = tmp("state");
  const file = writeRecipe(repo, validRecipe());
  const hash = hashOf(file);
  const notTty = await run(repo, stateDir, { typed: `${hash.slice(0, 8)}\n`, tty: false });
  assert.notEqual(notTty.code, 0);
  assert.deepEqual(records(stateDir), []);
  for (const typed of ["deadbeef\n", `${hash.slice(0, 7)}\n`, `${hash}\n`, "\n", ""]) {
    const r = await run(repo, stateDir, { typed });
    assert.notEqual(r.code, 0, `typed ${JSON.stringify(typed)}`);
    assert.deepEqual(records(stateDir), []);
  }
  assert.equal(approvedRecipe(stateDir, repo).approved, false);
  // the real entry point with a piped (non-terminal) stdin
  const proc = spawnSync(process.execPath, [COMMAND, repo], { input: `${hash.slice(0, 8)}\n`, encoding: "utf8", env: { ...process.env, REVIEW_TRACKER_STATE_DIR: stateDir } });
  assert.notEqual(proc.status, 0);
  assert.deepEqual(records(stateDir), []);
});

test("P-6.3 a changed byte, in the Compose model too, makes the recipe unapproved until the command is run again", async () => {
  const repo = makeRepo();
  const stateDir = tmp("state");
  const file = writeRecipe(repo, validRecipe());
  assert.equal((await run(repo, stateDir, { typed: `${hashOf(file).slice(0, 8)}\n` })).code, 0);
  assert.equal(approvedRecipe(stateDir, repo).approved, true);
  const original = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, original.replace("postgres:16", "postgres:17"));
  const changed = approvedRecipe(stateDir, repo);
  assert.equal(changed.approved, false);
  assert.equal(changed.reason, "hash-differs");
  // a single appended byte (whitespace) also counts
  fs.writeFileSync(file, original + " ");
  assert.equal(approvedRecipe(stateDir, repo).reason, "hash-differs");
  fs.writeFileSync(file, original);
  assert.equal(approvedRecipe(stateDir, repo).approved, true, "the exact bytes are approved again");
  fs.writeFileSync(file, original.replace("postgres:16", "postgres:17"));
  assert.equal((await run(repo, stateDir, { typed: `${hashOf(file).slice(0, 8)}\n` })).code, 0);
  assert.equal(approvedRecipe(stateDir, repo).approved, true);
  fs.rmSync(file);
  assert.equal(approvedRecipe(stateDir, repo).reason, "no-file");
  writeRecipe(repo, null, { raw: "{ not json" });
  assert.equal(approvedRecipe(stateDir, repo).reason, "invalid");
});

test("a linked worktree uses the recipe and approval of its main checkout", async () => {
  const repo = makeRepo();
  const stateDir = tmp("state");
  const file = writeRecipe(repo, validRecipe());
  assert.equal((await run(repo, stateDir, { typed: `${hashOf(file).slice(0, 8)}\n` })).code, 0);
  const wt = path.join(tmp("wt"), "pr");
  sh(repo, "worktree", "add", "-q", "--detach", wt);
  const got = approvedRecipe(stateDir, wt);
  assert.equal(got.approved, true);
  assert.equal(got.sha256, hashOf(file));
});

test("P-6.4 the command refuses each invalid recipe and prints each problem", async () => {
  const stateDir = tmp("state");
  const bad = (change) => { const r = validRecipe(); change(r); return r; };
  const cases = [
    ["unknown version", bad((r) => { r.version = 2; }), /version/],
    ["no services entry", bad((r) => { delete r.services; }), /services/],
    ["empty services list", bad((r) => { r.services = []; }), /services/],
    ["a service the model does not define", bad((r) => { r.services = ["db", "cache"]; }), /cache/],
    ["no compose model", bad((r) => { delete r.compose; }), /compose/],
    ["compose_file key", bad((r) => { r.compose_file = "docker-compose.yml"; }), /compose_file/],
    ["top-level include", bad((r) => { r.compose.include = ["other.yml"]; }), /include/],
    ["extends with a file", bad((r) => { r.compose.services.web.extends = { file: "base.yml", service: "web" }; }), /extends/],
    ["absolute secret path", bad((r) => { r.secret_files = ["/etc/passwd"]; }), /absolute/],
    ["secret path that leaves the repo", bad((r) => { r.secret_files = ["../outside.env"]; }), /leaves the repo/],
    ["secret path not ignored by git", bad((r) => { r.secret_files = ["config/local.env"]; }), /not ignored/],
    ["secret path the model refers to", bad((r) => { r.compose.services.web.env_file = [".env"]; }), /referred to by the Compose model/],
    ["tool without name", bad((r) => { r.tools = [{ argv: ["x"] }]; }), /name/],
    ["tool without argv", bad((r) => { r.tools = [{ name: "x" }]; }), /argv/],
    ["unknown top-level key", bad((r) => { r.extra = 1; }), /extra/],
  ];
  for (const [label, recipe, pattern] of cases) {
    const repo = makeRepo();
    const file = writeRecipe(repo, recipe);
    const loaded = loadRecipe(repo);
    assert.ok(loaded.problems.some((p) => pattern.test(p)), `${label}: problems ${JSON.stringify(loaded.problems)}`);
    const r = await run(repo, stateDir, { typed: `${hashOf(file).slice(0, 8)}\n` });
    assert.notEqual(r.code, 0, label);
    assert.ok(pattern.test(r.err), `${label}: printed ${JSON.stringify(r.err)}`);
    assert.deepEqual(records(stateDir), [], label);
  }
  // a Compose reference counts as the declared secret only when it is the same whole path; each referring field is tried
  const fields = {
    "env_file string": (v) => ({ env_file: v }),
    "env_file list": (v) => ({ env_file: [v] }),
    "env_file {path}": (v) => ({ env_file: [{ path: v }] }),
    "label_file": (v) => ({ label_file: v }),
    "short bind": (v) => ({ volumes: [`${v}:/x:ro`] }),
    "long bind": (v) => ({ volumes: [{ type: "bind", source: v, target: "/x" }] }),
    "build context": (v) => ({ build: { context: v } }),
    "build string": (v) => ({ build: v }),
    "watch path": (v) => ({ develop: { watch: [{ action: "sync", path: v, target: "/x" }] } }),
    "environment value": (v) => ({ environment: { F: v } }),
  };
  const pathSet = (secret, same, other) => ({ secret, same, other });
  const sets = [
    pathSet(".env", [".env", "./.env", ".//.env", "sub/../.env", ".\\.env"], ["config/.env", ".env.example", "x.env", "sub/.env", "./config/.env", "sub/../config/.env"]),
    pathSet("a/key", ["a/key", "./a/key", "a//key", "a/./key", "a/key/", "b/../a/key", "a\\key"], ["ba/key", "a/key2", "x/a/key", "a/key.bak"]),
  ];
  for (const { secret, same, other } of sets) {
    for (const [field, wrap] of Object.entries(fields)) {
      for (const [spellings, refused] of [[same, true], [other, false]]) {
        for (const spelling of spellings) {
          if (field === "short bind" && spelling.includes("\\")) continue;
          const recipe = validRecipe();
          recipe.secret_files = [secret];
          Object.assign(recipe.compose.services.web, wrap(spelling));
          const repo = makeRepo({ ignore: ".spec-ralph/\n.env\na/key\n" });
          writeRecipe(repo, recipe);
          const got = loadRecipe(repo).problems.some((p) => /referred to by the Compose model/.test(p));
          assert.equal(got, refused, `${field} ${JSON.stringify(spelling)} vs secret ${secret}`);
        }
      }
    }
  }
  // a Dockerfile is relative to its build context: the secret is refused when context + dockerfile is its whole path
  const dockerfileSets = [
    ["object, context and dockerfile", { build: { context: "docker", dockerfile: "Dockerfile.local" } }, "docker/Dockerfile.local", true],
    ["object, ./context and ../dockerfile", { build: { context: "./docker/sub", dockerfile: "../Dockerfile.local" } }, "docker/Dockerfile.local", true],
    ["object, default context", { build: { dockerfile: "docker/Dockerfile.local" } }, "docker/Dockerfile.local", true],
    ["object, default dockerfile name", { build: { context: "docker" } }, "docker/Dockerfile", true],
    ["string form, default dockerfile name", { build: "docker" }, "docker/Dockerfile", true],
    ["same file name in another directory", { build: { context: "other", dockerfile: "Dockerfile.local" } }, "docker/Dockerfile.local", false],
    ["URL context", { build: { context: "https://example.com/x.git", dockerfile: "Dockerfile.local" } }, "docker/Dockerfile.local", false],
    ["additional context is the secret path", { build: { context: ".", additional_contexts: { a: "docker/Dockerfile.local" } } }, "docker/Dockerfile.local", true],
    ["additional context in another directory", { build: { context: ".", additional_contexts: { a: "other/Dockerfile.local" } } }, "docker/Dockerfile.local", false],
  ];
  for (const [label, build, secret, refused] of dockerfileSets) {
    const recipe = validRecipe();
    recipe.secret_files = [secret];
    Object.assign(recipe.compose.services.web, build);
    const repo = makeRepo({ ignore: ".spec-ralph/\ndocker/Dockerfile.local\ndocker/Dockerfile\nDockerfile.local\n" });
    writeRecipe(repo, recipe);
    const got = loadRecipe(repo).problems.some((p) => /referred to by the Compose model/.test(p));
    assert.equal(got, refused, label);
  }
  // each problem is printed, not only the first
  const repo = makeRepo();
  writeRecipe(repo, bad((r) => { r.services = []; r.extra = 1; r.version = 3; }));
  const r = await run(repo, stateDir, { typed: "x\n" });
  for (const p of [/services/, /extra/, /version/]) assert.match(r.err, p);
  // the valid recipe has no problems
  assert.deepEqual(loadRecipe(makeRepoWith(validRecipe())).problems, []);
});

function makeRepoWith(recipe) {
  const repo = makeRepo();
  writeRecipe(repo, recipe);
  return repo;
}

test("P-6.5 no tool schema has an approval property, and only the environment module refers to recordApproval", async () => {
  process.env.REVIEW_TRACKER_STATE_DIR = tmp("state");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  const { tools } = await import(path.join(SERVER_DIR, "review-tracker.mjs"));
  const names = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node)) {
      if (k === "properties" && v && typeof v === "object") names.push(...Object.keys(v));
      walk(v);
    }
  };
  for (const [name, tool] of Object.entries(tools)) {
    names.length = 0;
    walk(tool.schema);
    for (const n of names) assert.ok(!/approv|environment_sha/i.test(n), `${name} has property ${n}`);
  }
  const offenders = [];
  const scan = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) scan(p);
      else if (fs.readFileSync(p, "utf8").includes("recordApproval") && path.basename(p) !== "environment.mjs") offenders.push(p);
    }
  };
  scan(SERVER_DIR);
  assert.deepEqual(offenders, []);
});

test("P-6.6 the command adds the recipe's directory to the git exclude file only when no rule ignores it", async () => {
  const stateDir = tmp("state");
  const bare = makeRepo({ ignore: null });
  const file = writeRecipe(bare, { ...validRecipe(), secret_files: [] });
  const exclude = path.join(bare, ".git", "info", "exclude");
  assert.notEqual(spawnSync("git", ["check-ignore", "-q", ".spec-ralph/environment.json"], { cwd: bare }).status, 0, "not ignored at first");
  const r = await run(bare, stateDir, { typed: `${hashOf(file).slice(0, 8)}\n` });
  assert.equal(r.code, 0, r.err);
  assert.match(fs.readFileSync(exclude, "utf8"), /^\/\.spec-ralph\/$/m);
  assert.equal(spawnSync("git", ["check-ignore", "-q", ".spec-ralph/environment.json"], { cwd: bare }).status, 0, "ignored after");
  // running it again does not add a second line
  const again = await run(bare, stateDir, { typed: `${hashOf(file).slice(0, 8)}\n` });
  assert.equal(again.code, 0, again.err);
  assert.equal(fs.readFileSync(exclude, "utf8").split("\n").filter((l) => l === "/.spec-ralph/").length, 1);

  const ignored = makeRepo({ ignore: ".spec-ralph/\n" });
  const file2 = writeRecipe(ignored, { ...validRecipe(), secret_files: [] });
  const exclude2 = path.join(ignored, ".git", "info", "exclude");
  const before = fs.readFileSync(exclude2, "utf8");
  const r2 = await run(ignored, stateDir, { typed: `${hashOf(file2).slice(0, 8)}\n` });
  assert.equal(r2.code, 0, r2.err);
  assert.equal(fs.readFileSync(exclude2, "utf8"), before);
});

test("the pass record is written, read and deleted per repo", () => {
  const repo = makeRepo();
  const stateDir = tmp("state");
  assert.equal(readPassRecord(stateDir, repo), null);
  const generation = reservePassGeneration(stateDir, repo);
  writePassRecord(stateDir, repo, { recipe_sha256: "a".repeat(64), base_commit: "abc", path_env: "/bin", repos: ["web", "api"] }, generation);
  const got = readPassRecord(stateDir, repo);
  assert.equal(got.generation, generation);
  assert.equal(got.recipe_sha256, "a".repeat(64));
  assert.deepEqual(got.repos, ["api", "web"]);
  deletePassRecord(stateDir, repo);
  assert.equal(readPassRecord(stateDir, repo), null);
  deletePassRecord(stateDir, repo);
});

test("mergedCompose rebases paths under each repo's directory, flags clashes and hashes the sorted alias:hash lines", () => {
  const recipe = (service, extra = {}) => ({ services: [service], compose: { services: { [service]: { image: "x", volumes: [".:/app", "data:/d"] } }, volumes: { [`${service}-data`]: {} }, ...extra } });
  const hashes = { api: "1".repeat(64), web: "2".repeat(64) };
  const merged = mergedCompose({
    web: { dir: "web", recipe: recipe("web"), sha256: hashes.web },
    api: { dir: "services/backend", recipe: recipe("api"), sha256: hashes.api },
  });
  assert.deepEqual(merged.problems, []);
  assert.deepEqual(merged.services.sort(), ["api", "web"]);
  assert.equal(merged.compose.services.api.volumes[0], "./services/backend:/app");
  assert.equal(merged.compose.services.web.volumes[0], "./web:/app");
  assert.equal(merged.compose.services.api.volumes[1], "data:/d");
  assert.equal(merged.sha256, crypto.createHash("sha256").update(`api:${hashes.api}\nweb:${hashes.web}`).digest("hex"));
  const clash = mergedCompose({
    a: { dir: "a", recipe: recipe("web"), sha256: hashes.api },
    b: { dir: "b", recipe: { services: ["web"], compose: { services: { web: { image: "y" } }, volumes: { "web-data": {} } } }, sha256: hashes.web },
  });
  assert.ok(clash.problems.some((p) => /web/.test(p)), JSON.stringify(clash.problems));
  const escape = mergedCompose({ a: { dir: "a", recipe: { services: ["s"], compose: { services: { s: { volumes: ["../b:/x"] } } } }, sha256: hashes.api } });
  assert.ok(escape.problems.length > 0);
});
