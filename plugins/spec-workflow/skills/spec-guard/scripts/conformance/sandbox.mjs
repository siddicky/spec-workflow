// The replay sandbox (model-conformance plan step 3): one template per run under <os.tmpdir()>/conformance-<random>/template, and
// one copy of it per trace. The template is the probe's: a git repo whose commit S holds src/a.js (function f) and .claude/specs
// with the approved spec demo.md and demo.known-issues.md (KI-1 open); outside/tracker.json names a closed complete build of demo
// at S; the model dir .claude/specs/demo.guards/KI-1 is the checkout fixture plus Coverage.json over f synced at S (uncommitted).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const SLUG = "demo";
export const ENTRY = "KI-1";
export const ROOT_MARKER = ".conformance-root";
export const CHECKOUT_FIXTURE = path.resolve(HERE, "../../../../review-tracker/test/fixtures/tlc/checkout");
export const BLOCKED_FLAG = "blocked.flag";

const A_JS = ["// module a", "// helpers below", "function f() {", "  state.status = 1;", "}", ""].join("\n");
const STALE_FROM = "state.status = 1";
const STALE_TO = "state.status = 2";

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-1 | plan F-011 | a retry after a timeout | two charges | send the same key | open |",
  "",
].join("\n");

const SPEC = "# Spec: demo\n> Status: APPROVED by user on 2026-12-01\n\nBody.\n";

const coverageAt = (S) => ({
  schema_version: 1,
  repos: { repo: { synced: S } },
  items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5] }],
});

const GIT_ENV = {
  GIT_AUTHOR_NAME: "conformance",
  GIT_AUTHOR_EMAIL: "conformance@example.invalid",
  GIT_COMMITTER_NAME: "conformance",
  GIT_COMMITTER_EMAIL: "conformance@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};

function git(cwd, ...args) {
  const env = { ...process.env, ...GIT_ENV };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout.trim();
}

/** A fresh run root `<parent>/conformance-<random>` (real path) holding the marker file the preload requires. */
export function createRunRoot(parent = os.tmpdir()) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(parent, "conformance-")));
  fs.writeFileSync(path.join(root, ROOT_MARKER), "conformance replay root\n");
  return root;
}

export const removeRoot = (root) => fs.rmSync(root, { recursive: true, force: true });

const templateDir = (root) => path.join(root, "template");

/** Builds `<root>/template` once; returns its dir and the build head S. */
export function buildTemplate(root) {
  const dir = templateDir(root);
  const trackerFile = path.join(dir, "outside", "tracker.json");
  if (fs.existsSync(trackerFile)) return { dir, S: JSON.parse(fs.readFileSync(trackerFile, "utf8")).final_head };
  const repo = path.join(dir, "repo");
  const specs = path.join(repo, ".claude", "specs");
  fs.mkdirSync(path.join(dir, "outside"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(specs, { recursive: true });
  fs.writeFileSync(path.join(repo, "src", "a.js"), A_JS);
  fs.writeFileSync(path.join(specs, `${SLUG}.md`), SPEC);
  fs.writeFileSync(path.join(specs, `${SLUG}.known-issues.md`), KI_FILE);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "S");
  const S = git(repo, "rev-parse", "HEAD");
  const modelDir = path.join(specs, `${SLUG}.guards`, ENTRY);
  fs.mkdirSync(modelDir, { recursive: true });
  for (const f of fs.readdirSync(CHECKOUT_FIXTURE)) fs.copyFileSync(path.join(CHECKOUT_FIXTURE, f), path.join(modelDir, f));
  fs.writeFileSync(path.join(modelDir, "Coverage.json"), `${JSON.stringify(coverageAt(S), null, 2)}\n`);
  fs.writeFileSync(trackerFile, JSON.stringify({ kind: "implement", slug: SLUG, status: "closed", outcome: "complete", repo, final_head: S }));
  return { dir, S };
}

/**
 * A copy of the run's template at `<root>/<name>-<random>` for one trace, its tracker rewritten to name the copy's repo (the
 * recorder inspects the repo its tracker names). `applyInputs(outcome)` and `restoreInputs(outcome)` set and undo one recorder's
 * inputs: `blocked` an untracked blocked.flag at the repo root, `stale` a commit changing f (undone by a reverting commit);
 * `pass` and `failed` change no file (the preload's checker substitution reads CONF_OUTCOME).
 */
export function traceSandbox(root, name) {
  const { dir: template, S } = buildTemplate(root);
  const dir = path.join(root, `${name}-${crypto.randomBytes(4).toString("hex")}`);
  fs.cpSync(template, dir, { recursive: true });
  const repo = path.join(dir, "repo");
  const specs = path.join(repo, ".claude", "specs");
  const outside = path.join(dir, "outside");
  const tracker = path.join(outside, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({ kind: "implement", slug: SLUG, status: "closed", outcome: "complete", repo, final_head: S }));
  const tmp = path.join(dir, "tmp");
  const ctl = path.join(dir, "ctl");
  fs.mkdirSync(tmp);
  fs.mkdirSync(ctl);
  const aJs = path.join(repo, "src", "a.js");
  const replaceInF = (from, to, message) => {
    const text = fs.readFileSync(aJs, "utf8");
    if (!text.includes(from)) throw new Error(`src/a.js does not contain ${from}`);
    fs.writeFileSync(aJs, text.replace(from, to));
    git(repo, "commit", "-q", "-m", message, "--", "src/a.js");
  };
  const applyInputs = (outcome) => {
    if (outcome === "blocked") fs.writeFileSync(path.join(repo, BLOCKED_FLAG), "blocked\n");
    if (outcome === "stale") replaceInF(STALE_FROM, STALE_TO, "stale: change f");
  };
  const restoreInputs = (outcome) => {
    if (outcome === "blocked") fs.rmSync(path.join(repo, BLOCKED_FLAG), { force: true });
    if (outcome === "stale") replaceInF(STALE_TO, STALE_FROM, "revert: change f");
  };
  return {
    dir, repo, specs, outside, tracker, tmp, ctl, S,
    modelDir: path.join(specs, `${SLUG}.guards`, ENTRY),
    entryDir: path.join(specs, `${SLUG}.guards.evidence`, ENTRY),
    applyInputs,
    restoreInputs,
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
