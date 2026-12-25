import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, initGitRepo, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-workspace-");
after(env.cleanup);

const {
  MARKER,
  ALIAS_RE,
  WorkspaceError,
  findWorkspace,
  readMarker,
  workspaceRepos,
  nestedRepos,
  readState,
  updateState,
  withFileLock,
  liveClaims,
  stateFile,
} = await import("../server/workspace.mjs");

const WORKSPACE_INFO = path.join(PLUGIN_ROOT, "skills", "spec-flow", "scripts", "workspace_info.mjs");

describe("workspace discovery and validation", () => {
  test("ALIAS_RE allows underscores, dots, hyphens and rejects invalid starts", () => {
    assert.ok(ALIAS_RE.test("admin_v2"));
    assert.ok(ALIAS_RE.test("api.service-1"));
    assert.ok(!ALIAS_RE.test("_leading"));
    assert.ok(!ALIAS_RE.test("../escape"));
    assert.ok(!ALIAS_RE.test("has space"));
  });

  test("findWorkspace, readMarker, and workspaceRepos discover immediate and override repos", () => {
    const ws = path.join(env.root, "ws1");
    fs.mkdirSync(path.join(ws, "services"), { recursive: true });
    initGitRepo(path.join(ws, "web_app"));
    initGitRepo(path.join(ws, "services", "api"));
    fs.writeFileSync(path.join(ws, MARKER), JSON.stringify({ id: "demo", repos: { api: "services/api" } }));

    assert.equal(findWorkspace(path.join(ws, "services", "api", "src")), ws);
    assert.equal(findWorkspace(env.root), null);
    assert.deepEqual(readMarker(ws), { id: "demo", repos: { api: "services/api" } });

    const repos = workspaceRepos(ws);
    assert.deepEqual(Object.keys(repos).sort(), ["api", "web_app"]);
    assert.equal(repos.web_app, path.join(ws, "web_app"));
    assert.equal(repos.api, path.join(ws, "services", "api"));
  });

  test("rejects malformed markers and out-of-workspace overrides", () => {
    const bad = path.join(env.root, "bad-ws");
    fs.mkdirSync(bad, { recursive: true });
    fs.writeFileSync(path.join(bad, MARKER), "{not json");
    assert.throws(() => readMarker(bad), WorkspaceError);

    fs.writeFileSync(path.join(bad, MARKER), JSON.stringify({ id: "x", repos: { outside: ".." } }));
    assert.throws(() => workspaceRepos(bad), WorkspaceError);

    fs.writeFileSync(path.join(bad, MARKER), JSON.stringify({ id: "x", repos: { "bad alias": "." } }));
    assert.throws(() => workspaceRepos(bad), WorkspaceError);
  });

  test("nestedRepos detects overlapping repo paths", () => {
    const root = "/tmp/ws";
    assert.deepEqual(nestedRepos({ outer: `${root}/outer`, inner: `${root}/outer/sub`, other: `${root}/other` }), [
      ["outer", "inner"],
    ]);
  });
});

describe("state, locking, and liveClaims", () => {
  test("updateState persists changes atomically and withFileLock serializes and breaks stale locks", () => {
    const ws = path.join(env.root, "ws-state");
    fs.mkdirSync(ws, { recursive: true });
    assert.deepEqual(readState(ws).builds, {});

    updateState(ws, (s) => {
      s.builds["b1"] = { status: "open", slug: "s1" };
    });
    assert.equal(readState(ws).builds.b1.slug, "s1");
    assert.ok(fs.existsSync(stateFile(ws)));

    const lock = path.join(ws, "custom.lock");
    fs.writeFileSync(lock, "stale-owner");
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    const out = withFileLock(lock, () => "acquired", { staleMs: 1000, waitMs: 500 });
    assert.equal(out, "acquired");
    assert.equal(fs.existsSync(lock), false);
  });

  test("liveClaims keeps open/creating claims and drops closed ones", () => {
    const dir = path.join(env.root, "claims");
    fs.mkdirSync(dir, { recursive: true });
    const openT = path.join(dir, "open.json");
    const closedT = path.join(dir, "closed.json");
    fs.writeFileSync(openT, JSON.stringify({ status: "open" }));
    fs.writeFileSync(closedT, JSON.stringify({ status: "closed" }));

    const s = {
      claims: {
        a: { run_id: "r1", tracker: openT, at: new Date().toISOString() },
        b: { run_id: "r2", tracker: closedT, at: new Date().toISOString() },
        c: { run_id: "r3", tracker: path.join(dir, "missing.json"), at: new Date().toISOString() },
      },
    };
    const live = liveClaims(s, ["a", "b", "c"]);
    assert.deepEqual(live.map((x) => x.alias).sort(), ["a", "c"]);
    assert.equal(s.claims.b, undefined);
  });
});

describe("workspace_info CLI", () => {
  test("reports single repo and multi-repo workspace cleanly", () => {
    const solo = initGitRepo(path.join(env.root, "solo"));
    const r1 = spawnSync(process.execPath, [WORKSPACE_INFO, solo.dir], { encoding: "utf8", env: cleanChildEnv() });
    assert.equal(r1.status, 0, r1.stderr);
    const j1 = JSON.parse(r1.stdout);
    assert.equal(j1.workspace, null);
    assert.equal(j1.git_toplevel, solo.dir);

    const ws = path.join(env.root, "ws-cli");
    fs.mkdirSync(ws, { recursive: true });
    initGitRepo(path.join(ws, "frontend"));
    initGitRepo(path.join(ws, "backend"));
    fs.writeFileSync(path.join(ws, MARKER), JSON.stringify({ id: "stack" }));
    const plan = path.join(ws, "demo.plan.md");
    fs.writeFileSync(plan, "# Plan\n\n## Repos\n\n- `frontend` — UI\n- `backend` — API\n- `ghost` — missing\n");

    const r2 = spawnSync(process.execPath, [WORKSPACE_INFO, path.join(ws, "frontend"), "--plan", plan], {
      encoding: "utf8",
      env: cleanChildEnv(),
    });
    assert.equal(r2.status, 0, r2.stderr);
    const j2 = JSON.parse(r2.stdout);
    assert.equal(j2.id, "stack");
    assert.equal(j2.inside_repo, "frontend");
    assert.deepEqual(Object.keys(j2.repos).sort(), ["backend", "frontend"]);
    assert.deepEqual(j2.plan.unknown, ["ghost"]);
    assert.deepEqual(j2.plan.dirty, []);
  });
});
