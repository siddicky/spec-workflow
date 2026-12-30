import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { environmentReceipt } from "../bin/check-delta.mjs";
import { PROC_TAG_ENV } from "../companions/_shared/process-tree.mjs";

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

/** Left out of a run's environment: the harness's own addresses, and PYTHONDONTWRITEBYTECODE, which lanes set, merges do not and no result depends on. */
export const LEFT_OUT = Object.freeze(["PORT", "SPEC_RALPH_PORT", "SPEC_RALPH_QA_DIR", "SPEC_RALPH_CHANGED_FILES", "SPEC_RALPH_WS", "TMPDIR", "TMP", "TEMP", PROC_TAG_ENV,
  "PYTHONDONTWRITEBYTECODE"]);

const ROOT_DEPENDENCY_FILES = ["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "Cargo.lock", "go.sum", "uv.lock", "poetry.lock",
  "requirements.txt", ".tool-versions", ".node-version"];
const exists = (file) => fs.statSync(file, { throwIfNoEntry: false }) !== undefined;

// `environmentReceipt` leaves out a file at the root that it cannot read and gives null for one below, as for a file that is not there.
function dependencyState(dir, pathEnv, setup) {
  const { dependencies, fingerprint } = environmentReceipt(dir, pathEnv, setup);
  const unread = [...ROOT_DEPENDENCY_FILES, ...Object.keys(dependencies)].find((file) => !dependencies[file] && exists(path.join(dir, file)));
  if (unread || !dependencies.traversal_complete) throw new Error(`not every dependency file was read: ${unread ?? "too many"}`);
  return fingerprint;
}

function environmentOf(worktrees, setup, { env, shell, reportPath }) {
  const variables = Object.entries(env).filter(([name]) => !LEFT_OUT.includes(name)).sort()
    .map(([name, value]) => [name, reportPath ? value.replaceAll(reportPath, "") : value]);
  const changedFiles = env.SPEC_RALPH_CHANGED_FILES === undefined ? null : sha256(fs.readFileSync(env.SPEC_RALPH_CHANGED_FILES));
  return sha256(JSON.stringify([worktrees.map((dir) => dependencyState(dir, env.PATH, setup)), variables, changedFiles, shell, Boolean(reportPath)]));
}

function worktreesBelow(dir) {
  if (!exists(dir)) return [];
  if (exists(path.join(dir, ".git"))) return [dir];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory()) throw new Error(`${path.join(dir, entry.name)} is in no worktree`);
    return worktreesBelow(path.join(dir, entry.name));
  });
}

/**
 * The function that `runCheck` calls right before it starts a command, with the complete environment variables and the shell of the process,
 * and with `reportPath`, where the harness asked for a report of its own. It gives what the run is stored with: its name (entries that share
 * the run carry the same one), its stage, the files and the environment it starts with, and the time. The environment is a digest over
 * everything the process is started with but `LEFT_OUT`, and null when a part of it cannot be read. A command can reach every worktree
 * below SPEC_RALPH_WS, so those count as well.
 */
export const launchIdentity = (stage, setup = []) => ({ cwd, ...launch }) => {
  const [dir, root] = [path.resolve(cwd), launch.env.SPEC_RALPH_WS && path.resolve(launch.env.SPEC_RALPH_WS)];
  const own = dir === root ? [] : [dir];
  const others = root ? orNull(() => worktreesBelow(root).filter((worktree) => worktree !== dir)) : [];
  const files = {
    ...(own.length && filesOf(dir)),
    ...(root && { siblings: others && Object.fromEntries(others.map((worktree) => [path.relative(root, worktree), filesOf(worktree)])) }),
  };
  const environment_fingerprint = others && orNull(() => environmentOf([...own, ...others], setup, launch));
  return { run: crypto.randomUUID(), stage, files, environment_fingerprint, started_at: new Date().toISOString() };
};

/** What `launchIdentity` said of a finished run, with its duration. Empty for a run that was not asked for it, and when no command ran. */
export const recordOf = ({ run, stage, started_at, duration_ms, files, environment_fingerprint }) =>
  (run ? { run, stage, started_at, duration_ms, files, environment_fingerprint } : {});

/** The row of a finished run: its duration stays only beside the rest of its record. */
export const recordedRow = ({ duration_ms, ...row }) => ({ ...row, ...recordOf({ ...row, duration_ms }) });

/** The row of a finished setup command, which has no record: its duration stays only when the build has the test lifecycle on. */
export const setupRow = (run, testLifecycle) => (testLifecycle ? run : recordedRow(run));
