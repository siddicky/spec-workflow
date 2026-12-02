// bin/import-environment.mjs records where an imported recipe came from in the state dir; the static check shows it
// (plan recipe-import, step 2: P-3.1 to P-3.5). Every directory is under os.tmpdir(); each test has its own state dir.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import cp from "node:child_process";
import path from "node:path";
import crypto from "node:crypto";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, git, makeRepo, recipeFor, installFakeDocker } from "./helpers/realign.mjs";
import { childEnv } from "./helpers/node-report.mjs";
import { recordApproval, approvalFile, recipeRoot, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { importEnvironment } from "../bin/import-environment.mjs";
import { checkEnvironment } from "../bin/check-environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_CLI = path.join(HERE, "..", "bin", "check-environment.mjs");
const root = tmpRoot("rt-env-import-prov-");
const originalPath = process.env.PATH;
installFakeDocker(root, {});
test.after(() => { process.env.PATH = originalPath; fs.rmSync(root, { recursive: true, force: true }); });

let seq = 0;
const uniq = (name) => `${name}-${++seq}`;
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const recipeFile = (repo) => path.join(repo, RECIPE_DIR, RECIPE_FILE);
const newState = () => { const d = path.join(root, uniq("state")); fs.mkdirSync(d, { recursive: true }); return d; };
const importRecordPath = (stateDir, target) => path.join(stateDir, "imports", `${sha256(recipeRoot(target))}.json`);

function makeSource(name, stateDir, { approve = true } = {}) {
  const repo = makeRepo(root, uniq(name), { recipe: "none" });
  write(recipeFile(repo), JSON.stringify(recipeFor(), null, 4) + "\n");
  if (approve) recordApproval(stateDir, repo);
  return repo;
}
function cloneOf(source, name) {
  const clone = path.join(root, uniq(name));
  cp.execFileSync("git", ["clone", "-q", source, clone], { stdio: "ignore" });
  git(clone, "config", "user.email", "fixture@localhost");
  git(clone, "config", "user.name", "fixture");
  git(clone, "checkout", "-q", "-b", "feature");
  return clone;
}
const sink = () => { const c = []; return { write: (s) => { c.push(String(s)); return true; }, text: () => c.join("") }; };
function runImport(target, source, stateDir) {
  const err = sink();
  const code = importEnvironment({ argv: [target, "--from", source], stdout: sink(), stderr: err, env: { ...process.env, REVIEW_TRACKER_STATE_DIR: stateDir } });
  assert.equal(code, 0, err.text());
}
async function staticJson(target, stateDir) {
  const stdout = new PassThrough();
  const chunks = [];
  stdout.on("data", (c) => chunks.push(c));
  const code = await checkEnvironment({ argv: [target], stdout, stderr: sink(), env: { ...process.env, REVIEW_TRACKER_STATE_DIR: stateDir } });
  return { code, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
}
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

test("P-3.1 an import of an approved source records the provenance in the state dir", () => {
  const stateDir = newState();
  const source = makeSource("p31-src", stateDir);
  const target = cloneOf(source, "p31-clone");
  const approval = readJson(approvalFile(stateDir, source));
  const before = Date.now();
  runImport(target, source, stateDir);
  const after = Date.now();
  const record = readJson(importRecordPath(stateDir, target));
  const importedAt = record.imported_at;
  assert.equal(typeof importedAt, "string");
  assert.match(importedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
  assert.ok(Date.parse(importedAt) >= before && Date.parse(importedAt) <= after, importedAt);
  delete record.imported_at;
  assert.deepEqual(record, {
    target: recipeRoot(target),
    source: recipeRoot(source),
    source_sha256: sha256(fs.readFileSync(recipeFile(source))),
    source_approval: { sha256: approval.sha256, approved_at: approval.approved_at },
    imported_sha256: sha256(fs.readFileSync(recipeFile(target))),
    base_branch_from: "main",
    base_branch_to: "feature",
  });
  // nothing is written to the state dir for the source
  assert.equal(fs.existsSync(path.join(stateDir, "imports", `${sha256(recipeRoot(source))}.json`)), false);
  assert.deepEqual(fs.readdirSync(path.join(stateDir, "imports")).length, 1);
});

test("P-3.2 the imported recipe's top-level keys equal the source's", () => {
  const stateDir = newState();
  const source = makeSource("p32-src", stateDir);
  const target = cloneOf(source, "p32-clone");
  runImport(target, source, stateDir);
  assert.deepEqual(Object.keys(readJson(recipeFile(target))), Object.keys(readJson(recipeFile(source))));
});

test("P-3.3 source_approval is null without a record and the stored record when its hash is stale", () => {
  const stateDir = newState();
  const bare = makeSource("p33-bare", stateDir, { approve: false });
  runImport(cloneOf(bare, "p33-bare-clone"), bare, stateDir);
  const bareTarget = fs.readdirSync(path.join(stateDir, "imports"));
  assert.equal(bareTarget.length, 1);
  assert.equal(readJson(path.join(stateDir, "imports", bareTarget[0])).source_approval, null);

  const stale = makeSource("p33-stale", stateDir);
  const stored = readJson(approvalFile(stateDir, stale));
  write(recipeFile(stale), JSON.stringify(recipeFor({ setup_cmds: ["true"] }), null, 4) + "\n");
  const target = cloneOf(stale, "p33-stale-clone");
  runImport(target, stale, stateDir);
  const record = readJson(importRecordPath(stateDir, target));
  assert.notEqual(stored.sha256, record.source_sha256);
  assert.deepEqual(record.source_approval, { sha256: stored.sha256, approved_at: stored.approved_at });
});

test("P-3.4 the static check shows the import and whether the recipe is still the imported one", async () => {
  const stateDir = newState();
  const source = makeSource("p34-src", stateDir);
  const target = cloneOf(source, "p34-clone");
  runImport(target, source, stateDir);
  const record = readJson(importRecordPath(stateDir, target));
  const expected = {
    source: recipeRoot(source),
    source_sha256: record.source_sha256,
    source_approval: record.source_approval,
    imported_at: record.imported_at,
    current: true,
  };
  assert.equal(record.source_approval.sha256, record.source_sha256);
  const first = await staticJson(target, stateDir);
  assert.deepEqual(first.json.repos.repo.import, expected);

  write(recipeFile(target), JSON.stringify({ ...readJson(recipeFile(target)), setup_cmds: ["true"] }, null, 4) + "\n");
  const edited = await staticJson(target, stateDir);
  assert.deepEqual(edited.json.repos.repo.import, { ...expected, current: false });

  // a source whose record hash differs from its file
  const stale = makeSource("p34-stale", stateDir);
  const stored = readJson(approvalFile(stateDir, stale));
  write(recipeFile(stale), JSON.stringify(recipeFor({ setup_cmds: ["true"] }), null, 4) + "\n");
  const staleTarget = cloneOf(stale, "p34-stale-clone");
  runImport(staleTarget, stale, stateDir);
  const staleOut = await staticJson(staleTarget, stateDir);
  assert.deepEqual(staleOut.json.repos.repo.import.source_approval, { sha256: stored.sha256, approved_at: stored.approved_at });

  // no record for the source: the CLI, spawned with the state dir
  const bare = makeSource("p34-bare", stateDir, { approve: false });
  const bareTarget = cloneOf(bare, "p34-bare-clone");
  runImport(bareTarget, bare, stateDir);
  const bareRecord = readJson(importRecordPath(stateDir, bareTarget));
  const r = cp.spawnSync(process.execPath, [CHECK_CLI, bareTarget], { encoding: "utf8", env: childEnv({ REVIEW_TRACKER_STATE_DIR: stateDir, PATH: process.env.PATH }) });
  assert.deepEqual(JSON.parse(r.stdout).repos.repo.import, {
    source: recipeRoot(bare),
    source_sha256: bareRecord.source_sha256,
    source_approval: null,
    imported_at: bareRecord.imported_at,
    current: true,
  });
});

test("P-3.5 a repo that was never imported has no import key", async () => {
  const stateDir = newState();
  const repo = makeRepo(root, uniq("p35"), { stateDir });
  const { json } = await staticJson(repo, stateDir);
  assert.equal("import" in json.repos.repo, false);
  assert.deepEqual(Object.keys(json.repos.repo).sort(), ["approved", "exists", "path", "problems", "recipe_path", "sha256", "sha8", "warnings"]);
});

function runImportRaw(target, source, stateDir) {
  const err = sink();
  const code = importEnvironment({ argv: [target, "--from", source], stdout: sink(), stderr: err, env: { ...process.env, REVIEW_TRACKER_STATE_DIR: stateDir } });
  return { code, err: err.text() };
}

test("P-3.6 a provenance write that fails rolls the import back; a state dir that leads into the source refuses first", () => {
  // <state>/imports is a regular file: the record cannot be written
  const stateDir = newState();
  const source = makeSource("p36-src", stateDir);
  const target = cloneOf(source, "p36-clone");
  fs.writeFileSync(path.join(stateDir, "imports"), "existing file\n");
  const failed = runImportRaw(target, source, stateDir);
  assert.equal(failed.code, 1, failed.err);
  assert.ok(failed.err.includes(importRecordPath(stateDir, target)), failed.err);
  assert.match(failed.err, /ENOTDIR|EEXIST|ENOENT/);
  assert.equal(fs.existsSync(recipeFile(target)), false, "the published recipe is removed");
  assert.equal(fs.readFileSync(path.join(stateDir, "imports"), "utf8"), "existing file\n");

  // <state>/imports is a symlink into the source's git directory: refused before the first write, nothing written anywhere
  const state2 = newState();
  const source2 = makeSource("p36-src2", state2);
  const target2 = cloneOf(source2, "p36-clone2");
  const sourceInfo = path.join(source2, ".git", "info");
  fs.mkdirSync(sourceInfo, { recursive: true });
  const before = fs.readdirSync(sourceInfo).sort();
  fs.symlinkSync(sourceInfo, path.join(state2, "imports"));
  const refused = runImportRaw(target2, source2, state2);
  assert.equal(refused.code, 1, refused.err);
  assert.match(refused.err, /import record/);
  assert.match(refused.err, /never writes into the source/);
  assert.equal(fs.existsSync(recipeFile(target2)), false);
  assert.equal(fs.existsSync(path.join(target2, RECIPE_DIR)), false);
  assert.deepEqual(fs.readdirSync(sourceInfo).sort(), before);
});
