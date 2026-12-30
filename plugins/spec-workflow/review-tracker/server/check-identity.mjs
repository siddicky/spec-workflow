import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const GIT_MAX_BUFFER = 256 * 1024 * 1024;
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

function gitOutput(dir, args) {
  const r = spawnSync("git", ["--no-optional-locks", "-C", dir, ...args], { maxBuffer: GIT_MAX_BUFFER });
  if (r.error || r.status !== 0) throw r.error ?? new Error(r.stderr.toString().trim());
  return r.stdout.toString("latin1");
}
const pathsOf = (dir, args) => gitOutput(dir, args).split("\0").filter(Boolean).sort();

const orNull = (read) => {
  try {
    return read();
  } catch {
    return null;
  }
};

function contentOf(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return "absent";
  if (st.isSymbolicLink()) return `link ${sha256(fs.readlinkSync(file, { encoding: "buffer" }))}`;
  if (st.isFile()) return `${st.mode & 0o111 ? "executable" : "file"} ${sha256(fs.readFileSync(file))}`;
  const nested = filesOf(file.toString());
  if (!nested.tree || !nested.loose) throw new Error(`${file} has no content that can be compared`);
  return `repo ${nested.tree} ${nested.loose}`;
}

function sizeOf(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return "absent";
  return st.isDirectory() ? "directory" : st.size;
}

function treeOf(dir) {
  const [prefix, tree] = gitOutput(dir, ["rev-parse", "--show-prefix", "HEAD^{tree}"]).split("\n");
  if (prefix) throw new Error(`${dir} is not the root of a worktree`);
  return tree;
}

function looseOf(dir) {
  const at = (rel) => Buffer.concat([Buffer.from(dir + path.sep), Buffer.from(rel, "latin1")]);
  const changed = pathsOf(dir, ["diff", "--name-only", "--no-renames", "--no-ext-diff", "--ignore-submodules=none", "-z", "HEAD"]);
  const untracked = pathsOf(dir, ["ls-files", "--others", "--exclude-standard", "-z"]);
  const ignored = pathsOf(dir, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"]);
  return sha256(JSON.stringify([
    [...changed, ...untracked].map((rel) => [rel, contentOf(at(rel))]),
    ignored.map((rel) => [rel, sizeOf(at(rel))]),
  ]));
}

/**
 * Which files the worktree at `dir` holds: `tree` is the tree of its HEAD, `loose` a digest over every changed and untracked file with
 * its content and every ignored file with its path and size. Null stands for a part that could not be read. For the report only.
 * @returns {{tree: string|null, loose: string|null}}
 */
export function filesOf(dir) {
  const tree = orNull(() => treeOf(dir));
  return { tree, loose: tree && orNull(() => looseOf(dir)) };
}

/** What a run in `dir` that starts now is stored with. `run` is its name: entries that share the run carry the same one. */
export const identityOf = (stage, dir, files = filesOf(dir)) => ({ run: crypto.randomUUID(), stage, files, started_at: new Date().toISOString() });

/** The row of a check with its duration and its `identity`: neither is stored without an identity, or when no command ran. */
export const withIdentity = ({ duration_ms, ...row }, identity) =>
  (identity && Number.isInteger(duration_ms) ? { ...row, duration_ms, ...identity } : row);
