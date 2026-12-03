// The import-environment exclude cases, folded from the twelve former environment-import-exclude-*.test.mjs
// files: how the importer treats the target's .git/info/exclude — which source-side spellings it refuses before
// touching anything, which staging failures it survives without publishing the recipe, and which shapes it
// accepts. One test per distinct fault path, bodies as they were; the shared clone setup lives in `scenario`.
import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RECIPE_DIR, RECIPE_FILE, applyExcludePlan } from "../server/environment.mjs";
import { childEnv } from "./helpers/node-report.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";
import { importEnvironment } from "../bin/import-environment.mjs";

const cli = fileURLToPath(new URL("../bin/import-environment.mjs", import.meta.url));
const relativeRecipe = path.join(RECIPE_DIR, RECIPE_FILE);

// A fresh source repo and a cloned target. `recipe` is written into the source before the clone (pass null for
// the cases that add their own recipe afterwards); `branch` checks the target out onto a feature branch.
function scenario(t, { nested = false, branch = false, recipe = recipeFor() } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".exclude-import-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  if (recipe) write(path.join(source, relativeRecipe), recipe);
  const target = nested ? path.join(source, "nested") : path.join(root, "target");
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  git(root, "clone", "-q", source, target);
  if (branch) git(target, "checkout", "-q", "-b", "feature");
  return { root, source, target, state };
}

const runInProcess = ({ target, source, env, state }) => {
  let output = "";
  const sink = { write: (chunk) => { output += chunk; } };
  const code = importEnvironment({
    argv: [target, "--from", source],
    stdout: sink,
    stderr: sink,
    env: env ?? { REVIEW_TRACKER_STATE_DIR: state },
  });
  return { code, output };
};

// ---- refusals that must never touch the source-side spelling -------------------------------

test("import refuses a symlinked target exclude without statting its source-secret referent", (t) => {
  const { source, target, state } = scenario(t, { branch: true, recipe: null });

  const secret = path.join(source, "private.env");
  write(secret, "SECRET=1\n");
  write(path.join(source, relativeRecipe), recipeFor({
    secret_files: ["private.env"],
  }));

  const exclude = path.join(target, ".git", "info", "exclude");
  fs.unlinkSync(exclude);
  fs.symlinkSync(secret, exclude);

  const secretStats = [];
  const originalStat = fs.statSync;
  const spy = t.mock.method(fs, "statSync", function (file, ...args) {
    if (file === secret) secretStats.push(file);
    return originalStat.call(this, file, ...args);
  });
  let code, output;
  try {
    ({ code, output } = runInProcess({ target, source, state, env: { ...process.env, REVIEW_TRACKER_STATE_DIR: state } }));
  } finally {
    spy.mock.restore();
  }

  assert.equal(code, 1, output);
  assert.equal(fs.readlinkSync(exclude), secret);
  assert.equal(fs.existsSync(path.join(target, relativeRecipe)), false);
  assert.deepEqual(secretStats, [], "the importer statted the source secret");
});

// Rule: a target-side path whose resolved parent directory is in the source is refused by the directory; its final
// component (here a declared secret) gets no lstat, stat, realpath, open or read.
test("import refuses a target exclude whose directory is in the source before touching the file", (t) => {
  const { source, target, state } = scenario(t, { branch: true, recipe: null });
  const secret = path.join(source, "private", "exclude");
  write(secret, "SECRET=1\n");
  write(path.join(source, relativeRecipe), recipeFor({ secret_files: ["private/exclude"] }));
  fs.rmSync(path.join(target, ".git", "info"), { recursive: true });
  // reached through a symlink-then-.. spelling: the lexical path is not the resolved one
  fs.symlinkSync(path.join(source, "private"), path.join(target, "hop"));
  fs.symlinkSync(path.join(target, "hop"), path.join(target, ".git", "info"));

  const touched = [];
  const spy = (obj, name) => {
    const orig = obj[name];
    return t.mock.method(obj, name, function (file, ...args) {
      if (typeof file === "string" && path.basename(file) === "exclude" && file.includes("private")) touched.push(`${name} ${file}`);
      return orig.call(this, file, ...args);
    });
  };
  const spies = [spy(fs, "lstatSync"), spy(fs, "statSync"), spy(fs, "readFileSync"), spy(fs, "openSync"), spy(fs, "readlinkSync"), spy(fs.realpathSync, "native")];
  let code, output;
  try {
    ({ code, output } = runInProcess({ target, source, state, env: { ...process.env, REVIEW_TRACKER_STATE_DIR: state } }));
  } finally {
    for (const s of spies) s.mock.restore();
  }
  assert.equal(code, 1, output);
  assert.match(output, /the git exclude file of the target .* lies inside the source checkout/);
  assert.deepEqual(touched, []);
});

// Real git collapses ".." before the importer sees it, so this delivers the raw, uncollapsed spelling by answering the one
// `rev-parse --git-path info/exclude` query of the target itself: <target>/.git/<link>/../info/exclude, where <link> is a symlink
// into a directory of the source. The OS resolves that spelling to <source>/info/exclude, a declared secret.
test("import refuses a raw symlink-then-.. exclude path that resolves to a declared secret, touching nothing of it", (t) => {
  const { root, source, target, state } = scenario(t, { branch: true, recipe: null });

  // <source>/info/exclude is the declared secret; <source>/sdir is the directory the link points into
  const secret = path.join(source, "info", "exclude");
  write(secret, "SECRET=1\n");
  fs.mkdirSync(path.join(source, "sdir"));
  write(path.join(source, relativeRecipe), recipeFor({ secret_files: ["info/exclude"] }));
  fs.symlinkSync(path.join(source, "sdir"), path.join(target, ".git", "link"), "dir");
  const raw = `${target}/.git/link/../info/exclude`;
  // the spelling really does name the secret to the OS, and a lexical collapse of it names a different file
  assert.equal(fs.realpathSync.native(raw), secret);
  assert.notEqual(path.resolve(raw), secret);

  const realSpawn = cp.spawnSync;
  t.mock.method(cp, "spawnSync", function (cmd, argv, ...rest) {
    if (cmd === "git" && argv[0] === "-C" && argv[1] === target && argv.slice(2).join(" ") === "rev-parse --git-path info/exclude") {
      return { status: 0, stdout: Buffer.from(`${raw}\n`), stderr: Buffer.alloc(0) };
    }
    return realSpawn.call(this, cmd, argv, ...rest);
  });

  // every fs call that is handed the secret, by name or by what the OS resolves the name to
  const originals = {
    realpath: fs.realpathSync.native.bind(fs),
    lstat: fs.lstatSync,
    stat: fs.statSync,
  };
  const names = (p) => {
    if (typeof p !== "string") return false;
    if (p === secret || p === raw) return true;
    try {
      return originals.realpath(p) === secret;
    } catch {
      return false;
    }
  };
  const touched = [];
  const watch = (owner, name, label) => {
    const original = owner[name];
    t.mock.method(owner, name, function (p, ...rest) {
      if (names(p)) touched.push(`${label}(${p})`);
      return original.call(this, p, ...rest);
    });
  };
  for (const name of ["lstatSync", "statSync", "openSync", "readFileSync", "readlinkSync", "accessSync", "existsSync", "readSync"]) {
    watch(fs, name, name);
  }
  watch(fs.realpathSync, "native", "realpathSync.native");
  const realpath = fs.realpathSync;
  t.mock.method(fs, "realpathSync", Object.assign(function (p, ...rest) {
    if (names(p)) touched.push(`realpathSync(${p})`);
    return realpath.call(this, p, ...rest);
  }, { native: fs.realpathSync.native }));

  let output = "";
  const sink = { write: (chunk) => { output += chunk; } };
  const code = importEnvironment({
    argv: [target, "--from", source],
    stdout: sink,
    stderr: sink,
    env: { ...process.env, REVIEW_TRACKER_STATE_DIR: state },
  });

  assert.equal(code, 1, output);
  assert.ok(output.includes(path.join(source, "info")), `the refusal names the source path: ${output}`);
  assert.ok(output.includes(`${target}/.git/info`) || output.includes(path.join(source, "info", "exclude")) || output.includes(raw), `the refusal names the exclude path: ${output}`);
  assert.deepEqual(touched, [], "an fs call was handed the secret");
  assert.equal(fs.readFileSync(secret, "utf8"), "SECRET=1\n");
  assert.equal(fs.existsSync(path.join(target, relativeRecipe)), false);
});

test("import refuses a target exclude in the source without resolving the secret file", (t) => {
  const { source, target, state } = scenario(t, { branch: true, recipe: null });

  const secret = path.join(source, "private", "exclude");
  write(secret, "SECRET=1\n");
  write(path.join(source, relativeRecipe), recipeFor({
    secret_files: ["private/exclude"],
  }));
  const info = path.join(target, ".git", "info");
  fs.rmSync(info, { recursive: true });
  fs.symlinkSync(path.dirname(secret), info);

  const native = fs.realpathSync.native;
  const resolutions = [];
  const spy = t.mock.method(fs.realpathSync, "native", function (file, ...args) {
    const resolved = native.call(this, file, ...args);
    if (resolved === secret) resolutions.push(file);
    return resolved;
  });
  let code, output;
  try {
    ({ code, output } = runInProcess({ target, source, state, env: { ...process.env, REVIEW_TRACKER_STATE_DIR: state } }));
  } finally {
    spy.mock.restore();
  }

  assert.equal(code, 1, output);
  assert.match(output, /the git exclude file of the target .* lies inside the source/);
  assert.deepEqual(resolutions, [], "the importer resolved the declared source secret");
});

// ---- staging failures that must not publish the recipe or lose bytes ------------------------

test("a failed exclude update leaves no imported recipe", (t) => {
  const { source, target, state } = scenario(t);

  const exclude = path.join(target, ".git", "info", "exclude");
  fs.rmSync(exclude, { force: true });
  fs.mkdirSync(exclude, { recursive: true });

  const run = cp.spawnSync(process.execPath, [cli, target, "--from", source], {
    encoding: "utf8",
    env: { ...process.env, REVIEW_TRACKER_STATE_DIR: state },
  });

  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.equal(fs.existsSync(path.join(target, relativeRecipe)), false, run.stderr);
});

test("a failed staging open preserves another writer's file", (t) => {
  const files = new Map();
  t.mock.method(fs, "writeFileSync", (file) => {
    // This writer's open was interrupted before creation. Another writer
    // installs its file at the staging path before cleanup can run.
    files.set(file, "other writer");
    throw Object.assign(new Error("interrupted open"), { code: "EINTR" });
  });
  t.mock.method(fs, "unlinkSync", (file) => files.delete(file));

  assert.throws(() => applyExcludePlan({
    file: "/fixture/info/exclude",
    existing: Buffer.alloc(0),
    mode: null,
    content: Buffer.from("/.spec-ralph/\n"),
  }), { code: "EINTR" });

  assert.deepEqual([...files.values()], ["other writer"]);
});

test("a replacement staging symlink cannot change a source file", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".exclude-import-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = path.join(root, "source");
  const target = path.join(root, "target");
  fs.mkdirSync(source);
  fs.mkdirSync(target);
  const secret = path.join(source, "credential");
  const exclude = path.join(target, "exclude");
  const original = Buffer.from("source fixture bytes\n");
  const existing = Buffer.from("# original exclude\n");
  fs.writeFileSync(secret, original);
  fs.writeFileSync(exclude, existing);

  const writeFileSync = fs.writeFileSync;
  t.mock.method(fs, "writeFileSync", (file, data, options) => {
    const result = writeFileSync(file, data, options);
    if (typeof file === "string" && path.dirname(file) === target &&
        file !== exclude && options?.flag === "wx") {
      fs.unlinkSync(file);
      fs.symlinkSync(secret, file);
    }
    return result;
  });

  try {
    applyExcludePlan({
      file: exclude,
      existing,
      mode: null,
      content: Buffer.from("# original exclude\n/.spec-ralph/\n"),
    });
  } catch {
    // A refusal is acceptable. The source bytes must survive either outcome.
  }
  assert.deepEqual(fs.readFileSync(secret), original);
});

test("an exclude staging collision preserves the other writer's file", (t) => {
  const { root, source, target, state } = scenario(t);

  const exclude = path.join(target, ".git", "info", "exclude");
  write(exclude, "/local-only/\n");
  const before = fs.readFileSync(exclude);
  const otherBytes = Buffer.from("another writer's data\n");
  const writeFileSync = fs.writeFileSync;
  let collision;
  t.mock.method(fs, "writeFileSync", (file, data, options) => {
    if (typeof file === "string" && path.dirname(file) === path.dirname(exclude) &&
        file !== exclude && options?.flag === "wx" && collision === undefined) {
      collision = file;
      writeFileSync(file, otherBytes, { flag: "wx" });
    }
    return writeFileSync(file, data, options);
  });

  const sink = { write() {} };
  let code;
  try {
    code = importEnvironment({
      argv: [target, "--from", source],
      stdout: sink,
      stderr: sink,
      env: { REVIEW_TRACKER_STATE_DIR: state },
    });
  } finally {
    t.mock.restoreAll();
  }

  assert.ok(collision, "the exclude staging write encountered the collision");
  assert.equal(code, 1);
  assert.equal(fs.existsSync(path.join(target, relativeRecipe)), false);
  assert.deepEqual(fs.readFileSync(exclude), before);
  assert.equal(fs.existsSync(collision), true, "the other writer's file must survive");
  assert.deepEqual(fs.readFileSync(collision), otherBytes);
});

test("an exclude read error cannot refuse after publishing the recipe", (t) => {
  const { root, source, target, state } = scenario(t);

  const final = path.join(target, relativeRecipe);
  const exclude = path.join(target, ".git", "info", "exclude");
  const before = Buffer.from("/local-only/\n");
  fs.writeFileSync(exclude, before);

  let reads = 0;
  let published = false;
  const read = fs.readFileSync;
  const link = fs.linkSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (file === exclude && ++reads > 1) {
      throw Object.assign(new Error("exclude read failed"), { code: "EIO" });
    }
    return read(file, ...args);
  });
  t.mock.method(fs, "linkSync", (from, to) => {
    link(from, to);
    if (to === final) published = true;
  });

  const sink = { write() {} };
  let code;
  try {
    code = importEnvironment({
      argv: [target, "--from", source],
      stdout: sink,
      stderr: sink,
      env: { REVIEW_TRACKER_STATE_DIR: state },
    });
  } finally {
    t.mock.restoreAll();
  }

  if (code === 0) {
    assert.equal(fs.existsSync(final), true);
    assert.match(fs.readFileSync(exclude, "utf8"), /^\/\.spec-ralph\/$/m);
  } else {
    assert.equal(code, 1);
    assert.equal(fs.existsSync(final), false);
    assert.deepEqual(fs.readFileSync(exclude), before);
    assert.equal(published, false, "the refused import exposed the recipe");
  }
});

test("an exclude read error refuses import and preserves the existing files", (t) => {
  const { target, source, state } = scenario(t);

  const exclude = path.join(target, ".git", "info", "exclude");
  const before = Buffer.from("/local-only/\n");
  fs.writeFileSync(exclude, before);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (file === exclude) throw Object.assign(new Error("read failed"), { code: "EIO" });
    return read(file, ...args);
  });

  const sink = { write() {} };
  let code;
  try {
    code = importEnvironment({
      argv: [target, "--from", source],
      stdout: sink,
      stderr: sink,
      env: { REVIEW_TRACKER_STATE_DIR: state },
    });
  } finally {
    t.mock.restoreAll();
  }

  assert.deepEqual({
    code,
    recipeExists: fs.existsSync(path.join(target, relativeRecipe)),
    exclude: fs.readFileSync(exclude),
  }, { code: 1, recipeExists: false, exclude: before });
});

// ---- accepted shapes -------------------------------------------------------------------------

test("import accepts a target exclude distinct from the file a declared secret reaches", (t) => {
  const { root, source, target, state } = scenario(t, { branch: true, recipe: null });

  const exclude = path.join(target, ".git", "info", "exclude");
  const secret = `${exclude}\\`;
  fs.writeFileSync(exclude, "# target exclude\n");
  fs.writeFileSync(secret, "SECRET=1\n");
  fs.symlinkSync(secret, path.join(source, "secret-link"));
  write(
    path.join(source, relativeRecipe),
    JSON.stringify(recipeFor({ secret_files: ["secret-link"] })),
  );
  assert.notEqual(fs.statSync(exclude).ino, fs.statSync(secret).ino);

  const result = cp.spawnSync(process.execPath, [cli, target, "--from", source], {
    encoding: "utf8",
    env: childEnv({ REVIEW_TRACKER_STATE_DIR: state }),
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.ok(fs.existsSync(path.join(target, relativeRecipe)));
  assert.equal(fs.readFileSync(secret, "utf8"), "SECRET=1\n");
});

function identitySetup(t, { nested }) {
  const { source, target, state } = scenario(t, { nested, branch: true });
  const env = childEnv({ REVIEW_TRACKER_STATE_DIR: state });
  const run = () => cp.spawnSync(process.execPath, [cli, target, "--from", source], { encoding: "utf8", env });
  return { source, target, run };
}

test("a nested target with its own .git/info still imports and keeps its own exclude", (t) => {
  const { source, target, run } = identitySetup(t, { nested: true });
  const sourceExclude = path.join(source, ".git", "info", "exclude");
  fs.writeFileSync(sourceExclude, "# source exclude\n");
  const result = run();
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.equal(fs.readFileSync(sourceExclude, "utf8"), "# source exclude\n");
  assert.match(fs.readFileSync(path.join(target, ".git", "info", "exclude"), "utf8"), /\/\.spec-ralph\/\n$/);
});

test("a target exclude hard-linked to the source's exclude is refused", (t) => {
  const { source, target, run } = identitySetup(t, { nested: false });
  const sourceExclude = path.join(source, ".git", "info", "exclude");
  const targetExclude = path.join(target, ".git", "info", "exclude");
  fs.writeFileSync(sourceExclude, "# source exclude\n");
  fs.rmSync(targetExclude, { force: true });
  fs.linkSync(sourceExclude, targetExclude);
  const result = run();
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.equal(fs.readFileSync(sourceExclude, "utf8"), "# source exclude\n");
  assert.equal(fs.existsSync(path.join(target, relativeRecipe)), false);
});

test("a target whose info directory is the source's, with no exclude file yet, is refused", (t) => {
  const { source, target, run } = identitySetup(t, { nested: false });
  const sourceInfo = path.join(source, ".git", "info");
  fs.rmSync(path.join(sourceInfo, "exclude"), { force: true });
  const targetInfo = path.join(target, ".git", "info");
  fs.rmSync(targetInfo, { recursive: true });
  fs.symlinkSync(sourceInfo, targetInfo);
  const result = run();
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.equal(fs.existsSync(path.join(sourceInfo, "exclude")), false);
  assert.equal(fs.existsSync(path.join(target, relativeRecipe)), false);
});
