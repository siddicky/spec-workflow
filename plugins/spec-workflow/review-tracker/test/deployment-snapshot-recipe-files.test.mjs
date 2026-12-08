// A deployment of an approved recipe sees the output of the recipe's `setup_cmds` that preflight sees (KI-5, setup half).
// That output (e.g. `node_modules/.bin/eslint`) is gitignored, so `git ls-files --exclude-standard` never lists it; a
// deployment snapshot left it out, so a Verification bullet such as `./node_modules/.bin/eslint src` was ready on the
// preflight worktree but exited 127 in the container. Now the files the recipe's setup produces, and no other ignored file of
// the worktree, are in the deployed tree. Rule PD-10 holds: no path the recipe lists in `secret_files` ever enters a deployment snapshot (secrets
// reach a service only as Compose secrets), so a bullet that runs a gitignored secret file (`./vendor/bin/pest`) stays KI-5,
// and no receipt, record, log or state file holds a secret's bytes.
//
// Needs node and git only: the `docker` on PATH is a test-local shim whose `exec` really runs the argv in the Compose project
// directory (the deployed tree), and whose `up` records the files that directory holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, makeRepo, writePlan, claimsOf, runtimeFor } from "./helpers/realign.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { loadRecipe } from "../server/environment.mjs";
import { deploymentStore, fingerprint, commandClaim } from "../server/orbstack.mjs";

const TRACKER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = tmpRoot("rt-deploy-recipe-files-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, { REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions") });
const { tools } = await import("../server/review-tracker.mjs");
const SECRET = `tok-${crypto.randomBytes(12).toString("hex")}`;

// ---- the docker shim
const bin = path.join(root, "bin");
write(path.join(bin, "docker"), `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const here = path.dirname(fs.realpathSync(process.argv[1]));
const args = process.argv.slice(2);
let rest = args[0] === "--context" ? args.slice(2) : args;
const record = (entry) => fs.appendFileSync(path.join(here, "calls.jsonl"), JSON.stringify(entry) + "\\n");
if (rest[0] === "inspect") { process.stdout.write("sha256:shim-image\\n"); process.exit(0); }
if (rest[0] !== "compose") process.exit(1);
rest = rest.slice(1);
const flags = {};
const withValue = new Set(["--project-directory", "--env-file", "-p", "-f"]);
let i = 0;
while (i < rest.length && rest[i].startsWith("-")) { if (withValue.has(rest[i])) flags[rest[i]] = rest[i + 1]; i += withValue.has(rest[i]) ? 2 : 1; }
const sub = rest[i];
const after = rest.slice(i + 1);
const model = () => JSON.parse(fs.readFileSync(flags["-f"], "utf8"));
const walk = (dir, base = "") => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name), path.join(base, e.name)) : [path.join(base, e.name)]);
if (sub === "config") { process.stdout.write(JSON.stringify(model())); process.exit(0); }
if (sub === "up") { record({ sub, files: walk(flags["--project-directory"]).sort() }); process.exit(0); }
if (sub === "ps") { process.stdout.write(JSON.stringify(Object.keys(model().services).map((s) => ({ ID: "c-" + s, Service: s, State: "running", Health: "healthy" })))); process.exit(0); }
if (sub === "down") process.exit(0);
if (sub === "logs") { try { process.stdout.write(fs.readFileSync(path.join(flags["--project-directory"], ".env"), "utf8")); } catch {} process.exit(0); }
if (sub === "exec") {
  let k = 0;
  const env = { ...process.env };
  while (after[k] && after[k].startsWith("-")) {
    if (after[k].startsWith("--env=")) { const pair = after[k].slice(6); env[pair.slice(0, pair.indexOf("="))] = pair.slice(pair.indexOf("=") + 1); }
    k++;
  }
  const argv = after.slice(k + 1);
  const r = cp.spawnSync(argv[0], argv.slice(1), { cwd: flags["--project-directory"], env, encoding: "utf8" });
  record({ sub, argv, status: r.error ? 127 : r.status });
  if (r.error) { process.stderr.write("OCI runtime exec failed: exec: \\"" + argv[0] + "\\": stat " + argv[0] + ": no such file or directory\\n"); process.exit(127); }
  process.stdout.write(r.stdout ?? "");
  process.stderr.write(r.stderr ?? "");
  process.exit(r.status ?? 1);
}
process.exit(1);
`);
fs.chmodSync(path.join(bin, "docker"), 0o755);
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
const calls = () => (fs.existsSync(path.join(bin, "calls.jsonl")) ? fs.readFileSync(path.join(bin, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

// every file under `dir` whose bytes hold `needle`
const filesContaining = (dir, needle) => {
  if (!fs.existsSync(dir)) return [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  return walk(dir).filter((f) => fs.readFileSync(f).includes(needle));
};

// ---- the repo: vendor/bin/pest and .env are gitignored secret files present in the checkout; eslint is installed by the
// recipe's setup, which also drops a token file the recipe lists as a secret file inside the setup output's directory
const PEST = "#!/bin/sh\necho \"pest ok\"\n";
const ESLINT = "./node_modules/.bin/eslint src";
const SECRET_FILES = ["vendor/bin/pest", ".env", "node_modules/.token"];
const repoWith = (name) => {
  const repo = makeRepo(root, name, {
    stateDir,
    files: { ".gitignore": "/vendor/\n/node_modules/\n.env\n*.log\n", "src/a.js": "export const a = 1;\n" },
    recipeOverrides: {
      secret_files: SECRET_FILES,
      setup_cmds: [
        // a setup command may read a secret file: the secret files are in place before setup runs
        "test -f .env",
        "mkdir -p node_modules/.bin && printf '#!/bin/sh\\necho \"eslint ok $*\"\\n' > node_modules/.bin/eslint && chmod +x node_modules/.bin/eslint",
      ],
    },
  });
  write(path.join(repo, "vendor", "bin", "pest"), PEST);
  fs.chmodSync(path.join(repo, "vendor", "bin", "pest"), 0o755);
  write(path.join(repo, ".env"), `value=${SECRET}\n`);
  write(path.join(repo, "node_modules", ".token"), `${SECRET}\n`);
  return repo;
};
const noSecretPath = (files, where) => {
  for (const name of SECRET_FILES) assert.equal(files.includes(name), false, `${name} in ${where}: ${files}`);
};

test("KI-5: a Verification bullet running a setup-installed program passes in the preflight deployment, whose tree holds no secret file", async () => {
  const repo = repoWith("preflight");
  const plan = writePlan(root, "preflight", { steps: 1, verification: [ESLINT] });
  const upsBefore = calls().filter((c) => c.sub === "up").length;
  const call = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(claimsOf({ steps: 1 })) };
  call.runtime.checks[commandClaim(ESLINT)] = { service: "web", argv: ["sh", "-c", ESLINT], expected: "eslint ok src", observation: `${ESLINT} passes` };
  const result = await tools.preflight_impl_run.run(call);
  assert.equal(fs.existsSync(path.join(repo, "node_modules", ".bin")), false, "setup ran in the preflight worktree, not in the checkout");
  // the bullet is ready on a run that exited 0 in the container (before the fix: blocked, exit 127)
  const item = result.environment.find((e) => e.kind === "verification" && e.item === ESLINT);
  assert.deepEqual([item?.disposition, item?.exit], ["ready", 0], JSON.stringify(item));
  // the tree the container is built from holds the setup output and no secret file
  const ups = calls().filter((c) => c.sub === "up").slice(upsBefore);
  assert.equal(ups.length, 1);
  for (const file of ["node_modules/.bin/eslint", "src/a.js"]) assert.ok(ups[0].files.includes(file), `${file} in the deployed tree: ${ups[0].files}`);
  noSecretPath(ups[0].files, "the deployed tree");
  const ran = calls().filter((c) => c.sub === "exec" && c.argv.at(-1) === ESLINT);
  assert.ok(ran.length >= 1 && ran.every((c) => c.status === 0), `${ESLINT} ran in the container and exited 0: ${JSON.stringify(ran)}`);
  assert.equal(result.ready, true, JSON.stringify(result));
  assert.equal(JSON.stringify(result).includes(SECRET), false, "the result");
  assert.deepEqual(filesContaining(stateDir, SECRET), [], "no state file holds the secret");
});

const mainRepo = repoWith("main");
// a gitignored file of the operator's checkout that no recipe names
write(path.join(mainRepo, "stray.log"), "stray\n");
const recipe = loadRecipe(mainRepo);
const approved = { compose: recipe.recipe.compose, services: recipe.recipe.services, environment_sha256: recipe.sha256 };
// a linked worktree of the checkout where the recipe's setup ran and the secret files were copied, as the tracker makes one
const tree = path.join(root, "tree");
execFileSync("git", ["-C", mainRepo, "worktree", "add", "-q", "--detach", tree]);
for (const name of SECRET_FILES) fs.cpSync(path.join(mainRepo, name), path.join(tree, name));
for (const cmd of recipe.recipe.setup_cmds) execFileSync("sh", ["-c", cmd], { cwd: tree });
write(path.join(tree, "cache.log"), "setup log\n");
const runId = `i-${crypto.randomUUID()}`;

test("a deployment of a linked worktree runs its setup output, holds no other ignored file and never holds a secret_files path; no receipt, log or state file keeps a secret", async () => {
  assert.deepEqual(recipe.problems, []);
  const store = deploymentStore(stateDir);
  const target = { key: "tree", repos: [{ dir: tree, rel: "." }] };
  const info = await store.start(runId, target, { approved });
  assert.equal(info.status, "ready", JSON.stringify(info));
  const up = calls().filter((c) => c.sub === "up").at(-1);
  for (const file of ["node_modules/.bin/eslint", "src/a.js"]) assert.ok(up.files.includes(file), `${file} in the deployed tree: ${up.files}`);
  // an ignored file of the worktree that setup did not produce stays out
  assert.equal(up.files.includes("cache.log"), false, `cache.log in the deployed tree: ${up.files}`);
  noSecretPath(up.files, "the deployed tree");
  const eslint = await store.check(runId, { deployment_id: info.deployment_id, claim: "AC-1", service: "web", argv: ["./node_modules/.bin/eslint", "src"], expected: "eslint ok src", observation: "the setup-installed program runs" });
  assert.equal(eslint.outcome, "verified", JSON.stringify(eslint));
  // the secret files are not in the deployed tree, so nothing in the container reads them
  const env = await store.check(runId, { deployment_id: info.deployment_id, claim: "AC-2", service: "web", argv: ["sh", "-c", "test -e .env || test -e vendor/bin/pest || test -e node_modules/.token || echo absent"], expected: "absent", observation: "no secret file is in the container" });
  assert.equal(env.outcome, "verified", JSON.stringify(env));
  // the service logs (the shim prints the deployed .env) carry nothing of it
  const { logs } = await store.status(runId, info.deployment_id, "web");
  assert.equal(logs.includes(SECRET), false, logs);
  assert.equal(JSON.stringify([info, eslint, env]).includes(SECRET), false);
  await store.stop(runId, info.deployment_id);
  assert.deepEqual(filesContaining(stateDir, SECRET), [], "no state file holds the secret");
});

test("a deployment of the main checkout copies none of its ignored files", async () => {
  const store = deploymentStore(stateDir);
  const info = await store.start(runId, { key: "main", repos: [{ dir: mainRepo, rel: "." }] }, { approved });
  assert.equal(info.status, "ready", JSON.stringify(info));
  const up = calls().filter((c) => c.sub === "up").at(-1);
  assert.ok(up.files.includes("src/a.js"), `${up.files}`);
  assert.equal(up.files.includes("stray.log"), false, "an ignored file of the main checkout is not deployed");
  noSecretPath(up.files, "the deployed tree");
  await store.stop(runId, info.deployment_id);
});

test("the deployment's source is the target's fingerprint, which setup output does not change", async () => {
  const target = { key: "tree", repos: [{ dir: tree, rel: "." }] };
  const store = deploymentStore(stateDir);
  const info = await store.start(runId, target, { approved });
  assert.deepEqual(info.source, fingerprint(target), "the deployment's source is the target's fingerprint");
  await store.stop(runId, info.deployment_id);
  const before = fingerprint(target);
  write(path.join(tree, "node_modules", ".cache", "x"), "cache\n");
  const after = fingerprint(target);
  assert.deepEqual(after, before);
  assert.equal(JSON.stringify(after).includes(SECRET), false);
  write(path.join(tree, "src", "b.js"), "export const b = 2;\n");
  assert.notEqual(fingerprint(target).digest, before.digest, "a source change still changes the digest");
});

// F-007: the clean setup run at snapshot time runs on the build's configured path_env, as preflight's setup does
// (env-preflight runs setup with PATH set to path_env). An installer found only on path_env, not on the tracker's own PATH,
// still produces its output in the deployed tree.
test("a deployment's snapshot setup runs on the approved recipe's path_env: an installer only on path_env puts its executable in the deployed tree, and it runs there", async () => {
  const installer = `rt-path-env-install-${crypto.randomBytes(6).toString("hex")}`;
  const onlyBin = path.join(root, "path-env-only-bin");
  write(path.join(onlyBin, installer), "#!/bin/sh\nmkdir -p node_modules/.bin && printf '#!/bin/sh\\necho \"pathtool ok\"\\n' > node_modules/.bin/pathtool && chmod +x node_modules/.bin/pathtool\n");
  fs.chmodSync(path.join(onlyBin, installer), 0o755);
  // the installer is not on the test process's PATH (the tracker's own PATH), only on the path_env given
  const pathEnv = `${onlyBin}${path.delimiter}${process.env.PATH}`;
  assert.notEqual(spawnSyncSh(`command -v ${installer}`, process.env.PATH).status, 0, "the installer is not on the tracker's PATH");
  assert.equal(spawnSyncSh(`command -v ${installer}`, pathEnv).status, 0, "the installer is on path_env");
  const repo = makeRepo(root, "path-env", { stateDir, files: { ".gitignore": "/node_modules/\n", "src/a.js": "export const a = 1;\n" } });
  const own = loadRecipe(repo);
  const store = deploymentStore(stateDir);
  const info = await store.start(runId, { key: "path-env", repos: [{ dir: repo, rel: "." }] }, {
    approved: { compose: own.recipe.compose, services: own.recipe.services, environment_sha256: own.sha256, setup: { ".": { setup_cmds: [installer], secret_files: [] } }, path_env: pathEnv },
  });
  assert.equal(info.status, "ready", JSON.stringify(info));
  const up = calls().filter((c) => c.sub === "up").at(-1);
  assert.ok(up.files.includes("node_modules/.bin/pathtool"), `the installed executable is in the deployed tree: ${up.files}`);
  const ran = await store.check(runId, { deployment_id: info.deployment_id, claim: "AC-1", service: "web", argv: ["./node_modules/.bin/pathtool"], expected: "pathtool ok", observation: "the path_env-installed program runs" });
  assert.equal(ran.outcome, "verified", JSON.stringify(ran));
  assert.equal(fs.existsSync(path.join(repo, "node_modules")), false, "setup ran in a scratch tree, not in the checkout");
  await store.stop(runId, info.deployment_id);
});

function spawnSyncSh(command, PATH) {
  return spawnSync("/bin/sh", ["-c", command], { env: { ...process.env, PATH }, stdio: "ignore" });
}
