// Remote-ref hold scope: a changed remote holds the wave only when the change touches this run (a ref in the run's
// namespace, a commit of the run on either side, or a new commit made in this clone on no run branch). Any other
// change is recorded as `external_movement` without a hold and listed in the report. Offline: the remote is a local
// bare repository and the external commits are published from a second clone.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-remote-scope-"));
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
  REVIEW_TRACKER_JEV_FAKE: "1",
});
const server = await import("../server/review-tracker.mjs");
const { tools } = server;
// Builds here run under old rules: the setter is called when the server exports one.
for (const [name, fn] of Object.entries(server)) if (typeof fn === "function" && /(old|legacy).*rules/i.test(name)) fn(true);

const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const call = (name, args) => tools[name].run(args);
const git = (repo, ...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const commit = (repo, msg) => git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", msg);

const mkrepo = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.email", "fixture@localhost"); git(dir, "config", "user.name", "fixture");
  write(path.join(dir, "README.md"), "base"); git(dir, "add", "."); commit(dir, "base");
};
let seq = 0;
const makeBuild = async (name) => {
  const repo = path.join(root, name); mkrepo(repo);
  const remotePath = path.join(root, `${name}-remote`);
  fs.mkdirSync(remotePath, { recursive: true }); git(remotePath, "init", "--bare", "-q"); git(remotePath, "fetch", repo, "main:main"); git(repo, "remote", "add", "origin", remotePath);
  const plan = path.join(root, `${name}.plan.md`);
  write(plan, `# fixture\n> Status: APPROVED by user\n\n## Steps\n\n1. **Preserve existing readme.** Files: \`README.md\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n- \`test -f README.md\`\n`);
  const build = await call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } });
  await call("resolve_task", { run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "existing behavior" });
  await call("route_wave", { run_id: build.run_id, candidates: [] });
  return { build, repo, remotePath, name, sidecars: path.join(path.dirname(build.state_file), "remote-refs") };
};
const state = (b) => read(b.build.state_file);
const mergeOnce = async (b, first) => {
  const a = first ? await call("assign_wave_merge", { run_id: b.build.run_id }) : await call("retry_wave_verification", { run_id: b.build.run_id });
  const run = spawnSync("/bin/sh", ["-c", a.command], { encoding: "utf8", timeout: 60000 });
  assert.equal(run.status, 0, fs.readFileSync(path.join(path.dirname(a.result_path), "wave-merge.err"), "utf8"));
  return call("record_wave_merge", { run_id: b.build.run_id });
};
// A commit another person pushes from their own clone: it is never in the build's repository.
const push = (b, branch, { from = null } = {}) => {
  const clone = path.join(root, `${b.name}-clone-${++seq}`);
  git(root, "clone", "-q", b.remotePath, clone);
  git(clone, "config", "user.email", "teammate@localhost"); git(clone, "config", "user.name", "teammate");
  if (from) git(clone, "checkout", "-q", "-B", "work", from);
  write(path.join(clone, `file-${seq}.txt`), `external ${seq}`); git(clone, "add", "."); commit(clone, `external ${seq}`);
  const sha = git(clone, "rev-parse", "HEAD");
  git(b.remotePath, "fetch", "-q", "--force", clone, `HEAD:refs/heads/${branch}`); // the teammate's publication (a push hook may block a real push)
  assert.notEqual(spawnSync("git", ["-C", b.repo, "cat-file", "-e", `${sha}^{commit}`]).status, 0, "the external commit is not in the build's repository");
  return sha;
};
const complete = async (b) => {
  await call("open_wave_gate", { run_id: b.build.run_id }); await call("record_wave_gate", { run_id: b.build.run_id });
  await call("close_impl_run", { run_id: b.build.run_id, outcome: "complete" });
  return fs.readFileSync(path.join(path.dirname(b.build.state_file), "report.md"), "utf8");
};

test("P-20.1 a new branch pushed from another clone opens no hold and is stored as external_movement", async () => {
  const b = await makeBuild("p201");
  const external = push(b, "external");
  const out = await mergeOnce(b, true);
  assert.deepEqual(out.remote_holds, []);
  const incidents = state(b).remote_incidents;
  assert.equal(incidents.length, 1);
  assert.equal(incidents[0].classification, "external_movement");
  assert.equal(incidents[0].resolution, undefined);
  assert.deepEqual(incidents[0].changes, [{ ref: "refs/heads/external", before: null, after: external }]);
});

test("P-20.2 with only that incident complete is not refused, and the report lists the change", async () => {
  const b = await makeBuild("p202");
  const external = push(b, "external");
  await mergeOnce(b, true);
  const report = await complete(b);
  assert.equal(state(b).outcome, "complete");
  assert.match(report, /## Remote ref changes not from this run/);
  const section = report.split("## Remote ref changes not from this run")[1].split(/\n## /)[0];
  assert.ok(section.includes("origin") && section.includes("refs/heads/external") && section.includes(external), section);
});

test("P-20.3 an existing unrelated branch advanced from another clone opens no hold and the report names old and new commit", async () => {
  const b = await makeBuild("p203");
  // the branch appears at the first merge (an external_movement incident); the second merge sees it advance
  const one = push(b, "feature");
  await mergeOnce(b, true);
  const two = push(b, "feature", { from: "origin/feature" });
  const out = await mergeOnce(b, false);
  assert.deepEqual(out.remote_holds, []);
  const incident = state(b).remote_incidents.at(-1);
  assert.equal(incident.classification, "external_movement");
  assert.deepEqual(incident.changes, [{ ref: "refs/heads/feature", before: one, after: two }]);
  const report = await complete(b);
  const section = report.split("## Remote ref changes not from this run")[1].split(/\n## /)[0];
  const row = section.split("\n").find((line) => line.includes(`${one} -> ${two}`));
  assert.ok(row && row.includes("origin") && row.includes("refs/heads/feature"), `old -> new commit row in ${section}`);
});

test("P-21.1 a changed ref in the run's namespace opens a possible_publication hold", async () => {
  const b = await makeBuild("p211");
  const s = state(b);
  push(b, `spec-ralph/${s.slug}-${s.run8}/anything`);
  const out = await mergeOnce(b, true);
  assert.equal(out.remote_holds.length, 1);
  assert.equal(out.remote_holds[0].classification, "possible_publication");
});

test("P-21.2 a run commit on either side, or a commit made in this clone on no run branch, opens a hold", async () => {
  // new side: a commit of the run's integration branch published under any name
  const a = await makeBuild("p212a");
  const tree = git(a.repo, "rev-parse", "HEAD^{tree}");
  const runCommit = git(a.repo, "-c", "commit.gpgsign=false", "commit-tree", tree, "-p", a.build.base_sha, "-m", "run work");
  git(a.repo, "update-ref", `refs/heads/${state(a).integration_branch}`, runCommit);
  git(a.remotePath, "fetch", "-q", a.repo, `${runCommit}:refs/heads/mirror`);
  const outA = await mergeOnce(a, true);
  assert.equal(outA.remote_holds.length, 1, "new commit is a run commit");
  assert.equal(outA.remote_holds[0].classification, "possible_publication");
  // old side: the same ref then moves to a commit the run does not own
  await call("resolve_remote_hold", { run_id: a.build.run_id, incident_id: outA.remote_holds[0].id, resolution: "external_movement", evidence: "fixture: mirror published by this test" });
  push(a, "mirror", { from: "origin/mirror" });
  const outA2 = await mergeOnce(a, false);
  assert.equal(outA2.remote_holds.length, 1, "old commit is a run commit");
  // a commit made in this clone on no run branch
  const b = await makeBuild("p212b");
  const treeB = git(b.repo, "rev-parse", "HEAD^{tree}");
  const local = git(b.repo, "-c", "commit.gpgsign=false", "commit-tree", treeB, "-p", b.build.base_sha, "-m", "made here");
  git(b.remotePath, "fetch", "-q", b.repo, `${local}:refs/heads/made-here`);
  const outB = await mergeOnce(b, true);
  assert.equal(outB.remote_holds.length, 1, "new commit is in this clone and not on the base");
  assert.equal(outB.remote_holds[0].classification, "possible_publication");
});

test("P-21.3 a remote that cannot be read is verification_unavailable and holds", async () => {
  const b = await makeBuild("p213");
  fs.renameSync(b.remotePath, `${b.remotePath}-offline`);
  const out = await mergeOnce(b, true);
  assert.equal(out.remote_holds.length, 1);
  assert.equal(out.remote_holds[0].classification, "verification_unavailable");
});

test("P-21.4 a change with an unreadable previous snapshot holds as possible_publication", async () => {
  const b = await makeBuild("p214");
  const ref = state(b).remote_refs.origin;
  fs.rmSync(path.join(b.sidecars, `${ref.sha256}.txt`));
  push(b, "external");
  const out = await mergeOnce(b, true);
  assert.equal(out.remote_holds.length, 1);
  assert.equal(out.remote_holds[0].classification, "possible_publication");
  assert.equal(out.remote_holds[0].changes, null);
});
