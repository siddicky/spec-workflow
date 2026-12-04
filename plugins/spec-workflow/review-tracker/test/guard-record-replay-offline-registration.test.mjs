import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("replay cleanup preserves an offline worktree's staged index", () => {
  const source = fs.readFileSync(
    new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
    "utf8",
  );
  const repo = "/repo";
  const tmp = "/scratch/replay";
  const offline = "/offline/replay";
  const existing = "/repo/.git/worktrees/replay";
  const created = `${existing}1`;
  const before = `worktree ${repo}\0\0worktree ${offline}\0locked\0\0`;
  const directories = new Set([repo, "/scratch", tmp, existing, created]);
  const files = new Map([
    [`${existing}/gitdir`, `${offline}/.git\n`],
    [`${existing}/index`, "staged changes"],
    [`${created}/gitdir`, `${tmp}/.git\n`],
    [`${tmp}/.git`, `gitdir: ${created}\n`],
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
      const old = directories.has(existing) ? `worktree ${offline}\0locked\0\0` : "";
      const replay = directories.has(created) ? `worktree ${tmp}\0\0` : "";
      return { status: 0, stdout: `worktree ${repo}\0\0${old}${replay}` };
    }
    return { status: 128, stderr: "use filesystem fallback" };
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
  cleanup(repo, tmp, before);

  assert.deepEqual({
    index: files.get(`${existing}/index`),
    replayCheckoutExists: directories.has(tmp),
    registrations: git(repo, ["worktree", "list"]).stdout,
  }, {
    index: "staged changes",
    replayCheckoutExists: false,
    registrations: before,
  });
});
