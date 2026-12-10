// featureStatus asks git for the changed files once per credited revision and answers like one `git diff --name-only` per
// credited feature: renames, deletions, a glob, a directory source, an unknown revision.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { featureStatus, loadMap, mapStateDir } from "../server/verification-map.mjs";
import { makeMapRepo } from "./helpers/verification-map-fixture.mjs";
import { tmpRoot } from "./helpers/realign.mjs";

const root = tmpRoot("vmap-fstatus-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const SOURCES = {
  "f-a": ["src/a.mjs"],
  "f-b": ["src/b.mjs"],
  "f-c": ["lib"],
  "f-d": ["docs/*.md"],
  "f-e": ["old/x.txt"],
  "f-f": ["gone.txt"],
  "f-g": ["unchanged/z", "other/q"],
  "f-h": ["new/x.txt"],
  "f-i": [":(literal)src/b.mjs"],
  "f-j": ["src/a.mjs", "src/b.mjs"],
};

function setup(t) {
  const h = makeMapRepo(root, `r${Math.random().toString(16).slice(2)}`, {
    manifest: (m) => {
      const base = m.features[0];
      m.features = Object.entries(SOURCES).map(([id, source_paths]) => ({ ...structuredClone(base), id, source_paths }));
      return m;
    },
  });
  const git = (...a) => execFileSync("git", ["-C", h.repo, ...a], { encoding: "utf8" }).trim();
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(h.repo, rel)), { recursive: true }); fs.writeFileSync(path.join(h.repo, rel), text); };
  for (const rel of ["src/a.mjs", "src/b.mjs", "lib/l.mjs", "docs/d.md", "old/x.txt", "gone.txt", "unchanged/z", "other/q"]) put(rel, `${rel}\n`);
  git("add", "-A");
  git("-c", "user.email=a@b", "-c", "user.name=n", "commit", "-qm", "sources");
  const base = git("rev-parse", "HEAD");
  return { ...h, git, put, base };
}

const commit = (h, msg) => { h.git("add", "-A"); h.git("-c", "user.email=a@b", "-c", "user.name=n", "commit", "-qm", msg); };

function credit(h, revisions) {
  const features = {};
  for (const f of loadMap(h.repo).features) {
    features[f.id] = { feature_sha256: f.sha256, execution_id: "i-00000000-0000-4000-8000-000000000000", revision: revisions[f.id] ?? revisions["*"], environment_sha256: "0".repeat(64), credited_at: "2026-01-01T00:00:00.000Z" };
  }
  const file = path.join(mapStateDir(h.stateDir, h.repo), "credit.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema_version: 1, features }));
}

// the per-feature query this replaces
function oldStatus(h) {
  return Object.fromEntries(featureStatus(h.stateDir, h.repo).map((row) => {
    const sources = SOURCES[row.id];
    const rev = JSON.parse(fs.readFileSync(path.join(mapStateDir(h.stateDir, h.repo), "credit.json"), "utf8")).features[row.id].revision;
    const diff = spawnSync("git", ["-C", h.repo, "diff", "--name-only", rev, "HEAD", "--", ...sources], { encoding: "utf8" });
    return [row.id, diff.status !== 0 || diff.stdout.trim() ? "stale" : "credited"];
  }));
}

function withShim(t, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-fs-shim-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, "git.log");
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  fs.writeFileSync(path.join(dir, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${saved}`;
  try {
    const value = fn();
    const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter((c) => / diff /.test(c)) : [];
    return { value, calls };
  } finally {
    process.env.PATH = saved;
  }
}
const statuses = (rows) => Object.fromEntries(rows.map((r) => [r.id, r.status]));

test("featureStatus: one union diff per revision, same statuses as one diff per feature (rename, delete, glob, directory)", (t) => {
  const h = setup(t);
  h.put("src/b.mjs", "changed\n");
  fs.mkdirSync(path.join(h.repo, "new"));
  h.git("mv", "old/x.txt", "new/x.txt");
  h.git("rm", "-q", "gone.txt");
  h.put("lib/new.mjs", "added\n");
  h.put("docs/n.md", "added\n");
  commit(h, "changes");
  credit(h, { "*": h.base });
  const { value: rows, calls } = withShim(t, () => featureStatus(h.stateDir, h.repo));
  const want = oldStatus(h);
  assert.deepEqual(statuses(rows), want);
  assert.deepEqual(Object.entries(want).filter(([, s]) => s === "stale").map(([id]) => id).sort(), ["f-b", "f-c", "f-d", "f-e", "f-f", "f-h", "f-i", "f-j"]);
  // the union diff, plus the own query of the one glob feature (f-d) and of the pathspec-magic one (f-i)
  assert.equal(calls.length, 3, calls.join("\n"));
  assert.equal(calls.filter((c) => /--no-renames -z/.test(c)).length, 1);
});

test("featureStatus: nothing changed since the credited revision is one diff for all features", (t) => {
  const h = setup(t);
  credit(h, { "*": h.base });
  const { value: rows, calls } = withShim(t, () => featureStatus(h.stateDir, h.repo));
  assert.deepEqual(statuses(rows), oldStatus(h));
  assert.ok(rows.every((r) => r.status === "credited"));
  assert.equal(calls.length, 1, calls.join("\n"));
});

test("featureStatus: two revisions are two diffs, an unknown revision is stale for its features", (t) => {
  const h = setup(t);
  h.put("src/a.mjs", "changed\n");
  commit(h, "a");
  const mid = h.git("rev-parse", "HEAD");
  h.put("lib/l.mjs", "changed\n");
  commit(h, "l");
  credit(h, { "*": mid, "f-a": h.base, "f-b": h.base, "f-j": "deadbeef".repeat(5), "f-g": "deadbeef".repeat(5) });
  const { value: rows, calls } = withShim(t, () => featureStatus(h.stateDir, h.repo));
  assert.deepEqual(statuses(rows), oldStatus(h));
  assert.equal(rows.find((r) => r.id === "f-j").status, "stale");
  assert.equal(rows.find((r) => r.id === "f-a").status, "stale");
  assert.equal(rows.find((r) => r.id === "f-b").status, "credited");
  assert.equal(rows.find((r) => r.id === "f-c").status, "stale");
  assert.equal(rows.find((r) => r.id === "f-h").status, "credited");
  assert.ok(calls.length < Object.keys(SOURCES).length, calls.join("\n"));
});
