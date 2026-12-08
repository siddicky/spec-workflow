// The output of an environment recipe's `setup_cmds` in a worktree, observed where the tracker runs them: the gitignored files
// the worktree holds that setup produced, whether in the last run (added or rewritten by it) or an earlier one in the same
// worktree (see observingSetup). A deployment snapshot copies exactly these (see orbstack.mjs snapshot), and no other
// ignored file of the worktree (a tool's cache, a stray local file, a secret).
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

// The record of `dir` as written, {paths, baseline, complete}, or null when none (or none readable) was written there.
// `paths` is the setup output the worktree holds; `baseline` the ignored files listed before an unfinished run of setup began
// (kept until a run completes); `complete` is false while a run of setup is in progress or after one was interrupted.
function readRecord(dir) {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(dir), "utf8"));
    const strings = (v) => Array.isArray(v) && v.every((p) => typeof p === "string");
    if (!strings(r.paths)) return null;
    return { paths: r.paths, baseline: strings(r.baseline) ? r.baseline : null, complete: r.complete === true };
  } catch { return null; }
}

function writeRecord(dir, record) {
  try {
    const file = recordFile(dir);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(record) + "\n", { mode: 0o600 });
    fs.renameSync(temp, file);
  } catch { /* unrecorded */ }
}

// Record what setup produced in `dir` (paths only). A failure to write is ignored: the snapshot then observes setup itself.
export function recordSetupOutput(dir, paths) {
  writeRecord(dir, { paths, complete: true });
}

// The recorded setup output of `dir`, or null when none was recorded there or the last run of setup there did not finish
// (the snapshot then observes setup itself rather than trust a partial list).
export function recordedSetupOutput(dir) {
  const r = readRecord(dir);
  return r && r.complete ? r.paths : null;
}

// A file's identity and last change ("" when it cannot be read), compared before and after a run of setup.
function stampOf(dir, name) {
  try {
    const st = fs.lstatSync(path.join(dir, name), { bigint: true });
    return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch { return ""; }
}
const stampsOf = (dir, names) => new Map([...names].map((name) => [name, stampOf(dir, name)]));

// Run `run` (the setup commands) in each worktree of `trees` ([{dir, secretFiles}]) and record the setup output the worktree
// holds afterwards, even when `run` throws (what a failed setup left is what the worktree holds). The record describes the
// worktree's setup output as it stands, not the difference the last run made: a rerun in the same worktree (a retried or
// interrupted first iteration) finds setup's earlier output already present, so the earlier record's paths that are still
// present are kept and joined with what this run added or rewrote (an ignored file listed before the run whose inode,
// size or times changed during it, as when `npm ci` replaces node_modules, is setup output too). Before running, the
// record is marked incomplete and carries the baseline of the first unfinished run, so output of a run interrupted before
// it could record is still attributed to setup by the next run; a record not marked complete is never trusted by a snapshot.
// -> run's result
export async function observingSetup(trees, run) {
  const prior = trees.map((t) => {
    try {
      const before = ignoredFiles(t.dir);
      const stamps = stampsOf(t.dir, before);
      const earlier = readRecord(t.dir);
      const baseline = earlier && !earlier.complete && earlier.baseline ? earlier.baseline : [...before].sort();
      const kept = earlier?.paths ?? [];
      writeRecord(t.dir, { paths: kept, baseline, complete: false });
      return { baseline: new Set(baseline), kept, stamps };
    } catch { return null; }
  });
  try { return await run(); }
  finally {
    trees.forEach((t, k) => {
      if (!prior[k]) return;
      try {
        const after = ignoredFiles(t.dir);
        const touched = new Set([...prior[k].stamps].filter(([name, stamp]) => after.has(name) && stampOf(t.dir, name) !== stamp).map(([name]) => name));
        const added = setupOutputOf(new Set([...prior[k].baseline].filter((name) => !touched.has(name))), after, t.secretFiles);
        const kept = setupOutputOf(new Set(), new Set(prior[k].kept.filter((p) => after.has(p))), t.secretFiles);
        recordSetupOutput(t.dir, [...new Set([...kept, ...added])].sort());
      } catch { /* unrecorded */ }
    });
  }
}
