import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { COMPANION_ROOT, cleanChildEnv, setupTestEnv } from "./helpers/env.mjs";
import { blockedReason } from "../companions/_shared/no-test-run.mjs";
import { cheatList } from "../server/prompts.mjs";

let T;
after(() => T?.cleanup());
T = setupTestEnv("rt-no-test-run-multi-runner-");
delete process.env.SPEC_RALPH_ALLOW_FULL_SUITE;

const HOOK_DIR = path.join(COMPANION_ROOT, "_shared");
const REACHABLE_TESTS = path.resolve(HOOK_DIR, "../../bin/reachable-tests.mjs");

const numbered = (count, name) => Array.from({ length: count }, (_, i) => name(i + 1));

function makeRepo(name, files) {
  const dir = path.join(T.root, name);
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), "");
  }
  return dir;
}

const runHook = (command, cwd, env = {}, hookDir = HOOK_DIR) =>
  spawnSync("/bin/sh", [path.join(HOOK_DIR, "no-test-run.sh"), process.execPath, path.join(hookDir, "no-test-run.mjs")], {
    input: JSON.stringify({ tool_name: "Bash", cwd, tool_input: { command } }),
    encoding: "utf8",
    env: cleanChildEnv(env),
  });

function assertBlocked(command, cwd, says = "") {
  const reason = blockedReason(command, cwd);
  assert.ok(reason?.includes(says), `expected a refusal with "${says}" of: ${command} (got: ${reason})`);
}
const assertAllowed = (command, cwd) => assert.equal(blockedReason(command, cwd), null, command);

test("P-6.1: a bare run of the five runners is blocked in a repository with 16 test files", () => {
  const layouts = [
    makeRepo("large-suffix", numbered(16, (i) => `test/t${i}.test.js`)),
    makeRepo("large-jest-directory", numbered(16, (i) => `src/__tests__/t${i}.js`)),
    makeRepo("large-mixed", [
      ...["a.test.mjs", "b.spec.tsx", "test_c.py", "d_test.py", "e_test.go", "f_test.rs", "GTest.php", "HSpec.php"].map((f) => `tests/${f}`),
      ...numbered(8, (i) => `lib/__tests__/deep/t${i}.ts`),
    ]),
  ];
  const bare = [
    "vitest",
    "npx vitest run",
    "pnpm vitest",
    "yarn jest",
    "bun vitest",
    "node node_modules/.bin/jest",
    "node_modules/.bin/jest",
    "jest",
    "pytest",
    "pipenv run pytest",
    "python3 -m pytest",
    'pytest -m "not slow"',
    "pytest --lf",
    "pytest --last-failed",
    "vendor/bin/phpunit",
    "./vendor/bin/pest",
    "pyt\\\nest",
  ];
  for (const cwd of layouts) for (const command of bare) assertBlocked(command, cwd, REACHABLE_TESTS);
  for (const command of bare) {
    const ran = runHook(command, layouts[1]);
    assert.equal(ran.status, 2, command);
    assert.ok(ran.stderr.includes(REACHABLE_TESTS), ran.stderr);
  }
  const spacedRepo = makeRepo("shop api", numbered(16, (i) => `test/t${i}.test.js`));
  for (const dir of [layouts[1], spacedRepo]) {
    const git = spawnSync("git", ["init", "-q", dir], { encoding: "utf8", env: cleanChildEnv() });
    assert.equal(git.status, 0, git.stderr);
  }
  const spacedHookDir = path.join(T.root, "Plugin Cache/companions/_shared");
  fs.mkdirSync(spacedHookDir, { recursive: true });
  fs.copyFileSync(path.join(HOOK_DIR, "no-test-run.mjs"), path.join(spacedHookDir, "no-test-run.mjs"));
  fs.symlinkSync(path.resolve(HOOK_DIR, "../../bin"), path.resolve(spacedHookDir, "../../bin"));
  for (const [hookDir, command, cwd] of [[HOOK_DIR, "jest", layouts[1]], [spacedHookDir, "jest", layouts[1]], [HOOK_DIR, "cd 'shop api' && jest", T.root]]) {
    const { stderr } = runHook(command, cwd, {}, hookDir);
    assert.ok(stderr.includes(path.resolve(hookDir, "../../bin/reachable-tests.mjs")), stderr);
    const [, advised, ...rest] = stderr.split("`");
    assert.equal(rest.length, 1, stderr);
    const listed = spawnSync(advised, { shell: true, cwd, encoding: "utf8", env: cleanChildEnv() });
    assert.equal(listed.status, 0, listed.stderr);
  }

  const launchers = [
    "npx --yes jest@29",
    "pnpx vitest",
    "bunx jest",
    "npm exec jest",
    "npm x -- vitest run",
    "pnpm run jest",
    "pnpm exec vitest run",
    "pnpm dlx vitest",
    "pnpm --filter web vitest",
    "yarn run jest",
    "yarn dlx vitest",
    "bun run vitest",
    "bun x jest",
    "uv run pytest",
    "uv run --with pytest-xdist python -m pytest",
    "poetry run pytest",
    "python -m pytest",
    "php vendor/bin/phpunit",
    "CI=1 timeout 60 jest --coverage",
    "bash -c 'vitest run'",
    "npx -c 'jest --ci'",
    "pnpm exec -c 'jest --ci'",
    "npx node@22 node_modules/.bin/jest",
    "python3.12 -um pytest",
    "uv run -m pytest",
    "cd src && jest",
  ];
  const notSelected = [
    'pytest -k ""',
    'pytest -k "" src',
    "pytest -k",
    "pytest -k=",
    "jest -t --coverage",
    "vitest related",
    "jest --findRelatedTests",
    "pytest -n 4 --maxfail 2 -c pytest.ini",
    "jest -t tax -t ''",
    "vitest --changed=false",
    "jest --onlyChanged=main",
    "jest --listTests false",
    "jest -- src",
    "jest 2> 'out file'",
    "SPEC_RALPH_ALLOW_FULL_SUITE=1 bash -c 'SPEC_RALPH_ALLOW_FULL_SUITE=0 jest'",
    "phpunit --testsuite unit",
    "jest src",
    "jest --coverage src",
    "jest 'src/**/*.js'",
    "pytest tests/missing.py",
    "jest $(git ls-files)",
  ];
  for (const command of [...launchers, ...notSelected]) assertBlocked(command, layouts[1], REACHABLE_TESTS);
  assertBlocked("cd lib && jest", layouts[2], REACHABLE_TESTS);

  const large = layouts[1];
  const small = makeRepo("small-sibling", ["test/only.test.js"]);
  makeRepo("small-outside", ["test/only.test.js"]);
  makeRepo("$API", ["test/only.test.js"]);
  fs.symlinkSync("../small-outside", path.join(small, "export"));
  for (const command of [
    "pnpm -C ../large-jest-directory vitest",
    "pnpm --dir=../large-jest-directory vitest",
    "pnpm -C ../large-jest-directory exec -c 'vitest run'",
    "yarn --cwd ../large-jest-directory jest",
    "bun --cwd ../large-jest-directory vitest",
    "uv --directory ../large-jest-directory run pytest",
    "poetry -C ../large-jest-directory run pytest",
    `pnpm -C ~/${path.relative(os.homedir(), large)} vitest`,
  ])
    assertBlocked(command, small, large);
  assertAllowed("pnpm -C ../large-jest-directory vitest src/__tests__/t1.js; vitest", small);
  assertAllowed("pnpm -C ../small-sibling vitest", large);
  assertAllowed(`pnpm -C '~/${path.relative(os.homedir(), large)}' vitest`, small);
  for (const command of [
    "pnpm -C ../small-sibling vitest; vitest",
    "pnpm -C ../missing vitest",
    'pnpm -C "$API" vitest',
    'pnpm -C "../$API" vitest',
    "cd ../small-sibling/export && jest",
  ])
    assertBlocked(command, large, large);

  const workspace = makeRepo("workspace", []);
  const web = makeRepo("workspace/web", []);
  const largeCheckout = makeRepo("workspace/large", numbered(16, (i) => `pkg/t${i}.test.js`));
  makeRepo("workspace/docs", ["pkg/only.test.js"]);
  makeRepo("workspace/api", ["pkg/test_smoke.py", "pkg/src/app.py", ...numbered(16, (i) => `test/t${i}.test.js`)]);
  fs.symlinkSync("large/pkg", path.join(workspace, "large-link"));
  fs.symlinkSync("docs/pkg", path.join(workspace, "docs-link"));
  fs.symlinkSync("pkg/src", path.join(workspace, "api/shortcut"));
  for (const command of ["pnpm -C ../large-link vitest", "cd ../large-link && vitest", "pnpm -C ../large-link exec -c vitest"])
    assertBlocked(command, web, `--repo '${largeCheckout}'`);
  for (const command of [
    "pnpm -C ../docs-link vitest",
    "cd ../docs-link && vitest",
    "uv --directory ../api/shortcut/.. run pytest test_smoke.py",
    "cd ../large-link && vitest t1.test.js",
  ])
    assertAllowed(command, web);
});

test("P-6.2: more than 15 named files, or more than half of a directory with 3 or more test files, is blocked", () => {
  const languages = [
    { runners: ["vitest run", "jest"], name: (i) => `t${i}.test.js`, helpers: ["setup.js", "helper.js", "data.js"] },
    { runners: ["pytest"], name: (i) => `test_t${i}.py`, helpers: ["conftest.py", "__init__.py", "helper.py"] },
    { runners: ["vendor/bin/phpunit", "vendor/bin/pest"], name: (i) => `T${i}Test.php`, helpers: ["Pest.php", "Helper.php", "TestCase.php"] },
  ];
  for (const [n, { runners, name, helpers }] of languages.entries()) {
    const sizes = { two: 2, three: 3, four: 4, helped: 3, many: 32 };
    const cwd = makeRepo(`shares-${n}`, [
      ...Object.entries(sizes).flatMap(([dir, count]) => numbered(count, (i) => `${dir}/${name(i)}`)),
      ...helpers.map((file) => `helped/${file}`),
    ]);
    for (const runner of runners) {
      const naming = (count, dir) => [runner, ...numbered(count, (i) => `${dir}/${name(i)}`)].join(" ");
      assertBlocked(naming(2, "three"), cwd, "2 of the 3");
      assertBlocked(naming(3, "helped"), cwd, "3 of the 3");
      assertBlocked(naming(16, "many"), cwd, "names 16 test files");
      for (const [count, dir] of [[1, "two"], [1, "three"], [2, "four"], [15, "many"]]) assertAllowed(naming(count, dir), cwd);
    }
  }
  const custom = makeRepo("custom-names", ["checks/a.js", "checks/b.js", "checks/c.test.js", "checks/d.js"]);
  assertBlocked("jest checks/a.js checks/b.js", custom, "2 of the 3");
  assertAllowed("jest checks/a.js", custom);
});

test("P-6.3: targeted runs, small repositories, the override and the existing rules behave as specified", () => {
  const large = makeRepo("large-targeted", [
    ...numbered(16, (i) => `test/t${i}.test.js`),
    "__tests__/cart.js",
    "__tests__/order.js",
    "__tests__/price.js",
    "tests/test_a.py",
    "tests/test_b.py",
    "tests/ATest.php",
    "tests/BTest.php",
    "src/a.ts",
    "src/a.js",
    "src/near.test.js",
    "src/deep/helper.js",
    "nested/.git/HEAD",
    "detached/notes.txt",
    "pytest.ini",
    "run-all.sh",
  ]);
  fs.symlinkSync("__tests__", path.join(large, "linked"));
  fs.symlinkSync("loop", path.join(large, "loop"));
  fs.symlinkSync("src/deep", path.join(large, "inner"));
  fs.symlinkSync(path.join(large, "__tests__"), path.join(large, "absolute"));
  fs.symlinkSync("../four-tests", path.join(large, "outside"));
  fs.symlinkSync("../../missing/.git", path.join(large, "detached/.git"));
  for (const i of numbered(41, (n) => n)) fs.symlinkSync(i === 1 ? "__tests__" : `hop${i - 1}`, path.join(large, `hop${i}`));
  const targeted = [
    "jest __tests__/cart.js",
    "npx vitest run test/t1.test.js test/t2.test.js --reporter dot",
    "pytest tests/test_a.py::TestX::test_y",
    "pytest -n 4 --maxfail 2 -c pytest.ini tests/test_a.py::TestX::test_y",
    "vendor/bin/phpunit --configuration phpunit.xml tests/ATest.php",
    "pnpm -C __tests__ jest cart.js",
    "pytest tests/test_a.py > out.log 2>&1",
    "jest linked/cart.js",
    "jest --root=__tests__ cart.js",
    "jest __tests__/cart.js --reporters default",
    `jest ${large}/__tests__/cart.js`,
    "jest ../large-targeted/__tests__/cart.js",
    "jest absolute/cart.js",
    "jest hop40/cart.js",
    "jest inner/../near.test.js",
    "jest --root=inner/.. near.test.js",
    "pnpm -C inner/.. jest near.test.js",
    "cd inner && jest ../near.test.js",
    "cd inner/.. && jest __tests__/cart.js",
    "cd outside && cd .. && jest __tests__/cart.js",
    "cd nested && jest",
    "cd detached && jest",
    "jest -- __tests__/cart.js",
    "jest --ci -- __tests__/cart.js",
    "node node_modules/.bin/jest __tests__/cart.js",
    "node tools/time jest",
    "php tools/time pest",
    "python3 -m pytest -k tax",
    "jest __tests__/cart.js > /tmp/out-$(date +%s).log",
    "vitest -t 'adds the tax'",
    "jest --testNamePattern=tax",
    "jest -t '' -t tax",
    'vitest -t "\\" > "',
    "npm exec jest -- -t tax",
    "pytest -k tax",
    "pytest -k='tax and not slow'",
    "vendor/bin/phpunit --filter testTax",
    "./vendor/bin/pest --filter=tax",
    "vitest related src/a.ts",
    "jest --findRelatedTests src/a.js",
    "vitest --changed",
    "jest --onlyChanged",
    "vitest --changed=main",
    "vitest --changed HEAD~1",
    "jest --listTests true",
    "pytest --collect-only",
    "pytest --co -q",
    "jest --listTests",
    "vitest --version",
    "pytest -V",
    "jest --help",
    "SPEC_RALPH_ALLOW_FULL_SUITE=1 jest",
    "SPEC_RALPH_ALLOW_FULL_SUITE=0 SPEC_RALPH_ALLOW_FULL_SUITE=1 jest",
    "SPEC_RALPH_ALLOW_FULL_SUITE=1 bash -c 'pytest'",
    "SPEC_RALPH_ALLOW_FULL_SUITE=1 pytest tests/test_a.py tests/test_b.py",
    "pnpm add -D vitest",
    "npx --version",
    "grep -rn 'jest' src",
    "git commit -m 'run jest; pytest'",
  ];
  for (const command of targeted) assertAllowed(command, large);
  for (const command of ["jest __tests__/cart.js", "pytest -k tax", "ls -la"]) assert.equal(runHook(command, large).status, 0, command);

  assertBlocked("SPEC_RALPH_ALLOW_FULL_SUITE=0 jest", large);
  assertBlocked("pytest pytest.ini", large, REACHABLE_TESTS);
  assertBlocked("jest loop/cart.js", large, REACHABLE_TESTS);
  assertBlocked("jest hop41/cart.js", large, REACHABLE_TESTS);
  assertBlocked("jest --config __tests__ cart.js", large, REACHABLE_TESTS);
  assert.equal(runHook("jest", large, { SPEC_RALPH_ALLOW_FULL_SUITE: "1" }).status, 0);
  assert.equal(runHook("node --test", large, { SPEC_RALPH_ALLOW_FULL_SUITE: "1" }).status, 2);

  const limit = makeRepo("fifteen-tests", [
    ...numbered(15, (i) => `test/t${i}.test.js`),
    ...["node_modules", "vendor", ".venv", "dist", "build", ".spec-ralph"].map((dir) => `${dir}/x.test.js`),
  ]);
  const small = makeRepo("four-tests", [
    ...numbered(4, (i) => `tests/test_${i}.py`),
    "tests/conftest.py",
    "tests/__init__.py",
    ...numbered(20, (i) => `tests/fixtures/case${i}.py`),
    ...numbered(20, (i) => `tests/__fixtures__/test_case${i}.py`),
    ...numbered(20, (i) => `.claude/specs/feature${i}.md`),
  ]);
  for (const cwd of [limit, small])
    for (const command of ["vitest", "npx jest", "pytest", "pytest tests", "python -m pytest", "vendor/bin/phpunit", "./vendor/bin/pest"]) assertAllowed(command, cwd);
  assert.equal(runHook("pytest", small).status, 0);
  assertAllowed("cd ../four-tests && pytest", large);
  const lane = makeRepo("four-tests/.spec-ralph/lane", numbered(16, (i) => `t${i}.test.js`));
  fs.symlinkSync("../..", path.join(lane, "up"));
  assertBlocked("cd up && jest", lane, REACHABLE_TESTS);
  for (const command of [
    "jest ../fifteen-tests/test/t1.test.js",
    "cd outside && pytest",
    "pytest outside/tests/test_1.py",
    "jest outside/../fifteen-tests/test/t1.test.js",
    "jest outside/../large-targeted/__tests__/cart.js",
    "jest --root=outside tests/test_1.py",
  ])
    assertBlocked(command, large, REACHABLE_TESTS);

  for (const command of ["node --test", "node --test test", "node --test test/*.test.js", "zsh run-all.sh", "zsh run-all.sh $(ls)", "echo `node --test test/t1.test.js`"])
    assertBlocked(command, large);
  for (const command of ["node --test test/t1.test.js", "zsh run-all.sh test/t1.test.js"]) assertAllowed(command, large);

  const list = cheatList({
    repos: [{ dir: large, base: "0", head: "1" }],
    planPath: path.join(large, "plan.md"),
    planSha256: "0",
    logs: [path.join(large, "check.log")],
    twinLogs: [path.join(large, "twin.log")],
  });
  const commands = [...list.matchAll(/^- [^`]+: `([^`]+)`$/gm)].map((m) => m[1]);
  assert.equal(commands.length, 9);
  assert.ok(commands.some((command) => /awk .*jest/s.test(command)));
  for (const command of commands) {
    assertAllowed(command, large);
    assert.equal(runHook(command, large).status, 0, command);
  }
});
