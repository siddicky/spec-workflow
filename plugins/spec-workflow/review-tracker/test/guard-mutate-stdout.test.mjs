import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { test } from "node:test";
import { createMutationGuard } from "./helpers/mutation-guard.mjs";
import { cleanChildEnv, setupTestEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

test("the mutation report drains before exit when stdout backs up", { timeout: 110_000 }, async (t) => {
  const env = setupTestEnv("rt-guard-mutate-stdout-");
  t.after(env.cleanup);
  const guard = createMutationGuard(path.join(env.root, "repo"));
  const scripts = path.join(PLUGIN_ROOT, "skills/spec-guard/scripts");
  const args = [guard.specsDir, guard.slug, guard.id, guard.modelDir, "--commit", guard.repo.head()];
  const replay = spawnSync(process.execPath, [path.join(scripts, "guard-replay.mjs"), ...args],
    { cwd: env.root, env: cleanChildEnv(), encoding: "utf8" });
  assert.equal(replay.status, 0, replay.stdout + replay.stderr);

  const bin = path.join(env.root, "bin");
  fs.mkdirSync(bin);
  const java = process.env.PATH.split(path.delimiter)
    .map((dir) => path.join(dir, "java")).find((file) => fs.existsSync(file));
  assert.ok(java);
  fs.writeFileSync(path.join(bin, "java"), `#!/bin/sh
case "$*" in
  *tlc2.TLC*)
    if ! cmp -s Budget.tla "$STDOUT_TEST_MODEL/Budget.tla" ||
       ! cmp -s Rules.tla "$STDOUT_TEST_MODEL/Rules.tla"; then
      printf 'Error: %0131072d\\n' 1 >&2
      exit 1
    fi ;;
esac
exec "$STDOUT_TEST_JAVA" "$@"
`, { mode: 0o755 });

  const resultDir = path.join(guard.specsDir, `${guard.slug}.mutation`, guard.id);
  const child = spawn(process.execPath, [path.join(scripts, "guard-mutate.mjs"), ...args], {
    cwd: env.root,
    env: cleanChildEnv({
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      STDOUT_TEST_MODEL: guard.modelDir,
      STDOUT_TEST_JAVA: java,
    }),
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill());
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stdout.pause();
  child.once("exit", () => child.stdout.resume());

  let resume;
  const poll = setInterval(() => {
    if (!fs.existsSync(resultDir) || !fs.readdirSync(resultDir).some((name) => name.endsWith(".json"))) return;
    clearInterval(poll);
    resume = setTimeout(() => child.stdout.resume(), 1_000);
  }, 25);
  t.after(() => {
    clearInterval(poll);
    clearTimeout(resume);
  });
  const [exit] = await once(child, "close");
  assert.equal(exit, 1);

  const name = fs.readdirSync(resultDir).find((file) => file.endsWith(".json"));
  const result = JSON.parse(fs.readFileSync(path.join(resultDir, name), "utf8"));
  const open = result.changes.filter(({ outcome }) => outcome === "open");
  assert.ok(open.length > 0);
  const lines = stdout.trimEnd().split("\n");
  assert.match(lines.at(-1).slice(-100), new RegExp(`, ${open.length} open$`));
  assert.equal(lines.filter((line) => /^open: [^:]+\.tla:\d+:/.test(line)).length, open.length);
});
