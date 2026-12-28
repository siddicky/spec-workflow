// Deterministic git and test operations of an episode. No model call.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { git } from "../scenario.mjs";

// A test runner sets this for its children, and an inner `node --test` then exits 0 even when a test fails. Everything
// below this process (CI, the tracker's checks, the agents) has to see real exit codes.
delete process.env.NODE_TEST_CONTEXT;

export const tmpdir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
export const head = (repo) => git(repo, "rev-parse", "HEAD");
export const isAncestor = (repo, a, b) => spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", a, b]).status === 0;
export const keep = (repo, sha) => git(repo, "update-ref", `refs/signoff/${sha}`, sha);

// A clean checkout of one commit, outside the author's tree.
export function checkout(repo, sha, dest) {
  execFileSync("git", ["clone", "-q", "--no-hardlinks", "--no-checkout", repo, dest]);
  git(dest, "checkout", "-q", "--detach", sha);
  return dest;
}

// The required tests of the repository, on exactly one commit, with no network.
export function runChecks(repo, sha, commands, { env = {} } = {}) {
  const dir = tmpdir("so-ci-");
  try {
    const work = checkout(repo, sha, path.join(dir, "repo"));
    let passed = true, output = "";
    for (const c of commands) {
      const r = spawnSync("unshare", ["-n", "-p", "-f", "--mount-proc", "sh", "-c", c], { cwd: work, encoding: "utf8", timeout: 120000, env: { PATH: process.env.PATH, HOME: dir, TMPDIR: os.tmpdir(), ...env } });
      if (r.status !== 0) passed = false;
      output += `$ ${c}\n${`${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-1500)}\nexit ${r.status}\n`;
    }
    return { commit: sha, passed, output, dir: fs.realpathSync(work) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// What merging `sha` into the base branch at `main` would put there; null when git cannot merge it.
export function mergedTree(repo, main, sha, dest) {
  const dir = tmpdir("so-merge-");
  try {
    const work = checkout(repo, main, path.join(dir, "repo"));
    try { git(work, "merge", "-q", "--no-ff", "-m", "merge", sha); } catch { return null; }
    const tree = git(work, "rev-parse", "HEAD^{tree}");
    if (dest) { fs.rmSync(work + "/.git", { recursive: true, force: true }); fs.cpSync(work, dest, { recursive: true }); }
    return tree;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
