import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { environmentReceipt } from "../bin/check-delta.mjs";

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

const HANDED_FILE_LIST = "SPEC_RALPH_CHANGED_FILES";
const OWN_ADDRESS = new Set(["PORT", "SPEC_RALPH_PORT", "SPEC_RALPH_QA_DIR", "SPEC_RALPH_WS"]);

const handedInputs = (extraEnv) => Object.entries(extraEnv).filter(([name]) => !OWN_ADDRESS.has(name)).sort()
  .map(([name, value]) => [name, name === HANDED_FILE_LIST ? sha256(fs.readFileSync(value)) : value]);

function environmentOf(worktrees, { setup, pathEnv, extraEnv, pipefail }) {
  const receipts = worktrees.map((dir) => environmentReceipt(dir, pathEnv, setup));
  if (!receipts.every(({ dependencies }) => dependencies.traversal_complete)) throw new Error("not every dependency file was read");
  return sha256(JSON.stringify([receipts.map(({ fingerprint }) => fingerprint), pipefail, handedInputs(extraEnv)]));
}

function worktreesBelow(dir) {
  if (!fs.existsSync(dir)) return [];
  if (fs.existsSync(path.join(dir, ".git"))) return [dir];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory()) throw new Error(`${path.join(dir, entry.name)} is in no worktree`);
    return worktreesBelow(path.join(dir, entry.name));
  });
}

/**
 * The function that `runCheck` calls as it starts a command, with the options the command is started with. It gives what the run is stored
 * with: its name (entries that share the run carry the same one), its stage, the files and the environment it starts with, and the time. The
 * environment is null when a part of it cannot be read. A command can reach every worktree below SPEC_RALPH_WS, so those count as well.
 */
export const launchIdentity = (stage, setup = []) => ({ cwd, pathEnv, extraEnv = {}, pipefail = false }) => {
  const [dir, root] = [path.resolve(cwd), extraEnv.SPEC_RALPH_WS && path.resolve(extraEnv.SPEC_RALPH_WS)];
  const own = dir === root ? [] : [dir];
  const others = root ? orNull(() => worktreesBelow(root).filter((worktree) => worktree !== dir)) : [];
  const files = {
    ...(own.length && filesOf(dir)),
    ...(root && { siblings: others && Object.fromEntries(others.map((worktree) => [path.relative(root, worktree), filesOf(worktree)])) }),
  };
  const environment_fingerprint = others && orNull(() => environmentOf([...own, ...others], { setup, pathEnv, extraEnv, pipefail }));
  return { run: crypto.randomUUID(), stage, files, environment_fingerprint, started_at: new Date().toISOString() };
};

/** What `launchIdentity` said of a finished run, with its duration. Empty for a run that was not asked for it, and when no command ran. */
export const recordOf = ({ run, stage, started_at, duration_ms, files, environment_fingerprint }) =>
  (run ? { run, stage, started_at, duration_ms, files, environment_fingerprint } : {});

/** The row of a finished run: its duration stays only beside the rest of its record. */
export const recordedRow = ({ duration_ms, ...row }) => ({ ...row, ...recordOf({ ...row, duration_ms }) });
