// A deployment of an approved recipe sees what preflight sees (KI-5). The recipe's `secret_files` are gitignored, so `git
// ls-files --exclude-standard` never lists them, and the output of its `setup_cmds` (e.g. `node_modules/.bin/eslint`) is
// gitignored too; a deployment snapshot left both out, so a Verification bullet such as `./vendor/bin/pest` or
// `./node_modules/.bin/eslint src` was ready on the preflight worktree but exited 127 in the container. Now each secret file is
// copied into the snapshot at its repo-relative path, its digest (never its bytes) is part of the snapshot hash, and the setup
// output of the tracker's worktree is copied into the deployed tree. No receipt, record or state file holds a secret's bytes.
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

// ---- the repo: pest is a gitignored program present in the checkout (a secret file), eslint is installed by the recipe's setup
const PEST = "#!/bin/sh\necho \"pest ok\"\n";
const VERIFICATION = ["./vendor/bin/pest", "./node_modules/.bin/eslint src"];
// each bullet's container check is the bullet itself, run in the deployed service
const EXPECTED = { "./vendor/bin/pest": "pest ok", "./node_modules/.bin/eslint src": "eslint ok src" };
const containerCheck = (cmd) => ({ service: "web", argv: ["sh", "-c", cmd], expected: EXPECTED[cmd], observation: `${cmd} passes` });
const repoWith = (name) => {
  const repo = makeRepo(root, name, {
    stateDir,
    files: { ".gitignore": "/vendor/\n/node_modules/\n.env\n*.log\n", "src/a.js": "export const a = 1;\n" },
    recipeOverrides: {
      secret_files: ["vendor/bin/pest", ".env"],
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
  return repo;
};

test("KI-5: Verification bullets running a gitignored secret-file program and a setup-installed program pass in the preflight deployment", async () => {
  const repo = repoWith("preflight");
  const opts = { steps: 1, verification: VERIFICATION };
  const plan = writePlan(root, "preflight", opts);
  const upsBefore = calls().filter((c) => c.sub === "up").length;
  const call = { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(claimsOf({ steps: 1 })) };
  for (const cmd of VERIFICATION) call.runtime.checks[commandClaim(cmd)] = containerCheck(cmd);
  const result = await tools.preflight_impl_run.run(call);
  assert.equal(fs.existsSync(path.join(repo, "node_modules")), false, "setup ran in the preflight worktree, not in the checkout");
  // each bullet is ready on a run that exited 0 in the container (before the fix: blocked, exit 127)
  for (const cmd of VERIFICATION) {
    const item = result.environment.find((e) => e.kind === "verification" && e.item === cmd);
    assert.deepEqual([item?.disposition, item?.exit], ["ready", 0], JSON.stringify(item));
  }
  // the tree the container is built from holds both programs and the secret file
  const ups = calls().filter((c) => c.sub === "up").slice(upsBefore);
  assert.equal(ups.length, 1);
  for (const file of ["vendor/bin/pest", ".env", "node_modules/.bin/eslint", "src/a.js"]) assert.ok(ups[0].files.includes(file), `${file} in the deployed tree: ${ups[0].files}`);
  // each bullet ran in the container and exited 0
  const execs = calls().filter((c) => c.sub === "exec");
  for (const cmd of VERIFICATION) {
    const ran = execs.filter((c) => c.argv.at(-1) === cmd);
    assert.ok(ran.length >= 1, `${cmd} ran in the container: ${JSON.stringify(execs)}`);
    assert.ok(ran.every((c) => c.status === 0), `${cmd} exited 0 in the container: ${JSON.stringify(ran)}`);
  }
  assert.equal(result.ready, true, JSON.stringify(result));
  assert.equal(JSON.stringify(result).includes(SECRET), false, "the result");
  assert.deepEqual(filesContaining(stateDir, SECRET), [], "no state file holds the secret");
});

const mainRepo = repoWith("main");
// a gitignored file of the operator's checkout that no recipe names is never deployed
write(path.join(mainRepo, "stray.log"), "stray\n");
const runId = `i-${crypto.randomUUID()}`;
const target = { key: "t", repos: [{ dir: mainRepo, rel: "." }] };
const recipe = loadRecipe(mainRepo);
const approved = { compose: recipe.recipe.compose, services: recipe.recipe.services, environment_sha256: recipe.sha256 };

test("a deployment holds the recipe's secret files with their values redacted from its output, and no state keeps them", async () => {
  assert.deepEqual(recipe.problems, []);
  const store = deploymentStore(stateDir);
  const info = await store.start(runId, target, { approved });
  assert.equal(info.status, "ready");
  const up = calls().filter((c) => c.sub === "up").at(-1);
  for (const file of ["vendor/bin/pest", ".env", "src/a.js"]) assert.ok(up.files.includes(file), `${file} in the deployed tree: ${up.files}`);
  assert.equal(up.files.includes("stray.log"), false, "an ignored file of the main checkout is not deployed");
  const pest = await store.check(runId, { deployment_id: info.deployment_id, claim: "AC-1", service: "web", argv: ["./vendor/bin/pest"], expected: "pest ok", observation: "the gitignored program runs" });
  assert.equal(pest.outcome, "verified", JSON.stringify(pest));

  // the secret file is readable in the container
  const read = await store.check(runId, { deployment_id: info.deployment_id, claim: "AC-3", service: "web", argv: ["sh", "-c", "grep -q '^value=tok-' .env && echo readable"], expected: "readable", observation: "the secret file is readable in the container" });
  assert.equal(read.outcome, "verified", JSON.stringify(read));
  assert.equal(JSON.stringify(read).includes(SECRET), false);
  // the service logs the secret file's line (the shim's `logs` prints the deployed .env): the value is redacted
  const { logs } = await store.status(runId, info.deployment_id, "web");
  assert.match(logs, /\[redacted\]/, logs);
  assert.equal(logs.includes(SECRET), false, logs);

  // the deployment record names no secret bytes, and none stay in state once the deployment stops
  assert.equal(JSON.stringify(info).includes(SECRET), false);
  await store.stop(runId, info.deployment_id);
  assert.deepEqual(filesContaining(stateDir, SECRET), [], "no state file holds the secret");
});

test("the snapshot digest covers a secret file's bytes and the fingerprint matches the deployment's source", async () => {
  const store = deploymentStore(stateDir);
  const info = await store.start(runId, target, { approved });
  assert.deepEqual(info.source, fingerprint(target), "the deployment's source is the target's fingerprint");
  await store.stop(runId, info.deployment_id);
  const before = fingerprint(target);
  write(path.join(mainRepo, ".env"), `value=${SECRET}-rotated\n`);
  const after = fingerprint(target);
  assert.notEqual(after.digest, before.digest, "changing only the secret's bytes changes the digest");
  assert.equal(JSON.stringify(after).includes(SECRET), false);
  write(path.join(mainRepo, ".env"), `value=${SECRET}\n`);
  assert.deepEqual(fingerprint(target), before);
});
