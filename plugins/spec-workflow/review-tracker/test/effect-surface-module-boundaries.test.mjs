import { after, test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { scanEffectSurface } from "../server/effect-surface.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-effect-module-boundaries-");

test("only actual module specifiers produce import effects", () => {
  const repo = initGitRepo(path.join(env.root, "project"), { "README.md": "# Project\n" });
  const base = repo.head();
  const sources = {
    "after-import.go": 'package project\nimport "fmt"\nconst label = "net/http"\nvar _ = fmt.Sprint\n',
    "import-prefix.go": 'package project\nfunc labelForLog() string {\n importPath := "net/http"\n return importPath\n}\n',
    "computed.cjs": 'module.exports = require("net" + "work-helpers");\n',
    "constructor.cjs": 'module.exports = require("node:sqlite").DatabaseSync;\n',
  };
  for (const [file, text] of Object.entries(sources)) writeFileSync(path.join(repo.dir, file), text);
  repo.git("add", "-A");
  repo.git("commit", "-qm", "add module fixtures");

  const { effects } = scanEffectSurface({ repo: repo.dir, base, head: repo.head() });
  assert.deepEqual(effects.map(({ file, line, kind }) => [file, line, kind]), [
    ["constructor.cjs", 1, "db"],
  ]);
});
