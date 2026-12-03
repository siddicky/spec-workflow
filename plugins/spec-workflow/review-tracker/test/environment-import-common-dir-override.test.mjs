import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importEnvironment } from "../bin/import-environment.mjs";

test("import refuses an exclude update inside a linked source's common Git directory", (t) => {
  const root = process.cwd();
  const target = path.join(root, "target");
  const source = path.join(root, "source");
  const common = path.join(root, "git-common");
  const sourceGit = path.join(common, "worktrees", "source");
  const sourceRecipe = path.join(source, ".spec-ralph", "environment.json");
  const targetDir = path.join(target, ".spec-ralph");
  const targetRecipe = path.join(targetDir, "environment.json");
  const targetExclude = path.join(common, "target-info", "exclude");
  const files = new Map([
    [sourceRecipe, '{"base_branch":"main"}'],
    [targetExclude, "# original\n"],
  ]);
  const absent = new Set([targetDir, targetRecipe]);
  const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  const ids = new Map();

  t.mock.method(fs.realpathSync, "native", (file) => file);
  t.mock.method(fs, "existsSync", () => false);
  t.mock.method(fs, "lstatSync", (file) => {
    if (absent.has(file)) throw missing();
    return {
      isDirectory: () => !files.has(file),
      isFile: () => files.has(file),
      isSymbolicLink: () => false,
      nlink: 1,
      mode: 0o644,
    };
  });
  t.mock.method(fs, "readFileSync", (file) => Buffer.from(files.get(file)));
  t.mock.method(fs, "accessSync", () => {});
  t.mock.method(fs, "readlinkSync", (file) => {
    if (absent.has(file) || file.endsWith(".tmp")) throw missing();
    throw Object.assign(new Error("regular entry"), { code: "EINVAL" });
  });
  t.mock.method(fs, "statSync", (file) => {
    if (!ids.has(file)) ids.set(file, ids.size + 1);
    return { dev: 1, ino: ids.get(file) };
  });
  t.mock.method(cp, "spawnSync", (_cmd, [_c, dir, op, ...args]) => {
    const fromSource = dir === source;
    const targetGit = path.join(target, ".git");
    if (op === "ls-files" || op === "check-ignore") return { status: 1 };
    const values = {
      "--git-dir": fromSource ? sourceGit : targetGit,
      "--git-common-dir": fromSource ? common : targetGit,
      HEAD: path.join(sourceGit, "HEAD"),
      // Git resolves this query from GIT_OBJECT_DIRECTORY when it is set.
      objects: path.join(root, "object-store", "objects"),
      "info/exclude": fromSource ? path.join(common, "info", "exclude") : targetExclude,
    };
    const value = op === "rev-parse" ? values[args.at(-1)]
      : op === "rev-list" ? "1".repeat(40)
      : op === "symbolic-ref" ? (args.includes("--short") ? "feature" : "refs/heads/feature")
      : undefined;
    assert.ok(value, [dir, op, ...args].join(" "));
    return { status: 0, stdout: Buffer.from(value + "\n") };
  });
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "writeFileSync", (file, bytes) => files.set(file, bytes.toString()));
  t.mock.method(fs, "linkSync", (from, to) => files.set(to, files.get(from)));
  t.mock.method(fs, "unlinkSync", (file) => files.delete(file));
  t.mock.method(fs, "renameSync", (from, to) => {
    files.set(to, files.get(from));
    files.delete(from);
  });

  const status = importEnvironment({
    argv: [target, "--from", source],
    stdout: { write() {} },
    stderr: { write() {} },
    env: { REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
  });

  assert.deepEqual(
    { status, exclude: files.get(targetExclude), hasRecipe: files.has(targetRecipe) },
    { status: 1, exclude: "# original\n", hasRecipe: false },
  );
});
