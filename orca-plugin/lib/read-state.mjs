// Pure reads (no writes, no MCP calls): a project root -> the board. File layout from
// plugins/spec-workflow/skills/spec-flow/SKILL.md sections 1 and 2.
import fs from "node:fs";
import path from "node:path";
import { deriveStage, summarizeBuild, summarizeReview } from "./stage.mjs";

export const MARKER = ".spec-workspace.json";

const readText = (p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
const readJson = (p) => {
  const t = readText(p);
  if (t == null) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
};
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

// Nearest directory at or above `dir` holding .spec-workspace.json, else null.
export function findWorkspace(dir) {
  let d = real(dir);
  for (;;) {
    if (fs.existsSync(path.join(d, MARKER))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

// The roots one board covers: the workspace (if any) and the focused repo.
export function resolveRoots(worktreePath) {
  const repo = real(worktreePath);
  const workspace = findWorkspace(repo);
  return { repo, workspace, root: workspace ?? repo };
}

function listSlugs(specsDir) {
  let names;
  try {
    names = fs.readdirSync(specsDir);
  } catch {
    return [];
  }
  const slugs = new Set();
  for (const n of names) {
    if (!n.endsWith(".md")) continue;
    const base = n.slice(0, -3).replace(/\.(trace|plan|known-issues)$/, "");
    slugs.add(base);
  }
  return [...slugs].sort();
}

// Where this slug's review tracker can be: a workspace keeps one per plan under .spec-ralph/reviews/<slug>/; a repo
// (and a workspace before 0.6) keeps the one review-run/ at its root, which may belong to another slug.
function reviewTrackerPaths(scope, base, slug) {
  const rootRun = path.join(base, "review-run", "tracker.json");
  return scope === "workspace" ? [path.join(base, ".spec-ralph", "reviews", slug, "review-run", "tracker.json"), rootRun] : [rootRun];
}
function reviewFor(scope, base, slug, planPath) {
  for (const p of reviewTrackerPaths(scope, base, slug)) {
    const t = readJson(p);
    if (!t || t.kind === "implement") continue;
    if (t.name === `${slug}-plan` || (t.artifact_path && real(t.artifact_path) === real(planPath))) return { path: p, tracker: t };
  }
  return null;
}

// The newest build of this slug: the repo's own tracker, or (workspace) the newest state.json entry's tracker.
function buildTrackerPath(scope, base, slug) {
  if (scope !== "workspace") {
    const p = path.join(base, ".spec-ralph", "tracker.json");
    const t = readJson(p);
    return t && t.kind === "implement" && t.slug === slug ? p : null;
  }
  const st = readJson(path.join(base, ".spec-ralph", "state.json"));
  const entries = Object.values(st?.builds ?? {}).filter((b) => b.slug === slug && b.tracker);
  entries.sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
  return entries.at(-1)?.tracker ?? null;
}

// Every file the board depends on: watched by the worker.
export function watchTargets(worktreePath) {
  const { repo, workspace } = resolveRoots(worktreePath);
  const dirs = [];
  const files = [];
  for (const [scope, base] of scopes(repo, workspace)) {
    dirs.push(path.join(base, ".claude", "specs"));
    if (scope === "workspace") {
      files.push(path.join(base, ".spec-ralph", "state.json"), path.join(base, "review-run", "tracker.json"));
      for (const slug of listSlugs(path.join(base, ".claude", "specs"))) {
        files.push(...reviewTrackerPaths(scope, base, slug));
        const b = buildTrackerPath(scope, base, slug);
        if (b) files.push(b);
      }
    } else {
      files.push(path.join(base, "review-run", "tracker.json"), path.join(base, ".spec-ralph", "tracker.json"));
    }
  }
  return { dirs, files };
}

function scopes(repo, workspace) {
  const out = [];
  if (workspace) out.push(["workspace", workspace]);
  if (!workspace || repo !== workspace) out.push(["repo", repo]);
  return out;
}

// A cheap fingerprint of everything the board reads: mtimes and sizes.
export function signature(worktreePath) {
  const { dirs, files } = watchTargets(worktreePath);
  const parts = [];
  const stat = (p) => {
    try {
      const s = fs.statSync(p);
      parts.push(`${p}:${s.mtimeMs}:${s.size}`);
    } catch {
      parts.push(`${p}:-`);
    }
  };
  for (const d of dirs) {
    stat(d);
    let names = [];
    try {
      names = fs.readdirSync(d);
    } catch {}
    for (const n of names.sort()) stat(path.join(d, n));
  }
  for (const f of files) stat(f);
  return parts.join("|");
}

function slugEntry(scope, base, slug) {
  const dir = path.join(base, ".claude", "specs");
  const paths = {
    trace: path.join(dir, `${slug}.trace.md`),
    spec: path.join(dir, `${slug}.md`),
    plan: path.join(dir, `${slug}.plan.md`),
    knownIssues: path.join(dir, `${slug}.known-issues.md`),
  };
  const files = Object.fromEntries(Object.entries(paths).map(([k, p]) => [k, readText(p)]));
  const found = reviewFor(scope, base, slug, paths.plan);
  const reviewTracker = found?.tracker ?? null;
  const buildPath = buildTrackerPath(scope, base, slug);
  const buildTracker = buildPath ? readJson(buildPath) : null;
  const review = summarizeReview(reviewTracker);
  const build = summarizeBuild(buildTracker);
  const row = deriveStage({ slug, paths, files, review, build, workspaceRoot: scope === "workspace" ? base : null });
  return { row: { ...row, scope, base, paths }, review, build, trackers: { review: found?.path ?? null, build: buildPath } };
}

// The board for the focused worktree.
export function readBoard(worktreePath) {
  const { repo, workspace, root } = resolveRoots(worktreePath);
  const rows = [];
  for (const [scope, base] of scopes(repo, workspace)) {
    for (const slug of listSlugs(path.join(base, ".claude", "specs"))) rows.push(slugEntry(scope, base, slug).row);
  }
  let claims = {};
  if (workspace) claims = readJson(path.join(workspace, ".spec-ralph", "state.json"))?.claims ?? {};
  return { root, repo, workspace, claims, rows };
}

// One run in full: {slug, scope, kind: review|build}.
export function readRun(worktreePath, { slug, scope, kind }) {
  const { repo, workspace } = resolveRoots(worktreePath);
  const base = scope === "workspace" ? workspace : repo;
  if (!base) return null;
  const e = slugEntry(scope, base, slug);
  if (kind === "review") return e.review;
  if (kind === "build") return e.build;
  if (kind === "issues") return { kind: "issues", slug, path: e.row.paths.knownIssues, issues: e.row.known_issues };
  return null;
}
