import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { cleanChildEnv, initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { judgeDefectFiles, productFilePaths, readDefectFiles, withoutDefectLines } from "../server/defect-files.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-product-list-");

const FILES = [
  "scripts/require_tests.py", "scripts/t.sh", "scripts/t.mjs", "scripts/x.py", "src/cli.js", "src/cli.py", "src/server.py", "src/setup.js",
  "rust/Cargo.toml", "src/value.mjs", "test/value.test.mjs", "tests/data.json", "app/[id]/page.tsx", "pkg/__init__.py", "src/my page.mjs", "Makefile",
  "app/[id].tsx", "src/+page.svelte", "src/it's=x.mjs",
];
const repo = initGitRepo(path.join(T.root, "repo"), Object.fromEntries(FILES.map((file) => [file, "x\n"])));
fs.symlinkSync("value.test.mjs", path.join(repo.dir, "test/link.test.mjs"));
repo.git("add", ".");
repo.git("commit", "-qm", "link");

const row = (cmd, extra = { executed_count: 1 }) => ({ cmd, ...extra });
const judge = (scan, extra = {}) => judgeDefectFiles({ scan, repo: repo.dir, commit: repo.head(), worktree: repo.dir, ...extra });
const listOf = (...files) => `DEFECT-FILES: ${files.map((file) => `\`${file}\``).join(", ")}`;
const accepts = (file, rows, extra = {}) => judge(listOf(file), { rows, ...extra }).accepted;

test("P-5.1 a script is helper code when a check that counted a test runs it and it starts a test runner", () => {
  for (const cmd of [
    "python3 scripts/require_tests.py a_ -- cargo test",
    "A=1 python3 scripts/require_tests.py a_ -- cargo test",
    "python3 -B scripts/require_tests.py a_ -- cargo test",
    "python3 scripts/require_tests.py 'a|b (c) $d' -- cargo test",
    "SR_REPO=api python3 ./scripts/require_tests.py a_ -- cargo test # then; more",
  ]) assert.equal(accepts("scripts/require_tests.py", [row(cmd)]), true, cmd);
  for (const cmd of ["bash scripts/t.sh npx vitest run", "./scripts/t.sh pytest -q", "sh scripts/t.sh node --test a.test.mjs", "sh scripts/t.sh node --no-warnings --test a.test.mjs", "bash scripts/t.sh ./node_modules/.bin/vitest", "bash scripts/t.sh venv/bin/pytest",
    "bash 'scripts/t.sh' npx vitest run", String.raw`bash scripts/t.sh "a\"b" -- npx vitest run`])
    assert.equal(accepts("scripts/t.sh", [row(cmd)]), true, cmd);
});

test("P-5.1 every other file a check command names is product code", () => {
  const product = [
    ["src/cli.js", "node src/cli.js --check"],
    ["src/server.py", "python3 src/server.py & npx vitest run"],
    ["rust/Cargo.toml", "cargo test --manifest-path rust/Cargo.toml"],
    ["src/cli.py", "python3 src/cli.py tests/data.json"],
    ["src/setup.js", "node --require src/setup.js scripts/t.mjs -- node --test a.test.mjs"],
    ["scripts/t.mjs", "node --require src/setup.js scripts/t.mjs -- node --test a.test.mjs"],
    ["scripts/x.py", "cd app && python3 scripts/x.py -- pytest"],
    ["scripts/x.py", "cd app\npython3 scripts/x.py -- pytest"],
    ["src/cli.js", "node src/cli.js -- cargo test && npx vitest run"],
    ["src/cli.js", "node src/cli.js -- cargo test; npm run verify"],
    ["src/cli.js", "node src/cli.js -- cargo test || true"],
    ["src/cli.js", "node src/cli.js -- cargo test | tee out"],
    ["src/cli.js", "node src/cli.js -- cargo test\nnpm test"],
    ["src/cli.js", "node src/cli.js -- cargo test # x\nnpm test"],
    ["src/cli.js", 'node src/cli.js "$RUNNER" -- cargo test'],
    ["src/cli.js", "node src/cli.js `which x` -- cargo test"],
    ["src/cli.js", "( node src/cli.js -- cargo test )"],
    ["src/cli.js", "node src/cli.js build pytest"],
    ["src/cli.js", "node src/cli.js 'cargo test'"],
    ["src/cli.py", "python3 -W error src/cli.py -- pytest"],
    ["src/cli.js", "node -B src/cli.js -- cargo test"],
    ["src/cli.py", "python3 src/cli.py tests/playwright"],
    ["src/cli.js", "node src/cli.js packages/jest"],
    ["src/cli.js", "node src/cli.js npx e2e/cypress"],
    ["src/cli.js", "node src/cli.js pytest \\; -- cargo test"],
    ["scripts/t.sh", 'bash "scripts/\\t.sh" npx vitest run'],
    ["scripts/t.sh", "bash"],
  ];
  for (const [file, cmd] of product) assert.equal(accepts(file, [row(cmd)]), false, cmd);
  const own = "python3 scripts/require_tests.py a_ -- cargo test";
  for (const counted of [{}, { executed_count: 0 }, { executed_count: null }, { executed_count: 1, repro: "T-1/R-1" }])
    assert.equal(accepts("scripts/require_tests.py", [row(own, counted)]), false, JSON.stringify(counted));
});

test("P-5.1 a script the plan names as product code, or any script when the plan cannot be trusted, is product code", () => {
  const rows = [row("python3 scripts/require_tests.py a_ -- cargo test")];
  for (const productFiles of [["scripts/require_tests.py"], ["scripts"], ["scripts/"], null])
    assert.equal(accepts("scripts/require_tests.py", rows, { productFiles }), false, JSON.stringify(productFiles));
  assert.equal(accepts("scripts/require_tests.py", rows, { productFiles: ["src/cli.js"] }), true);
  assert.equal(accepts("test/value.test.mjs", rows, { productFiles: null }), true);
  assert.equal(accepts("scripts/require_tests.py", rows, { productFiles: ["scripts/require_tests.py"], testGlobs: ["scripts/**"] }), false);
  assert.equal(accepts("test/value.test.mjs", rows, { productFiles: ["test"] }), true);
  assert.deepEqual(
    productFilePaths("Files: `a`\n   Product files: `./src/a.mjs`, `b.py:3`\n   `c.sh`\n- **Product files:** `d/e`\nnot Product files: `f`"),
    ["src/a.mjs", "b.py", "c.sh", "d/e"]);
  assert.deepEqual(productFilePaths("`z.mjs`\nProduct files: `a.mjs`"), ["a.mjs"]);
});

test("P-4.1 a usable list is one bare line of backticked paths relative to the repo root", () => {
  assert.deepEqual(readDefectFiles("x\nDEFECT-FILES: `a/b:37`, `c.mjs:37-102`,`d:37,77-102`\ny"), { files: ["a/b", "c.mjs", "d"], why: null });
  for (const scan of ["", "DEFECT-FILES:", "DEFECT-FILES: a/b", "- DEFECT-FILES: `a`", "DEFECT-FILES: `a` and `b`", "DEFECT-FILES: `/a`", "DEFECT-FILES: `../x`",
    "DEFECT-FILES: ``", "DEFECT-FILES: `a`\nDEFECT-FILES: `b`", "DEFECT-FILES: `a`\nsee defect-files above", "Files: DEFECT-FILES: `a`", "**DEFECT-FILES:** `a`", " DEFECT-FILES: `a`", "    DEFECT-FILES: `a`", "\tDEFECT-FILES: `a`"])
    assert.ok(readDefectFiles(scan).why, scan);
});

test("P-7.2 every line with no letter before DEFECT-FILES is left out of the word count", () => {
  const taken = ["DEFECT-FILES: `a`", "## DEFECT-FILES: x", "> * **Defect-Files** x", "1. defect-files: x", "  `DEFECT-FILES`"];
  assert.equal(withoutDefectLines(["keep", ...taken, "see DEFECT-FILES: x"].join("\n")), "keep\nsee DEFECT-FILES: x");
});

test("P-4.1 a listed path that is not a regular file of the reviewed commit rejects the list", () => {
  assert.equal(accepts("test/value.test.mjs", []), true);
  for (const file of ["test/missing.test.mjs", "test", "test/link.test.mjs"]) {
    const verdict = judge(listOf(file));
    assert.equal(verdict.accepted, false, file);
    assert.match(verdict.why, /not a regular file tracked/, file);
  }
  assert.equal(judge(listOf("test/value.test.mjs"), { commit: "0".repeat(40) }).accepted, false);
  assert.equal(accepts("src/value.mjs", [], { testGlobs: ["src/**"] }), true);
});

test("P-4.1 a list is judged in a commit whose file listing is far longer than 300 KB", () => {
  const large = initGitRepo(path.join(T.root, "large"), { "test/value.test.mjs": "x\n" });
  const blob = large.git("rev-parse", "HEAD:test/value.test.mjs");
  const entries = Array.from({ length: 4000 }, (_, i) => `100644 ${blob}\tsrc/${"a".repeat(110)}/${i}.mjs\n`).join("");
  execFileSync("git", ["-C", large.dir, "update-index", "--index-info"], { input: entries, env: cleanChildEnv() });
  large.git("commit", "-qm", "large");
  const verdict = judgeDefectFiles({ scan: listOf("test/value.test.mjs"), repo: large.dir, commit: large.head(), worktree: large.dir });
  assert.deepEqual(verdict, { files: ["test/value.test.mjs"], accepted: true, why: null });
});

test("P-3.2 a product file the PLAN or ATTEST line names, in any spelling, must be listed", () => {
  const list = listOf("test/value.test.mjs");
  for (const named of [
    "src/value.mjs", "src/value.mjs:3", "`src/value.mjs:3-9,12`", "(value.mjs)", "value.mjs.", `${repo.dir}/src/value.mjs`, "./src/value.mjs",
    "[x](src/value.mjs#L3)", "src/value.mjs:3,test/value.test.mjs", "_src/value.mjs_", "app/[id]/page.tsx", "pkg/__init__.py", "src/value.mjs::four",
    "`src/my page.mjs:3`", "my page.mjs", `${repo.dir}/Makefile`,
    "[id].tsx", "+page.svelte", "src/it's=x.mjs", "value.mjs_", "./Makefile", "-src/value.mjs", "@src/value.mjs", "src/value.mjs-3",
    "/value.mjs", "…/value.mjs", "(.../value.mjs:3)",
  ]) {
    for (const line of [`ATTEST T-1: FIXED — see ${named}`, `PLAN: DEVIATES — ${named} differs`, `- **PLAN:** DEVIATES ${named}`])
      assert.match(judge(`${list}\n${line}`).why ?? "accepted", /PLAN or ATTEST line names/, line);
  }
  const worktree = "/srv/Build Space/L-1";
  for (const file of ["src/value.mjs", "src/my page.mjs", "Makefile"]) {
    for (const line of [`ATTEST T-1: FIXED — see \`${worktree}/${file}:3\``, `PLAN: DEVIATES — ${worktree}/${file} differs`])
      assert.equal(judge(`${list}\n${line}`, { worktree }).accepted, false, line);
  }
  assert.equal(judge(`${list}\nATTEST T-1: FIXED — ran ${worktree}/test/value.test.mjs`, { worktree }).accepted, true);
  assert.equal(judge(`${list}\nATTEST T-1: FIXED — ran test/value.test.mjs; lue.mjs, /other/src/value.mjs, src/value.mjs.map, value.mjsx, my-value.mjs, src/value.mjs/x`).accepted, true);
  assert.equal(judge(`${list}\nATTEST T-1: FIXED — the Makefile is unchanged`).accepted, true);
  assert.equal(judge(`${list}\nsrc/value.mjs is fine\nATTEST T-1: FIXED — ok`).accepted, true);
  assert.equal(judge(`${listOf("test/value.test.mjs", "scripts/t.sh")}\nPLAN: DEVIATES scripts/t.sh`, { rows: [row("bash scripts/t.sh pytest")] }).accepted, true);
});
