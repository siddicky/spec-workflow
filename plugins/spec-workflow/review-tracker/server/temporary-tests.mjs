import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** A stored test that could not be put in place; the message says why. */
export class NotPlaced extends Error {}

const runGit = (dir, args) => spawnSync("git", ["-C", dir, "--literal-pathspecs", ...args], { encoding: "utf8" });
// check-ignore refuses --literal-pathspecs; "./" keeps a leading ":" of a file name from being read as pathspec magic
const isIgnored = (dir, file) => spawnSync("git", ["-C", dir, "check-ignore", "-q", "--", `./${file}`]).status === 0;
const isTracked = (dir, commit, file) => runGit(dir, ["cat-file", "-e", `${commit}:${file}`]).status === 0;

/**
 * Where the repo-relative path `rel` lies in the checkout `dir`, or why nothing may be written there.
 * @returns {{abs: string} | {problem: string}}
 */
export function pathIn(dir, rel) {
  if (rel.includes("\0") || rel.split("/").some((part) => ["", ".", ".."].includes(part)))
    return { problem: `FILE ${JSON.stringify(rel)} is not a plain path relative to the repo root` };
  const abs = path.join(dir, rel);
  let parent = path.dirname(abs);
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  let real;
  let root;
  try {
    real = fs.realpathSync(parent);
    root = fs.realpathSync(dir);
  } catch (e) {
    return { problem: `FILE ${rel} cannot be resolved: ${e.message}` };
  }
  if (real !== root && !real.startsWith(root + path.sep)) return { problem: `FILE ${rel} resolves outside the worktree (a symlinked directory)` };
  return { abs };
}

/** pathIn for a stored test, which has no place behind a symbolic link either: the file there is another one than the path names. */
function ownPathIn(dir, file) {
  const found = pathIn(dir, file);
  if (found.problem) return found;
  for (let folder = path.dirname(file); folder !== "."; folder = path.dirname(folder)) {
    if (fs.lstatSync(path.join(dir, folder), { throwIfNoEntry: false })?.isSymbolicLink()) return { problem: `FILE ${file} lies behind the symbolic link ${folder}` };
  }
  return found;
}

/** The stored bytes of a test. Throws NotPlaced when they are gone or no longer have the digest they were stored with. */
export function storedBytes({ file, content_file, content_sha256 }) {
  let bytes;
  try {
    bytes = fs.readFileSync(content_file);
  } catch (e) {
    throw new NotPlaced(`the stored test ${file} cannot be read (${e.code})`);
  }
  if (crypto.createHash("sha256").update(bytes).digest("hex") !== content_sha256) throw new NotPlaced(`the stored test ${file} no longer has the sha256 it was stored with`);
  return bytes;
}

function targetOf(dir, { file }) {
  const { abs, problem } = ownPathIn(dir, file);
  if (problem) throw new NotPlaced(problem);
  if (isTracked(dir, "HEAD", file)) throw new NotPlaced(`${file} is a tracked file of this commit, so the stored test cannot be put there`);
  if (isIgnored(dir, file)) throw new NotPlaced(`${file} is ignored by git, so a copy left there would not be noticed`);
  return abs;
}

/**
 * Writes the stored bytes of each test (`{file, content_file, content_sha256}`) to its path in the checkout `dir`. Throws NotPlaced, with
 * nothing written, when one of them cannot be put there, such as over a tracked file.
 */
export function place(dir, tests) {
  const files = tests.map((test) => ({ abs: targetOf(dir, test), bytes: storedBytes(test) }));
  for (const { abs, bytes } of files) {
    fs.rmSync(abs, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, bytes);
  }
}

function removeEmptyFolders(dir, folder) {
  for (let empty = folder; empty !== dir; empty = path.dirname(empty)) {
    try {
      fs.rmdirSync(empty);
    } catch {
      return;
    }
  }
}

/**
 * Removes whatever lies at the paths of the tests in the checkout `dir`, also from the index, and nothing at a path that `place` refuses.
 * @returns the tests at whose path something was
 */
export function takeOut(dir, tests) {
  return tests.filter(({ file }) => {
    const { abs, problem } = ownPathIn(dir, file);
    if (problem || isTracked(dir, "HEAD", file) || isIgnored(dir, file)) return false;
    runGit(dir, ["rm", "-r", "-q", "-f", "--cached", "--ignore-unmatch", "--", file]);
    const isThere = fs.lstatSync(abs, { throwIfNoEntry: false }) !== undefined;
    fs.rmSync(abs, { recursive: true, force: true });
    if (isThere) removeEmptyFolders(dir, path.dirname(abs));
    return isThere;
  });
}

/** What `use` returns while the stored test is in place in `dir`. It is taken out again also when `use` throws. */
export async function whilePlaced(dir, test, use) {
  try {
    place(dir, [test]);
    return await use();
  } finally {
    takeOut(dir, [test]);
  }
}

/** The tests whose path no file of `commit` has: only these paths are taken. */
export const takingTheirPath = (repo, commit, tests) => tests.filter(({ file }) => !isTracked(repo, commit, file));

const HOLDERS = ["log", "--full-history", "--format=%H"];

/**
 * The first commit after `from`, up to `to`, that has a file at the path of one of the tests, also when a later one removes it.
 * @returns {{commit: string, test: object} | null}
 */
export function commitWithTest(repo, from, to, tests) {
  for (const test of takingTheirPath(repo, from, tests)) {
    const { status, stdout, stderr } = runGit(repo, [...HOLDERS, `${from}..${to}`, "--", test.file]);
    if (status !== 0) throw new Error(`git log ${from}..${to} in ${repo}: ${stderr.trim()}`);
    const commit = stdout.trim().split("\n").at(-1);
    if (commit) return { commit, test };
  }
  return null;
}

/** The text as one word of a shell command. */
export const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * Adds the `reference-transaction` hook to the lane's hooks: git refuses to move a branch of the worktree's repository to a commit that has
 * one of `tests` in its history since `from`. In any other repository the hook does nothing.
 */
export function refuseCommitsWith(hooksDir, { worktree, from, tests }) {
  if (!tests.length) return;
  const commonDir = fs.realpathSync(path.resolve(worktree, runGit(worktree, ["rev-parse", "--git-common-dir"]).stdout.trim()));
  const script = `#!/bin/sh
[ "$1" = prepared ] || exit 0
common=$(cd "$(git rev-parse --git-common-dir 2>/dev/null)" 2>/dev/null && pwd -P)
[ "$common" = ${quoted(commonDir)} ] || exit 0
while read -r old new ref; do
  for file in ${tests.map(({ file }) => quoted(file)).join(" ")}; do
    if [ -n "$(git --literal-pathspecs ${HOLDERS.join(" ")} "${from}..$new" -- "$file" 2>/dev/null)" ]; then
      echo "spec-ralph: refused, because this commit or one before it has $file, the path of a reviewer's stored test. No commit may hold it: run git rm --cached \\"$file\\" and commit without it. A test you want to keep needs another path." >&2
      exit 1
    fi
  done
done
`;
  fs.writeFileSync(path.join(hooksDir, "reference-transaction"), script, { mode: 0o755 });
}
