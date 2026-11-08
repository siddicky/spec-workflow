// OS-level read-only for lane CLIs whose own read-only switch leaks.
//
// Measured on this machine (2026-11-07):
// - grok 1.0.77 with --deny Write --deny Edit blocks its edit tools, `touch`, redirects and `rm`,
//   but runs `git commit` and `python3 -c "open(...,'w')"`.
// - muse exec --disable-write ran `touch`, `echo > file` and a python write, then reported them
//   as refused.
// codex has its own seatbelt sandbox and is not wrapped (nesting sandboxes is not tested).
//
// On macOS the CLI runs under sandbox-exec: every file write is denied except to temp directories
// and the CLI's own state directories, and the repo's work tree and git common dir are denied even
// when they sit under a temp directory (a linked worktree's objects and refs live in the main repo).
// A CLI with its own nested sandbox (muse) must turn that off: sandbox_apply fails when nested.
// Elsewhere a warning is printed and the run goes on unwrapped.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

// Returns { profile, paths } or null when no sandbox applies. stateDirs: directories under $HOME
// the CLI writes its own sessions, logs and caches to.
export function readOnlySandbox(cwd, label, stateDirs = []) {
  if (process.env.COMPANION_NO_SANDBOX === "1" || process.env.GROK_COMPANION_NO_SANDBOX === "1") return null;
  if (process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec")) {
    process.stderr.write(`${label}: WARNING no OS sandbox on this platform; read-only rests on the CLI's own switch, which lets shell writes through\n`);
    return null;
  }
  const paths = new Set();
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  if (top.status === 0 && top.stdout.trim()) {
    paths.add(real(top.stdout.trim()));
    const common = spawnSync("git", ["rev-parse", "--git-common-dir"], { cwd, encoding: "utf8" });
    if (common.status === 0 && common.stdout.trim()) paths.add(real(path.resolve(cwd, common.stdout.trim())));
  } else {
    paths.add(real(cwd));
  }
  const list = [...paths].filter(Boolean);
  if (!list.length) return null;
  const sub = (p) => `(subpath ${JSON.stringify(p)})`;
  const writable = new Set(["/private/tmp", "/private/var/folders", real(os.tmpdir()), ...stateDirs.map((d) => path.join(os.homedir(), d))].filter(Boolean));
  for (const d of stateDirs) fs.mkdirSync(path.join(os.homedir(), d), { recursive: true });
  const profile = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${[...writable].map(sub).join(" ")} (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/") (regex #"^/dev/ttys"))`,
    // last match wins: the repo stays read-only even when it sits under a temp directory
    `(deny file-write* ${list.map(sub).join(" ")})`,
  ].join("");
  return { profile, paths: list };
}

// [bin, argv] to spawn: the CLI itself, or the CLI under sandbox-exec.
export function sandboxedSpawn(bin, args, { readOnly, cwd, label, stateDirs = [] }) {
  const sb = readOnly ? readOnlySandbox(cwd, label, stateDirs) : null;
  if (!sb) return [bin, args];
  process.stderr.write(`${label}: sandbox denies writes under ${sb.paths.join(", ")} and everywhere outside temp and the CLI's state\n`);
  return ["/usr/bin/sandbox-exec", ["-p", sb.profile, bin, ...args]];
}
