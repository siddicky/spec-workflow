// Moves a lane off its worktrees: every tree that holds the lane's branch is detached where it stands, without Git running in
// it, and the branch goes back to the recorded head. Commits that the branch drops are kept under a backup ref first.
import fs from "node:fs";
import path from "node:path";

export const LIST_BOUND = 1000;
export const LIST_TIMEOUT_MS = 10_000;
// the launch arguments that only a try of the lane itself takes: a rerun of its checks runs in the worktree that it left
export const RETRY_FLAGS = ["--next-worktree", "--recorded-head", "--dropped-ref", "--after-interrupt", "--assignment"];
export const ASSIGNMENT_FILE = "assignment";

const readText = (file) => {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
};

export function realPath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    const parent = path.dirname(p);
    return parent === p ? p : path.join(realPath(parent), path.basename(p));
  }
}

function bounded(list, what) {
  if (list.length > LIST_BOUND) throw new Error(`more than ${LIST_BOUND} ${what}: no ref was changed`);
  return list;
}

// Git lists a worktree in the middle of a rebase or a bisect as detached; these files of its own folder still name the branch.
const namesBranch = (folder, branch) =>
  ["rebase-merge", "rebase-apply"].some((dir) => readText(path.join(folder, dir, "head-name")) === `refs/heads/${branch}`) ||
  readText(path.join(folder, "BISECT_START")) === branch;

// A rebase or bisect left behind would take the branch back when somebody continues it.
function dropUnfinishedRuns(folder) {
  for (const name of fs.readdirSync(folder)) {
    if (name === "rebase-merge" || name === "rebase-apply" || name.startsWith("BISECT_")) fs.rmSync(path.join(folder, name), { recursive: true, force: true });
  }
}

function holdersOf({ git, repo, branch }) {
  const records = bounded(git(repo, ["worktree", "list", "--porcelain", "-z"], [0], { timeout: LIST_TIMEOUT_MS }).out.split("\0\0").filter(Boolean), "worktrees")
    .map((record) => record.split("\0"));
  const common = path.resolve(repo, git(repo, ["rev-parse", "--git-common-dir"]).out);
  const linked = path.join(common, "worktrees");
  const names = fs.existsSync(linked) ? bounded(fs.readdirSync(linked), `worktree folders in ${linked}`) : [];
  const folders = new Map(names.flatMap((name) => {
    const folder = path.join(linked, name);
    const gitdir = readText(path.join(folder, "gitdir"));
    return gitdir ? [[realPath(path.dirname(path.resolve(folder, gitdir))), folder]] : [];
  }));
  return records.flatMap((fields, i) => {
    const dir = realPath(fields.find((field) => field.startsWith("worktree ")).slice("worktree ".length));
    const folder = i === 0 ? common : folders.get(dir);
    const holds = fields.includes(`branch refs/heads/${branch}`) || (folder !== undefined && namesBranch(folder, branch));
    return holds ? [{ dir, folder, main: i === 0 }] : [];
  });
}

/**
 * `git(cwd, args, ok, options)` answers `{ status, out }` and throws on an exit status outside `ok`.
 * Refuses, before it changes anything, when a tree outside `worktreesDir` holds the branch.
 */
export function moveLane({ git, repo, branch, recordedHead, droppedRef, worktreesDir }) {
  const ref = `refs/heads/${branch}`;
  const tipNow = () => git(repo, ["rev-parse", "-q", "--verify", `${ref}^{commit}`], [0, 1]).out;
  const inside = `${realPath(worktreesDir)}${path.sep}`;
  const holders = holdersOf({ git, repo, branch });
  const foreign = holders.find(({ dir, folder, main }) => main || !folder || !dir.startsWith(inside));
  if (foreign) throw new Error(`${foreign.dir} holds the branch ${branch} and is not a worktree of this build: check out something else there, then reset_lane and assign the lane again`);
  const tip = tipNow();
  if (!tip) return;
  for (const { folder } of holders) {
    dropUnfinishedRuns(folder);
    git(repo, [`--git-dir=${folder}`, "update-ref", "--no-deref", "HEAD", tip]);
  }
  const latest = tipNow();
  if (latest === recordedHead) return;
  git(repo, ["update-ref", droppedRef, latest, ""]);
  git(repo, ["update-ref", ref, recordedHead, latest]);
}
