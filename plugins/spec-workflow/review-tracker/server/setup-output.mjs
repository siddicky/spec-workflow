// The output of an environment recipe's `setup_cmds` in a worktree, observed where the tracker runs them: the gitignored files
// listed after setup that were not listed before it. A deployment snapshot copies exactly these (see orbstack.mjs snapshot),
// and no other ignored file of the worktree (a tool's cache, a stray local file, a secret).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SKIPPED_PARTS = [".git", ".spec-ralph", "review-run"];
const RECORD = "spec-ralph-setup-output.json";
const git = (dir, args) => execFileSync("git", ["-C", dir, ...args], { maxBuffer: 1024 * 1024 * 1024 });

// The gitignored files of a worktree, every one listed (never collapsed to its directory), so a directory that held an
// ignored file before setup still shows what setup added to it.
export function ignoredFiles(dir) {
  return new Set(git(dir, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard"]).toString().split("\0").filter(Boolean));
}

// The ignored files listed after setup (`after`) that were not listed before it (`before`, taken once the secret files were
// in place), less every path under a `secret_files` entry, `.git`, `.spec-ralph` or `review-run`. Sorted repo-relative paths.
export function setupOutputOf(before, after, secretFiles = []) {
  const secrets = (secretFiles ?? []).map((name) => String(name).replace(/\/+$/, ""));
  return [...after].filter((name) => !before.has(name)
    && !secrets.some((s) => name === s || name.startsWith(s + "/"))
    && !name.split("/").some((part) => SKIPPED_PARTS.includes(part))).sort();
}

// Where a worktree's setup output is recorded: a file of its own Git directory, so it is never part of the tree or a snapshot.
const recordFile = (dir) => path.resolve(dir, git(dir, ["rev-parse", "--git-path", RECORD]).toString().trim());

// Record what setup produced in `dir` (paths only). A failure to write is ignored: the snapshot then observes setup itself.
export function recordSetupOutput(dir, paths) {
  try {
    const file = recordFile(dir);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ paths }) + "\n", { mode: 0o600 });
    fs.renameSync(temp, file);
  } catch { /* unrecorded */ }
}

// The recorded setup output of `dir`, or null when none was recorded there.
export function recordedSetupOutput(dir) {
  try {
    const paths = JSON.parse(fs.readFileSync(recordFile(dir), "utf8")).paths;
    return Array.isArray(paths) && paths.every((p) => typeof p === "string") ? paths : null;
  } catch { return null; }
}

// Run `run` (the setup commands) in each worktree of `trees` ([{dir, secretFiles}]) and record what it produced there, even
// when it throws (what a failed setup left is what the worktree holds). -> run's result
export async function observingSetup(trees, run) {
  const before = trees.map((t) => { try { return ignoredFiles(t.dir); } catch { return null; } });
  try { return await run(); }
  finally {
    trees.forEach((t, k) => {
      if (!before[k]) return;
      try { recordSetupOutput(t.dir, setupOutputOf(before[k], ignoredFiles(t.dir), t.secretFiles)); } catch { /* unrecorded */ }
    });
  }
}
