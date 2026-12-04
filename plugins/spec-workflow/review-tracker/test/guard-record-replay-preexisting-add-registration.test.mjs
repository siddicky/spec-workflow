import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("a refused replay add preserves the pre-existing worktree index", () => {
  const source = fs.readFileSync(
    new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url), "utf8",
  );
  const repo = "/repo";
  const tmp = "/scratch/guard-replay-abc123";
  const admin = "/repo/.git/worktrees/guard-replay-abc123";
  const directories = new Map([[admin, 10]]);
  const files = new Map([
    [path.join(admin, "gitdir"), tmp + "/.git\n"],
    [path.join(admin, "index"), "staged work"],
    [path.join(admin, "locked"), "offline"],
  ]);
  const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  const stat = (p) => {
    if (!directories.has(p)) throw missing();
    return {
      dev: 1, ino: directories.get(p), birthtimeMs: 1,
      isDirectory: () => true, isSymbolicLink: () => false,
    };
  };
  const filesystem = {
    mkdtempSync() { directories.set(tmp, 20); return tmp; },
    lstatSync: stat,
    statSync: stat,
    realpathSync: (p) => p,
    existsSync: (p) => directories.has(p) || files.has(p),
    readFileSync(p) { if (!files.has(p)) throw missing(); return files.get(p); },
    readdirSync(p) {
      return [...directories.keys()].filter((d) => path.dirname(d) === p).map((d) => path.basename(d));
    },
    rmSync(p) {
      directories.delete(p);
      for (const f of files.keys()) if (f === p || f.startsWith(p + "/")) files.delete(f);
    },
  };
  const git = (_repo, args) => {
    if (args[0] === "rev-parse") return { status: 0, stdout: ".git\n" };
    if (args[1] === "list") {
      const linked = directories.has(admin) ? `worktree ${tmp}\0locked offline\0\0` : "";
      return { status: 0, stdout: `worktree ${repo}\0\0${linked}` };
    }
    return { status: 128, stderr: "worktree already registered and locked" };
  };
  const body = source.slice(
    source.indexOf("// ---- the counterexample: its replay and its review ----"),
    source.indexOf("// The states of the first counterexample"),
  );
  const load = new Function("fs", "path", "os", "git", "spawnSync", "list", "obj", "errText",
    body + "\nreturn replayCounterexample;");
  const replay = load(filesystem, path, { tmpdir: () => "/scratch" }, git,
    () => assert.fail("replay ran after add was refused"),
    (v) => Array.isArray(v) ? v : [], (v) => v, (err) => err.message);

  const result = replay({ argv: ["fixture"] }, { repos: [{ path: repo, build_head: "bound" }] });
  assert.equal(result.verdict, "inconclusive");
  assert.deepEqual({
    index: files.get(path.join(admin, "index")),
    lock: files.get(path.join(admin, "locked")),
    tempDirectory: directories.has(tmp),
  }, { index: "staged work", lock: "offline", tempDirectory: false });
});
