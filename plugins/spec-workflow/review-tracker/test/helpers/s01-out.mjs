// R-out: a fresh artifact directory for an AC test that writes logs, seeds, counterexamples, tapes or mutant results.
//   const dir = s01Out("AC-2", { t });
// creates `mkdtemp(<RT_S01_OUT or os.tmpdir()>/s01-<ac>-)` (never reused, always empty) and prints one TAP diagnostic line
//   S01-OUT <ac> <absolute dir> <git rev-parse HEAD> <clean|dirty>
// where the last field is `git status --porcelain --untracked-files=no` at the time of the run: dirty when a tracked file differs
// from HEAD. The git questions are asked in `cwd` (default: the process's working directory), the checkout the test runs in.
// Outside a git checkout (a deployment snapshot has no .git) both fields are `no-git`; the AC-10 receipt never accepts such a line.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const NO_GIT = "no-git";

// git's answer in `cwd`, or null when it has none (not a checkout, no commit yet, git missing)
function git(cwd, args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX|OBJECT_DIRECTORY)$/.test(k)) delete env[k];
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
}

// { head, state } of the checkout `cwd` is inside: the HEAD commit and clean|dirty, or no-git in both
export function checkoutState(cwd = process.cwd()) {
  const head = git(cwd, ["rev-parse", "HEAD"])?.trim();
  const status = git(cwd, ["status", "--porcelain", "--untracked-files=no"]);
  if (!head || status === null) return { head: NO_GIT, state: NO_GIT };
  return { head, state: status.trim() === "" ? "clean" : "dirty" };
}

const used = new Set();

// Creates the directory, prints the line (through `t.diagnostic` inside a test, else as a `# ` comment on stdout) and returns the
// directory. Options: t (a test context), cwd (where to ask git), base (the parent directory, default RT_S01_OUT or os.tmpdir()).
export function s01Out(ac, { t, cwd = process.cwd(), base = process.env.RT_S01_OUT || os.tmpdir() } = {}) {
  if (typeof ac !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(ac)) throw new Error(`s01Out: ${JSON.stringify(ac)} is not an AC name such as AC-2`);
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(base), `s01-${ac}-`)));
  if (used.has(dir) || fs.readdirSync(dir).length) throw new Error(`s01Out: ${dir} was reused or is not empty`);
  used.add(dir);
  const { head, state } = checkoutState(cwd);
  const line = `S01-OUT ${ac} ${dir} ${head} ${state}`;
  if (t && typeof t.diagnostic === "function") t.diagnostic(line);
  else process.stdout.write(`# ${line}\n`);
  return dir;
}
