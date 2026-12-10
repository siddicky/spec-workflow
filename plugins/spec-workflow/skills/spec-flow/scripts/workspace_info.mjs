#!/usr/bin/env node
// Read-only workspace check for spec-flow: is <path> (default: the cwd) inside a workspace of several repos, which repos
// it has, and what its state.json says (open builds, the repos they hold, plan reviews). Without a marker it reports the
// git toplevel and the sibling directories that are git repos, so spec-flow can offer to make a workspace of them.
// Usage: node workspace_info.mjs [path] [--plan <plan.md>]   (--plan adds the plan's ## Repos and whether any is held)
import fs from "node:fs";
import path from "node:path";
import { spawnSync, execFile } from "node:child_process";
import { findWorkspace, readMarker, workspaceRepos, readState, nestedRepos, MARKER } from "../../../review-tracker/server/workspace.mjs";
import { planRepos } from "../../../review-tracker/server/impl.mjs";

const args = process.argv.slice(2);
const pi = args.indexOf("--plan");
const plan = pi >= 0 ? path.resolve(args[pi + 1]) : null;
const start = path.resolve(args.find((a, i) => !a.startsWith("--") && (pi < 0 || i !== pi + 1)) ?? (plan ? path.dirname(plan) : process.cwd()));
const gitTop = (dir) => {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
};
const isOpen = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8")).status === "open";
  } catch {
    return false;
  }
};

const root = findWorkspace(start);
const out = {};
if (!root) {
  const top = gitTop(start);
  const parent = path.dirname(top ?? start);
  let siblings = [];
  try {
    siblings = fs
      .readdirSync(parent, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && fs.existsSync(path.join(parent, e.name, ".git")))
      .map((e) => e.name);
  } catch {}
  Object.assign(out, {
    workspace: null,
    git_toplevel: top,
    // where a marker would go if the operator wants a workspace: the directory holding this repo and its siblings
    candidate_root: siblings.length > 1 ? parent : null,
    sibling_repos: siblings,
    marker_hint: siblings.length > 1 ? `${path.join(parent, MARKER)}: {"id": "${path.basename(parent)}"}` : null,
  });
} else {
  let repos = {};
  const problems = [];
  try {
    repos = workspaceRepos(root);
  } catch (err) {
    problems.push(err.message);
  }
  const st = readState(root);
  const claims = Object.fromEntries(Object.entries(st.claims).filter(([, c]) => isOpen(c.tracker) || !fs.existsSync(c.tracker)));
  Object.assign(out, {
    workspace: root,
    id: (() => {
      try {
        return readMarker(root).id;
      } catch {
        return null;
      }
    })(),
    inside_repo: (() => {
      const top = gitTop(start);
      return top && top !== root ? (Object.entries(repos).find(([, p]) => p === fs.realpathSync(top))?.[0] ?? top) : null;
    })(),
    repos,
    open_builds: Object.entries(st.builds)
      .filter(([, b]) => b.status === "open" && isOpen(b.tracker))
      .map(([id, b]) => ({ run_id: id, slug: b.slug, plan_path: b.plan_path, repos: Object.keys(b.repos ?? {}), wave: b.wave })),
    claims,
    open_reviews: Object.entries(st.reviews)
      .filter(([, r]) => r.status === "open" && isOpen(r.tracker))
      .map(([id, r]) => ({ run_id: id, name: r.name, base_dir: r.base_dir })),
    problems,
  });
}
if (plan) {
  const text = fs.readFileSync(plan, "utf8");
  const pr = planRepos(text);
  out.plan = { path: plan, multi_repo: pr !== null, repos: pr?.aliases ?? [], problems: pr?.problems ?? [] };
  if (pr && out.workspace) {
    out.plan.unknown = pr.aliases.filter((a) => !Object.hasOwn(out.repos, a));
    out.plan.held = pr.aliases.filter((a) => out.claims[a]).map((a) => ({ alias: a, run_id: out.claims[a].run_id, slug: out.claims[a].slug }));
    out.plan.nested = nestedRepos(Object.fromEntries(pr.aliases.filter((a) => out.repos[a]).map((a) => [a, out.repos[a]])));
    // one git status per repo, run at once; the aliases keep the plan's order
    const known = pr.aliases.filter((a) => out.repos[a]);
    const changed = await Promise.all(known.map((a) => new Promise((resolve, reject) =>
      execFile("git", ["-C", out.repos[a], "status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }, (err, stdout) => {
        // a git that exits non-zero still has its output read, as before; a git that cannot start is an error
        if (err && typeof err.code !== "number") reject(err);
        else resolve(stdout.trim() !== "");
      }))));
    out.plan.dirty = known.filter((_, i) => changed[i]);
  } else if (pr) out.plan.problems = [...out.plan.problems, `the plan declares "## Repos" but no ${MARKER} is above ${start}`];
}
console.log(JSON.stringify(out, null, 1));
