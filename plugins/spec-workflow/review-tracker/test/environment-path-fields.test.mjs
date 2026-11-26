import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadRecipe, mergedCompose } from "../server/environment.mjs";

// Every path-bearing Compose field, in every form it takes, for four spellings of a value: a bare relative name, "./name",
// an absolute path and a path that leaves the repo. The field and its type decide the result, not the spelling.
const DIR = "services/backend";
const IN = (rel) => `./${DIR}/${rel}`;

const merge = (service, top = {}) => {
  const r = mergedCompose({
    backend: { dir: DIR, sha256: "a".repeat(64), recipe: { services: ["app"], compose: { services: { app: { image: "x", ...service } }, ...top } } },
  });
  return { problems: r.problems, svc: r.compose.services.app, compose: r.compose };
};

// [label, build(value) -> {service, top}, read(result) -> value, always a host path?]
const hostFields = [
  ["build string", (v) => ({ service: { build: v } }), (r) => r.svc.build],
  ["build.context", (v) => ({ service: { build: { context: v } } }), (r) => r.svc.build.context],
  ["build.additional_contexts list", (v) => ({ service: { build: { context: ".", additional_contexts: [`c=${v}`] } } }), (r) => r.svc.build.additional_contexts[0].slice(2)],
  ["build.additional_contexts map", (v) => ({ service: { build: { context: ".", additional_contexts: { c: v } } } }), (r) => r.svc.build.additional_contexts.c],
  ["volumes long bind source", (v) => ({ service: { volumes: [{ type: "bind", source: v, target: "/t" }] } }), (r) => r.svc.volumes[0].source],
  ["volumes short", (v) => ({ service: { volumes: [`${v}:/t`] } }), (r) => r.svc.volumes[0].slice(0, -3), "short"],
  ["env_file string", (v) => ({ service: { env_file: v } }), (r) => r.svc.env_file],
  ["env_file list of strings", (v) => ({ service: { env_file: [v] } }), (r) => r.svc.env_file[0]],
  ["env_file {path}", (v) => ({ service: { env_file: [{ path: v, required: false }] } }), (r) => r.svc.env_file[0].path],
  ["label_file string", (v) => ({ service: { label_file: v } }), (r) => r.svc.label_file],
  ["label_file {path}", (v) => ({ service: { label_file: [{ path: v }] } }), (r) => r.svc.label_file[0].path],
  ["develop.watch path", (v) => ({ service: { develop: { watch: [{ action: "sync", path: v, target: "/t" }] } } }), (r) => r.svc.develop.watch[0].path],
  ["secrets file", (v) => ({ service: {}, top: { secrets: { s: { file: v } } } }), (r) => r.compose.secrets.s.file],
  ["configs file", (v) => ({ service: {}, top: { configs: { c: { file: v } } } }), (r) => r.compose.configs.c.file],
];

for (const [label, build, read, mode] of hostFields) {
  test(`path field ${label}: relative values are rebased into the repo, absolute kept, escapes refused`, () => {
    const run = (v) => {
      const { service, top } = build(v);
      const r = merge(service, top);
      return { value: read(r), problems: r.problems };
    };
    // a bare name is a host path in every field except the short volume form, where it is a named volume
    const bare = run("name");
    if (mode === "short") assert.deepEqual(bare, { value: "name", problems: [] });
    else assert.deepEqual(bare, { value: IN("name"), problems: [] });
    assert.deepEqual(run("./name"), { value: IN("name"), problems: [] });
    // the short volume form reads a leading dot as a path, hidden names included
    if (mode === "short") assert.deepEqual(run(".hidden"), { value: IN(".hidden"), problems: [] });
    assert.deepEqual(run("/abs/name"), { value: "/abs/name", problems: [] });
    const escaped = run("../../escape");
    assert.equal(escaped.problems.length, 1, `${label}: an escaping path is one problem`);
    assert.match(escaped.problems[0], /leaves the repo/);
    // a bare name that climbs out is refused too, where a bare name is a path
    if (mode !== "short") assert.equal(run("a/../../../escape").problems.length, 1);
  });
}

test("build.dockerfile may not leave the repo, however the context is spelled", () => {
  for (const context of [".", "docker", "./docker"]) {
    const ok = merge({ build: { context, dockerfile: "Dockerfile" } });
    assert.deepEqual(ok.problems, [], context);
    const bad = merge({ build: { context, dockerfile: "../../../Dockerfile" } });
    assert.equal(bad.problems.length, 1, context);
  }
  assert.deepEqual(merge({ build: { context: ".", dockerfile: "/abs/Dockerfile" } }).problems, []);
});

test("build references that are not host paths are kept", () => {
  for (const v of ["https://example.com/x.git", "git@host:org/repo.git", "github.com/org/repo", "service:other", "docker-image://alpine"]) {
    assert.deepEqual(merge({ build: { context: ".", additional_contexts: { c: v } } }).svc.build.additional_contexts.c, v);
  }
  assert.equal(merge({ build: "https://example.com/x.git" }).svc.build, "https://example.com/x.git");
});

test("long-form volumes of other types are not host paths", () => {
  const { svc, problems } = merge({ volumes: [{ type: "volume", source: "data", target: "/d" }, { type: "tmpfs", target: "/t" }] });
  assert.deepEqual(problems, []);
  assert.equal(svc.volumes[0].source, "data");
});

test("a Compose file pulled in by include or extends.file is a problem", () => {
  assert.equal(merge({ extends: { file: "other.yml", service: "x" } }).problems.length, 1);
  assert.equal(merge({ extends: { file: "/abs/other.yml", service: "x" } }).problems.length, 1);
  assert.equal(merge({ extends: { service: "x" } }).problems.length, 0);
  for (const include of [["other.yml"], [{ path: "./other.yml" }], "other.yml"]) {
    const r = merge({}, { include });
    assert.equal(r.problems.length, 1);
    assert.equal(Object.hasOwn(r.compose, "include"), false);
  }
});

// A repo's snapshot directory is the same directory however it is spelled; an absolute one or one that leaves the
// workspace is a problem (not a throw).
for (const dir of ["services/backend", "services/backend/", "services//backend", "./services/backend", "./services/backend/", "services\\backend", "services\\backend\\", "services/./backend", "services/x/../backend"]) {
  test(`snapshot directory ${JSON.stringify(dir)} is the directory services/backend`, () => {
    const r = mergedCompose({
      backend: { dir, sha256: "a".repeat(64), recipe: { services: ["app"], compose: { services: { app: { env_file: "app.env", volumes: [".:/t"] } } } } },
    });
    assert.deepEqual(r.problems, []);
    assert.equal(r.compose.services.app.env_file, "./services/backend/app.env");
    assert.equal(r.compose.services.app.volumes[0], "./services/backend:/t");
  });
}

for (const dir of ["/abs/backend", "C:\\backend", "\\\\host\\share", "../backend", "a/../../b", "..\\b", undefined, 5]) {
  test(`snapshot directory ${JSON.stringify(dir)} is a problem, not a throw`, () => {
    const r = mergedCompose({ backend: { dir, sha256: "a".repeat(64), recipe: { services: ["app"], compose: { services: { app: { image: "x" } } } } } });
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /^backend: directory/);
  });
}

test("the workspace root is a valid snapshot directory", () => {
  for (const dir of [".", "./", "", "a/.."]) {
    const r = mergedCompose({ w: { dir, sha256: "a".repeat(64), recipe: { services: ["app"], compose: { services: { app: { env_file: "app.env" } } } } } });
    assert.deepEqual({ problems: r.problems, env: r.compose.services.app.env_file }, { problems: [], env: "./app.env" });
  }
});

// A secret file may not be referred to by the Compose model, however the reference is spelled and in whichever field it
// sits: both sides of the comparison are canonical paths.
const secretFields = [
  ["env_file string", (v) => ({ services: { app: { image: "x", env_file: v } } })],
  ["env_file list", (v) => ({ services: { app: { image: "x", env_file: [v] } } })],
  ["env_file {path}", (v) => ({ services: { app: { image: "x", env_file: [{ path: v, required: false }] } } })],
  ["label_file string", (v) => ({ services: { app: { image: "x", label_file: v } } })],
  ["label_file {path}", (v) => ({ services: { app: { image: "x", label_file: [{ path: v }] } } })],
  ["volumes short", (v) => ({ services: { app: { image: "x", volumes: [`${v}:/t:ro`] } } })],
  ["volumes long bind", (v) => ({ services: { app: { image: "x", volumes: [{ type: "bind", source: v, target: "/t" }] } } })],
  ["build string", (v) => ({ services: { app: { build: v } } })],
  ["build.context", (v) => ({ services: { app: { build: { context: v } } } })],
  ["build.additional_contexts list", (v) => ({ services: { app: { image: "x", build: { context: ".", additional_contexts: [`c=${v}`] } } } })],
  ["build.additional_contexts map", (v) => ({ services: { app: { image: "x", build: { context: ".", additional_contexts: { c: v } } } } })],
  ["develop.watch path", (v) => ({ services: { app: { image: "x", develop: { watch: [{ action: "sync", path: v, target: "/t" }] } } } })],
  ["secrets file", (v) => ({ services: { app: { image: "x" } }, secrets: { s: { file: v } } })],
  ["configs file", (v) => ({ services: { app: { image: "x" } }, configs: { c: { file: v } } })],
];
const spellings = ["secrets/local.env", "secrets/local.env/", "./secrets/local.env", "secrets//local.env", ".//secrets/local.env", "secrets/./local.env", "secrets/x/../local.env", "secrets\\local.env", "./secrets//x/..//local.env"];

test("a declared secret file is refused in every Compose field and every spelling of its path", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "rt-env-secret-fields-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  fs.writeFileSync(path.join(repo, ".gitignore"), "/secrets/\n");
  fs.mkdirSync(path.join(repo, "secrets"));
  fs.writeFileSync(path.join(repo, "secrets", "local.env"), "A=1\n");
  fs.mkdirSync(path.join(repo, ".spec-ralph"));
  const problemsFor = (secret, compose) => {
    fs.writeFileSync(path.join(repo, ".spec-ralph", "environment.json"), JSON.stringify({ version: 1, base_branch: "main", services: ["app"], secret_files: [secret], compose }));
    return loadRecipe(repo).problems.join("\n");
  };
  const abs = (name) => path.join(fs.realpathSync(repo), name);
  for (const [label, build] of secretFields) {
    for (const spelling of [...spellings, abs("secrets/local.env"), abs("secrets//local.env")]) {
      assert.match(problemsFor("secrets/local.env", build(spelling)), /referred to by the Compose model/, `${label}: ${spelling}`);
    }
    // the declared path is spelled differently too
    for (const declared of ["./secrets//local.env", "secrets/local.env/", "secrets/x/../local.env", "secrets\\local.env"]) {
      assert.match(problemsFor(declared, build("secrets/local.env")), /referred to by the Compose model/, `${label}: declared ${declared}`);
    }
    // an unrelated path is not a reference
    assert.equal(problemsFor("secrets/local.env", build("secrets/other.env")), "", label);
    assert.equal(problemsFor("secrets/local.env", build("secrets/local.env.bak")), "", label);
  }
});

// A repo-local symlink to a declared secret is the same file as the secret, in every field that takes a host path and
// whichever way the symlink is spelled; a symlink to an unrelated file is not.
test("a repo-local symlink to a declared secret file is refused in every Compose field; a symlink to another file is not", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "rt-env-secret-symlink-fields-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  fs.writeFileSync(path.join(repo, ".gitignore"), "/secrets/\n");
  for (const dir of ["secrets", "config", ".spec-ralph"]) fs.mkdirSync(path.join(repo, dir));
  fs.writeFileSync(path.join(repo, "secrets", "local.env"), "A=1\n");
  fs.writeFileSync(path.join(repo, "config", "plain.env"), "B=2\n");
  fs.symlinkSync("../secrets/local.env", path.join(repo, "config", "link.env"));
  fs.symlinkSync("local.env", path.join(repo, "secrets", "alias.env"));
  fs.symlinkSync("link.env", path.join(repo, "config", "chain.env"));
  fs.symlinkSync("plain.env", path.join(repo, "config", "other-link.env"));
  const problemsFor = (compose) => {
    fs.writeFileSync(path.join(repo, ".spec-ralph", "environment.json"), JSON.stringify({ version: 1, base_branch: "main", services: ["app"], secret_files: ["secrets/local.env"], compose }));
    return loadRecipe(repo).problems.join("\n");
  };
  for (const [label, build] of secretFields) {
    for (const link of ["config/link.env", "./config//link.env", "secrets/alias.env", "config/chain.env"]) {
      assert.match(problemsFor(build(link)), /referred to by the Compose model/, `${label}: ${link}`);
    }
    assert.equal(problemsFor(build("config/other-link.env")), "", label);
    assert.equal(problemsFor(build("config/plain.env")), "", label);
  }
});
