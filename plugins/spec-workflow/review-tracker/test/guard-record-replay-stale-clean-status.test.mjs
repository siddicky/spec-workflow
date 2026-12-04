import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("cleanup preserves ignored data at an unverified registered path", () => {
  const source = fs.readFileSync(
    new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
    "utf8",
  );
  const repo = "/repo";
  const original = "/scratch/replay";
  const moved = "/archive/replay";
  const entry = "/repo/.git/worktrees/replay";
  const notes = `${original}/notes.txt`;
  const before = "worktree /repo\0\0";
  const directories = new Set([original, moved, entry]);
  const files = new Map([
    [`${entry}/gitdir`, `${original}/.git\n`],
    [`${moved}/.git`, `gitdir: ${entry}\n`],
    [notes, "unsaved work"],
  ]);

  const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  const filesystem = {
    realpathSync: (name) => name,
    statSync(name) {
      if (!directories.has(name)) throw missing();
      return { isDirectory: () => true };
    },
    readdirSync(directory) {
      return [...directories, ...files.keys()]
        .filter((name) => path.dirname(name) === directory)
        .map((name) => path.basename(name));
    },
    readFileSync(name) {
      if (!files.has(name)) throw missing();
      return files.get(name);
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
    // The replacement matches the index and notes.txt is ignored.
    // --untracked-files=all still omits ignored files.
    if (args.includes("status")) return { status: 0, stdout: "" };
    if (args[0] === "rev-parse") return { status: 0, stdout: ".git\n" };
    if (args[1] === "list") {
      const replay = directories.has(entry) ? `worktree ${original}\0\0` : "";
      return { status: 0, stdout: before + replay };
    }
    if (args[1] === "unlock") return { status: 0, stdout: "" };
    return { status: 128, stderr: "missing backlink" };
  }

  const snapshotHelpers = source.slice(
    source.indexOf("const snapshotPaths ="),
    source.indexOf("// The replay of a counterexample"),
  );
  const cleanupSource = source.slice(
    source.indexOf("const firstLine ="),
    source.indexOf("// The states of the first counterexample"),
  );
  const loadCleanup = new Function(
    "fs", "path", "git", "errText",
    `${snapshotHelpers}\n${cleanupSource}\nreturn cleanupReplayWorktree;`,
  );
  const cleanup = loadCleanup(filesystem, path, git, (error) => error.message);
  cleanup(repo, original, before);

  assert.equal(files.get(notes), "unsaved work");
});
