// Resolve once: an import resolves the target and the source checkout roots once, at its top, and hands the resolved values
// to every helper (recipeTracked, approvalFile, excludeRecipeDir, ...). The git helper is spied (every git process goes
// through cp.spawnSync in environment.mjs gitExact) and each root-resolution query must run exactly once per checkout.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import cp from "node:child_process";
import { importEnvironment } from "../bin/import-environment.mjs";

const realSpawnSync = cp.spawnSync;
const sh = (cwd, ...args) => {
  const r = realSpawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

const ROOT_QUERIES = ["rev-parse --path-format=absolute --git-dir", "rev-parse --path-format=absolute --git-common-dir"];

function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rt-resolve-once-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  fs.mkdirSync(source);
  sh(source, "init", "-q", "-b", "main");
  sh(source, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "root");
  fs.mkdirSync(path.join(source, ".spec-ralph"));
  fs.writeFileSync(path.join(source, ".spec-ralph", "environment.json"), '{\n    "version": 1,\n    "base_branch": "main"\n}\n');
  fs.appendFileSync(path.join(source, ".git", "info", "exclude"), "/.spec-ralph/\n");
  const target = path.join(root, "target");
  sh(root, "clone", "-q", source, target);
  sh(target, "checkout", "-q", "-b", "feature");
  return { root, source, target, state: path.join(root, "state") };
}

function spiedImport(t, target, source, state) {
  const calls = [];
  t.mock.method(cp, "spawnSync", (cmd, argv, opts) => {
    if (cmd === "git") calls.push({ cwd: argv[1], query: argv.slice(2).join(" ") });
    return realSpawnSync(cmd, argv, opts);
  });
  let out = "";
  let err = "";
  let code;
  try {
    code = importEnvironment({
      argv: [target, "--from", source],
      env: { ...process.env, REVIEW_TRACKER_STATE_DIR: state },
      stdout: { write: (s) => { out += s; } },
      stderr: { write: (s) => { err += s; } },
    });
  } finally {
    t.mock.restoreAll();
  }
  return { code, out, err, calls };
}

function assertOncePerCheckout(calls, dirs) {
  const listing = calls.map((c) => `${c.cwd}: ${c.query}`).join("\n");
  for (const query of ROOT_QUERIES) {
    const runs = calls.filter((c) => c.query === query);
    assert.deepEqual(runs.map((c) => c.cwd).sort(), [...dirs].sort(), `\`${query}\` runs exactly once per checkout:\n${listing}`);
  }
}

test("each root-resolution query runs exactly once per checkout in an import", (t) => {
  const { source, target, state } = fixture(t);
  const r = spiedImport(t, target, source, state);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(path.join(target, ".spec-ralph", "environment.json")), "the import wrote the recipe (positive control)");
  assertOncePerCheckout(r.calls, [target, source]);
});

test("a refusal after the tracking and approval checks also resolved each root once", (t) => {
  const { source, target, state } = fixture(t);
  sh(target, "checkout", "-q", "--detach");
  const r = spiedImport(t, target, source, state);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /not on a branch/);
  assert.ok(r.calls.some((c) => c.query.startsWith("ls-files")), "the tracked check ran");
  assertOncePerCheckout(r.calls, [target, source]);
});

test("a linked worktree target resolves to its main checkout with one query of each kind", (t) => {
  const { root, source, target, state } = fixture(t);
  const linked = path.join(root, "linked");
  sh(target, "worktree", "add", "-q", "-b", "lane", linked);
  const r = spiedImport(t, linked, source, state);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(path.join(target, ".spec-ralph", "environment.json")), "the recipe went to the main checkout");
  assertOncePerCheckout(r.calls, [linked, source]);
  // after resolving, every other target query runs in the resolved main checkout, never in the linked worktree again
  const later = r.calls.filter((c) => c.cwd === linked && !ROOT_QUERIES.includes(c.query));
  assert.deepEqual(later, [], "no later query re-asks the linked worktree");
});
