import { after, test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { scanEffectSurface } from "../server/effect-surface.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-effect-manifest-constraints-");

test("dependency changes survive manifest-specific parsing", () => {
  const python = 'demo==1.0; platform_version == "release  build"';
  const manifests = {
    "requirements-dev.txt": [python + "\n", python.replace("  build", " build") + "\n"],
    "pyproject.toml": [
      `[project]\ndependencies = ['${python}']\n`,
      `[project]\ndependencies = ['${python.replace("  build", " build")}']\n`,
    ],
    "package.json": [
      '{"dependencies":{"demo":"1.0.0"},"bundleDependencies":false}\n',
      '{"dependencies":{"demo":"1.0.0"},"bundleDependencies":true}\n',
    ],
    "composer.json": ['{"replace":{"acme/legacy":"^1"}}\n', '{"replace":{"acme/legacy":"^2"}}\n'],
    "go.mod": [
      'module example.org/project\nreplace example.org/lib => "../vendor//lib-a"\n',
      'module example.org/project\nreplace example.org/lib => "../vendor//lib-b"\n',
    ],
  };
  const repo = initGitRepo(path.join(env.root, "project"),
    Object.fromEntries(Object.entries(manifests).map(([file, [before]]) => [file, before])));
  const base = repo.head();
  for (const [file, [, afterText]] of Object.entries(manifests)) {
    writeFileSync(path.join(repo.dir, file), afterText);
  }
  repo.git("add", "-A");
  repo.git("commit", "-qm", "change dependency constraints");

  const { new_deps } = scanEffectSurface({ repo: repo.dir, base, head: repo.head() });
  assert.deepEqual(new_deps.map(({ manifest, name, change }) => [manifest, name, change]), [
    ["composer.json", "acme/legacy", "changed"],
    ["go.mod", "example.org/lib", "changed"],
    ["package.json", "demo", "added"],
    ["pyproject.toml", "demo", "changed"],
    ["requirements-dev.txt", "demo", "changed"],
  ]);
});
