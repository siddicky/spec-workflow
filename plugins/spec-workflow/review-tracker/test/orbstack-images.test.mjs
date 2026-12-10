// Perf sprint 1, item 4: content-addressed images. Services that build get a shared `specwf-img:<hash16>` tag, `--build` is passed only
// when a tag is missing, containers stay project-scoped, the tag changes with anything that changes the image, and the shared tags are
// bounded by an LRU that never forces a removal. Compose's own handling of `image` plus `build` needs real Docker (see the report).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { deploymentStore } from "../server/orbstack.mjs";
import { git, installFakeDocker, makeRepo, tmpRoot, write } from "./helpers/realign.mjs";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";
import { approvedRecipe } from "../server/environment.mjs";

const RUN = "i-11111111-2222-4333-8444-555555555555";
const TAG = /^specwf-img:[0-9a-f]{16}$/;

function setup(t, control = {}) {
  const root = tmpRoot("orb-img-");
  const pathBefore = process.env.PATH;
  t.after(() => { process.env.PATH = pathBefore; fs.rmSync(root, { recursive: true, force: true }); });
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, control);
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const start = (extra = {}) => store.start(RUN, { key: "k", repos: [{ dir: repo }] }, extra);
  const composeOf = (dep) => JSON.parse(fs.readFileSync(path.join(state, "orbstack", RUN, dep.deployment_id, "compose.json"), "utf8"));
  const ups = () => dock.calls().filter((c) => c.sub === "up");
  const downs = () => dock.calls().filter((c) => c.sub === "down");
  return { root, state, dock, repo, store, start, composeOf, ups, downs };
}

test("the second deployment of the same build reuses the tag without --build, in its own project", async (t) => {
  const e = setup(t);
  const a = await e.start();
  const b = await e.start();
  const tagA = e.composeOf(a).services.web.image, tagB = e.composeOf(b).services.web.image;
  assert.match(tagA, TAG);
  assert.equal(tagA, tagB);
  const [upA, upB] = e.ups();
  assert.ok(upA.args.includes("--build"), "first deployment builds");
  assert.equal(upB.args.includes("--build"), false, "second deployment finds the tag");
  const project = (call) => call.args[call.args.indexOf("-p") + 1];
  assert.notEqual(project(upA), project(upB));
  assert.equal(project(upA), a.project);
  await e.store.stop(RUN, a.deployment_id); await e.store.stop(RUN, b.deployment_id);
  for (const down of e.downs()) assert.equal(down.args.includes("--rmi"), false, "a tagged deployment removes no image");
});

test("the tag follows the build context and the build args", async (t) => {
  const e = setup(t);
  const tag = async (extra) => { const d = await e.start(extra); const v = e.composeOf(d).services.web.image; await e.store.stop(RUN, d.deployment_id); return v; };
  const base = await tag();
  assert.equal(await tag(), base);
  e.dock.setControl({ model: { services: { web: { build: { context: ".", args: { MODE: "x" } } } } } });
  const withArg = await tag();
  assert.notEqual(withArg, base);
  e.dock.setControl({ model: { services: { web: { build: { context: ".", args: { MODE: "y" } } } } } });
  assert.notEqual(await tag(), withArg);
  e.dock.setControl({});
  write(path.join(e.repo, "src.txt"), "changed\n");
  git(e.repo, "add", "-A"); git(e.repo, "commit", "-qm", "edit");
  assert.notEqual(await tag(), base, "a changed context file");
});

test("an overlay file changes the tag, so a reproduction never borrows the plain image", async (t) => {
  const root = tmpRoot("orb-img-overlay-");
  const stateDir = path.join(root, "state");
  const dock = installVmapDocker(root, {});
  t.after(() => { dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });
  const oraclePath = "tests/repro.test.mjs";
  const repo = makeRepo(root, "repo", { stateDir, files: { [oraclePath]: "plain\n" } });
  const head = git(repo, "rev-parse", "HEAD");
  const target = { key: "lane:fixture", repos: [{ alias: "repo", dir: repo, rel: ".", head }], heads: { ".": head } };
  const approved = approvedRecipe(stateDir, repo);
  const recipe = { ...approved.recipe, environment_sha256: approved.sha256 };
  const store = deploymentStore(stateDir);
  const tagOf = async (overlay) => {
    const dep = await store.start(RUN, target, { approved: recipe, overlay });
    const model = JSON.parse(fs.readFileSync(path.join(stateDir, "orbstack", RUN, dep.deployment_id, "compose.json"), "utf8"));
    await store.stop(RUN, dep.deployment_id);
    return model.services.web.image;
  };
  const plain = await tagOf([]);
  const a = await tagOf([{ path: oraclePath, bytes: Buffer.from("A\n") }]);
  const b = await tagOf([{ path: oraclePath, bytes: Buffer.from("B\n") }]);
  assert.match(plain, TAG);
  assert.equal(new Set([plain, a, b]).size, 3);
  assert.equal(await tagOf([{ path: oraclePath, bytes: Buffer.from("A\n") }]), a, "the same overlay bytes share");
});

test("an image-only recipe never builds, and a service the key cannot cover keeps --build and --rmi local", async (t) => {
  const e = setup(t, { model: { services: { web: { image: "busybox", volumes: [{ type: "bind", source: ".", target: "/app" }] } } } });
  const only = await e.start();
  assert.equal(e.ups()[0].args.includes("--build"), false);
  assert.equal(e.composeOf(only).services.web.image, "busybox");
  await e.store.stop(RUN, only.deployment_id);
  assert.equal(e.downs()[0].args.includes("--rmi"), false);

  e.dock.setControl({ model: { services: { web: { build: { context: "." }, pull_policy: "always" } } } });
  const unc = await e.start();
  assert.equal(e.composeOf(unc).services.web.image, undefined, "no tag");
  assert.ok(e.ups()[1].args.includes("--build"));
  await e.store.stop(RUN, unc.deployment_id);
  assert.ok(e.downs()[1].args.includes("--rmi"), "its project-named image is still cleaned up");
});

test("after a fresh build the shared tags are bounded by recency, with a plain rmi", async (t) => {
  const old = Array.from({ length: 8 }, (_, i) => `specwf-img:${String(i).repeat(16)}`);
  const e = setup(t, { images: old });
  const dep = await e.start();
  const tag = e.composeOf(dep).services.web.image;
  const removed = e.dock.calls().filter((c) => c.sub === "rmi");
  assert.equal(removed.length, 3, "9 tags, 6 kept");
  assert.equal(removed.some((c) => c.tag === tag), false, "the tag just used stays");
  for (const c of removed) assert.equal(c.args.some((a) => a === "-f" || a === "--force"), false, "no force flag");
  assert.ok(fs.existsSync(path.join(e.state, "image-lru.json")));
  await e.store.stop(RUN, dep.deployment_id);
});

test("a failing rmi (image in use) leaves the deployment untouched", async (t) => {
  const old = Array.from({ length: 8 }, (_, i) => `specwf-img:${String(i).repeat(16)}`);
  const e = setup(t, { images: old, rmi_fail: true });
  const dep = await e.start();
  assert.equal(dep.status, "ready");
  await e.store.stop(RUN, dep.deployment_id);
});
