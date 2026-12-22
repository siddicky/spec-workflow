// `host_mounts`, the recipe's opt-in read-only host mounts: validation, the approval pinning where each path resolved,
// injection into the deployment after the model was validated, redaction of a mounted secret file, and the approval
// surfaces. In-process, with the fake docker; every directory is under os.tmpdir() (tmpRoot).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import cp from "node:child_process";
import crypto from "node:crypto";
import { PassThrough } from "node:stream";
import { tmpRoot, write, read, git, makeRepo, makeWorkspace, installFakeDocker, recipeFor } from "./helpers/realign.mjs";
import { loadRecipe, approvedRecipe, recordApproval, approvalFile, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { approvedEnvironment, mountHostMounts, hostSecretModel, redact, deploymentStore } from "../server/orbstack.mjs";
import { checkEnvironment } from "../bin/check-environment.mjs";
import { approveEnvironment } from "../bin/approve-environment.mjs";
import { importEnvironment } from "../bin/import-environment.mjs";

const root = tmpRoot("rt-host-mounts-");
const stateDir = path.join(root, "state");
const originalPath = process.env.PATH;
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
const dock = installFakeDocker(root, {});
test.after(() => { process.env.PATH = originalPath; fs.rmSync(root, { recursive: true, force: true }); });

const COOKIE = "s3ss10n-c00kie-value";
const TOKEN_INSIDE = "nested-jwt-abcdefgh";
const LONG = "L".repeat(10) + "x".repeat(6000);
const AUTH = JSON.stringify({ cookies: [{ name: "sid", value: COOKIE, secure: true }], origins: [{ localStorage: [{ name: "auth", value: JSON.stringify({ jwt: TOKEN_INSIDE }) }, { name: "blob", value: LONG }] }] });

let seq = 0;
const shared = path.join(root, "attack-library");
write(path.join(shared, "a.txt"), "attack\n");
// a repo with a git-ignored auth file and the sibling directory beside it; recipe written, approved when asked
function repoWith(mounts, { approve = false, overrides = {}, name = `repo-${++seq}` } = {}) {
  const repo = makeRepo(root, name, { recipe: "none", files: { ".gitignore": "auth/\n" } });
  write(path.join(repo, "auth", "state.json"), AUTH);
  write(path.join(repo, RECIPE_DIR, RECIPE_FILE), recipeFor({ secret_files: ["auth/state.json"], ...(mounts === undefined ? {} : { host_mounts: mounts }), ...overrides }));
  if (approve) recordApproval(stateDir, repo);
  return repo;
}
const bind = (over = {}) => ({ source: "../attack-library", service: "web", target: "/mnt/lib", ...over });
const secret = (over = {}) => ({ file: "auth/state.json", service: "web", target: "/run/host/state.json", ...over });
const BOTH = { binds: [bind()], secrets: [secret()] };
const problemsOf = (mounts, opts) => loadRecipe(repoWith(mounts, opts)).problems.join("\n");

test("a valid recipe loads with each mount resolved against the repo; without the key nothing changes", () => {
  const repo = repoWith(BOTH);
  const loaded = loadRecipe(repo);
  assert.deepEqual(loaded.problems, []);
  assert.deepEqual(loaded.host_mounts.map(({ kind, service, target, real }) => ({ kind, service, target, real })), [
    { kind: "bind", service: "web", target: "/mnt/lib", real: shared },
    { kind: "secret", service: "web", target: "/run/host/state.json", real: path.join(repo, "auth", "state.json") },
  ]);
  const plain = repoWith(undefined, { approve: true });
  assert.equal(Object.hasOwn(loadRecipe(plain), "host_mounts"), false);
  assert.equal(Object.hasOwn(approvedRecipe(stateDir, plain), "host_mounts"), false);
  assert.equal(Object.hasOwn(read(approvalFile(stateDir, plain)), "host_mounts"), false);
});

test("each unsafe or malformed mount is a problem", () => {
  const cases = [
    [{ binds: {} }, /must be \{binds/],
    [{ volumes: [] }, /must be \{binds/],
    [{ binds: [bind({ read_only: false })] }, /must hold exactly/],
    [{ binds: [bind({ service: "nope" })] }, /does not define/],
    [{ binds: [bind({ target: "mnt" })] }, /normalised absolute container path/],
    [{ binds: [bind({ target: "/mnt/../x" })] }, /normalised absolute container path/],
    [{ binds: [bind({ target: "/spec-ralph/changed-files.txt" })] }, /the tracker uses/],
    [{ binds: [bind(), bind()] }, /already mounted/],
    [{ binds: [bind({ source: "../missing" })] }, /does not exist/],
    [{ binds: [bind({ source: "~/x" })] }, /starts with ~/],
    [{ binds: [bind({ source: "auth" })] }, /is inside the repo/],
    [{ binds: [bind({ source: "." })] }, /is inside the repo/],
    [{ binds: [bind({ source: ".." })] }, /holds the repo/],
    [{ binds: [bind({ source: path.join(root, "home") })] }, /home directory/],
    [{ binds: [bind({ source: "/" })] }, /holds the repo/],
    [{ binds: [bind({ source: "/var/run" })] }, /sockets|regular file or a directory/],
    [{ secrets: [secret({ file: "auth/other.json" })] }, /must also be listed in secret_files/],
  ];
  for (const [mounts, expected] of cases) assert.match(problemsOf(mounts), expected, JSON.stringify(mounts));
  assert.match(problemsOf({ binds: [bind({ target: "/data" })] }, { overrides: { compose: { services: { web: { build: { context: "." }, volumes: ["cache:/data/"] } } } } }), /already mounted/);
});

test("the approval pins where each path resolved: a re-pointed source is refused until approved again", () => {
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  fs.mkdirSync(first);
  fs.mkdirSync(second);
  const link = path.join(root, "link");
  fs.symlinkSync(first, link);
  const repo = repoWith({ binds: [bind({ source: "../link" })] }, { approve: true });
  const approved = approvedRecipe(stateDir, repo);
  assert.equal(approved.approved, true);
  assert.equal(approved.host_mounts[0].real, first);
  fs.rmSync(link);
  fs.symlinkSync(second, link);
  assert.equal(approvedRecipe(stateDir, repo).reason, "host-mount-moved");
  assert.throws(() => recordApproval(stateDir, repo, undefined, approved.host_mounts), /resolved elsewhere/);
  recordApproval(stateDir, repo);
  assert.equal(approvedRecipe(stateDir, repo).approved, true);
});

test("the mounts are appended read-only, a literal $ is escaped and a taken target is refused", () => {
  const model = { services: { web: { volumes: [{ type: "volume", source: "v", target: "/data" }] } } };
  const out = mountHostMounts(model, [{ service: "web", target: "/mnt/a$b", real: "/srv/x$y" }]);
  assert.deepEqual(out.services.web.volumes[1], { type: "bind", source: "/srv/x$$y", target: "/mnt/a$$b", read_only: true, bind: { create_host_path: false } });
  assert.equal(model.services.web.volumes.length, 1, "the input model is not changed");
  assert.equal(mountHostMounts(model, []), model);
  assert.throws(() => mountHostMounts(model, [{ service: "web", target: "/data", real: "/x" }]), /already mounted/);
  assert.throws(() => mountHostMounts(model, [{ service: "db", target: "/x", real: "/x" }]), /does not define/);
});

test("a mounted secret file's JSON values are masked one by one, also a long one", async () => {
  const repo = repoWith({ secrets: [secret()] });
  const model = await hostSecretModel([repo]);
  for (const value of [COOKIE, TOKEN_INSIDE, LONG]) assert.equal(redact(`got ${value} here`, model), "got [redacted] here");
  assert.equal(redact("sid and true stay", model), "sid and true stay");
});

test("a workspace's approved environment carries every repo's mounts", () => {
  const { ws } = makeWorkspace(root, "ws", ["a", "b"], { stateDir });
  const entries = ["a", "b"].map((alias) => {
    const repo = path.join(ws, alias);
    write(path.join(repo, RECIPE_DIR, RECIPE_FILE), recipeFor({ compose: { services: { [`web-${alias}`]: { build: { context: "." } } } }, services: [`web-${alias}`], host_mounts: { binds: [bind({ source: "../../attack-library", service: `web-${alias}` })] } }));
    recordApproval(stateDir, repo);
    return { alias, repo, rel: alias };
  });
  const environment = approvedEnvironment(stateDir, entries, { workspace: true });
  assert.equal(environment.approved, true, environment.detail);
  assert.deepEqual(environment.host_mounts.map((m) => [m.service, m.real]), [["web-a", shared], ["web-b", shared]]);
});

test("a deployment binds them read-only and masks the mounted secret in a check's output", async () => {
  const repo = repoWith(BOTH, { approve: true });
  const environment = approvedEnvironment(stateDir, [{ alias: "repo", repo, rel: "." }]);
  dock.setControl({ exec: [{ when: "cat", stdout: `value=${COOKIE}\n` }] });
  const store = deploymentStore(stateDir);
  const runId = `i-${crypto.randomUUID()}`;
  const started = await store.start(runId, { key: "t", repos: [{ dir: repo, rel: ".", exclude: [path.join(repo, "auth", "state.json")] }] },
    { approved: { compose: environment.compose, services: environment.services, environment_sha256: environment.environment_sha256, host_mounts: environment.host_mounts } });
  const up = dock.calls().filter((c) => c.sub === "up").at(-1);
  assert.deepEqual(up.mounts.web.filter((m) => m.target !== "/spec-ralph/changed-files.txt").map(({ source, target, read_only }) => [source, target, read_only]),
    [[shared, "/mnt/lib", true], [path.join(repo, "auth", "state.json"), "/run/host/state.json", true]]);
  const receipt = await store.check(runId, { deployment_id: started.deployment_id, claim: "AC-1", service: "web", argv: ["cat", "/run/host/state.json"], expected: "nope", observation: "o", return_output: true });
  assert.equal(receipt.output_tail.stdout.includes(COOKIE), false);
  assert.match(receipt.output_tail.stdout, /\[redacted\]/);
  await store.stop(runId, started.deployment_id);
  fs.rmSync(path.join(repo, "auth", "state.json"));
  await assert.rejects(store.start(`i-${crypto.randomUUID()}`, { key: "t", repos: [{ dir: repo, rel: "." }] },
    { approved: { compose: environment.compose, services: environment.services, environment_sha256: environment.environment_sha256, host_mounts: environment.host_mounts } }), /does not exist/);
  dock.setControl({});
});

async function check(argv) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const chunks = [];
  stdout.on("data", (c) => chunks.push(c));
  stderr.resume();
  const code = await checkEnvironment({ argv, stdout, stderr, env: process.env });
  return { code, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
}

test("check-environment shows and warns about the mounts, and --approve needs --allow-host-mounts", async () => {
  const repo = repoWith(BOTH);
  const stat = await check([repo]);
  assert.equal(stat.code, 0, JSON.stringify(stat.json));
  assert.deepEqual(stat.json.repos.repo.host_mounts.map((m) => m.real), [shared, path.join(repo, "auth", "state.json")]);
  assert.match(stat.json.repos.repo.warnings.join("\n"), /can read the host mounts above/);
  const expect = ["--expect", stat.json.repos.repo.sha8];
  const refused = await check([repo, "--trial", ...expect, "--approve"]);
  assert.equal(refused.code, 1);
  assert.match(refused.json.problems.join("\n"), /--allow-host-mounts/);
  assert.equal(approvedRecipe(stateDir, repo).approved, false);
  const approved = await check([repo, "--trial", ...expect, "--approve", "--allow-host-mounts"]);
  assert.equal(approved.code, 0, JSON.stringify(approved.json));
  assert.equal(approved.json.environment.filter((i) => i.kind === "host_mount" && i.ok).length, 2);
  assert.equal(approvedRecipe(stateDir, repo).approved, true);
});

test("the operator's approval command prints each mount and the warning before it asks", async () => {
  const repo = repoWith(BOTH);
  const out = [];
  const sink = { write: (s) => { out.push(String(s)); return true; } };
  assert.equal(await approveEnvironment({ argv: [repo], stdin: { isTTY: false }, stdout: sink, stderr: sink, env: process.env }), 1);
  const text = out.join("");
  assert.match(text, /WARNING, host mounts:/);
  assert.ok(text.includes(`${shared} -> web:/mnt/lib`));
  assert.match(text, /can send them over the network/);
});

test("an import refuses a recipe with host_mounts", () => {
  const source = repoWith(BOTH);
  const target = path.join(root, `clone-${++seq}`);
  cp.execFileSync("git", ["clone", "-q", source, target], { stdio: "ignore" });
  git(target, "config", "user.email", "fixture@localhost");
  git(target, "config", "user.name", "fixture");
  const out = [];
  const sink = { write: (s) => { out.push(String(s)); return true; } };
  const code = importEnvironment({ argv: [target, "--from", source], stdout: sink, stderr: sink, env: process.env });
  assert.equal(code, 1);
  assert.match(out.join(""), /host_mounts, which are not imported/);
  assert.equal(fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)), false);
});
