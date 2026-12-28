import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import {
  claimsOf,
  createNewRulesBuild,
  drivers,
  execRules,
  git,
  installFakeDocker,
  makeRepo,
  makeWorkspace,
  read,
  runtimeFor,
  write,
} from "./helpers/realign.mjs";

// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
// The hook comes first, or the runner reports none of this file's tests.
let env;
after(() => env.cleanup());
env = setupTestEnv("rt-unusable-address-");
putRealGitFirstOnPath();

const sshCalls = path.join(env.root, "ssh-calls");
const sshStandIn = path.join(env.root, "ssh-stand-in");
write(sshStandIn, `#!/bin/sh\necho "$*" >> '${sshCalls}'\nexit 255\n`);
fs.chmodSync(sshStandIn, 0o755);
process.env.GIT_SSH_COMMAND = sshStandIn;

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);

const MAX_STEPS = 3;
installFakeDocker(env.root, {
  model: { services: Object.fromEntries(["web", "web-api", "web-app"].map((name) => [name, { build: { context: "." } }])) },
  exec: execRules(claimsOf({ steps: MAX_STEPS })),
});

const UNREADABLE = "verification_unavailable";
const SECTION = "## Addresses not watched";
const pushName = (address) => `origin#push:${address}`;
const makeBare = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "--bare", "-b", "main");
};

let places = 0;
function newPlace() {
  const dir = path.join(env.root, `b${++places}`);
  fs.mkdirSync(dir);
  return dir;
}

function addOrigin(repo, fetchRepo, pushAddresses) {
  makeBare(fetchRepo);
  git(repo, "remote", "add", "origin", fetchRepo);
  git(fetchRepo, "fetch", "-q", repo, "main:main");
  for (const address of pushAddresses) git(repo, "config", "--add", "remote.origin.pushurl", address);
}

async function buildWith(pushAddresses, { steps = 1, prepare = () => {} } = {}) {
  const dir = newPlace();
  const repo = makeRepo(dir, "repo", { stateDir: env.stateDir });
  const fetchRepo = path.join(dir, "origin.git");
  addOrigin(repo, fetchRepo, pushAddresses);
  prepare(repo);
  const run = await createNewRulesBuild(tools, dir, { repo, plan_opts: { steps } });
  return { ...run, repo, fetchRepo };
}

async function workspaceBuild(pushAddresses) {
  const dir = newPlace();
  const { ws, repos } = makeWorkspace(dir, "ws", ["api", "app"], { stateDir: env.stateDir });
  const fetchRepos = { api: path.join(dir, "api.git"), app: path.join(dir, "app.git") };
  for (const alias of ["api", "app"]) addOrigin(repos[alias], fetchRepos[alias], pushAddresses[alias]);
  const runtime = runtimeFor(claimsOf({ steps: 2 }));
  for (const check of Object.values(runtime.checks)) check.service = "web-api";
  const run = await createNewRulesBuild(tools, dir, { workspace: ws, plan_opts: { steps: 2, repos: ["api", "app"] }, runtime });
  return { run, repos, fetchRepos };
}

async function mergeStep(run, step) {
  await D.call("route_wave", { run_id: run.run_id, candidates: [`T-${step}`] });
  const { lane, rec } = await D.iterate(run, `T-${step}`, `mkdir -p src && echo ok > src/f${step}.txt`);
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  await D.attest(run, lane.lane_id, `T-${step}`);
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged.failing));
  D.gateOpen(run);
  return merged;
}

const heldNames = (merged) => merged.remote_holds.map((hold) => hold.remote).sort();
function assertUnwatched(merged) {
  assert.deepEqual(merged.remote_holds, []);
  assert.deepEqual(merged.remote_incidents, []);
}
function assertHeld(merged, name) {
  assert.deepEqual(merged.remote_holds.map((hold) => [hold.remote, hold.classification]), [[name, UNREADABLE]]);
  return merged.remote_holds[0];
}
const resolve = async (run, hold, resolution) =>
  D.call("resolve_remote_hold", { run_id: run.run_id, incident_id: hold.id, resolution, evidence: "the operator looked at the address" });

const publishRun = (run, place) => git(place, "fetch", "-q", run.repo, `${read(run.state_file).integration_branch}:refs/heads/published`);
const storedReadings = (run) => read(run.state_file).remote_observed;

const addressWarnings = (run) => run.warnings.filter((warning) => warning.startsWith("remote not watched: "));
async function reportOf(run) {
  const closed = await D.call("close_impl_run", { run_id: run.run_id, outcome: "aborted", reason: "the fixture is over" });
  return fs.readFileSync(closed.report, "utf8");
}
function sectionLines(report) {
  const section = report.split(`${SECTION}\n`)[1];
  return section === undefined ? null : section.split("\n## ")[0].split("\n").filter(Boolean);
}

const rowOf = (kind, address) =>
  `origin ${kind} address \`${address}\`: it could not be read when the build started, and this local path led to no repository then. A merge skips it only while that stays so`;

const once = (make) => {
  let made;
  return () => (made ??= make());
};

const noPushBuild = once(async () => {
  const run = await buildWith(["no-push"], { steps: 3 });
  const place = path.join(run.repo, "no-push");
  const first = await mergeStep(run, 1);
  const second = await mergeStep(run, 2);
  fs.symlinkSync("no-push", place);
  const third = await mergeStep(run, 3);
  const [hold] = third.remote_holds;
  const restore = () => (hold ? resolve(run, hold, "verification_restored").catch((err) => err) : null);
  const whileLooping = await restore();
  fs.rmSync(place);
  const onceMissing = await restore();
  return { run, first, second, third, whileLooping, onceMissing, report: await reportOf(run) };
});

test("P-4.1 a push address that cannot work is named at the start and holds neither the first nor the second merge", async () => {
  const { run, first, second } = await noPushBuild();
  assert.deepEqual(addressWarnings(run), [`remote not watched: ${rowOf("push", "no-push")}`]);
  assertUnwatched(first);
  assertUnwatched(second);
});

test("P-4.1 the same path holds the merge once it leads through a symlink loop", async () => {
  const { third } = await noPushBuild();
  const hold = assertHeld(third, pushName("no-push"));
  assert.equal(hold.before, null);
  assert.equal(hold.after, null);
});

test("P-4.1 that hold is resolved as restored once the path is missing for certain again, and not before", async () => {
  const { whileLooping, onceMissing } = await noPushBuild();
  assert.match(String(whileLooping?.message), /remote verification still unavailable/);
  assert.equal(onceMissing?.incident?.resolution.kind, "verification_restored", String(onceMissing));
});

test("P-4.1 local paths that lead nowhere are not watched, whatever their form", async () => {
  const addresses = ["../missing/repo.git", path.join(env.root, "missing", "repo"), "README.md/repo", "mirrors/a:b"];
  const run = await buildWith(addresses);
  assert.deepEqual(addressWarnings(run), addresses.map((address) => `remote not watched: ${rowOf("push", address)}`));
  assertUnwatched(await mergeStep(run, 1));
});

test("P-4.1 a fetch address that cannot work is not watched until the remote gets another address", async () => {
  const run = await buildWith([], { steps: 2, prepare: (repo) => git(repo, "remote", "set-url", "origin", "no-fetch") });
  assert.deepEqual(addressWarnings(run), [`remote not watched: ${rowOf("fetch", "no-fetch")}`]);
  assertUnwatched(await mergeStep(run, 1));
  git(run.repo, "remote", "set-url", "origin", "another-missing-path");
  assertHeld(await mergeStep(run, 2), "origin");
});

test("P-4.1 a workspace build keeps the addresses per repo", async () => {
  const { run, repos } = await workspaceBuild({ api: ["no-push"], app: [] });
  assert.deepEqual(addressWarnings(run), [`remote not watched: api: ${rowOf("push", "no-push")}`]);
  assertUnwatched(await mergeStep(run, 1));
  git(repos.app, "config", "--add", "remote.origin.pushurl", "no-push");
  const hold = assertHeld(await mergeStep(run, 2), pushName("no-push"));
  assert.equal(hold.repo, "app");
  assert.deepEqual(sectionLines(await reportOf(run)), [`- api: ${rowOf("push", "no-push")}`]);
});

for (const [content, fill] of [
  ["an empty bare repository", () => {}],
  ["a bare repository with a branch", (run, place) => git(place, "fetch", "-q", run.repo, "main:main")],
]) {
  test(`P-4.2 ${content} at the path holds the next merge, and so does its removal`, async () => {
    const run = await buildWith(["no-push"], { steps: 3 });
    const place = path.join(run.repo, "no-push");
    assertUnwatched(await mergeStep(run, 1));
    makeBare(place);
    fill(run, place);
    const appeared = assertHeld(await mergeStep(run, 2), pushName("no-push"));
    assert.equal(appeared.before, null);
    assert.notEqual(appeared.after, null);
    await resolve(run, appeared, "acknowledged_publication");
    fs.rmSync(place, { recursive: true });
    const removed = assertHeld(await mergeStep(run, 3), pushName("no-push"));
    assert.notEqual(removed.before, null);
    assert.equal(removed.after, null);
    await assert.rejects(() => resolve(run, removed, "verification_restored"), /remote refs differ from pre-outage evidence/);
  });
}

test("P-4.2 a git bundle that appears at the path holds the next merge", async () => {
  const run = await buildWith(["no-push"], { steps: 2 });
  assertUnwatched(await mergeStep(run, 1));
  git(run.repo, "bundle", "create", "-q", path.join(run.repo, "no-push"), "main");
  const hold = assertHeld(await mergeStep(run, 2), pushName("no-push"));
  assert.notEqual(hold.after, null);
});

test("P-4.2 restoring the fetch address hides neither a push address that became readable nor one whose refs moved nor one that was added with a run commit", async () => {
  const run = await buildWith(["no-push", "../mirror.git"], { steps: 2, prepare: (repo) => makeBare(path.join(repo, "../mirror.git")) });
  fs.renameSync(run.fetchRepo, `${run.fetchRepo}.away`);
  const hold = assertHeld(await mergeStep(run, 1), "origin");
  const observed = storedReadings(run).null;

  makeBare(path.join(run.repo, "no-push"));
  publishRun(run, path.join(run.repo, "../mirror.git"));
  makeBare(path.join(run.repo, "../added.git"));
  publishRun(run, path.join(run.repo, "../added.git"));
  git(run.repo, "config", "--add", "remote.origin.pushurl", "../added.git");
  fs.renameSync(`${run.fetchRepo}.away`, run.fetchRepo);
  const { incident } = await resolve(run, hold, "verification_restored");
  assert.notEqual(incident.before, null);
  assert.deepEqual(storedReadings(run).null, { ...observed, origin: incident.before });

  const next = await mergeStep(run, 2);
  assert.deepEqual(Object.fromEntries(next.remote_holds.map((held) => [held.remote, held.classification])), {
    [pushName("../added.git")]: "possible_publication",
    [pushName("../mirror.git")]: "possible_publication",
    [pushName("no-push")]: UNREADABLE,
  });
  const moved = next.remote_holds.find((held) => held.remote === pushName("../mirror.git"));
  assert.deepEqual(moved.before, observed[pushName("../mirror.git")]);
});

test("P-4.2 restoring the fetch address of one repo of a workspace hides no push address that became readable in any repo", async () => {
  const { run, repos, fetchRepos } = await workspaceBuild({ api: ["no-push"], app: ["no-push"] });
  fs.renameSync(fetchRepos.api, `${fetchRepos.api}.away`);
  const hold = assertHeld(await mergeStep(run, 1), "origin");
  assert.equal(hold.repo, "api");
  const observed = storedReadings(run);

  for (const repo of Object.values(repos)) makeBare(path.join(repo, "no-push"));
  fs.renameSync(`${fetchRepos.api}.away`, fetchRepos.api);
  await resolve(run, hold, "verification_restored");
  assert.deepEqual(storedReadings(run), { ...observed, api: { ...observed.api, origin: hold.before } });

  const next = await mergeStep(run, 2);
  assert.deepEqual(next.remote_holds.map((held) => [held.repo, held.remote]), [["api", pushName("no-push")], ["app", pushName("no-push")]]);
});

test("P-4.3 a restored push address has no hold at the next merge, and repeating the answer accepts nothing newer", async () => {
  const run = await buildWith(["late"], { steps: 3, prepare: (repo) => fs.symlinkSync("late", path.join(repo, "late")) });
  const place = path.join(run.repo, "late");
  const hold = assertHeld(await mergeStep(run, 1), pushName("late"));
  fs.rmSync(place);
  makeBare(place);
  git(place, "fetch", "-q", run.repo, "main:main");
  const { incident } = await resolve(run, hold, "verification_restored");
  assert.deepEqual((await mergeStep(run, 2)).remote_holds, []);

  const observed = storedReadings(run);
  publishRun(run, place);
  assert.deepEqual((await resolve(run, hold, "verification_restored")).incident, incident);
  assert.deepEqual(storedReadings(run), observed);
  const [moved, ...others] = (await mergeStep(run, 3)).remote_holds;
  assert.deepEqual(others, []);
  assert.deepEqual([moved?.remote, moved?.classification], [pushName("late"), "possible_publication"]);
});

test("P-4.3 every address that may work holds the first merge", async () => {
  const removedLater = "../removed-later.git";
  const cases = {
    "ssh://127.0.0.1:1/x": () => {},
    "git@127.0.0.1:x/y.git": () => {},
    "nohost.invalid:repo": () => {},
    [removedLater]: (repo) => makeBare(path.join(repo, removedLater)),
    "loop/repo": (repo) => fs.symlinkSync("loop", path.join(repo, "loop")),
    "file:///missing/repo": () => {},
    "mirrors/x://y": () => {},
    "~/missing": () => {},
    "broken-worktree": (repo) => write(path.join(repo, "broken-worktree", ".git"), "not a repository\n"),
    "broken-bare": (repo) => write(path.join(repo, "broken-bare", "HEAD"), "not a repository\n"),
    "broken-suffix/": (repo) => write(path.join(repo, "broken-suffix.git"), "not a repository\n"),
    "unmounted": (repo) => fs.symlinkSync("not-mounted", path.join(repo, "unmounted.git")),
    [path.join(env.root, "broken-absolute")]: () => write(path.join(env.root, "broken-absolute.git"), "not a repository\n"),
  };
  const run = await buildWith(Object.keys(cases), { prepare: (repo) => { for (const make of Object.values(cases)) make(repo); } });
  fs.rmSync(path.join(run.repo, removedLater), { recursive: true });
  const merged = await mergeStep(run, 1);
  assert.deepEqual(heldNames(merged), Object.keys(cases).map(pushName).sort());
  assert.deepEqual([...new Set(merged.remote_holds.map((hold) => hold.classification))], [UNREADABLE]);
  assert.deepEqual(addressWarnings(run), []);
  const reached = fs.readFileSync(sshCalls, "utf8");
  for (const host of ["127.0.0.1", "git@127.0.0.1", "nohost.invalid"]) assert.ok(reached.split(/\s/).includes(host), reached);
});

test("P-4.3 a bundle that was readable at the start holds the merge after it is gone", async () => {
  const run = await buildWith(["../bundle"], { prepare: (repo) => git(repo, "bundle", "create", "-q", path.join(repo, "../bundle"), "main") });
  assert.deepEqual(addressWarnings(run), []);
  fs.rmSync(path.join(run.repo, "../bundle"));
  assertHeld(await mergeStep(run, 1), pushName("../bundle"));
});

test("P-4.3 an address that is added after the start holds the merge", async () => {
  const run = await buildWith(["no-push"]);
  git(run.repo, "config", "--add", "remote.origin.pushurl", "added-later");
  assertHeld(await mergeStep(run, 1), pushName("added-later"));
});

test("P-4.3 a hold for the fetch repository is resolved as restored beside an address that cannot work", async () => {
  const run = await buildWith(["no-push"], { steps: 2 });
  fs.renameSync(run.fetchRepo, `${run.fetchRepo}.away`);
  const hold = assertHeld(await mergeStep(run, 1), "origin");
  await assert.rejects(() => resolve(run, hold, "verification_restored"), /remote verification still unavailable/);
  fs.renameSync(`${run.fetchRepo}.away`, run.fetchRepo);

  const place = path.join(run.repo, "no-push");
  fs.symlinkSync("no-push", place);
  await assert.rejects(() => resolve(run, hold, "verification_restored"), /remote verification still unavailable/);
  fs.rmSync(place);

  const { incident } = await resolve(run, hold, "verification_restored");
  assert.equal(incident.resolution.kind, "verification_restored");
  assert.deepEqual((await mergeStep(run, 2)).remote_holds, []);
});

test("P-4.3 the fetch repository is not resolved as restored while a push address that was read last has vanished", async () => {
  const run = await buildWith(["no-push"], { steps: 3 });
  assertUnwatched(await mergeStep(run, 1));
  const place = path.join(run.repo, "no-push");
  makeBare(place);
  fs.renameSync(run.fetchRepo, `${run.fetchRepo}.away`);
  const outage = await mergeStep(run, 2);
  const names = ["origin", pushName("no-push")];
  assert.deepEqual(heldNames(outage), names);
  const [fetchHold, pushHold] = names.map((name) => outage.remote_holds.find((hold) => hold.remote === name));
  await resolve(run, pushHold, "acknowledged_publication");
  fs.rmSync(place, { recursive: true });
  fs.renameSync(`${run.fetchRepo}.away`, run.fetchRepo);
  await assert.rejects(() => resolve(run, fetchHold, "verification_restored"), /remote verification still unavailable/);
  await resolve(run, fetchHold, "acknowledged_publication");
  const vanished = (await mergeStep(run, 3)).remote_holds.find((hold) => hold.remote === pushName("no-push"));
  assert.notEqual(vanished?.before ?? null, null);
  assert.equal(vanished.after, null);
});

test("P-4.3 a hold for a remote that is no longer configured is not resolved as restored", async () => {
  const run = await buildWith([]);
  fs.renameSync(run.fetchRepo, `${run.fetchRepo}.away`);
  const hold = assertHeld(await mergeStep(run, 1), "origin");
  git(run.repo, "remote", "remove", "origin");
  await assert.rejects(() => resolve(run, hold, "verification_restored"), /remote verification still unavailable/);
});

for (const [title, configure, pushed] of [
  ["an insteadOf rule turns into ssh", (repo) => {
    git(repo, "config", "url.mirrors/.insteadOf", "short/");
    git(repo, "config", "url.ssh://127.0.0.1:1/.insteadOf", "mirrors/");
    git(repo, "config", "remote.origin.pushurl", "short/repo");
  }, "mirrors/repo"],
  ["is the name of a remote on ssh", (repo) => {
    git(repo, "config", "remote.mirror.url", "ssh://127.0.0.1:1/x");
    git(repo, "config", "remote.origin.pushurl", "mirror");
  }, "mirror"],
  ["is on ssh and that an insteadOf rule turns into a missing path for the reading alone", (repo) => {
    git(repo, "config", "url.ssh://127.0.0.1:1/.insteadOf", "short/");
    git(repo, "config", "url.missing/.insteadOf", "ssh://127.0.0.1:1/");
    git(repo, "config", "remote.origin.pushurl", "short/repo");
  }, "ssh://127.0.0.1:1/repo"],
]) {
  test(`P-4.3 a push address that ${title} holds the first merge`, async () => {
    const run = await buildWith([], { prepare: configure });
    assert.deepEqual(addressWarnings(run), []);
    const held = (await mergeStep(run, 1)).remote_holds.find((hold) => hold.remote === pushName(pushed));
    assert.equal(held?.classification, UNREADABLE);
    assert.equal(sectionLines(await reportOf(run)), null);
  });
}

test("P-4.1 a push address that an insteadOf rule turns into another missing path is named as git reads it", async () => {
  const run = await buildWith([], { prepare: (repo) => {
    git(repo, "config", "url.mirrors/.insteadOf", "short/");
    git(repo, "config", "url.missing/.insteadOf", "mirrors/");
    git(repo, "config", "remote.origin.pushurl", "short/repo");
  } });
  assert.deepEqual(addressWarnings(run), [`remote not watched: ${rowOf("push", "missing/repo")}`]);
  assertUnwatched(await mergeStep(run, 1));
});

test("P-4.3 a build that recorded no such addresses at its start holds the merge as before", async () => {
  const run = await buildWith(["no-push"]);
  const state = read(run.state_file);
  delete state.unusable_remotes;
  write(run.state_file, state);
  assertHeld(await mergeStep(run, 1), pushName("no-push"));
  assert.equal(sectionLines(await reportOf(run)), null);
});

test("P-4.4 the report lists the address with its remote and the reason", async () => {
  const { report } = await noPushBuild();
  assert.deepEqual(sectionLines(report), [`- ${rowOf("push", "no-push")}`]);
});

test("P-4.4 the report of a build without such an address has no such section", async () => {
  const run = await buildWith([]);
  assert.deepEqual(addressWarnings(run), []);
  assertUnwatched(await mergeStep(run, 1));
  assert.ok(!(await reportOf(run)).includes(SECTION));
});
