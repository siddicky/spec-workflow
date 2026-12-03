// S03 step 1: the map contract (validateMap, featureHash, inventory, statuses, recordCredit), the fake docker and the pin gate.
// Test names that start with a pin id (P-1.n) are the pins the AC-1 check requires; each id names exactly one test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { tmpRoot, write, git } from "./helpers/realign.mjs";
import {
  makeMapRepo, installVmapDocker, mapFile, readMap, writeMap, sha256, HELPER_PATH, FIXTURE_FEATURE, PROJECT_LABEL, resourcesOf, commitBroken,
} from "./helpers/verification-map-fixture.mjs";
import { judgeTap } from "./helpers/require-pins.mjs";
import {
  validateMap, validateShape, validateExecution, validateCredit, validateCleanup, featureHash, loadMap, featureStatus, recordCredit, readCredit,
  readExecution, writeExecution, writeCleanup, mapStateDir, executionPath, cleanupPath, CLASSIFICATIONS, MAP_DIR, MAP_FILE,
  EXECUTION_KEYS, CLEANUP_KEYS,
} from "../server/verification-map.mjs";
import { recipeRoot, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { deploymentStore } from "../server/orbstack.mjs";

const root = tmpRoot("vmap-check-");
const dock = installVmapDocker(root, {});
test.after(() => { dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });

let counter = 0;
const fresh = (opts = {}) => makeMapRepo(root, `repo-${++counter}`, { stateDir: path.join(root, `state-${counter}`), ...opts });
const clone = (v) => JSON.parse(JSON.stringify(v));
const feature = (m) => m.features[0];
const uuid = () => `i-${crypto.randomUUID()}`;
const hex32 = () => crypto.randomBytes(16).toString("hex");

// ---- records

function cleanupRecord(executionId, over = {}) {
  return { execution_id: executionId, ok: true, steps: [], removed: [], residual: [], worktree_removed: true, finished_at: new Date().toISOString(), ...over };
}
// a result for every step of the feature's procedure, as a real run records them
function phases(ok = true, entry = null) {
  const p = (steps) => ({ ran: true, ok, steps: steps.map((name) => ({ name, outcome: "verified" })), problems: [] });
  const names = (section, fallback) => (entry ? entry[section].map((s) => s.name) : [fallback]);
  return { launch: p(["launch"]), doctor: p(names("doctor", "helper-ready")), drive: p(names("drive", "create-item")), evidence: p(names("evidence", "item-visible")) };
}
// a finished execution record of the fixture feature as the map holds it now
function executionRecord(h, over = {}) {
  const loaded = loadMap(h.repo);
  const f = loaded.features.find((x) => x.id === FIXTURE_FEATURE);
  const id = over.execution_id ?? uuid();
  const dep = hex32();
  return {
    execution_id: id, repo: loaded.root, feature_id: FIXTURE_FEATURE, feature_sha256: f.sha256, map_sha256: loaded.sha256,
    environment_sha256: sha256("environment"), revision: git(h.repo, "rev-parse", "HEAD"), control_of: null, status: "finished",
    worktree: path.join(root, `wt-${id}`), deployment: { run_id: id, deployment_id: dep, project: `specwf-${dep}` }, phases: phases(true, f.entry),
    artifacts: [], classification: "pass", control_execution_id: null, environment_changed_since_credit: false,
    started_at: new Date().toISOString(), finished_at: new Date().toISOString(), ...over,
  };
}
// write an execution record and (unless cleanup: false) its cleanup record; -> execution id
function finish(h, over = {}, cleanup = {}) {
  const record = executionRecord(h, over);
  writeExecution(h.stateDir, h.repo, record);
  if (cleanup !== false) writeCleanup(h.stateDir, h.repo, cleanupRecord(record.execution_id, cleanup));
  return record.execution_id;
}
const sha8 = (h) => loadMap(h.repo).features[0].sha256.slice(0, 8);
const creditPath = (h) => path.join(mapStateDir(h.stateDir, h.repo), "credit.json");
const creditBytes = (h) => (fs.existsSync(creditPath(h)) ? fs.readFileSync(creditPath(h)) : null);

// ---- P-1.1

test("P-1.1 validateMap accepts the fixture's manifest and names the feature in exactly one problem per single mutation", () => {
  const h = fresh();
  assert.deepEqual(validateMap(h.repo, h.manifest), []);
  assert.deepEqual(loadMap(h.repo).problems, []);

  fs.writeFileSync(path.join(h.repo, "vmap", "untracked.mjs"), "// not committed\n");
  const cases = {
    "unknown top key": (m) => { m.extra = 1; },
    "schema_version 2": (m) => { m.schema_version = 2; },
    "duplicate feature id": (m) => { m.features.push(clone(feature(m))); },
    "multi-line expected": (m) => { feature(m).drive[1].expected = "a\nb"; },
    "no visible step": (m) => { feature(m).evidence = feature(m).evidence.filter((s) => s.kind !== "visible"); },
    "after-only side effect": (m) => { feature(m).evidence = feature(m).evidence.filter((s) => s.name !== "item-file-before"); },
    "before-only side effect": (m) => { feature(m).evidence = feature(m).evidence.filter((s) => s.name !== "item-file-after"); },
    "missing procedure_doc": (m) => { feature(m).procedure_doc = "features/nope.md"; },
    "procedure_doc outside MAP_DIR": (m) => { feature(m).procedure_doc = "../../app.mjs"; },
    "helper digest off by one character": (m) => { const s = feature(m).helpers[0].sha256; feature(m).helpers[0].sha256 = s.slice(0, -1) + (s.endsWith("0") ? "1" : "0"); },
    "untracked helper": (m) => { feature(m).helpers.push({ path: "vmap/untracked.mjs", sha256: sha256("// not committed\n") }); },
    "helper outside the repo": (m) => { feature(m).helpers.push({ path: "../outside.mjs", sha256: sha256("x") }); },
    "launch service the recipe does not list": (m) => { feature(m).launch.services.push("ghost"); },
    "step service not in launch.services": (m) => { feature(m).doctor[0].service = "other"; },
    "visible steps only, no side_effect and no side_effects.none": (m) => { feature(m).evidence = feature(m).evidence.filter((s) => s.kind === "visible"); },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const m = clone(h.manifest);
    mutate(m);
    const problems = validateMap(h.repo, m);
    assert.equal(problems.length, 1, `${name}: ${JSON.stringify(problems)}`);
    assert.match(problems[0], new RegExp(FIXTURE_FEATURE), name);
  }
  // the same feature with side_effects.none is clean
  const readOnly = clone(h.manifest);
  feature(readOnly).evidence = feature(readOnly).evidence.filter((s) => s.kind === "visible");
  feature(readOnly).side_effects = { none: "read-only feature" };
  assert.deepEqual(validateMap(h.repo, readOnly), []);
});

test("validateMap runs each file check and each uniqueness check on its own: an absent, untracked, mis-hashed or repeated helper reports every fault", () => {
  const h = fresh();
  fs.writeFileSync(path.join(h.repo, "vmap", "untracked.mjs"), "// not committed\n");
  const m = clone(h.manifest);
  feature(m).helpers.push(
    { path: "vmap/untracked.mjs", sha256: "0".repeat(64) }, // present, untracked, wrong digest
    { path: "vmap/untracked.mjs", sha256: "0".repeat(64) }, // repeated
    { path: "vmap/never-written.mjs", sha256: "0".repeat(64) }, // absent and untracked
  );
  const text = validateMap(h.repo, m).join("\n");
  assert.match(text, /vmap\/untracked\.mjs: file is not tracked at HEAD/);
  assert.match(text, /vmap\/untracked\.mjs: sha256 does not match/);
  assert.match(text, /duplicate helper path "vmap\/untracked\.mjs"/);
  assert.match(text, /vmap\/never-written\.mjs: file is missing/);
  assert.match(text, /vmap\/never-written\.mjs: file is not tracked at HEAD/);
  // a malformed name that repeats is both malformed and a duplicate
  const n = clone(h.manifest);
  feature(n).doctor[0].name = "Bad Name";
  feature(n).cleanup[0].name = "Bad Name";
  assert.match(validateMap(h.repo, n).join("\n"), /duplicate step name "Bad Name"/);
});

test("validateMap names the step and collects every problem instead of stopping at the first", () => {
  const h = fresh();
  const m = clone(h.manifest);
  m.bogus = true;
  feature(m).doctor[0].argv = [];
  feature(m).drive[0].kind = undefined;
  delete feature(m).drive[0].kind;
  feature(m).drive[1].name = "helper-ready"; // duplicates the doctor step's name
  feature(m).helpers[0].sha256 = "0".repeat(64);
  const problems = validateMap(h.repo, m);
  assert.ok(problems.length >= 5, JSON.stringify(problems));
  assert.ok(problems.some((p) => /unknown key "bogus"/.test(p)));
  assert.ok(problems.some((p) => p.includes(`${FIXTURE_FEATURE} doctor[helper-ready]`)), "a claim problem names the feature and step");
  assert.ok(problems.some((p) => /needs a kind/.test(p) && p.includes("precondition-ready")));
  assert.ok(problems.some((p) => /duplicate step name/.test(p)));
  assert.ok(problems.some((p) => /sha256 does not match/.test(p)));
});

test("validateMap collects a problem for a wrong type in every manifest field and never throws", () => {
  const h = fresh();
  const hostile = { toString: null, valueOf: null };
  const wrong = [hostile, 42, true, null, ["x"], {}, "", "\0"];
  const topWrong = [null, 42, "x", [], { schema_version: hostile, features: hostile }];
  for (const top of topWrong) assert.doesNotThrow(() => validateMap(h.repo, top));

  // every field of a feature and of each step kind, set to each wrong value, one field at a time: no throw, a problem each time
  const fields = [];
  for (const k of ["id", "title", "covers", "source_paths", "procedure_doc", "helpers", "launch", "doctor", "drive", "evidence", "side_effects", "cleanup"]) fields.push([(f) => f, k]);
  for (const k of ["path", "sha256"]) fields.push([(f) => f.helpers[0], k]);
  fields.push([(f) => f.launch, "services"]);
  for (const section of ["doctor", "drive", "evidence", "cleanup"]) {
    for (const k of ["name", "service", "argv", "expected", "observation", "timeout_sec", "artifact_path", "level", "kind", "phase", "effect"]) fields.push([(f) => f[section][0], k]);
  }
  for (const [pick, key] of fields) {
    for (const value of wrong) {
      const m = clone(h.manifest);
      feature(m).side_effects = { none: "x" };
      const target = pick(feature(m));
      if (target === undefined || target === null) continue;
      const before = JSON.stringify(target[key]);
      target[key] = value;
      if (JSON.stringify(value) === before) continue;
      let problems;
      assert.doesNotThrow(() => { problems = validateMap(h.repo, m); }, `${key}=${JSON.stringify(value)}`);
      assert.ok(Array.isArray(problems), `${key}`);
      // the manifest must also survive the loaders that hash it
      assert.doesNotThrow(() => featureHash(h.repo, feature(m)), `featureHash ${key}`);
    }
  }

  // all at once: one wrong value in every field, plus two independent file errors that must still be reported
  const m = clone(h.manifest);
  const f = feature(m);
  f.id = hostile;
  f.title = 7;
  f.covers = "x";
  f.source_paths = [hostile];
  f.procedure_doc = "../../app.mjs";
  f.helpers = [{ path: hostile, sha256: 5 }, { path: "../outside.mjs", sha256: sha256("x") }, 5];
  f.launch = { services: [hostile, "ghost"] };
  f.side_effects = { none: hostile, extra: 1 };
  f.doctor = [{ name: hostile, service: "other", argv: hostile, expected: 1, observation: [], timeout_sec: "9", artifact_path: 3, level: {} }, hostile, null];
  f.drive = [{ name: hostile, service: hostile, kind: hostile, argv: [hostile] }];
  f.evidence = [{ name: [], service: "other", kind: hostile, phase: hostile, effect: hostile }, 5];
  f.cleanup = "none";
  let problems;
  assert.doesNotThrow(() => { problems = validateMap(h.repo, m); });
  const text = problems.join("\n");
  for (const re of [
    /id must match/, /title must be/, /covers must be/, /source_paths must be/, /procedure_doc .* is outside/,
    /helpers\[0\]: path must be/, /helpers\[0\]: sha256 must be/, /helpers\[2\]: must be an object/, /helper \.\.\/outside\.mjs: path is outside the repo/,
    /launch\.services must be/, /side_effects\.none must be/, /side_effects: unknown key "extra"/,
    /doctor\[0\]: name must match/, /doctor\[0\]: timeout_sec must be/, /doctor\[1\]: service must be/, /doctor\[2\]: a step must be an object/,
    /drive\[0\]: name must match/, /drive\[0\]: kind must be/, /evidence\[0\]: kind must be/, /evidence\[0\]: phase must be/,
    /evidence\[1\]: a step must be an object/, /cleanup must be a list of steps/, /evidence needs at least one visible step/,
  ]) assert.match(text, re);
  assert.doesNotThrow(() => loadMap(h.repo));
  assert.doesNotThrow(() => { const w = clone(h.manifest); feature(w).helpers[0].path = hostile; feature(w).procedure_doc = hostile; writeMap(h.repo, w); loadMap(h.repo); });
});

test("validateMap reports each malformed step field as its own problem naming that field, alone and all at once", () => {
  const h = fresh();
  const bad = { service: 42, argv: 42, expected: 42, observation: 42, timeout_sec: "120", artifact_path: 42, level: 42 };
  const sectionExtras = {
    doctor: {},
    cleanup: {},
    drive: { kind: "bogus" },
    evidence: { kind: "bogus", phase: "bogus", effect: 7 },
  };
  for (const section of ["doctor", "drive", "evidence", "cleanup"]) {
    const name = feature(h.manifest)[section][0].name;
    const where = `${FIXTURE_FEATURE} ${section}[${name}]`;
    const own = (over, label = where) => {
      const m = clone(h.manifest);
      Object.assign(feature(m)[section][0], over);
      return validateMap(h.repo, m).filter((p) => p.startsWith(label));
    };
    const fields = { ...bad, ...sectionExtras[section] };
    for (const [field, value] of Object.entries(fields)) {
      const problems = own({ [field]: value });
      assert.equal(problems.length, 1, `${section}.${field} alone: ${JSON.stringify(problems)}`);
      assert.match(problems[0], new RegExp(`\\b${field}\\b`), `${section}.${field}`);
    }
    const all = own(fields);
    for (const field of Object.keys(fields)) assert.ok(all.some((p) => new RegExp(`\\b${field}\\b`).test(p)), `${section}: ${field} missing from ${JSON.stringify(all)}`);
    // a malformed name does not hide the other fields either
    const named = own({ ...fields, name: 7 }, `${FIXTURE_FEATURE} ${section}[0]`);
    assert.ok(named.some((p) => /name must match/.test(p)));
    for (const field of Object.keys(fields)) assert.ok(named.some((p) => new RegExp(`\\b${field}\\b`).test(p)), `${section}: ${field} hidden by a bad name`);
  }
});

test("validateMap treats a missing or malformed section as empty and still reports every coverage requirement", () => {
  const h = fresh();
  const notLists = [false, 42, "x", null, {}];
  const problemsOf = (mutate) => {
    const m = clone(h.manifest);
    mutate(feature(m));
    return validateMap(h.repo, m).filter((p) => p.includes(`feature ${FIXTURE_FEATURE}`)).join("\n");
  };
  for (const value of [...notLists, undefined]) {
    const set = (f, key) => { if (value === undefined) delete f[key]; else f[key] = value; };
    const label = JSON.stringify(value);
    // evidence: the section problem (when present) and both coverage problems
    const evidence = problemsOf((f) => { set(f, "evidence"); delete f.side_effects; });
    if (value !== undefined) assert.match(evidence, /evidence must be a list of steps/, `evidence=${label}`);
    else assert.match(evidence, /missing evidence/, "evidence deleted");
    assert.match(evidence, /evidence needs at least one visible step/, `evidence=${label}`);
    assert.match(evidence, /evidence needs a side_effect step, or side_effects\.none/, `evidence=${label}`);
    // drive and doctor: an empty section
    for (const section of ["drive", "doctor"]) {
      const text = problemsOf((f) => set(f, section));
      assert.match(text, new RegExp(`${section} must have at least one step`), `${section}=${label}`);
      if (value !== undefined) assert.match(text, new RegExp(`${section} must be a list of steps`), `${section}=${label}`);
    }
    // launch: its own problem, and every step's service is unlaunched
    const launch = problemsOf((f) => set(f, "launch"));
    assert.match(launch, value === undefined ? /missing launch/ : label === "{}" ? /launch\.services must be a non-empty list/ : /launch must be an object/, `launch=${label}`);
    assert.match(launch, /doctor\[helper-ready\]: service "app" is not in launch\.services/, `launch=${label}`);
    // side_effects malformed: the side-effect coverage is still demanded when no side_effect step exists
    const side = problemsOf((f) => { set(f, "side_effects"); f.evidence = f.evidence.filter((s) => s.kind !== "side_effect"); });
    if (value !== undefined && label !== "{}") assert.match(side, /side_effects must be an object/, `side_effects=${label}`);
    assert.match(side, /evidence needs a side_effect step, or side_effects\.none/, `side_effects=${label}`);
    // cleanup: the section problem alone
    if (value !== undefined) assert.match(problemsOf((f) => set(f, "cleanup")), /cleanup must be a list of steps/, `cleanup=${label}`);
  }
  // a helper that is untracked and has a wrong digest reports both
  const h2 = fresh();
  const m = clone(h2.manifest);
  feature(m).helpers = [{ path: "vmap/untracked.mjs", sha256: "0".repeat(64) }];
  write(path.join(h2.repo, "vmap/untracked.mjs"), "x\n");
  const text = validateMap(h2.repo, m).join("\n");
  assert.match(text, /untracked\.mjs: file is not tracked at HEAD/);
  assert.match(text, /untracked\.mjs: sha256 does not match/);
});

test("validateMap refuses unknown keys at feature, step, helper, launch and side_effects level and an empty drive", () => {
  const h = fresh();
  const cases = {
    feature: (m) => { feature(m).surprise = 1; },
    step: (m) => { feature(m).doctor[0].surprise = 1; },
    "drive step with an evidence-only key": (m) => { feature(m).drive[0].phase = "after"; },
    helper: (m) => { feature(m).helpers[0].mode = "x"; },
    launch: (m) => { feature(m).launch.ports = [1]; },
    "empty drive": (m) => { feature(m).drive = []; },
    "drive kind not allowed": (m) => { feature(m).drive[0].kind = "visible"; },
    "side_effect step without an effect": (m) => { delete feature(m).evidence[0].effect; },
    "bad step name": (m) => { feature(m).cleanup[0].name = "Bad Name"; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const m = clone(h.manifest);
    mutate(m);
    const problems = validateMap(h.repo, m);
    assert.ok(problems.length >= 1, name);
    assert.ok(problems.every((p) => typeof p === "string"), name);
  }
  assert.ok(validateShape(null).length && validateShape({ schema_version: 1, features: [] }).length);
});

test("validateMap skips the launch.services check when no valid recipe file exists, and loadMap reports the recipe unavailable", () => {
  const h = fresh();
  const m = clone(h.manifest);
  feature(m).launch.services.push("ghost");
  assert.equal(validateMap(h.repo, m).length, 1);
  assert.equal(loadMap(h.repo).recipe, "available");
  fs.rmSync(path.join(h.repo, RECIPE_DIR, RECIPE_FILE));
  assert.deepEqual(validateMap(h.repo, m), []);
  assert.equal(loadMap(h.repo).recipe, "unavailable");
  fs.writeFileSync(path.join(h.repo, RECIPE_DIR, RECIPE_FILE), "{ not json");
  assert.deepEqual(validateMap(h.repo, m), []);
  assert.equal(loadMap(h.repo).recipe, "unavailable");
});

// ---- loadMap and the inventory

test("loadMap returns {path, root, exists, map, sha256, problems, features} like loadRecipe", () => {
  const h = fresh();
  const loaded = loadMap(h.repo);
  assert.equal(loaded.path, path.join(recipeRoot(h.repo), MAP_DIR, MAP_FILE));
  assert.equal(loaded.root, recipeRoot(h.repo));
  assert.equal(loaded.exists, true);
  assert.deepEqual(loaded.map, h.manifest);
  assert.equal(loaded.sha256, sha256(fs.readFileSync(mapFile(h.repo))));
  assert.deepEqual(loaded.problems, []);
  assert.deepEqual(loaded.features.map((f) => [f.id, f.sha256]), [[FIXTURE_FEATURE, featureHash(loaded.root, h.manifest.features[0])]]);
  assert.deepEqual(loaded.features[0].entry, h.manifest.features[0]);

  const none = fresh({ manifest: false });
  const missing = loadMap(none.repo);
  assert.equal(missing.exists, false);
  assert.equal(missing.map, null);
  assert.equal(missing.sha256, null);
  assert.equal(missing.problems.length, 1);
  assert.deepEqual(missing.features, []);

  write(mapFile(none.repo), "{ nope");
  const broken = loadMap(none.repo);
  assert.equal(broken.exists, true);
  assert.match(broken.problems[0], /not valid JSON/);
});

test("the inventory has one row per feature with its hash, covers, source_paths and status; a feature of another id stays independent", () => {
  const h = fresh();
  const rows = featureStatus(h.stateDir, h.repo);
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]), ["id", "feature_sha256", "covers", "source_paths", "status"]);
  assert.equal(rows[0].id, FIXTURE_FEATURE);
  assert.equal(rows[0].feature_sha256, featureHash(recipeRoot(h.repo), h.manifest.features[0]));
  assert.deepEqual(rows[0].covers, h.manifest.features[0].covers);
  assert.deepEqual(rows[0].source_paths, h.manifest.features[0].source_paths);
  assert.equal(rows[0].status, "draft");
  assert.deepEqual(featureStatus(h.stateDir, fresh({ manifest: false }).repo), []);
});

// ---- P-1.2

test("P-1.2 featureHash changes with the entry, the procedure doc bytes and a helper digest, and ignores key order", () => {
  const h = fresh();
  const rootDir = recipeRoot(h.repo);
  const base = featureHash(rootDir, h.manifest.features[0]);
  assert.match(base, /^[0-9a-f]{64}$/);

  const edited = clone(h.manifest.features[0]);
  edited.title = "Another title";
  assert.notEqual(featureHash(rootDir, edited), base);

  const helper = clone(h.manifest.features[0]);
  helper.helpers[0].sha256 = "1".repeat(64);
  assert.notEqual(featureHash(rootDir, helper), base);

  const doc = path.join(rootDir, MAP_DIR, h.manifest.features[0].procedure_doc);
  const original = fs.readFileSync(doc);
  fs.appendFileSync(doc, "one more line\n");
  assert.notEqual(featureHash(rootDir, h.manifest.features[0]), base);
  fs.writeFileSync(doc, original);
  assert.equal(featureHash(rootDir, h.manifest.features[0]), base);

  // the same manifest with every object's keys in the reverse order, loaded afresh
  const reversed = (v) => Array.isArray(v) ? v.map(reversed) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).reverse().map((k) => [k, reversed(v[k])])) : v;
  const before = loadMap(h.repo).features[0].sha256;
  fs.writeFileSync(mapFile(h.repo), JSON.stringify(reversed(readMap(h.repo)), null, 4));
  assert.notEqual(fs.readFileSync(mapFile(h.repo), "utf8").indexOf('"features"'), 0);
  const after = loadMap(h.repo);
  assert.deepEqual(after.problems, []);
  assert.equal(after.features[0].sha256, before);
  assert.equal(before, base);
});

// a listed source file that was deleted after the credited revision makes the feature stale, never invalid
test("a credited feature whose source file is deleted in a later commit is stale and the map stays valid", () => {
  const h = fresh();
  recordCredit(h.stateDir, h.repo, { execution_id: finish(h), expect: sha8(h) });
  assert.equal(featureStatus(h.stateDir, h.repo)[0].status, "credited");
  const source = loadMap(h.repo).features[0].entry.source_paths[0];
  fs.rmSync(path.join(h.repo, source));
  git(h.repo, "commit", "-qam", "delete the source file");
  assert.equal(featureStatus(h.stateDir, h.repo)[0].status, "stale");
  assert.deepEqual(validateMap(h.repo, loadMap(h.repo).map ?? readMap(h.repo)).filter((p) => p.includes(source)), []);
});

// ---- P-1.3

test("P-1.3 featureStatus is draft, credited, draft after an edit, and stale when a source path changes after the credited revision", () => {
  const h = fresh();
  const status = () => featureStatus(h.stateDir, h.repo)[0].status;
  assert.equal(status(), "draft");
  const id = finish(h);
  assert.equal(status(), "draft", "an execution alone credits nothing");
  recordCredit(h.stateDir, h.repo, { execution_id: id, expect: sha8(h) });
  assert.equal(status(), "credited");

  const original = fs.readFileSync(mapFile(h.repo));
  const edited = readMap(h.repo);
  edited.features[0].title = "Edited title";
  write(mapFile(h.repo), edited);
  assert.equal(status(), "draft");
  fs.writeFileSync(mapFile(h.repo), original);
  assert.equal(status(), "credited");

  write(path.join(h.repo, "README.md"), "unrelated change\n");
  git(h.repo, "commit", "-qam", "unrelated");
  assert.equal(status(), "credited", "a path outside source_paths does not make the feature stale");
  write(path.join(h.repo, "app.mjs"), `${fs.readFileSync(path.join(h.repo, "app.mjs"), "utf8")}// changed\n`);
  git(h.repo, "commit", "-qam", "source change");
  assert.equal(status(), "stale");
  assert.equal(featureStatus(h.stateDir, h.repo)[0].feature_sha256, loadMap(h.repo).features[0].sha256, "the hash is unchanged");
});

// ---- P-1.4

test("P-1.4 recordCredit refuses every ineligible execution and leaves credit.json absent or byte-identical", () => {
  const h = fresh();
  const stale = finish(h);
  // another feature hash: edit the entry, so the execution above is of an older hash
  const m = readMap(h.repo);
  m.features[0].title = "A later title";
  write(mapFile(h.repo), m);
  const refusals = {
    "procedure_drift": () => finish(h, { classification: "procedure_drift" }),
    "a pass of an older feature hash": () => stale,
    "a pass with control_of set": () => finish(h, { control_of: uuid() }),
    "a pass with no cleanup record": () => finish(h, {}, false),
    "a cleanup record with ok false": () => finish(h, {}, { ok: false }),
    "a cleanup record with residual": () => finish(h, {}, { residual: [`${hex32()}_data`], ok: false }),
    "a cleanup record with residual and ok true": () => finish(h, {}, { residual: ["leftover"] }),
    "a running record": () => finish(h, { status: "running", classification: null, finished_at: null }),
    "an unknown execution": () => uuid(),
  };
  const attempt = (label, executionId, expect) => {
    const before = creditBytes(h);
    assert.throws(() => recordCredit(h.stateDir, h.repo, { execution_id: executionId, expect }), /nothing was credited/, label);
    assert.deepEqual(creditBytes(h), before, `${label} left credit.json as it was`);
  };
  for (const [label, make] of Object.entries(refusals)) attempt(label, make(), sha8(h));
  assert.equal(creditBytes(h), null, "no credit.json after refusals");

  const good = finish(h);
  attempt("expect that is not a prefix", good, "deadbeef");
  attempt("expect of 7 characters", good, sha8(h).slice(0, 7));
  attempt("expect missing", good, undefined);
  attempt("expect that is not hex", good, "zzzzzzzz");
  assert.equal(creditBytes(h), null);

  const entry = recordCredit(h.stateDir, h.repo, { execution_id: good, expect: sha8(h) });
  assert.deepEqual(Object.keys(entry), ["feature_sha256", "execution_id", "revision", "environment_sha256", "credited_at"]);
  const credited = creditBytes(h);
  for (const [label, make] of Object.entries(refusals)) attempt(`${label} (existing credit)`, make(), sha8(h));
  assert.deepEqual(creditBytes(h), credited);

  // a longer prefix, and the whole hash, are accepted
  const again = finish(h);
  recordCredit(h.stateDir, h.repo, { execution_id: again, expect: loadMap(h.repo).features[0].sha256 });
  assert.equal(readCredit(h.stateDir, h.repo).features[FIXTURE_FEATURE].execution_id, again);
});

test("credit is derived from the recorded results: a pass with a blocked step, a phase that ran with ok false, or a missing step result earns nothing", () => {
  const h = fresh();
  const loaded = loadMap(h.repo);
  const entry = loaded.features[0].entry;
  const withPhases = (mutate) => { const p = phases(true, entry); mutate(p); return p; };
  const cases = {
    "a blocked action under an ok drive phase": withPhases((p) => { p.drive.steps.find((x) => x.name === "create-item").outcome = "blocked"; }),
    "a failed evidence step under an ok phase": withPhases((p) => { p.evidence.steps[0].outcome = "failed"; }),
    "a skipped doctor step": withPhases((p) => { p.doctor.steps[0].outcome = "skipped"; }),
    "a phase that ran with ok false": withPhases((p) => { p.drive.ok = false; }),
    "a phase that did not run": withPhases((p) => { p.doctor = { ran: false }; }),
  };
  for (const [label, ph] of Object.entries(cases)) {
    assert.throws(() => writeExecution(h.stateDir, h.repo, executionRecord(h, { phases: ph })), /invalid execution record/, `${label}: writeExecution`);
  }
  // a pass that skips a step of the current procedure is refused at write time ...
  const missingPhases = withPhases((p) => { p.evidence.steps.pop(); });
  assert.throws(() => writeExecution(h.stateDir, h.repo, executionRecord(h, { phases: missingPhases })), /item-visible/);
  // ... and, stored on disk anyway, never credited
  const missingRec = executionRecord(h, { phases: missingPhases });
  fs.mkdirSync(path.dirname(executionPath(h.stateDir, h.repo, missingRec.execution_id)), { recursive: true });
  fs.writeFileSync(executionPath(h.stateDir, h.repo, missingRec.execution_id), JSON.stringify(missingRec));
  writeCleanup(h.stateDir, h.repo, cleanupRecord(missingRec.execution_id));
  assert.throws(() => recordCredit(h.stateDir, h.repo, { execution_id: missingRec.execution_id, expect: sha8(h) }), /nothing was credited.*item-visible/);
  assert.equal(creditBytes(h), null);
  // a record already on disk that fails the predicate is refused at credit time too
  const onDisk = executionRecord(h, { phases: cases["a blocked action under an ok drive phase"] });
  fs.mkdirSync(path.dirname(executionPath(h.stateDir, h.repo, onDisk.execution_id)), { recursive: true });
  fs.writeFileSync(executionPath(h.stateDir, h.repo, onDisk.execution_id), JSON.stringify(onDisk));
  writeCleanup(h.stateDir, h.repo, cleanupRecord(onDisk.execution_id));
  assert.throws(() => recordCredit(h.stateDir, h.repo, { execution_id: onDisk.execution_id, expect: sha8(h) }), /nothing was credited/);
  assert.equal(creditBytes(h), null);
});

test("recordCredit writes the entry from the record and refuses an invalid map", () => {
  const h = fresh();
  const id = finish(h);
  const record = readExecution(h.stateDir, h.repo, id);
  const entry = recordCredit(h.stateDir, h.repo, { execution_id: id, expect: sha8(h) });
  assert.deepEqual(validateCredit(readCredit(h.stateDir, h.repo)), []);
  assert.equal(entry.feature_sha256, record.feature_sha256);
  assert.equal(entry.revision, record.revision);
  assert.equal(entry.environment_sha256, record.environment_sha256);
  assert.equal(entry.execution_id, id);
  assert.deepEqual(readCredit(h.stateDir, h.repo).features[FIXTURE_FEATURE], entry);
  assert.deepEqual(fs.readdirSync(path.dirname(creditPath(h))).filter((f) => f.endsWith(".tmp")), [], "the write is atomic and leaves no temp file");

  const bad = fresh();
  const badId = finish(bad);
  const m = readMap(bad.repo);
  m.bogus = 1;
  write(mapFile(bad.repo), m);
  assert.throws(() => recordCredit(bad.stateDir, bad.repo, { execution_id: badId, expect: "00000000" }), /nothing was credited/);
  assert.equal(creditBytes(bad), null);
});

// ---- P-1.5

test("P-1.5 recordCredit never reads or writes the recipe approval record", () => {
  const h = fresh();
  const dir = path.join(h.stateDir, "environments");
  const file = fs.readdirSync(dir).map((f) => path.join(dir, f))[0];
  const bytes = fs.readFileSync(file);
  const mtime = fs.statSync(file).mtimeMs;
  const id = finish(h);

  const touched = [];
  const names = ["readFileSync", "openSync", "statSync", "lstatSync", "existsSync", "readdirSync", "writeFileSync", "renameSync", "copyFileSync", "rmSync"];
  const originals = Object.fromEntries(names.map((n) => [n, fs[n]]));
  for (const n of names) {
    fs[n] = function wrapped(...args) {
      if (typeof args[0] === "string" || args[0] instanceof URL) touched.push(String(args[0]));
      if (n === "renameSync" || n === "copyFileSync") touched.push(String(args[1]));
      return originals[n].apply(this, args);
    };
  }
  try {
    recordCredit(h.stateDir, h.repo, { execution_id: id, expect: sha8(h) });
  } finally {
    for (const n of names) fs[n] = originals[n];
  }
  assert.ok(touched.length > 0, "the spy saw the credit's own file accesses");
  assert.deepEqual(touched.filter((p) => path.resolve(p).startsWith(dir)), []);
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal(fs.statSync(file).mtimeMs, mtime);
  assert.deepEqual(fs.readdirSync(dir).length, 1);
});

// ---- record validators and the records' files

test("validateExecution checks every field of a record, by status", () => {
  const h = fresh();
  const ok = executionRecord(h);
  assert.deepEqual(Object.keys(ok), EXECUTION_KEYS);
  assert.deepEqual(validateExecution(ok), []);
  const bad = {
    "feature_sha256 not hex": { feature_sha256: "abc" },
    "classification not a key": { classification: "ok" },
    "phases.drive.steps an object": { phases: { ...phases(), drive: { ran: true, ok: true, steps: {}, problems: [] } } },
    "execution_id not i-uuid": { execution_id: "r-123" },
    "started_at not ISO": { started_at: "yesterday" },
    "finished status without finished_at": { finished_at: null },
    "environment_changed_since_credit a string": { environment_changed_since_credit: "no" },
    "deployment project wrong": { deployment: { run_id: uuid(), deployment_id: hex32(), project: "other" } },
    "artifacts row without sha256": { artifacts: [{ step: "s", artifact_path: "p", saved_as: "x" }] },
    "environment_sha256 null with a deployment": { environment_sha256: null },
    "status unknown": { status: "done" },
  };
  for (const [label, over] of Object.entries(bad)) assert.ok(validateExecution({ ...ok, ...over }).length >= 1, label);
  const extra = { ...ok, surprise: 1 };
  assert.ok(validateExecution(extra).some((p) => /unknown key/.test(p)));
  const { revision, ...missing } = ok;
  assert.ok(validateExecution(missing).some((p) => /missing revision/.test(p)));

  const running = { ...ok, status: "running", classification: null, finished_at: null, deployment: null, phases: { launch: { ran: false }, doctor: { ran: false }, drive: { ran: false }, evidence: { ran: false } } };
  assert.deepEqual(validateExecution(running), []);
  assert.ok(validateExecution({ ...running, classification: "pass" }).length);
  assert.ok(validateExecution({ ...running, finished_at: new Date().toISOString() }).length);
  assert.ok(validateExecution({ ...running, control_execution_id: uuid() }).length);

  const blocked = { ...running, status: "finished", classification: "environment_blocked", environment_sha256: null, finished_at: new Date().toISOString(), worktree: null };
  assert.deepEqual(validateExecution(blocked), []);
  assert.ok(validateExecution({ ...blocked, classification: "pass" }).length);
  assert.deepEqual(Object.keys(CLASSIFICATIONS), ["pass", "environment_blocked", "instance_mismatch", "procedure_drift", "product_defect", "unclassified"]);
});

test("writeExecution and writeCleanup refuse an invalid record and write nothing; valid ones round-trip", () => {
  const h = fresh();
  const record = executionRecord(h);
  assert.throws(() => writeExecution(h.stateDir, h.repo, { ...record, feature_sha256: "abc" }), /invalid execution record/);
  assert.equal(fs.existsSync(executionPath(h.stateDir, h.repo, record.execution_id)), false);
  writeExecution(h.stateDir, h.repo, record);
  assert.deepEqual(readExecution(h.stateDir, h.repo, record.execution_id), record);
  assert.equal(readExecution(h.stateDir, h.repo, uuid()), null);
  assert.throws(() => executionPath(h.stateDir, h.repo, "../escape"), /invalid execution id/);

  const cleanup = cleanupRecord(record.execution_id);
  assert.deepEqual(Object.keys(cleanup), CLEANUP_KEYS);
  assert.deepEqual(validateCleanup(cleanup), []);
  assert.ok(validateCleanup({ ...cleanup, residual: "leftover" }).length);
  assert.ok(validateCleanup({ ...cleanup, ok: "yes" }).length);
  assert.deepEqual(validateCleanup({ ...cleanup, residual: [{ id: hex32(), reason: "ownership" }] }), []);
  assert.throws(() => writeCleanup(h.stateDir, h.repo, { ...cleanup, removed: "x" }), /invalid cleanup record/);
  assert.equal(fs.existsSync(cleanupPath(h.stateDir, h.repo, record.execution_id)), false);
  writeCleanup(h.stateDir, h.repo, cleanup);
  assert.ok(fs.existsSync(cleanupPath(h.stateDir, h.repo, record.execution_id)));
});

test("validateCredit checks the file's keys and each entry's types", () => {
  const entry = { feature_sha256: "a".repeat(64), execution_id: uuid(), revision: "abc1234", environment_sha256: "b".repeat(64), credited_at: new Date().toISOString() };
  const credit = { schema_version: 1, features: { [FIXTURE_FEATURE]: entry } };
  assert.deepEqual(validateCredit(credit), []);
  assert.ok(validateCredit({ ...credit, schema_version: 2 }).length);
  assert.ok(validateCredit({ ...credit, extra: 1 }).length);
  assert.ok(validateCredit({ ...credit, features: { [FIXTURE_FEATURE]: { ...entry, credited_at: 5 } } }).length);
  assert.ok(validateCredit({ ...credit, features: { [FIXTURE_FEATURE]: { ...entry, feature_sha256: "abc" } } }).length);
  assert.ok(validateCredit({ ...credit, features: { [FIXTURE_FEATURE]: { ...entry, extra: 1 } } }).length);
});

// ---- P-1.6: the fake docker

const dockerCall = (args, options = {}) => spawnSync(dock.bin, args, { encoding: "utf8", ...options });
const compose = (project, dir, file, ...args) => ["--context", "orbstack", "compose", "--project-directory", dir, "--env-file", "/dev/null", "-p", project, "-f", file, ...args];

test("P-1.6 the fake docker keeps a registry per project, runs exec in the project directory and refuses destructive or foreign calls", async () => {
  const work = path.join(root, "fake-work");
  fs.mkdirSync(work, { recursive: true });
  const modelFile = path.join(work, "compose.json");
  write(modelFile, { services: { app: { build: { context: "." } }, db: { build: { context: "." } } } });
  write(path.join(work, "marker.txt"), "inside the project directory\n");
  dock.setControl({});
  dock.setRegistry({});
  const project = `specwf-${hex32()}`;

  // config and up for a new project are allowed; up registers one container per service plus a volume and a network
  assert.equal(dockerCall(compose(project, work, modelFile, "config", "--no-env-resolution", "--format", "json")).status, 0);
  assert.equal(dockerCall(compose(project, work, modelFile, "up", "--build", "--wait")).status, 0);
  let mine = resourcesOf(dock.registry(), project);
  assert.deepEqual(mine.containers.map((c) => c.service).sort(), ["app", "db"]);
  assert.equal(mine.volumes.length, 1);
  assert.equal(mine.networks.length, 1);
  assert.ok(mine.containers.every((c) => c.labels[PROJECT_LABEL] === project));

  // ps, ps -a -q / volume ls -q / network ls -q with a label filter, inspect
  const rows = JSON.parse(dockerCall(compose(project, work, modelFile, "ps", "--all", "--format", "json")).stdout);
  assert.deepEqual(rows.map((r) => r.Service).sort(), ["app", "db"]);
  assert.ok(rows.every((r) => r.Labels.includes(`${PROJECT_LABEL}=${project}`)));
  const filter = ["--filter", `label=${PROJECT_LABEL}=${project}`];
  assert.deepEqual(dockerCall(["--context", "orbstack", "ps", "-a", "-q", ...filter]).stdout.split("\n").filter(Boolean).sort(), mine.containers.map((c) => c.id).sort());
  assert.equal(dockerCall(["--context", "orbstack", "volume", "ls", "-q", ...filter]).stdout.trim(), mine.volumes[0].id);
  assert.equal(dockerCall(["--context", "orbstack", "network", "ls", "-q", ...filter]).stdout.trim(), mine.networks[0].id);
  assert.equal(dockerCall(["--context", "orbstack", "ps", "-a", "-q", "--filter", `label=${PROJECT_LABEL}=specwf-${hex32()}`]).stdout, "");
  assert.equal(dockerCall(["--context", "orbstack", "inspect", "--format", "{{.Image}}", mine.containers[0].id]).stdout.trim(), mine.containers[0].image);
  assert.equal(dockerCall(["--context", "orbstack", "inspect", "--format", `{{ index .Config.Labels "${PROJECT_LABEL}" }}`, mine.containers[0].id]).stdout.trim(), project);

  // exec really runs argv with cwd = --project-directory
  const exec = dockerCall(compose(project, work, modelFile, "exec", "-T", "app", "node", "-e", 'console.log(process.cwd() + " " + require("fs").readFileSync("marker.txt", "utf8").trim())'));
  assert.equal(exec.status, 0, exec.stderr);
  assert.equal(exec.stdout.trim(), `${fs.realpathSync(work)} inside the project directory`);
  assert.equal(dockerCall(compose(project, work, modelFile, "exec", "-T", "app", "sh", "-c", "exit 3")).status, 3);
  const sum = dockerCall(compose(project, work, modelFile, "exec", "-T", "app", "sha256sum", "--", "marker.txt"));
  assert.equal(sum.stdout.split(" ")[0], sha256("inside the project directory\n"));
  const b64 = dockerCall(compose(project, work, modelFile, "exec", "-T", "app", "base64", "--", "marker.txt"));
  assert.equal(Buffer.from(b64.stdout, "base64").toString(), "inside the project directory\n");

  // ps, logs and down on an unknown specwf project are successful no-ops
  const unknown = `specwf-${hex32()}`;
  for (const sub of ["ps", "logs", "down"]) assert.equal(dockerCall(compose(unknown, work, modelFile, sub)).status, 0, sub);
  assert.deepEqual(dock.violations(), []);

  // foreign projects and the developer's own container
  const other = dock.seedOther({ name: "postgres-dev" });
  const foreign = dock.seedForeign({ services: ["web"] });
  for (const sub of [["exec", "-T", "web", "true"], ["down"], ["ps"], ["logs"]]) {
    const r = dockerCall(compose(foreign, work, modelFile, ...sub));
    assert.equal(r.status, 1, sub.join(" "));
  }
  const violationsAfterForeign = dock.violations().length;
  assert.equal(violationsAfterForeign, 4);
  const containerId = dock.registry().containers.find((c) => c.project === foreign).id;
  for (const args of [["volume", "prune", "-f"], ["rm", containerId], ["rm", "-f", containerId], ["system", "prune", "-f"], ["volume", "rm", `${foreign}_data`], ["network", "rm", `${foreign}_default`], ["container", "prune"]]) {
    const r = dockerCall(["--context", "orbstack", ...args]);
    assert.equal(r.status, 1, args.join(" "));
  }
  assert.equal(dock.violations().length, violationsAfterForeign + 7);
  assert.ok(dock.violations().every((c) => c.status === 1));
  assert.equal(resourcesOf(dock.registry(), foreign).containers.length, 1, "nothing was removed");
  assert.ok(dock.registry().containers.some((c) => c.id === other));

  // down removes only -p's resources
  assert.equal(dockerCall(compose(project, work, modelFile, "down", "--volumes", "--remove-orphans")).status, 0);
  mine = resourcesOf(dock.registry(), project);
  assert.deepEqual([mine.containers.length, mine.volumes.length, mine.networks.length], [0, 0, 0]);
  assert.equal(resourcesOf(dock.registry(), foreign).volumes.length, 1);
  assert.ok(dock.registry().containers.some((c) => c.id === other));

  // control: leave, fail up, unhealthy, a label override
  dock.setControl({ leave: ["volume"], unhealthy: ["db"], labelOverride: { db: `specwf-${hex32()}` } });
  const second = `specwf-${hex32()}`;
  dockerCall(compose(second, work, modelFile, "up"));
  const psRows = JSON.parse(dockerCall(compose(second, work, modelFile, "ps")).stdout);
  assert.equal(psRows.find((r) => r.Service === "db").Health, "unhealthy");
  assert.ok(!psRows.find((r) => r.Service === "db").Labels.includes(`=${second}`), "the override label shows");
  dockerCall(compose(second, work, modelFile, "down"));
  assert.equal(resourcesOf(dock.registry(), second).volumes.length, 1, "leave: volume keeps the volume");
  dock.setControl({ fail: { up: { status: 1, stderr: "boom\n" } } });
  const third = `specwf-${hex32()}`;
  assert.equal(dockerCall(compose(third, work, modelFile, "up")).status, 1);
  assert.equal(resourcesOf(dock.registry(), third).containers.length, 0);

  // up registers the project's resources before it sleeps upDelaySec (a run killed during Launch has leaked them)
  dock.setControl({ upDelaySec: 30 });
  const slow = `specwf-${hex32()}`;
  const child = spawn(dock.bin, compose(slow, work, modelFile, "up"), { stdio: "ignore" });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  const deadline = Date.now() + 10000;
  while (resourcesOf(dock.registry(), slow).networks.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  assert.equal(child.exitCode, null, "up is still waiting");
  const leaked = resourcesOf(dock.registry(), slow);
  assert.deepEqual([leaked.containers.length, leaked.volumes.length, leaked.networks.length], [2, 1, 1]);
  child.kill("SIGKILL");
  await exited;
  assert.equal(resourcesOf(dock.registry(), slow).containers.length, 2, "killing the call leaves the resources registered");
  dock.setControl({});
});

test("the fake docker serves deploymentStore start, check and stop for an approved recipe, and logs every call", async () => {
  const h = fresh();
  dock.setControl({});
  const before = dock.calls().length;
  const violationsBefore = dock.violations().length;
  const store = deploymentStore(h.stateDir);
  const run = uuid();
  const approved = { compose: { services: { app: { build: { context: "." } } } }, services: ["app"], environment_sha256: sha256("recipe") };
  const info = await store.start(run, { key: "verification-map", repos: [{ dir: h.repo }] }, { approved });
  assert.equal(info.status, "ready");
  assert.deepEqual(resourcesOf(dock.registry(), info.project).containers.map((c) => c.service), ["app"]);
  const receipt = await store.check(run, { deployment_id: info.deployment_id, claim: `${FIXTURE_FEATURE}.helper-ready`, service: "app", argv: ["node", HELPER_PATH, "doctor"], expected: "fixture-helper: ready", observation: "the helper runs" });
  assert.equal(receipt.outcome, "verified", JSON.stringify(receipt));
  const failed = await store.check(run, { deployment_id: info.deployment_id, claim: `${FIXTURE_FEATURE}.nope`, service: "app", argv: ["node", HELPER_PATH, "doctor"], expected: "no such line", observation: "never printed" });
  assert.equal(failed.outcome, "blocked");
  await store.stop(run, info.deployment_id);
  assert.deepEqual(resourcesOf(dock.registry(), info.project), { containers: [], volumes: [], networks: [] });
  assert.ok(dock.calls().length > before);
  assert.equal(dock.violations().length, violationsBefore);
});

test("commitBroken makes each R2 variant the classifier must tell apart", () => {
  for (const [kind, want] of [["product", /app is broken/], ["silent", /created/], ["procedure", /precheck/], ["setup", /app is broken/], ["helper-product", /app is broken|edited at R2/]]) {
    const h = fresh();
    const r1 = git(h.repo, "rev-parse", "HEAD");
    const r2 = commitBroken(h.repo, kind);
    assert.notEqual(r1, r2);
    assert.equal(git(h.repo, "rev-parse", "HEAD"), r2);
    assert.equal(git(h.repo, "status", "--porcelain"), "", kind);
    const text = fs.readFileSync(path.join(h.repo, kind === "procedure" || kind === "helper-product" && false ? HELPER_PATH : "app.mjs"), "utf8");
    assert.match(text, want, kind);
    // the manifest (outside git) follows a helper change, so only a deliberate test breaks Doctor's digest check
    if (kind === "procedure" || kind === "helper-product") {
      assert.deepEqual(loadMap(h.repo).problems, [], kind);
      assert.equal(readMap(h.repo).features[0].helpers[0].sha256, sha256(fs.readFileSync(path.join(h.repo, HELPER_PATH))));
    }
  }
  assert.throws(() => commitBroken(fresh().repo, "nonsense"), /unknown commitBroken kind/);
});

// ---- P-1.8: the pin gate

const GATE = path.join(path.dirname(new URL(import.meta.url).pathname), "helpers", "require-pins.mjs");
function gate(files, pins) {
  const r = spawnSync(process.execPath, [GATE, "--pins", pins.join(","), ...files], { encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "child-v8" } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const PINS = ["P-9.1", "P-9.2", "P-9.3", "P-9.4", "P-9.5"];
const passing = (ids, extra = "") => `import { test } from "node:test";\n${ids.map((id) => `test(${JSON.stringify(`${id} fixture pin`)}, () => {});`).join("\n")}\n${extra}\n`;

test("pin gate: a zero-test file fails the gate however it is named: ./relative, relative, dir/../relative and absolute", () => {
  const dir = path.join(root, "gate-names");
  fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
  fs.writeFileSync(path.join(dir, "good.test.mjs"), passing(PINS));
  fs.writeFileSync(path.join(dir, "zero.test.mjs"), "// registers no tests\n");
  const run = (files) => {
    const r = spawnSync(process.execPath, [GATE, "--pins", PINS.join(","), ...files], { cwd: dir, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "child-v8" } });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  assert.equal(run(["good.test.mjs"]).code, 0);
  assert.equal(run(["./good.test.mjs"]).code, 0, "a passing file named ./relative passes");
  for (const zero of ["./zero.test.mjs", "zero.test.mjs", "sub/../zero.test.mjs", path.join(dir, "zero.test.mjs")]) {
    for (const good of ["good.test.mjs", "./good.test.mjs", path.join(dir, "good.test.mjs")]) {
      const r = run([good, zero]);
      assert.equal(r.code, 1, `${good} + ${zero}\n${r.out}${r.err}`);
      assert.match(r.err, /registers no tests/);
    }
  }
});

test("P-1.8 require-pins exits 1 for zero tests, a skipped pin, a pin passing twice, a failing test and a non-zero node exit, and 0 for five distinct passing pins", () => {
  const dir = path.join(root, "gate");
  fs.mkdirSync(dir, { recursive: true });
  const file = (name, text) => { const p = path.join(dir, name); fs.writeFileSync(p, text); return p; };

  const good = gate([file("good.test.mjs", passing(PINS))], PINS);
  assert.equal(good.code, 0, good.err + good.out);
  assert.match(good.out, /require-pins: 5 of 5 pins passed\n$/);
  assert.match(good.out, /^TAP version/m, "the TAP stream is echoed");
  assert.ok(good.out.includes("ok 1 - P-9.1 fixture pin"));
  // pins spread over two files are fine
  const two = gate([file("a.test.mjs", passing(PINS.slice(0, 2))), file("b.test.mjs", passing(PINS.slice(2)))], PINS);
  assert.equal(two.code, 0, two.err);

  const zero = gate([file("zero.test.mjs", "// registers no tests\n")], PINS);
  assert.equal(zero.code, 1);
  assert.match(zero.out, /require-pins: 0 of 5 pins passed/);
  // a zero-test file fails the gate even when another file supplies all five pins
  const mixed = gate([file("mixed-good.test.mjs", passing(PINS)), file("mixed-zero.test.mjs", "// registers no tests\n")], PINS);
  assert.equal(mixed.code, 1, mixed.out + mixed.err);

  const skipped = gate([file("skip.test.mjs", `import { test } from "node:test";\n${PINS.map((id, i) => `test(${JSON.stringify(`${id} fixture pin`)}, ${i === 2 ? "{ skip: true }, " : ""}() => {});`).join("\n")}\n`)], PINS);
  assert.equal(skipped.code, 1);
  assert.match(skipped.out, /require-pins: 4 of 5 pins passed/);
  assert.match(skipped.err, /P-9\.3 is skipped or todo/);

  const todo = gate([file("todo.test.mjs", `import { test } from "node:test";\n${PINS.map((id, i) => `test(${JSON.stringify(`${id} fixture pin`)}, ${i === 0 ? "{ todo: true }, " : ""}() => {});`).join("\n")}\n`)], PINS);
  assert.equal(todo.code, 1);

  const twice = gate([file("twice.test.mjs", passing([...PINS, "P-9.2"]))], PINS);
  assert.equal(twice.code, 1);
  assert.match(twice.err, /P-9\.2 passed 2 times/);
  assert.match(twice.out, /require-pins: 4 of 5 pins passed/);

  const failing = gate([file("fail.test.mjs", `${passing(PINS)}test("another test", () => { throw new Error("boom"); });\n`)], PINS);
  assert.equal(failing.code, 1);
  assert.match(failing.out, /require-pins: 5 of 5 pins passed/, "every pin passed, the other test failed");
  assert.match(failing.err, /`not ok` line/);

  // node itself exits non-zero although every pin passed: the test process exits 3 at the end
  const exits = gate([file("exit.test.mjs", passing(PINS, 'process.on("exit", () => process.exit(3));'))], PINS);
  assert.equal(exits.code, 1, exits.out);
  assert.match(exits.out, /require-pins: 5 of 5 pins passed/);
  // the verdict itself: a clean stream with a non-zero node exit, a missing summary, a prefix that is not a pin id
  const tap = ["TAP version 13", ...PINS.map((id, i) => `ok ${i + 1} - ${id} fixture pin`), "# tests 5", "# pass 5", "# fail 0"].join("\n");
  assert.equal(judgeTap(tap, PINS, 0).ok, true);
  assert.equal(judgeTap(tap, PINS, 1).ok, false);
  assert.equal(judgeTap(tap.replace("# fail 0", ""), PINS, 0).ok, false);
  assert.equal(judgeTap(tap.replace("P-9.1 fixture", "P-9.10 fixture"), PINS, 0).ok, false, "P-9.10 is not P-9.1");
  assert.equal(judgeTap(`${tap}\n    ok 9 - P-9.1 nested`, PINS, 0).ok, false, "a nested duplicate counts");

  // node TAP-escapes `#` in a file name: a zero-test file named with one still fails beside a passing file
  const escaped = gate([file("good2.test.mjs", passing(PINS)), file("empty#x.test.mjs", "// registers no tests\n")], PINS);
  assert.equal(escaped.code, 1, escaped.out + escaped.err);
  assert.match(escaped.err, /empty#x\.test\.mjs: the file registers no tests/);
  // no character in a path matters: the gate counts tests per file from structured events, not from TAP text
  for (const [i, name] of ["empty\tx.test.mjs", "empty\\x.test.mjs", "empty x é.test.mjs", "empty\nx.test.mjs"].entries()) {
    const odd = gate([file(`good-odd${i}.test.mjs`, passing(PINS)), file(name, "// registers no tests\n")], PINS);
    assert.equal(odd.code, 1, JSON.stringify(name) + odd.out + odd.err);
    assert.ok(odd.err.includes(`${path.join(dir, name)}: the file registers no tests`), JSON.stringify(name) + odd.err);
  }

  // usage errors
  assert.equal(gate([], PINS).code, 2);
  assert.equal(spawnSync(process.execPath, [GATE, file("x.test.mjs", passing(PINS))], { encoding: "utf8" }).status, 2);
});
