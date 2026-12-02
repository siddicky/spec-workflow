import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RECIPE_DIR, RECIPE_FILE, approvalFile, recipeRoot } from "../server/environment.mjs";
import { childEnv } from "./helpers/node-report.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

const cli = fileURLToPath(new URL("../bin/import-environment.mjs", import.meta.url));

function setup(t, state) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), "rt-prov-guard-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor());
  const target = path.join(root, "target");
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");
  const env = childEnv({ REVIEW_TRACKER_STATE_DIR: state(root) });
  return { root, source, target, env };
}

test("import never opens a source approval record that links to a secret", (t) => {
  const { root, source, target, env } = setup(t, (r) => path.join(r, "state"));
  const state = env.REVIEW_TRACKER_STATE_DIR;
  const secret = path.join(source, ".env.local");
  fs.writeFileSync(secret, '{"sha256":"LEAKED_FROM_SECRET","approved_at":"x"}\n');
  const record = approvalFile(state, recipeRoot(source), { resolved: true });
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.symlinkSync(secret, record);
  const result = spawnSync(process.execPath, [cli, target, "--from", source], { encoding: "utf8", env });
  assert.ifError(result.error);
  const leaked = fs.existsSync(path.join(state, "imports")) && fs.readdirSync(path.join(state, "imports")).some((f) => fs.readFileSync(path.join(state, "imports", f), "utf8").includes("LEAKED_FROM_SECRET"));
  assert.deepEqual(
    { exit: result.status, leaked, targetRecipeExists: fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)) },
    { exit: 1, leaked: false, targetRecipeExists: false },
    `${result.stdout}${result.stderr}`,
  );
  assert.match(result.stderr, /symlink/);
  assert.ok(root);
});

test("import refuses a source approval record with several links", (t) => {
  const { source, target, env } = setup(t, (r) => path.join(r, "state"));
  const state = env.REVIEW_TRACKER_STATE_DIR;
  const secret = path.join(source, ".env.local");
  fs.writeFileSync(secret, '{"sha256":"LEAKED_FROM_SECRET","approved_at":"x"}\n');
  const record = approvalFile(state, recipeRoot(source), { resolved: true });
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.linkSync(secret, record);
  const result = spawnSync(process.execPath, [cli, target, "--from", source], { encoding: "utf8", env });
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.equal(fs.existsSync(path.join(state, "imports")), false);
  assert.match(result.stderr, /hard links/);
});

test("import guards every missing ancestor of the provenance directory", (t) => {
  const { source, target, env } = setup(t, (r) => path.join(r, "st", "state"));
  const root = path.dirname(path.dirname(env.REVIEW_TRACKER_STATE_DIR));
  const exclude = path.join(source, ".git", "info", "exclude");
  fs.rmSync(exclude, { force: true });
  fs.symlinkSync(path.join(root, "st"), exclude);
  const result = spawnSync(process.execPath, [cli, target, "--from", source], { encoding: "utf8", env });
  assert.ifError(result.error);
  assert.deepEqual(
    { exit: result.status, sourceExcludeResolves: fs.existsSync(exclude), stCreated: fs.existsSync(path.join(root, "st")), targetRecipeExists: fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)) },
    { exit: 1, sourceExcludeResolves: false, stCreated: false, targetRecipeExists: false },
    `${result.stdout}${result.stderr}`,
  );
});

test("import refuses an approval record directory inside the source checkout, naming both paths", (t) => {
  const { source, target, env } = setup(t, (r) => path.join(r, "state"));
  const state = env.REVIEW_TRACKER_STATE_DIR;
  // <state>/environments is a link into the source checkout, where the record name links to a source secret
  const inside = path.join(source, "approvals");
  fs.mkdirSync(inside);
  fs.mkdirSync(state, { recursive: true });
  fs.symlinkSync(inside, path.join(state, "environments"));
  const secret = path.join(source, ".env.local");
  fs.writeFileSync(secret, '{"sha256":"LEAKED_FROM_SECRET","approved_at":"x"}\n');
  fs.symlinkSync(secret, path.join(inside, path.basename(approvalFile(state, recipeRoot(source), { resolved: true }))));
  const result = spawnSync(process.execPath, [cli, target, "--from", source], { encoding: "utf8", env });
  assert.ifError(result.error);
  assert.deepEqual(
    { exit: result.status, imports: fs.existsSync(path.join(state, "imports")), targetRecipeExists: fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)) },
    { exit: 1, imports: false, targetRecipeExists: false },
    `${result.stdout}${result.stderr}`,
  );
  assert.ok(result.stderr.includes(inside) && result.stderr.includes(`inside the source checkout ${source}`), result.stderr);
  assert.doesNotMatch(result.stderr, /symlink/);
});
