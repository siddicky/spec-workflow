import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("cleanup finds the replay checkout in a sibling of its vacant original path", () => {
  const source = fs.readFileSync(
    new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
    "utf8",
  );
  const repo = "/repo";
  const original = "/scratch/replay";
  const moved = "/scratch/moved";
  const entry = "/repo/.git/worktrees/replay";
  const before = `worktree ${repo}\0\0`;
  const directories = new Set([repo, "/scratch", moved, entry]);
  const files = new Map([
    [`${entry}/gitdir`, `${original}/.git\n`],
    [`${moved}/.git`, `gitdir: ${entry}\n`],
  ]);
  const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  const filesystem = {
    realpathSync(name) {
      if (!directories.has(name)) throw missing();
      return name;
    },
    statSync(name) {
      if (!directories.has(name)) throw missing();
      return { isDirectory: () => true };
    },
    readFileSync(name) {
      if (!files.has(name)) throw missing();
      return files.get(name);
    },
    readdirSync(directory) {
      return [...directories, ...files.keys()]
        .filter((name) => path.dirname(name) === directory)
        .map((name) => path.basename(name));
    },
    existsSync: (name) => directories.has(name) || files.has(name),
    rmSync(name) {
      directories.delete(name);
      for (const file of files.keys()) {
        if (file.startsWith(`${name}/`)) files.delete(file);
      }
    },
  };

  function git(_cwd, args) {
    if (args[0] === "rev-parse") return { status: 0, stdout: ".git\n" };
    if (args[1] === "list") {
      const replay = directories.has(entry) ? `worktree ${original}\0\0` : "";
      return { status: 0, stdout: before + replay };
    }
    return { status: 128, stderr: "registered path is missing" };
  }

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
  const cleanup = loadCleanup(filesystem, path, git, (error) => error.message);
  cleanup(repo, original, before);

  assert.equal(directories.has(moved), false, "the temporary checkout is gone");
  assert.equal(git(repo, ["worktree", "list"]).stdout, before);
});
