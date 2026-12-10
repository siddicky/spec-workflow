// Perf sprint 1, item 3: snapshotAsync leaves the event loop free while setup runs, and a content-addressed cache reuses the
// setup output of one clean run for the same revision, recipe, PATH, lockfiles and secrets, and never for anything else.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { snapshot, snapshotAsync } from "../server/orbstack.mjs";
import { git, makeRepo, tmpRoot, write } from "./helpers/realign.mjs";

const SHA = "a".repeat(64);
const counted = (counter, extra = "") => `echo run >> ${counter} && mkdir -p node_modules/.bin && printf 'tool\\n' > node_modules/.bin/tool ${extra}`;
const runs = (counter) => (fs.existsSync(counter) ? fs.readFileSync(counter, "utf8").split("\n").filter(Boolean).length : 0);

function fixture(t, prefix, { lock = true, setup } = {}) {
  const root = tmpRoot(prefix);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const counter = path.join(root, "count.txt");
  const repo = makeRepo(root, "repo", {
    stateDir: path.join(root, "state"),
    files: { ".gitignore": "/node_modules/\n.env\n", "src/index.js": "1\n", ...(lock ? { "package-lock.json": "{}\n" } : {}) },
  });
  const cfg = { setup_cmds: setup ?? [counted(counter)], secret_files: [] };
  const cache = path.join(root, "state", "setup-cache");
  const deploy = async (name, over = {}, opts = {}) => {
    const dest = path.join(root, name);
    fs.mkdirSync(dest, { recursive: true });
    await snapshotAsync([{ dir: repo }], dest, { setupOutput: { ".": { ...cfg, ...over } }, setupCacheDir: cache, recipeSha: SHA, ...opts });
    return dest;
  };
  return { root, repo, counter, cache, deploy, cfg };
}

test("snapshotAsync does not block the event loop while setup runs", async (t) => {
  const f = fixture(t, "soc-async-", { setup: ["sleep 1 && mkdir -p node_modules && echo x > node_modules/x"] });
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 20);
  try { await f.deploy("d1"); } finally { clearInterval(timer); }
  assert.ok(ticks >= 20, `the loop kept running during setup (${ticks} ticks)`);
  assert.equal(fs.readFileSync(path.join(f.root, "d1/node_modules/x"), "utf8"), "x\n");
});

test("the second deployment of the same revision reuses the cached setup output without running setup", async (t) => {
  const f = fixture(t, "soc-hit-");
  const d1 = await f.deploy("d1");
  const d2 = await f.deploy("d2");
  assert.equal(runs(f.counter), 1, "setup ran once for two deployments");
  for (const d of [d1, d2]) assert.equal(fs.readFileSync(path.join(d, "node_modules/.bin/tool"), "utf8"), "tool\n");
  assert.equal(fs.readdirSync(f.cache).filter((n) => /^[0-9a-f]{64}$/.test(n)).length, 1);
});

test("a changed lockfile, source file, command, PATH, secret or recipe digest is a different key", async (t) => {
  const f = fixture(t, "soc-key-");
  await f.deploy("d1");
  assert.equal(runs(f.counter), 1);
  await f.deploy("d2", { setup_cmds: [counted(f.counter, "&& true")] });
  assert.equal(runs(f.counter), 2, "another command");
  await f.deploy("d3", {}, { pathEnv: `${process.env.PATH}:/nonexistent-extra` });
  assert.equal(runs(f.counter), 3, "another PATH");
  await f.deploy("d4", {}, { recipeSha: "b".repeat(64) });
  assert.equal(runs(f.counter), 4, "another recipe digest");
  write(path.join(f.repo, ".env"), "token=1\n");
  await f.deploy("d5", { secret_files: [".env"] });
  assert.equal(runs(f.counter), 5, "a secret file");
  write(path.join(f.repo, ".env"), "token=2\n");
  await f.deploy("d6", { secret_files: [".env"] });
  assert.equal(runs(f.counter), 6, "another secret content");
  await f.deploy("d7", { secret_files: [".env"] });
  assert.equal(runs(f.counter), 6, "the same secret content hits");
  // a new commit (source and HEAD change) misses even though the lockfile is the same
  write(path.join(f.repo, "src/index.js"), "2\n");
  git(f.repo, "add", "-A"); git(f.repo, "commit", "-qm", "edit");
  await f.deploy("d8");
  assert.equal(runs(f.counter), 7, "another revision");
  write(path.join(f.repo, "package-lock.json"), '{"changed":true}\n');
  git(f.repo, "add", "-A"); git(f.repo, "commit", "-qm", "lock");
  await f.deploy("d9");
  assert.equal(runs(f.counter), 8, "another lockfile");
});

test("nothing is cached without a lockfile, without a recipe digest, or when setup fails", async (t) => {
  const none = fixture(t, "soc-nolock-", { lock: false });
  await none.deploy("d1"); await none.deploy("d2");
  assert.equal(runs(none.counter), 2, "no lockfile: setup runs every time");
  assert.equal(fs.existsSync(none.cache), false);

  const nosha = fixture(t, "soc-nosha-");
  await nosha.deploy("d1", {}, { recipeSha: undefined }); await nosha.deploy("d2", {}, { recipeSha: undefined });
  assert.equal(runs(nosha.counter), 2);

  const failing = fixture(t, "soc-fail-");
  const bad = [`${counted(failing.counter)} && exit 1`];
  await failing.deploy("d1", { setup_cmds: bad }); await failing.deploy("d2", { setup_cmds: bad });
  assert.equal(runs(failing.counter), 2, "a failed setup is never reused");
  assert.deepEqual(fs.existsSync(failing.cache) ? fs.readdirSync(failing.cache) : [], []);
});

test("the cache keeps only the most recently used entries once they are past the grace period", async (t) => {
  const f = fixture(t, "soc-lru-");
  for (let i = 0; i < 5; i++) await f.deploy(`d${i}`, { setup_cmds: [counted(f.counter, `&& echo ${i} > v`)] });
  const entries = () => fs.readdirSync(f.cache).filter((n) => /^[0-9a-f]{64}$/.test(n));
  assert.equal(entries().length, 5, "entries used within the grace period are never evicted");
  const old = new Date(Date.now() - 3600 * 1000);
  entries().forEach((n, i) => { if (i < 4) fs.utimesSync(path.join(f.cache, n, "manifest.json"), old, old); });
  await f.deploy("d9", { setup_cmds: [counted(f.counter, "&& echo 9 > v")] });
  assert.ok(entries().length <= 4, `old entries evicted (${entries().length} left)`);
});

test("a corrupt cache entry is dropped, what it wrote is removed, and setup runs again", async (t) => {
  const f = fixture(t, "soc-corrupt-");
  await f.deploy("d1");
  const [entry] = fs.readdirSync(f.cache).filter((n) => /^[0-9a-f]{64}$/.test(n));
  // two files: one missing, so the other (copied first) must not survive as cache-provenance output beside the fresh run
  write(path.join(f.cache, entry, "tree", "node_modules/zz-stale"), "stale\n");
  const manifestFile = path.join(f.cache, entry, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  manifest.names.push("node_modules/zz-stale", "node_modules/zz-gone"); manifest.sizes["node_modules/zz-stale"] = 6;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const d2 = await f.deploy("d2");
  assert.equal(fs.existsSync(path.join(d2, "node_modules/zz-stale")), false, "what the bad entry wrote is removed");
  assert.equal(runs(f.counter), 2);
  assert.equal(fs.readFileSync(path.join(d2, "node_modules/.bin/tool"), "utf8"), "tool\n");
});

test("the synchronous snapshot still runs setup in place and never touches a cache", (t) => {
  const f = fixture(t, "soc-sync-");
  const dest = path.join(f.root, "sync");
  fs.mkdirSync(dest);
  snapshot([{ dir: f.repo }], dest, { setupOutput: { ".": f.cfg } });
  assert.equal(fs.readFileSync(path.join(dest, "node_modules/.bin/tool"), "utf8"), "tool\n");
  assert.equal(fs.existsSync(f.cache), false);
});
