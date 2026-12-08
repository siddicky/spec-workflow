// A [new] test check that passes on the base because the test files it names do not exist yet (vitest and
// `encore test` run the files that exist and exit 0): bin/lane-iter.mjs missingNamedTests / newCheckMissingTests,
// the vacuous / missing_tests fields of a base row, the Baseline prompt wording and the green non_run mark.
// The four commands are the real ones from the failing run (lanes L-7, L-12, L-15, L-16); the fixture tree has the
// files that existed at each lane's base commit (checked against `git ls-tree` of that commit).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { missingNamedTests, newCheckMissingTests } from "../bin/lane-iter.mjs";

const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "vacuous-checks-"));
let passed = 0, failed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL: ${name}\n  ${String(e.message).split("\n").join("\n  ")}`);
  }
};
const put = (dir, rel, text = "") => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const ENCORE = "SR_REPO=iwc-microservices /Users/siddicky/.encore/bin/encore test";
const AC4 = `${ENCORE} messaging/history-import.test.ts messaging/legacy-ingest.test.ts messaging/legacy-sync-health.test.ts messaging/member-thread-hops.test.ts legacy/member-tags.test.ts legacy/messages-sync.test.ts legacy/manifest-coverage.test.ts`;
const AC6 = `${ENCORE} messaging/member-start-thread.test.ts messaging/member-thread-hops.test.ts legacy/member-tags.test.ts legacy/messages-sync.test.ts legacy/manifest-coverage.test.ts`;
const AC7 = `${ENCORE} messaging/member-block.test.ts messaging/live-legacy-block.test.ts messaging/member-thread-hops.test.ts legacy/member-tags.test.ts legacy/manifest-coverage.test.ts legacy/messages-sync.test.ts`;
const AC10 = "SR_REPO=iwc-live npm --prefix app run test -- resources/js/live/__tests__/inbox.spec.ts resources/js/live/lib/__tests__/memberInbox.spec.ts resources/js/live/stage-core/__tests__/thread.spec.ts resources/js/host/__tests__/env.spec.ts resources/js/host/__tests__/standalone.spec.ts";

try {
  // ---- the four real commands against a tree where some named files exist and some do not
  const ms = path.join(root, "ms"); // an iwc-microservices base: the six old files, none of the new ones
  for (const f of ["messaging/legacy-ingest", "messaging/legacy-sync-health", "messaging/member-thread-hops", "legacy/member-tags", "legacy/messages-sync", "legacy/manifest-coverage"]) put(ms, `${f}.test.ts`);
  check("AC-4: only the file the step creates is missing", () => assert.deepEqual(missingNamedTests(ms, AC4), ["messaging/history-import.test.ts"]));
  check("AC-6: only the file the step creates is missing", () => assert.deepEqual(missingNamedTests(ms, AC6), ["messaging/member-start-thread.test.ts"]));
  check("AC-7: both new files are missing, in command order", () => assert.deepEqual(missingNamedTests(ms, AC7), ["messaging/member-block.test.ts", "messaging/live-legacy-block.test.ts"]));
  check("the program (an absolute encore path), `test` and the SR_REPO assignment are never reported", () => {
    const all = missingNamedTests(path.join(root, "empty"), AC7);
    assert.equal(all.length, 6);
    for (const w of ["test", "run", "SR_REPO=iwc-microservices", "/Users/siddicky/.encore/bin/encore", "iwc-microservices"]) assert.equal(all.includes(w), false, w);
  });
  // a workspace selector runs in a package directory the command never names
  const mono = path.join(root, "mono");
  put(mono, "apps/web/src/foo.test.ts");
  execFileSync("git", ["init", "-q", mono]);
  check("pnpm --filter: a file under the package directory is present", () => assert.deepEqual(missingNamedTests(mono, "pnpm --filter web test -- src/foo.test.ts"), []));
  check("npm -w: a file under the package directory is present", () => assert.deepEqual(missingNamedTests(mono, "npm -w web test -- src/foo.test.ts"), []));
  put(mono, "apps/api/src/sib.test.ts");
  put(mono, "apps/api/tests/checkout.test.ts");
  check("pnpm --filter: a same-named file in a sibling package does not count", () => assert.deepEqual(missingNamedTests(mono, "pnpm --filter web test -- src/sib.test.ts"), ["src/sib.test.ts"]));
  check("cd <pkg>: a same-named file in a sibling package does not count", () => {
    assert.deepEqual(missingNamedTests(mono, "cd apps/web && npm test -- src/sib.test.ts"), ["src/sib.test.ts"]);
    assert.deepEqual(missingNamedTests(mono, "cd apps/web && npx vitest run tests/checkout.test.ts"), ["tests/checkout.test.ts"]);
  });
  // a wrapper script that runs the runner from a subdirectory of its own names files relative to that directory
  const wrap = path.join(root, "wrap");
  put(wrap, "scripts/console-strict.sh", "#!/bin/sh\n");
  put(wrap, "console/app/src/lanes/osa.test.tsx");
  execFileSync("git", ["init", "-q", wrap]);
  check("wrapper script: a file found once under a subdirectory is present", () => assert.deepEqual(missingNamedTests(wrap, "bash scripts/console-strict.sh src/lanes/osa.test.tsx"), []));
  check("wrapper script: an absent file is still missing", () => assert.deepEqual(missingNamedTests(wrap, "bash scripts/console-strict.sh src/lanes/absent.test.tsx"), ["src/lanes/absent.test.tsx"]));
  put(wrap, "other/app/src/lanes/osa.test.tsx");
  check("wrapper script: a file found under two subdirectories is not taken as present", () => assert.deepEqual(missingNamedTests(wrap, "bash scripts/console-strict.sh src/lanes/osa.test.tsx"), ["src/lanes/osa.test.tsx"]));
  put(mono, "apps/web/package.json", '{"name":"@acme/frontend"}');
  put(mono, "apps/frontend/tests/checkout.test.ts");
  put(mono, "tests/checkout.test.ts");
  check("scoped selectors use the manifest even when another directory matches the package name", () => {
    for (const selector of ["pnpm --filter @acme/frontend", "npm -w @acme/frontend"]) {
      assert.deepEqual(missingNamedTests(mono, `${selector} test -- src/foo.test.ts tests/checkout.test.ts`), ["tests/checkout.test.ts"]);
    }
  });
  check("a selector with no manifest or directory match retains the fallback", () => assert.deepEqual(missingNamedTests(mono, "pnpm --filter @acme/unresolved test -- src/foo.test.ts"), []));
  check("pnpm --filter: a file absent everywhere is still missing", () => assert.deepEqual(missingNamedTests(mono, "pnpm --filter web test -- src/bar.test.ts"), ["src/bar.test.ts"]));
  put(ms, "messaging/history-import.test.ts");
  put(ms, "messaging/member-block.test.ts");
  put(ms, "messaging/live-legacy-block.test.ts");
  put(ms, "messaging/member-start-thread.test.ts");
  check("once the step has written the files nothing is missing", () => {
    for (const c of [AC4, AC6, AC7]) assert.deepEqual(missingNamedTests(ms, c), []);
  });

  const live = path.join(root, "live"); // an iwc-live base: the files sit under app/, the command names them relative to app/
  for (const f of ["live/lib/__tests__/memberInbox", "live/stage-core/__tests__/thread", "host/__tests__/env", "host/__tests__/standalone"]) put(live, `app/resources/js/${f}.spec.ts`);
  check("AC-10: the files that exist under app/ are present, the new one is missing", () => assert.deepEqual(missingNamedTests(live, AC10), ["resources/js/live/__tests__/inbox.spec.ts"]));
  check("AC-10: `app`, `run`, `test` and `--` are never reported", () => {
    const all = missingNamedTests(path.join(root, "empty"), AC10);
    assert.equal(all.length, 5);
    for (const w of ["app", "run", "test", "npm", "--", "--prefix"]) assert.equal(all.includes(w), false, w);
  });
  put(live, "app/resources/js/live/__tests__/inbox.spec.ts");
  check("AC-10: present under app/ once written", () => assert.deepEqual(missingNamedTests(live, AC10), []));
  check("AC-10: a file at the repo root counts as present too (a found file under any candidate dir counts)", () => {
    const flat = path.join(root, "flat");
    put(flat, "app/x"); // app/ exists, the specs are at the root
    for (const f of ["live/__tests__/inbox", "live/lib/__tests__/memberInbox", "live/stage-core/__tests__/thread", "host/__tests__/env", "host/__tests__/standalone"]) put(flat, `resources/js/${f}.spec.ts`);
    assert.deepEqual(missingNamedTests(flat, AC10), []);
  });
  check("AC-10: without an app/ directory nothing makes the paths resolvable, so all five are missing", () => {
    const bare = path.join(root, "bare");
    fs.mkdirSync(bare);
    assert.equal(missingNamedTests(bare, AC10).length, 5);
  });

  // ---- how a directory reaches the command
  const dd = path.join(root, "dd");
  put(dd, "pkg/src/a.test.ts");
  put(dd, "pkg/x.spec.ts");
  const dirForms = [
    ["--prefix app style: `--prefix pkg`", "npm --prefix pkg run test -- src/a.test.ts src/b.test.ts"],
    ["--prefix=pkg", "npm --prefix=pkg run test -- src/a.test.ts src/b.test.ts"],
    ["cd pkg && ...", "cd pkg && npx vitest run src/a.test.ts src/b.test.ts"],
    ["-C pkg", "runner -C pkg src/a.test.ts src/b.test.ts"],
    ["--dir pkg", "runner --dir pkg src/a.test.ts src/b.test.ts"],
  ];
  for (const [name, cmd] of dirForms)
    check(`${name}: a file found under the directory is present, an absent one is reported`, () => assert.deepEqual(missingNamedTests(dd, cmd), ["src/b.test.ts"]));
  check("a token that is not a directory is no candidate", () => assert.deepEqual(missingNamedTests(dd, "runner pkg/src/a.test.ts src/a.test.ts"), ["src/a.test.ts"]));

  // ---- words and tokens that are never reported
  const em = path.join(root, "empty");
  fs.mkdirSync(path.join(em, "test"), { recursive: true });
  fs.mkdirSync(path.join(em, "run"));
  check("run, test and the program token are not reported even when they are directories or look like tests", () => {
    assert.deepEqual(missingNamedTests(em, "npm run test"), []);
    assert.deepEqual(missingNamedTests(em, "yarn test"), []);
    assert.deepEqual(missingNamedTests(em, "./tests/missing.spec.sh --flag"), []); // a program, not a named test
    assert.deepEqual(missingNamedTests(em, "pytest tests/"), []);
    assert.deepEqual(missingNamedTests(em, "make test && ./tests/run.test.sh"), []);
  });
  check("a program that is not the first word of a later segment is still a program there", () => {
    assert.deepEqual(missingNamedTests(em, "echo ok && ./tests/missing.spec.sh"), []);
    assert.deepEqual(missingNamedTests(em, "echo ok && vitest run tests/missing.spec.ts"), ["tests/missing.spec.ts"]);
  });
  check("a quoted path with a space is one path", () => {
    put(em, "tests/my feature.test.mjs");
    assert.deepEqual(missingNamedTests(em, 'node --test --test-reporter=tap "tests/my feature.test.mjs"'), []);
    assert.deepEqual(missingNamedTests(em, "node --test 'tests/other one.test.mjs'"), ["tests/other one.test.mjs"]);
    fs.rmSync(path.join(em, "tests"), { recursive: true, force: true });
  });
  check("globs, $VARs, ~ and absolute paths are skipped", () => {
    assert.deepEqual(missingNamedTests(em, "vitest run 'src/**/*.test.ts' tests/*.spec.ts"), []);
    assert.deepEqual(missingNamedTests(em, "vitest run $FILES"), []);
    assert.deepEqual(missingNamedTests(em, "vitest run tests/$NAME.test.ts"), []);
    assert.deepEqual(missingNamedTests(em, "vitest run ~/x/a.test.ts /abs/b.test.ts"), []);
    assert.deepEqual(missingNamedTests(em, "vitest run tests/${NAME}.test.ts"), []);
    assert.deepEqual(missingNamedTests(em, "vitest run $DIR/a.test.ts tests/real.test.ts /abs/b.test.ts tests/*.spec.ts"), ["tests/real.test.ts"]);
  });
  check("a directory the harness cannot resolve means the named files cannot be judged", () => {
    assert.deepEqual(missingNamedTests(em, "cd $SPEC_RALPH_WS/app && vitest run tests/missing.spec.ts"), []);
    assert.deepEqual(missingNamedTests(em, "cd /abs/app && vitest run tests/missing.spec.ts"), []);
    assert.deepEqual(missingNamedTests(em, "vitest --root ~/app run tests/missing.spec.ts"), []);
  });
  check("paths that leave the worktree or are go package patterns are skipped", () => {
    assert.deepEqual(missingNamedTests(em, "vitest run ../other/a.test.ts ../b.test.ts"), []);
    assert.deepEqual(missingNamedTests(em, "go test ./pkg/tests/..."), []);
  });
  check("a segment that only inspects files names no test to run", () => {
    assert.deepEqual(missingNamedTests(em, "! test -f tests/old.test.ts"), []);
    assert.deepEqual(missingNamedTests(em, "grep -q foo tests/old.test.ts"), []);
    assert.deepEqual(missingNamedTests(em, "ls tests/old.test.ts | wc -l"), []);
  });
  check("pytest node ids keep their path; ./ is dropped; repeats are listed once", () => {
    const py = path.join(root, "py");
    put(py, "tests/test_a.py");
    assert.deepEqual(missingNamedTests(py, "pytest tests/test_a.py::test_one ./tests/test_b.py::test_two tests/test_b.py -k b"), ["tests/test_b.py"]);
  });
  check("flag values and bare words that are not test paths are not reported", () => {
    assert.deepEqual(missingNamedTests(em, "vitest run --reporter=json --outputFile=out.json -t 'adds items' --grep=foo"), []);
    assert.deepEqual(missingNamedTests(em, "vitest run src/lib.ts"), []);
  });
  check("the plan's ## Test paths globs extend what counts as a test path", () => {
    assert.deepEqual(missingNamedTests(em, "runner e2e/login.check.ts"), []);
    assert.deepEqual(missingNamedTests(em, "runner e2e/login.check.ts", ["e2e/**"]), ["e2e/login.check.ts"]);
    const gl = path.join(root, "gl");
    put(gl, "e2e/seen.check.ts");
    assert.deepEqual(missingNamedTests(gl, "runner e2e/seen.check.ts e2e/new.check.ts", ["e2e/**"]), ["e2e/new.check.ts"]);
  });
  check("a test directory named by the command does not turn the words after it into test paths", () => {
    const only = path.join(root, "only-test-dir"); // a root test/ and no run/ directory
    put(only, "test/a.test.mjs");
    assert.deepEqual(missingNamedTests(only, "npm run test"), []);
    assert.deepEqual(missingNamedTests(only, "npm run test -- test/a.test.mjs"), []);
    assert.deepEqual(missingNamedTests(only, "node --test test/a.test.mjs test/b.test.mjs"), ["test/b.test.mjs"]);
    const tests = path.join(root, "tests-dir");
    put(tests, "tests/test_a.py");
    assert.deepEqual(missingNamedTests(tests, "pytest tests -k smoke"), []);
    assert.deepEqual(missingNamedTests(tests, "pytest tests tests/test_a.py -k smoke --maxfail 1 run"), []);
    for (const d of ["spec", "specs", "__tests__", "Tests"]) {
      const dir = path.join(root, `dir-${d}`);
      put(dir, `${d}/x`);
      assert.deepEqual(missingNamedTests(dir, `runner ${d} run smoke`), [], d);
    }
  });

  // ---- newCheckMissingTests: which rows it applies to
  const row = (over = {}) => ({ behavior: "new", check_kind: "behavioral_test", exit: 0, ...over });
  const c4 = { cmd: AC4 };
  const ms4 = path.join(root, "ms4");
  for (const f of ["messaging/legacy-ingest", "messaging/legacy-sync-health", "messaging/member-thread-hops", "legacy/member-tags", "legacy/messages-sync", "legacy/manifest-coverage"]) put(ms4, `${f}.test.ts`);
  check("a [new] behavioral_test or regression_check that exits 0 reports its missing files", () => {
    assert.deepEqual(newCheckMissingTests(ms4, c4, row()), ["messaging/history-import.test.ts"]);
    assert.deepEqual(newCheckMissingTests(ms4, c4, row({ check_kind: "regression_check" })), ["messaging/history-import.test.ts"]);
  });
  check("other rows are never marked: not new, not a test kind, failing, timed out", () => {
    assert.deepEqual(newCheckMissingTests(ms4, c4, row({ behavior: "existing" })), []);
    assert.deepEqual(newCheckMissingTests(ms4, c4, row({ behavior: "unspecified" })), []);
    assert.deepEqual(newCheckMissingTests(ms4, c4, row({ behavior: undefined })), []);
    assert.deepEqual(newCheckMissingTests(ms4, c4, row({ check_kind: "static_assertion" })), []);
    assert.deepEqual(newCheckMissingTests(ms4, c4, row({ check_kind: "manual_evidence" })), []);
    assert.deepEqual(newCheckMissingTests(ms4, c4, row({ exit: 1 })), []);
    assert.deepEqual(newCheckMissingTests(ms4, c4, row({ timed_out: true })), []);
  });

  // ---- end to end through bin/lane-iter.mjs: a fake runner that, like vitest, skips files that do not exist
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "fixture@localhost");
  git("config", "user.name", "Fixture");
  put(repo, "scripts/run.sh", `#!/bin/sh
n=0
for f in "$@"; do if [ -f "$f" ]; then n=$((n+1)); echo " ✓ $f"; fi; done
echo "      Tests  $n passed ($n)"
exit 0
`);
  put(repo, "tests/a.test.ts", "// existing test\n");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const prompt = path.join(root, "prompt.md");
  fs.writeFileSync(prompt, "Implement the step\n");
  const checks = [
    { ac: "AC-1", cmd: "sh scripts/run.sh tests/a.test.ts tests/b.test.ts", check_kind: "behavioral_test", behavior: "new" },
    { ac: "AC-2", cmd: "sh scripts/run.sh tests/a.test.ts tests/b.test.ts", check_kind: "static_assertion", behavior: "new" },
    { ac: "AC-3", cmd: "sh scripts/run.sh tests/a.test.ts tests/b.test.ts", check_kind: "behavioral_test", behavior: "existing" },
    { ac: "AC-4", cmd: "sh scripts/run.sh tests/a.test.ts", check_kind: "behavioral_test", behavior: "new" },
  ];
  const checksFile = path.join(root, "checks.json");
  fs.writeFileSync(checksFile, JSON.stringify(checks));
  const lane = (n, executor, checksPath = checksFile) => {
    const out = path.join(root, `out-${n}`), wt = path.join(root, `wt-${n}`);
    fs.mkdirSync(out);
    const args = [path.join(rt, "bin/lane-iter.mjs"), "--repo", repo, "--worktree", wt, "--branch", `lane-${n}`, "--base", "main", "--prompt-file", prompt,
      "--checks-file", checksPath, "--out-dir", out, "--iter", "1", "--path-env", process.env.PATH, "--hooks-dir", path.join(rt, "hooks/no-push"), "--baseline", "1"];
    const r = spawnSync(process.execPath, args, { env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor }, encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, 0, r.stderr || r.error?.message);
    return { result: JSON.parse(fs.readFileSync(path.join(out, "result.json"))), prompt: fs.readFileSync(path.join(out, "prompt.effective.md"), "utf8") };
  };
  const idle = lane(1, "true");
  const wrote = lane(2, "printf '// new test\\n' > tests/b.test.ts");
  const VAC = "1 named test file(s) absent at base, so the runner skipped them: tests/b.test.ts";
  const byAc = (r, key) => Object.fromEntries(r[key].map((c) => [c.ac, c]));

  check("base row of a [new] test check with an absent file: vacuous and missing_tests", () => {
    const b = byAc(idle.result, "base_checks");
    assert.equal(b["AC-1"].exit, 0);
    assert.equal(b["AC-1"].vacuous, VAC);
    assert.deepEqual(b["AC-1"].missing_tests, ["tests/b.test.ts"]);
    assert.equal(b["AC-1"].behavior, "new");
  });
  check("base rows of the controls are unmarked: [new] static_assertion, [existing] test, [new] test with every file present", () => {
    const b = byAc(idle.result, "base_checks");
    for (const ac of ["AC-2", "AC-3", "AC-4"]) {
      assert.equal(b[ac].exit, 0, ac);
      assert.equal(b[ac].vacuous, undefined, ac);
      assert.equal(b[ac].missing_tests, undefined, ac);
    }
  });
  check("the prompt tells the executor the vacuous check fails until every named file exists, not that it already passes", () => {
    const section = idle.prompt.slice(idle.prompt.indexOf("## Baseline"));
    assert.match(section, /passed on the starting code only because the test files they name do not exist yet/);
    assert.match(section, /will fail until every named file exists/);
    assert.match(section, /- AC-1: `sh scripts\/run\.sh tests\/a\.test\.ts tests\/b\.test\.ts` \(missing: tests\/b\.test\.ts\)/);
    const already = section.slice(section.indexOf("ALREADY PASS"), section.indexOf("These acceptance checks passed on"));
    assert.match(already, /- AC-4:/);
    assert.match(already, /- AC-3:/);
    assert.doesNotMatch(already, /- AC-1:/);
  });
  check("a baseline whose only exit-0 row is vacuous never says ALREADY PASS or that every check fails", () => {
    const only = path.join(root, "only-vacuous.json");
    fs.writeFileSync(only, JSON.stringify([checks[0]]));
    const text = lane(3, "true", only).prompt;
    assert.equal(text.includes("ALREADY PASS"), false);
    assert.equal(text.includes("Every acceptance check fails"), false);
    assert.match(text, /do not exist yet/);
  });
  check("green row when the executor wrote nothing: non_run, acceptance_valid false, a matching reason; the lane does not pass", () => {
    const g = byAc(idle.result, "checks");
    assert.equal(g["AC-1"].exit, 0);
    assert.equal(g["AC-1"].non_run, "named test file(s) missing after the iteration: tests/b.test.ts");
    assert.equal(g["AC-1"].acceptance_valid, false);
    assert.equal(g["AC-1"].acceptance_reason, "exits without running a test: named test file(s) missing after the iteration: tests/b.test.ts");
    assert.deepEqual(g["AC-1"].missing_tests, ["tests/b.test.ts"]);
    assert.equal(idle.result.all_passed, false);
  });
  check("green rows of the controls are unmarked", () => {
    const g = byAc(idle.result, "checks");
    for (const ac of ["AC-2", "AC-3", "AC-4"]) {
      assert.equal(g[ac].non_run, undefined, ac);
      assert.equal(g[ac].missing_tests, undefined, ac);
      assert.notEqual(g[ac].acceptance_valid, false, ac);
    }
  });
  check("the executor creates the file: the base row stays vacuous, the green row is clean and the lane passes", () => {
    assert.equal(byAc(wrote.result, "base_checks")["AC-1"].vacuous, VAC);
    const g = byAc(wrote.result, "checks");
    assert.equal(g["AC-1"].non_run, undefined);
    assert.equal(g["AC-1"].missing_tests, undefined);
    assert.equal(g["AC-1"].acceptance_valid, true);
    assert.equal(g["AC-1"].executed_count > 0, true);
    assert.equal(wrote.result.all_passed, true);
    assert.deepEqual(wrote.result.test_files_changed.added, ["tests/b.test.ts"]);
  });

  console.log(`${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
