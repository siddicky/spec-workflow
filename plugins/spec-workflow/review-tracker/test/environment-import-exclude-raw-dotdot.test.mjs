import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importEnvironment } from "../bin/import-environment.mjs";
import { RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

// Real git collapses ".." before the importer sees it, so this delivers the raw, uncollapsed spelling by answering the one
// `rev-parse --git-path info/exclude` query of the target itself: <target>/.git/<link>/../info/exclude, where <link> is a symlink
// into a directory of the source. The OS resolves that spelling to <source>/info/exclude, a declared secret.
test("import refuses a raw symlink-then-.. exclude path that resolves to a declared secret, touching nothing of it", (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".exclude-raw-dotdot-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  // <source>/info/exclude is the declared secret; <source>/sdir is the directory the link points into
  const secret = path.join(source, "info", "exclude");
  write(secret, "SECRET=1\n");
  fs.mkdirSync(path.join(source, "sdir"));
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor({ secret_files: ["info/exclude"] }));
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
  assert.equal(fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)), false);
});
