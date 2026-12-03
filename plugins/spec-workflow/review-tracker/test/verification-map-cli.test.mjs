// S03 step 6: the CLI bin/verify-map.mjs, run in-process (verifyMap) against the stateful fake docker. P-2.1 runs the printed
// `run_command` in a real shell, since that is what the cold-start agent does.
// Test names that start with a pin id are the pins the AC-1, AC-2, AC-5, AC-6 and AC-7 checks require; each id names exactly one test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, read, git, recipeFor, installRecipe } from "./helpers/realign.mjs";
import {
  makeMapRepo, installVmapDocker, resourcesOf, mapFile, PROCEDURE_DOC, FIXTURE_FEATURE,
} from "./helpers/verification-map-fixture.mjs";
import { verifyMap } from "../bin/verify-map.mjs";
import { approvedRecipe } from "../server/environment.mjs";
import { deploymentStore } from "../server/orbstack.mjs";
import { loadMap, featureHash, readExecution, readCleanup, writeExecution, mapStateDir, evidenceDir, executionPath } from "../server/verification-map.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../bin/verify-map.mjs");
const SERVER = path.resolve(HERE, "../server");

const root = tmpRoot("vmap-cli-");
const dock = installVmapDocker(root, {});
test.after(() => { dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });

let counter = 0;
const fresh = (opts = {}) => { const n = ++counter; return makeMapRepo(root, `repo-${n}`, { stateDir: path.join(root, `state-${n}`), ...opts }); };
const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const hashOf = (h) => loadMap(h.repo).features.find((f) => f.id === FIXTURE_FEATURE).sha256;
const creditFile = (h) => path.join(mapStateDir(h.stateDir, h.repo), "credit.json");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// the CLI in-process: {code, out (parsed stdout, null when empty), stdout, stderr}
async function cli(h, argv) {
  let stdout = "";
  let stderr = "";
  const code = await verifyMap({
    argv,
    stdout: { write: (s) => { stdout += s; } },
    stderr: { write: (s) => { stderr += s; } },
    env: { ...process.env, REVIEW_TRACKER_STATE_DIR: h.stateDir },
  });
  return { code, out: stdout.trim() ? JSON.parse(stdout) : null, stdout, stderr };
}
const runArgs = (h, extra = []) => ["run", h.repo, "--feature", FIXTURE_FEATURE, ...extra];

test("P-1.7 check prints the map sha256 and one inventory row per feature with its feature hash; two independent errors are both listed and exit 1", async () => {
  dock.setControl({});
  const h = fresh();
  const good = await cli(h, ["check", h.repo]);
  assert.equal(good.code, 0);
  assert.deepEqual(good.out.problems, []);
  assert.equal(good.out.map_sha256, sha(fs.readFileSync(mapFile(h.repo))));
  const feature = h.manifest.features[0];
  assert.equal(good.out.inventory.length, 1);
  assert.deepEqual(good.out.inventory[0], {
    id: FIXTURE_FEATURE,
    feature_sha256: featureHash(h.repo, feature),
    covers: feature.covers,
    source_paths: feature.source_paths,
    status: "draft",
  });

  // an unknown top-level key and a helper digest that does not match the file
  const map = read(mapFile(h.repo));
  map.surprise = true;
  const digest = map.features[0].helpers[0].sha256;
  map.features[0].helpers[0].sha256 = (digest[0] === "0" ? "1" : "0") + digest.slice(1);
  write(mapFile(h.repo), map);
  const bad = await cli(h, ["check", h.repo]);
  assert.equal(bad.code, 1);
  assert.equal(bad.out.ok, false);
  assert.equal(bad.out.map_sha256, sha(fs.readFileSync(mapFile(h.repo))));
  assert.ok(bad.out.problems.some((p) => /unknown key "surprise"/.test(p)), bad.out.problems.join("\n"));
  assert.ok(bad.out.problems.some((p) => /sha256 does not match/.test(p)), bad.out.problems.join("\n"));
  assert.equal(bad.out.inventory[0].id, FIXTURE_FEATURE);
});

test("P-2.1 the run_command describe prints, executed verbatim in a shell, exits 0 and prints classification pass", async () => {
  dock.setControl({});
  const h = fresh();
  const described = await cli(h, ["describe", h.repo, "--feature", FIXTURE_FEATURE]);
  assert.equal(described.code, 0);
  assert.equal(described.out.run_command, `node ${CLI} run ${h.repo} --feature ${FIXTURE_FEATURE}`);
  const stdout = execSync(described.out.run_command, {
    encoding: "utf8", env: { ...process.env, REVIEW_TRACKER_STATE_DIR: h.stateDir }, stdio: ["ignore", "pipe", "pipe"],
  });
  assert.match(stdout, /"classification": "pass"/);
  assert.equal(JSON.parse(stdout).classification, "pass");
});

test("P-2.2 describe holds every step's observation and expected line, the procedure doc, the evidence directory and all six classifications", async () => {
  const h = fresh();
  const { code, out } = await cli(h, ["describe", h.repo, "--feature", FIXTURE_FEATURE]);
  assert.equal(code, 0);
  for (const key of ["feature", "title", "covers", "procedure_doc_text", "run_command", "steps", "evidence_dir", "classifications"]) {
    assert.ok(Object.hasOwn(out, key), `describe prints ${key}`);
  }
  assert.equal(out.feature, FIXTURE_FEATURE);
  assert.equal(out.title, h.manifest.features[0].title);
  assert.deepEqual(out.covers, h.manifest.features[0].covers);
  assert.equal(out.procedure_doc_text, PROCEDURE_DOC);
  const entry = h.manifest.features[0];
  const wanted = [
    ...entry.doctor.map((s) => ["doctor", s]), ...entry.drive.map((s) => ["drive", s]),
    ...entry.evidence.map((s) => ["evidence", s]), ...entry.cleanup.map((s) => ["cleanup", s]),
  ];
  assert.equal(out.steps.length, wanted.length, "one entry per doctor, drive, evidence and cleanup step");
  for (const [section, s] of wanted) {
    const hit = out.steps.find((x) => x.section === section && x.name === s.name);
    assert.ok(hit, `${section} step ${s.name} is listed`);
    assert.equal(hit.observation, s.observation);
    assert.equal(hit.expected, s.expected);
    assert.equal(typeof hit.phase, "string");
    assert.equal(typeof hit.kind, "string");
    if (section === "evidence") assert.equal(hit.phase, s.phase);
    if (section === "drive") assert.equal(hit.kind, s.kind);
  }
  assert.ok(out.evidence_dir.startsWith(mapStateDir(h.stateDir, h.repo) + path.sep), "the evidence directory is under the map state");
  assert.deepEqual(
    Object.keys(out.classifications).sort(),
    ["environment_blocked", "instance_mismatch", "pass", "procedure_drift", "product_defect", "unclassified"],
  );
  for (const meaning of Object.values(out.classifications)) assert.ok(typeof meaning === "string" && meaning.length > 10);
});

test("P-2.3 run with only a repo and a feature, no revision, recipe path or deployment id, finishes as a pass with an evidence bundle", async () => {
  dock.setControl({});
  const h = fresh();
  const { code, out } = await cli(h, ["run", h.repo, "--feature", FIXTURE_FEATURE]);
  assert.equal(code, 0);
  assert.equal(out.classification, "pass");
  assert.equal(out.credited, false);
  const record = readExecution(h.stateDir, h.repo, out.execution_id);
  assert.equal(record.status, "finished");
  assert.equal(record.classification, "pass");
  assert.equal(record.revision, git(h.repo, "rev-parse", "HEAD"), "the revision defaults to HEAD");
  assert.ok(fs.existsSync(path.join(evidenceDir(h.stateDir, h.repo, out.execution_id), "bundle.json")), "the evidence bundle exists");
  assert.equal(out.bundle_dir, evidenceDir(h.stateDir, h.repo, out.execution_id));
});

test("P-2.4 run --approve without --expect exits 2 and writes no credit and starts nothing", async () => {
  dock.setControl({});
  const h = fresh();
  const before = dock.calls().length;
  const r = await cli(h, runArgs(h, ["--approve"]));
  assert.equal(r.code, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /--approve needs --expect/);
  assert.equal(fs.existsSync(creditFile(h)), false);
  assert.equal(fs.existsSync(path.join(mapStateDir(h.stateDir, h.repo), "executions")), false, "no execution was recorded");
  assert.equal(dock.calls().length, before, "no docker call");
});

test("P-5.7 the CLI faces of credit: approve writes the record's credit, a stale prefix and a residual volume write nothing, a plain pass stays draft", async () => {
  dock.setControl({});
  const statusOf = async (h) => (await cli(h, ["status", h.repo])).out.features.find((f) => f.id === FIXTURE_FEATURE).status;

  // a passing run without --approve: exit 0, not credited, credit.json absent, still draft
  const plain = fresh();
  const p = await cli(plain, runArgs(plain));
  assert.equal(p.code, 0);
  assert.equal(p.out.credited, false);
  assert.equal(fs.existsSync(creditFile(plain)), false);
  assert.equal(await statusOf(plain), "draft");

  // --approve --expect <sha8>: exit 0 and the credit equals the record's
  const good = fresh();
  const g = await cli(good, runArgs(good, ["--approve", "--expect", hashOf(good).slice(0, 8)]));
  assert.equal(g.code, 0);
  assert.equal(g.out.classification, "pass");
  assert.equal(g.out.credited, true);
  const record = readExecution(good.stateDir, good.repo, g.out.execution_id);
  const entry = read(creditFile(good)).features[FIXTURE_FEATURE];
  assert.deepEqual(
    { feature_sha256: entry.feature_sha256, execution_id: entry.execution_id, revision: entry.revision, environment_sha256: entry.environment_sha256 },
    { feature_sha256: record.feature_sha256, execution_id: record.execution_id, revision: record.revision, environment_sha256: record.environment_sha256 },
  );
  assert.equal(await statusOf(good), "credited");

  // a stale prefix (the hash before the procedure doc was edited): nothing is written
  const stale = fresh();
  const old = hashOf(stale).slice(0, 8);
  write(path.join(stale.repo, ".spec-ralph/verification/features", `${FIXTURE_FEATURE}.md`), `${PROCEDURE_DOC}\nedited\n`);
  assert.notEqual(hashOf(stale).slice(0, 8), old);
  const s = await cli(stale, runArgs(stale, ["--approve", "--expect", old]));
  assert.equal(s.code, 1);
  assert.equal(s.out.credited, false);
  assert.equal(fs.existsSync(creditFile(stale)), false);

  // every step passes but cleanup leaves a volume (P-5.6): exit 1 and no credit
  dock.setControl({ leave: ["volume"] });
  try {
    const left = fresh();
    const l = await cli(left, runArgs(left, ["--approve", "--expect", hashOf(left).slice(0, 8)]));
    assert.equal(l.out.classification, "pass");
    assert.equal(l.out.credited, false);
    assert.equal(l.code, 1);
    assert.equal(fs.existsSync(creditFile(left)), false);
    assert.equal(await statusOf(left), "draft");
  } finally {
    dock.setControl({});
  }
});

// a real Launch in its own process group, killed once deployment.json exists and the fake holds the project's resources;
// the execution record stays `running` with deployment null. -> {executionId, deploymentId, project}
async function interruptedLaunch(h) {
  const { repo, stateDir } = h;
  const worktree = path.join(root, `wt-${counter}`);
  git(repo, "worktree", "add", "--detach", worktree, "HEAD");
  const executionId = `i-${crypto.randomUUID()}`;
  const map = loadMap(repo);
  const approved = approvedRecipe(stateDir, repo);
  const none = { ran: false };
  writeExecution(stateDir, repo, {
    execution_id: executionId, repo, feature_id: FIXTURE_FEATURE, feature_sha256: map.features[0].sha256, map_sha256: map.sha256,
    environment_sha256: approved.sha256, revision: git(repo, "rev-parse", "HEAD"), control_of: null, status: "running", worktree,
    deployment: null, phases: { launch: none, doctor: none, drive: none, evidence: none }, artifacts: [], classification: null,
    control_execution_id: null, environment_changed_since_credit: false, started_at: new Date().toISOString(), finished_at: null,
  });
  dock.setControl({ upDelaySec: 30 });
  const script = path.join(root, `launch-child-${counter}.mjs`);
  fs.writeFileSync(script, `import { deploymentStore } from ${JSON.stringify(path.join(SERVER, "orbstack.mjs"))};
import { approvedRecipe } from ${JSON.stringify(path.join(SERVER, "environment.mjs"))};
const [stateDir, repo, executionId, dir] = process.argv.slice(2);
const approved = approvedRecipe(stateDir, repo);
await deploymentStore(stateDir).start(executionId, { key: "verification-map", repos: [{ dir, exclude: [] }] },
  { approved: { compose: approved.recipe.compose, services: approved.recipe.services, environment_sha256: approved.sha256 } });
`);
  const child = spawn(process.execPath, [script, stateDir, repo, executionId, fs.realpathSync(worktree)], { detached: true, stdio: "ignore" });
  const exited = once(child, "exit");
  const store = deploymentStore(stateDir);
  let found = null;
  for (let waited = 0; waited < 30000; waited += 50) {
    found = store.list(executionId)[0] ?? null;
    if (found) {
      const r = resourcesOf(dock.registry(), found.project);
      if (r.containers.length && r.volumes.length && r.networks.length) break;
    }
    await sleep(50);
  }
  assert.ok(found, "the child wrote deployment.json");
  process.kill(-child.pid, "SIGKILL");
  await exited;
  dock.setControl({});
  return { executionId, deploymentId: found.deployment_id, project: found.project };
}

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

test("P-6.8 cleanup exits 0 on an interrupted Launch (deployment removed, evidence and record untouched, foreign resources kept) and 1 when a volume is left behind", async () => {
  dock.setControl({});
  const h = fresh();
  const foreign = dock.seedForeign();
  const otherId = dock.seedOther({ name: "postgres-dev" });
  const killed = await interruptedLaunch(h);
  assert.equal(readExecution(h.stateDir, h.repo, killed.executionId).deployment, null);
  assert.ok(resourcesOf(dock.registry(), killed.project).containers.length, "the killed Launch left its resources");
  const evidence = evidenceDir(h.stateDir, h.repo, killed.executionId);
  write(path.join(evidence, "bundle.json"), { execution_id: killed.executionId, receipts: [], artifacts: [] });
  const recordBytes = fs.readFileSync(executionPath(h.stateDir, h.repo, killed.executionId));
  const evidenceTree = tree(evidence);

  const c = await cli(h, ["cleanup", h.repo, "--execution", killed.executionId]);
  assert.equal(c.code, 0, c.stdout);
  assert.deepEqual(c.out.removed, [killed.deploymentId]);
  assert.deepEqual(c.out.residual, []);
  const record = readCleanup(h.stateDir, h.repo, killed.executionId);
  assert.deepEqual(record.removed, [killed.deploymentId]);
  assert.deepEqual(record.residual, []);
  assert.deepEqual(fs.readFileSync(executionPath(h.stateDir, h.repo, killed.executionId)), recordBytes);
  assert.deepEqual(tree(evidence), evidenceTree);
  const registry = dock.registry();
  assert.deepEqual(resourcesOf(registry, killed.project), { containers: [], volumes: [], networks: [] });
  assert.equal(resourcesOf(registry, foreign).containers.length, 1, "the foreign project's container remains");
  assert.equal(resourcesOf(registry, foreign).volumes.length, 1, "the foreign project's volume remains");
  assert.ok(registry.containers.some((x) => x.id === otherId), "postgres-dev remains");
  assert.deepEqual(dock.violations(), []);

  // the leave-volume fixture: the run passes, cleanup leaves the volume, and the CLI cleanup exits 1 (also when ok is false)
  dock.setControl({ leave: ["volume"] });
  try {
    const left = fresh();
    const run = await cli(left, runArgs(left));
    assert.equal(run.out.classification, "pass");
    assert.equal(run.out.cleanup_ok, false);
    const again = await cli(left, ["cleanup", left.repo, "--execution", run.out.execution_id]);
    assert.equal(again.code, 1);
    assert.equal(again.out.ok, false);
    assert.ok(again.out.residual.some((r) => r.kind === "volume"), "the volume is reported residual");
    assert.ok(readExecution(left.stateDir, left.repo, run.out.execution_id).status === "finished");
  } finally {
    dock.setControl({});
  }
});

test("P-7.5 status reports environment_changed_since_credit true after the recipe is re-approved, and run still exits 0", async () => {
  dock.setControl({});
  const h = fresh();
  const credited = await cli(h, runArgs(h, ["--approve", "--expect", hashOf(h).slice(0, 8)]));
  assert.equal(credited.code, 0);
  assert.equal(credited.out.credited, true);
  const rowOf = async () => (await cli(h, ["status", h.repo])).out.features.find((f) => f.id === FIXTURE_FEATURE);
  const first = await rowOf();
  assert.equal(first.status, "credited");
  assert.equal(first.environment_changed_since_credit, false);
  assert.equal(first.last_execution.execution_id, credited.out.execution_id);
  assert.equal(first.last_execution.classification, "pass");

  installRecipe(h.repo, h.stateDir, {
    recipe: recipeFor({ compose: { services: { app: { build: { context: "." } } } }, services: ["app"], setup_cmds: ["true"] }),
  });
  const changed = await rowOf();
  assert.equal(changed.environment_changed_since_credit, true);
  assert.equal(changed.status, "credited", "the credit itself is untouched");

  const next = await cli(h, runArgs(h));
  assert.equal(next.code, 0);
  assert.equal(next.out.classification, "pass");
  const after = await rowOf();
  assert.equal(after.environment_changed_since_credit, true);
  assert.equal(after.last_execution.execution_id, next.out.execution_id);
});
