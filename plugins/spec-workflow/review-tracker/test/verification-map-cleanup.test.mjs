// S03 step 4: cleanupExecution removes what one execution owns and nothing else, and leaves the evidence alone.
// Test names that start with a pin id (P-6.n) are the pins the AC-6 check requires; each id names exactly one test.
// P-6.8 (the CLI face of P-6.5 and P-6.6) belongs to step 6.
//
// Every scenario runs against the stateful fake docker, with foreign resources seeded beside the execution's own: another
// specwf-<hex> project's container, volume and network, a `postgres-dev` container, and a stale foreign worktree registration.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, git } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, resourcesOf, FIXTURE_FEATURE } from "./helpers/verification-map-fixture.mjs";
import { deploymentStore } from "../server/orbstack.mjs";
import { approvedRecipe } from "../server/environment.mjs";
import { loadMap, writeExecution, mapStateDir, evidenceDir, executionPath, cleanupPath, validateCleanup } from "../server/verification-map.mjs";
import { cleanupExecution } from "../server/verification-cleanup.mjs";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "../server");
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// path -> sha256 of every file under dir
function tree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = sha(fs.readFileSync(p));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}
const porcelain = (repo) => git(repo, "worktree", "list", "--porcelain");
// the registered worktrees of a porcelain listing: path -> its attribute lines
function listing(text) {
  const out = {};
  for (const block of text.split("\n\n").filter(Boolean)) {
    const [first, ...rest] = block.split("\n");
    out[first.replace(/^worktree /, "")] = rest;
  }
  return out;
}
const mkId = () => `i-${crypto.randomUUID()}`;

const STEP = (name) => ({ name, outcome: "verified" });
const OK = (...names) => ({ ran: true, ok: true, steps: names.map(STEP), problems: [] });
const NOT_RUN = { ran: false };

// the execution record a run leaves behind at each point
function recordFor(kind, base) {
  const done = {
    launch: OK("launch"),
    doctor: OK("helper-ready"),
    drive: OK("precondition-ready", "create-item"),
    evidence: OK("item-file-before", "item-file-after", "item-visible"),
  };
  const now = new Date().toISOString();
  const finished = { status: "finished", finished_at: now };
  const phases = {
    pass: done,
    failure: { ...done, drive: { ran: true, ok: false, steps: [STEP("precondition-ready"), { name: "create-item", outcome: "blocked", reason: "check failed (exit 1)" }], problems: ["create-item was blocked"] }, evidence: NOT_RUN },
    "crash-doctor": { launch: done.launch, doctor: NOT_RUN, drive: NOT_RUN, evidence: NOT_RUN },
    "crash-drive": { launch: done.launch, doctor: done.doctor, drive: NOT_RUN, evidence: NOT_RUN },
    "crash-evidence": { launch: done.launch, doctor: done.doctor, drive: done.drive, evidence: NOT_RUN },
    interrupted: { launch: NOT_RUN, doctor: NOT_RUN, drive: NOT_RUN, evidence: NOT_RUN },
  }[kind];
  const status = kind === "pass" ? { ...finished, classification: "pass" } : kind === "failure" ? { ...finished, classification: "unclassified" } : { status: "running", classification: null, finished_at: null };
  return { ...base, ...status, phases };
}

// One scenario: a repo with its own execution, foreign resources beside it, and `cleanups` calls of cleanupExecution.
// Memoised by key, so each pin reads the same run. Everything is observed inside, while the fake docker is on PATH.
const cache = new Map();
function scenario(key, opts = {}) {
  if (!cache.has(key)) cache.set(key, run(opts));
  return cache.get(key);
}

async function run({ kind = "pass", leave, symlink = false, tamper = false, cleanups = 3 }) {
  const root = tmpRoot("vmap-cleanup-");
  const savedPath = process.env.PATH;
  // a git wrapper first on PATH logs every git invocation of this scenario
  const gitLog = path.join(root, "git.log");
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  fs.mkdirSync(path.join(root, "gitbin"));
  fs.writeFileSync(path.join(root, "gitbin", "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${gitLog}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${path.join(root, "gitbin")}${path.delimiter}${savedPath}`;
  const dock = installVmapDocker(root, leave ? { leave } : {});
  try {
    const h = makeMapRepo(root, "repo");
    const { repo, stateDir } = h;
    const foreignProject = dock.seedForeign();
    const otherId = dock.seedOther({ name: "postgres-dev" });
    // a foreign stale registration: a worktree added in the repo whose directory is then deleted
    const foreignWt = path.join(root, "foreign-wt");
    git(repo, "worktree", "add", "--detach", foreignWt, "HEAD");
    fs.rmSync(foreignWt, { recursive: true });

    // the execution's own worktree, possibly named through a symlinked parent
    let parent = root;
    if (symlink) {
      fs.mkdirSync(path.join(root, "real"));
      fs.symlinkSync(path.join(root, "real"), path.join(root, "link"));
      parent = path.join(root, "link");
    }
    const worktree = path.join(parent, "wt");
    git(repo, "worktree", "add", "--detach", worktree, "HEAD");

    const executionId = mkId();
    const map = loadMap(repo);
    const feature = map.features.find((f) => f.id === FIXTURE_FEATURE);
    const approved = approvedRecipe(stateDir, repo);
    const base = {
      execution_id: executionId, repo, feature_id: FIXTURE_FEATURE, feature_sha256: feature.sha256, map_sha256: map.sha256,
      environment_sha256: approved.sha256, revision: git(repo, "rev-parse", "HEAD"), control_of: null, worktree,
      deployment: null, artifacts: [], control_execution_id: null, environment_changed_since_credit: false, started_at: new Date().toISOString(),
    };
    const target = { key: "verification-map", repos: [{ dir: fs.realpathSync(worktree), exclude: [] }] };
    const approval = { compose: approved.recipe.compose, services: approved.recipe.services, environment_sha256: approved.sha256 };
    let deploymentId = null;
    let child = null;
    if (kind === "interrupted") {
      // a real Launch in its own process group, killed after deployment.json exists and the fake holds the project's resources
      writeExecution(stateDir, repo, recordFor("interrupted", base));
      dock.setControl({ upDelaySec: 30 });
      const script = path.join(root, "launch-child.mjs");
      fs.writeFileSync(script, `import { deploymentStore } from ${JSON.stringify(path.join(SERVER, "orbstack.mjs"))};
import { approvedRecipe } from ${JSON.stringify(path.join(SERVER, "environment.mjs"))};
const [stateDir, repo, executionId, dir] = process.argv.slice(2);
const approved = approvedRecipe(stateDir, repo);
await deploymentStore(stateDir).start(executionId, { key: "verification-map", repos: [{ dir, exclude: [] }] },
  { approved: { compose: approved.recipe.compose, services: approved.recipe.services, environment_sha256: approved.sha256 } });
`);
      child = spawn(process.execPath, [script, stateDir, repo, executionId, target.repos[0].dir], { detached: true, stdio: "ignore" });
      const exited = once(child, "exit");
      const dep = deploymentStore(stateDir);
      let project = null;
      for (let waited = 0; waited < 30000; waited += 50) {
        const found = dep.list(executionId)[0];
        if (found) {
          deploymentId = found.deployment_id;
          project = found.project;
          const r = resourcesOf(dock.registry(), project);
          if (r.containers.length && r.volumes.length && r.networks.length) break;
        }
        await sleep(50);
      }
      assert.ok(deploymentId, "the child wrote deployment.json");
      const r = resourcesOf(dock.registry(), project);
      assert.ok(r.containers.length && r.volumes.length && r.networks.length, "the fake registry holds the project's container, volume and network");
      process.kill(-child.pid, "SIGKILL");
      await exited;
      dock.setControl(leave ? { leave } : {});
    } else {
      const store = deploymentStore(stateDir);
      const deployment = await store.start(executionId, target, { approved: approval });
      assert.equal(deployment.status, "ready");
      deploymentId = deployment.deployment_id;
      writeExecution(stateDir, repo, recordFor(kind, { ...base, deployment: { run_id: executionId, deployment_id: deploymentId, project: deployment.project } }));
    }
    const project = `specwf-${deploymentId}`;
    // the evidence a finished run leaves
    const evidence = evidenceDir(stateDir, repo, executionId);
    write(path.join(evidence, "bundle.json"), { execution_id: executionId, receipts: [], artifacts: [] });
    write(path.join(evidence, "item-item-visible-x.json"), '{"name":"x"}\n');

    if (tamper) {
      const file = path.join(stateDir, "orbstack", executionId, deploymentId, "deployment.json");
      write(file, { ...JSON.parse(fs.readFileSync(file, "utf8")), project: foreignProject });
    }

    const out = {
      repo, stateDir, executionId, deploymentId, project, foreignProject, otherId, worktree, foreignWt, gitLog,
      mapDir: mapStateDir(stateDir, repo),
      cleanupFile: cleanupPath(stateDir, repo, executionId),
      executionFile: executionPath(stateDir, repo, executionId),
      own: resourcesOf(dock.registry(), project),
      results: [], mapTrees: [tree(mapStateDir(stateDir, repo))], evidenceTrees: [tree(evidence)], cleanupBytes: [], porcelains: [], callMarks: [dock.calls().length],
      executionBytes: [fs.readFileSync(executionPath(stateDir, repo, executionId))],
    };
    for (let n = 0; n < cleanups; n++) {
      out.results.push(await cleanupExecution({ stateDir, repo, executionId }));
      out.mapTrees.push(tree(out.mapDir));
      out.evidenceTrees.push(tree(evidence));
      out.cleanupBytes.push(fs.readFileSync(out.cleanupFile));
      out.executionBytes.push(fs.readFileSync(out.executionFile));
      out.porcelains.push(porcelain(repo));
      out.callMarks.push(dock.calls().length);
    }
    out.calls = dock.calls();
    out.registry = dock.registry();
    out.gitCalls = fs.existsSync(gitLog) ? fs.readFileSync(gitLog, "utf8").split("\n").filter(Boolean) : [];
    out.record = JSON.parse(fs.readFileSync(out.cleanupFile, "utf8"));
    out.worktreeExists = fs.existsSync(worktree);
    return out;
  } finally {
    dock.restore();
    process.env.PATH = savedPath;
  }
}

const KINDS = ["pass", "failure", "crash-doctor", "crash-drive", "crash-evidence"];
const callsAfter = (s, n) => s.calls.slice(s.callMarks[n], s.callMarks[n + 1]);
const downs = (calls) => calls.filter((c) => c.sub === "down");

test("P-6.1 after a pass, a failed run and a crash at doctor, drive and evidence, nothing labelled with the execution's project remains and residual is empty", async () => {
  for (const kind of KINDS) {
    const s = await scenario(kind, { kind });
    assert.ok(s.own.containers.length && s.own.volumes.length && s.own.networks.length, `${kind}: the run had resources of its own`);
    assert.deepEqual(resourcesOf(s.registry, s.project), { containers: [], volumes: [], networks: [] }, kind);
    for (const result of s.results) {
      assert.deepEqual(result.residual, [], kind);
      assert.deepEqual(result.removed, [s.deploymentId], kind);
      assert.equal(result.ok, true, kind);
      assert.equal(result.worktree_removed, true, kind);
    }
    // the feature's cleanup step ran while the deployment was ready, before it was stopped
    const first = s.results[0];
    assert.deepEqual(first.steps.map((x) => [x.kind, x.name, x.outcome]), [["cleanup", "cleanup-note", "verified"], ["stop", "stop", "stopped"], ["worktree", "worktree", "removed"]], kind);
    assert.equal(s.worktreeExists, false, kind);
  }
});

test("P-6.2 the seeded foreign project, the postgres-dev container and the foreign worktree survive every cleanup with no violation logged", async () => {
  for (const kind of KINDS) {
    const s = await scenario(kind, { kind });
    const foreign = resourcesOf(s.registry, s.foreignProject);
    assert.equal(foreign.containers.length, 1, kind);
    assert.equal(foreign.volumes.length, 1, kind);
    assert.equal(foreign.networks.length, 1, kind);
    assert.ok(s.registry.containers.some((c) => c.id === s.otherId && c.name === "postgres-dev"), `${kind}: postgres-dev remains`);
    assert.deepEqual(s.calls.filter((c) => c.violation), [], kind);
    // no docker call of the whole scenario named the foreign project, and none removed or pruned anything
    assert.ok(!s.calls.some((c) => JSON.stringify(c).includes(s.foreignProject)), `${kind}: the foreign project was never named`);
    assert.ok(!s.calls.some((c) => /\b(rm|prune)\b/.test(c.sub ?? "") || /\b(rm|prune)\b/.test((c.args ?? []).join(" "))), `${kind}: no rm or prune`);
  }
});

test("P-6.3 the evidence and the execution record are byte-identical across every cleanup, and the result is only the cleanup record", async () => {
  for (const kind of KINDS) {
    const s = await scenario(kind, { kind });
    assert.ok(Object.keys(s.evidenceTrees[0]).length >= 2, `${kind}: the evidence dir holds files`);
    for (let n = 1; n < s.evidenceTrees.length; n++) {
      assert.deepEqual(s.evidenceTrees[n], s.evidenceTrees[0], `${kind}: evidence unchanged after cleanup ${n}`);
      assert.deepEqual(s.executionBytes[n], s.executionBytes[0], `${kind}: execution record unchanged after cleanup ${n}`);
      // nothing under the map state dir changed except the cleanup record itself
      const { [path.join("executions", `${s.executionId}.cleanup.json`)]: written, ...others } = s.mapTrees[n];
      assert.ok(written, `${kind}: the cleanup record exists`);
      assert.deepEqual(others, s.mapTrees[0], `${kind}: only the cleanup record was written`);
    }
    assert.deepEqual(validateCleanup(s.record), [], kind);
    assert.deepEqual(s.record, s.results[s.results.length - 1], kind);
    assert.ok(!fs.existsSync(path.join(s.mapDir, "credit.json")), kind);
  }
});

test("P-6.4 a second and third cleanupExecution return the same removed and residual and issue no compose down", async () => {
  for (const kind of KINDS) {
    const s = await scenario(kind, { kind });
    assert.equal(s.results.length, 3);
    assert.equal(downs(callsAfter(s, 0)).length, 1, `${kind}: the first call stops the deployment once`);
    for (const n of [1, 2]) {
      assert.deepEqual({ removed: s.results[n].removed, residual: s.results[n].residual }, { removed: s.results[0].removed, residual: s.results[0].residual }, kind);
      assert.deepEqual(downs(callsAfter(s, n)), [], `${kind}: call ${n + 1} issued no down`);
      assert.equal(callsAfter(s, n).filter((c) => c.sub === "exec").length, 0, `${kind}: call ${n + 1} ran no step`);
    }
    assert.deepEqual(s.cleanupBytes[1], s.cleanupBytes[0], `${kind}: the record is rewritten with the same content`);
    assert.deepEqual(s.cleanupBytes[2], s.cleanupBytes[0], kind);
  }
});

test("P-6.5 a resource the fake leaves behind on down is residual with ok false, and nothing tries to remove it", async () => {
  const s = await scenario("leave-volume", { kind: "pass", leave: ["volume"], cleanups: 2 });
  const volume = s.own.volumes[0].id;
  for (const result of s.results) {
    assert.equal(result.ok, false);
    assert.deepEqual(result.residual.map((r) => [r.kind, r.id]), [["volume", volume]]);
    assert.deepEqual(result.removed, [s.deploymentId], "the deployment itself is stopped");
  }
  assert.deepEqual(validateCleanup(s.record), []);
  assert.equal(s.record.ok, false);
  // the volume is still in the registry: cleanup only reports it
  assert.deepEqual(resourcesOf(s.registry, s.project).volumes.map((v) => v.id), [volume]);
  assert.deepEqual(resourcesOf(s.registry, s.project).containers, []);
  assert.deepEqual(s.calls.filter((c) => c.violation), []);
  assert.ok(!s.calls.some((c) => /(^|\s)(rm|prune)(\s|$)/.test((c.args ?? []).join(" ")) || /(^|\s)(rm|prune)(\s|$)/.test(c.sub ?? "")), "no rm or prune call");
  assert.equal(downs(callsAfter(s, 1)).length, 0, "the retry does not run down again");
});

test("P-6.6 a Launch killed after deployment.json exists is found through store.list: its resources go and the deployment is removed", async () => {
  const s = await scenario("interrupted", { kind: "interrupted", cleanups: 3 });
  assert.equal(JSON.parse(s.executionBytes[0]).deployment, null, "the record never named the deployment");
  assert.equal(JSON.parse(s.executionBytes[0]).status, "running");
  assert.ok(s.own.containers.length && s.own.volumes.length && s.own.networks.length, "the killed Launch left its resources");
  assert.deepEqual(resourcesOf(s.registry, s.project), { containers: [], volumes: [], networks: [] });
  for (const result of s.results) {
    assert.deepEqual(result.removed, [s.deploymentId]);
    assert.deepEqual(result.residual, []);
    assert.equal(result.ok, true);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.stateDir, "orbstack", s.executionId, s.deploymentId, "deployment.json"), "utf8")).status, "stopped");
  // the foreign project and the developer's container are untouched, and the record stays `running`
  assert.equal(resourcesOf(s.registry, s.foreignProject).containers.length, 1);
  assert.ok(s.registry.containers.some((c) => c.name === "postgres-dev"));
  assert.deepEqual(s.calls.filter((c) => c.violation), []);
  assert.deepEqual(s.executionBytes[3], s.executionBytes[0]);
  assert.deepEqual(s.evidenceTrees[3], s.evidenceTrees[0]);
});

test("P-6.7 the foreign stale registration stays listed as prunable after every cleanup, the execution's worktree is gone and git worktree prune never ran", async () => {
  for (const kind of ["pass", "crash-drive"]) {
    const s = await scenario(kind, { kind });
    for (const text of s.porcelains) {
      const listed = listing(text);
      assert.ok(Object.hasOwn(listed, s.foreignWt), `${kind}: the foreign registration is still listed`);
      assert.ok(listed[s.foreignWt].some((line) => line.startsWith("prunable")), `${kind}: it is prunable`);
      assert.ok(!Object.hasOwn(listed, s.worktree), `${kind}: the execution's worktree is no longer listed`);
      assert.equal(Object.keys(listed).length, 2, `${kind}: the main worktree and the foreign entry only`);
    }
    assert.ok(s.gitCalls.some((line) => /worktree remove --force/.test(line)), `${kind}: the wrapper saw the remove`);
    assert.deepEqual(s.gitCalls.filter((line) => /\bprune\b/.test(line)), [], `${kind}: no prune`);
  }
});

test("P-6.9 a worktree created under a symlinked directory and recorded unresolved is removed and no longer listed", async () => {
  const s = await scenario("symlink", { kind: "crash-drive", symlink: true, cleanups: 1 });
  assert.ok(s.worktree.includes(`${path.sep}link${path.sep}`), "the record holds the symlinked path");
  assert.notEqual(fs.realpathSync(path.dirname(s.worktree)), path.dirname(s.worktree));
  const listed = listing(s.porcelains[0]);
  assert.ok(!Object.keys(listed).some((p) => p.endsWith(`${path.sep}wt`)), "no wt entry is listed");
  assert.ok(Object.hasOwn(listed, s.foreignWt));
  assert.equal(s.results[0].worktree_removed, true);
  assert.equal(fs.existsSync(path.join(path.dirname(fs.realpathSync(path.dirname(s.worktree))), "real", "wt")), false);
});

test("P-6.10 a deployment.json rewritten to name a foreign project is not touched and is residual with reason ownership", async () => {
  const s = await scenario("tamper", { kind: "crash-drive", tamper: true, cleanups: 1 });
  const result = s.results[0];
  assert.deepEqual(result.removed, []);
  assert.ok(result.residual.some((r) => r.id === s.deploymentId && r.reason === "ownership"), "listed with reason ownership");
  assert.equal(result.ok, false);
  assert.deepEqual(validateCleanup(s.record), []);
  // no exec, down, ps or listing named either project during cleanup
  const during = callsAfter(s, 0);
  for (const name of [s.foreignProject, s.project]) {
    assert.deepEqual(during.filter((c) => JSON.stringify(c).includes(name)), [], `no call named ${name}`);
  }
  assert.deepEqual(during.filter((c) => c.sub === "exec" || c.sub === "down"), []);
  assert.equal(resourcesOf(s.registry, s.foreignProject).containers.length, 1);
  assert.equal(resourcesOf(s.registry, s.foreignProject).volumes.length, 1);
  assert.deepEqual(s.calls.filter((c) => c.violation), []);
  // the execution's own deployment was not stopped either: cleanup only reports it
  assert.ok(resourcesOf(s.registry, s.project).containers.length > 0);
});
