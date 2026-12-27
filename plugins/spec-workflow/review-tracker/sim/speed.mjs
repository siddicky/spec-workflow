// Two thirds of the git processes a tracker call starts ask what cannot change: the git directory of a repository, the type of an
// object named by its full hash, whether one full hash is an ancestor of another. In a simulation each is asked once per world.
// Only answers that succeeded are kept, so a missing repository or object is asked again. Everything else reaches git.
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const SHA = /^[0-9a-f]{40}$/;
export function immutable(args) {
  const a = args[0] === "-C" ? args.slice(2) : args;
  if (a[0] === "rev-parse") {
    const rest = a.slice(1).filter((x) => x !== "--path-format=absolute");
    if (rest.length === 1 && ["--git-dir", "--git-common-dir"].includes(rest[0])) return true;
    return rest.length === 3 && rest[0] === "-q" && rest[1] === "--verify" && /^[0-9a-f]{40}\^\{commit\}$/.test(rest[2]);
  }
  if (a[0] === "cat-file") return a.length === 3 && a[1] === "-t" && SHA.test(a[2]);
  return a[0] === "merge-base" && a[1] === "--is-ancestor" && a.length === 4 && SHA.test(a[2]) && SHA.test(a[3]);
}
const memo = new Map();
export const stats = { asked: 0, kept: 0 };
export const forget = () => memo.clear();
let installed = false;
export function install() {
  if (installed) return;
  installed = true;
  for (const name of ["spawnSync", "execFileSync"]) {
    const real = cp[name];
    cp[name] = function (cmd, args, opts) {
      if (cmd !== "git" || !Array.isArray(args) || opts?.input !== undefined || !immutable(args)) return real.call(this, cmd, args, opts);
      stats.asked++;
      const key = JSON.stringify([name, args, opts?.cwd ?? null, opts?.encoding ?? null, opts?.env?.GIT_DIR ?? null, opts?.env?.GIT_INDEX_FILE ?? null, args[0] === "-C" ? null : process.cwd()]);
      if (memo.has(key)) { stats.kept++; const v = memo.get(key); return typeof v === "string" || Buffer.isBuffer(v) ? v : { ...v, output: [...v.output] }; }
      const r = real.call(this, cmd, args, opts);
      if (name === "execFileSync" || r.status === 0) memo.set(key, r);
      return r;
    };
  }
  syncBuiltinESMExports();
}
