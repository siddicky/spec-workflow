// Shared test environment helper for the review-tracker subsystem suites.
// Isolates HOME, REVIEW_TRACKER_STATE_DIR, and disables stdio + external APIs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const COMPANION_ROOT = path.resolve(HERE, "../../companions");
export const TRACKER_ROOT = path.resolve(HERE, "../..");
export const PLUGIN_ROOT = path.resolve(HERE, "../../..");
export const REPO_ROOT = path.resolve(HERE, "../../../../..");

export function setupTestEnv(prefix = "rt-test-") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const home = path.join(root, "home");
  const stateDir = path.join(root, "state");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const prev = {};
  const setKeys = {
    HOME: home,
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: COMPANION_ROOT,
    SPEC_ROUTING: "off",
  };
  const delKeys = [
    "TYPESAFE_API_KEY",
    "REVIEW_TRACKER_JEV_FAKE",
    "REVIEW_TRACKER_ROUTING_FAKE",
    "SPEC_RALPH_EXECUTOR_CMD",
    "NODE_TEST_CONTEXT",
  ];
  for (const k of [...Object.keys(setKeys), ...delKeys]) prev[k] = process.env[k];
  Object.assign(process.env, setKeys);
  for (const k of delKeys) delete process.env[k];

  const cleanup = () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { root, home, stateDir, cleanup };
}

// On macOS /usr/bin/git is a wrapper that looks up the real git at every call.
export function putRealGitFirstOnPath() {
  const dir = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
}

export function cleanChildEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const k of ["NODE_TEST_CONTEXT", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "TYPESAFE_API_KEY"]) {
    if (!(k in extra)) delete env[k];
  }
  return env;
}

export function initGitRepo(dir, files = { "src/app.mjs": "export const ok = true;\n" }) {
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args) =>
    execFileSync("git", ["-C", dir, "-c", "commit.gpgsign=false", ...args], {
      encoding: "utf8",
      env: cleanChildEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@localhost");
  git("config", "user.name", "Test");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  git("add", ".");
  git("commit", "-qm", "init");
  return { dir, git, head: () => git("rev-parse", "HEAD") };
}
