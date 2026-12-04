import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const source = fs.readFileSync(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
  "utf8",
);
const helpers = source.slice(
  source.indexOf("const snapshotPaths ="),
  source.indexOf("// The replay of a counterexample"),
);
const implementation = source.slice(
  source.indexOf("const firstLine ="),
  source.indexOf("// The states of the first counterexample"),
);
const loadCleanup = new Function(
  "fs", "path", "git", "errText",
  `${helpers}\n${implementation}\nreturn cleanupReplayWorktree;`,
);

const repo = "/repo";
const checkout = "/scratch/replay";
const creation = { dev: 1, ino: 7, birthtimeMs: 1 };

function afterUnregisteredAdd(ino, children) {
  const directories = new Map([[checkout, children]]);
  const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  const stat = (name) => {
    if (!directories.has(name)) throw missing();
    return {
      dev: creation.dev, ino, birthtimeMs: creation.birthtimeMs,
      isDirectory: () => true,
      isSymbolicLink: () => false,
    };
  };
  const filesystem = {
    realpathSync: (name) => name,
    lstatSync: stat,
    statSync: stat,
    readFileSync() { throw missing(); },
    readdirSync(name) { return directories.get(name) ?? []; },
    existsSync: (name) => directories.has(name),
    rmdirSync(name) {
      if (directories.get(name)?.length) throw new Error("directory not empty");
      directories.delete(name);
    },
    rmSync(name) { directories.delete(name); },
  };
  const before = `worktree ${repo}\0\0`;
  const git = (_cwd, args) => ({
    status: 0,
    stdout: args[0] === "rev-parse" ? ".git\n" : before,
  });
  const cleanup = loadCleanup(filesystem, path, git, (error) => error.message);
  cleanup(repo, checkout, before, {
    creation, entry: null, worktreesBefore: [],
  });
  return directories.has(checkout);
}

test("cleanup preserves an unrelated empty replacement at the replay path", () => {
  assert.equal(afterUnregisteredAdd(9, []), true);
});

test("cleanup removes its own incomplete checkout after an unregistered add", () => {
  assert.equal(afterUnregisteredAdd(creation.ino, ["partial.txt"]), false);
});
