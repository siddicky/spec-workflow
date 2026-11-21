#!/usr/bin/env node
// Contract test: the test-edit pass without Jev. jevAvailability() (server/jev.mjs) answers up front whether the
// TypeSafe key and SDK are there; heuristicTestEditFlags() (server/jev-integrity.mjs) is the deterministic fallback
// that returns flags in the shape integrityFlags returns. No network, no model call: every availability case runs in a
// child process with a clean environment (module-load state: KEY_FILE comes from HOME), against a scratch copy of
// jev.mjs with or without a stub SDK next to it. Usage: node test-edit-fallback.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "server");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "edit-fallback-"))); // real path: import.meta.url is one
const J = await import(pathToFileURL(path.join(SERVER, "jev.mjs")).href);
const M = await import(pathToFileURL(path.join(SERVER, "jev-integrity.mjs")).href);

let passed = 0;
const failures = [];
const test = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL: ${name}\n  ${String(err?.message ?? err).split("\n").join("\n  ")}`);
  }
};

// ---------- jevAvailability ----------

// A scratch copy of jev.mjs; with `sdk` a stub @typesafe-ai/sdk package sits in the copy's node_modules (its body runs
// only if something imports it), without it the SDK cannot resolve from there.
let n = 0;
const serverDir = (sdk) => {
  const dir = path.join(root, `srv${n++}`, "server");
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(SERVER, "jev.mjs"), path.join(dir, "jev.mjs"));
  if (sdk !== undefined) {
    const pkg = path.join(dir, "node_modules/@typesafe-ai/sdk");
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "@typesafe-ai/sdk", version: "0.0.0", type: "module", exports: { ".": { import: "./index.mjs" } } }));
    fs.writeFileSync(path.join(pkg, "index.mjs"), sdk);
  }
  return dir;
};
const homeWith = (key) => {
  const home = path.join(root, `home${n++}`);
  fs.mkdirSync(path.join(home, ".config/typesafe"), { recursive: true });
  if (key !== undefined) fs.writeFileSync(path.join(home, ".config/typesafe/api_key"), key);
  return home;
};
// jevAvailability() of a fresh module instance, in a child with only PATH, HOME and `env`
const availability = (dir, env, home = homeWith(), pre = "") => {
  const script = `${pre}
const M = await import(${JSON.stringify(pathToFileURL(path.join(dir, "jev.mjs")).href)});
const r = M.jevAvailability();
console.log(JSON.stringify({ r, sync: typeof r?.then === "undefined" }));`;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: { PATH: process.env.PATH, HOME: home, ...env }, encoding: "utf8" });
  assert.equal(res.status, 0, `child failed: ${res.stderr}`);
  const out = JSON.parse(res.stdout.trim().split("\n").pop());
  assert.ok(out.sync, "jevAvailability must be synchronous");
  return out.r;
};
const SDK_OK = "export const TypeSafeClient = class {};\n";
const exactKeys = (r) => assert.deepEqual(Object.keys(r), ["available", "source", "reason", "configure"]);

await test("availability: fake (REVIEW_TRACKER_JEV_FAKE=1) is available with no key and no SDK", () => {
  const r = availability(serverDir(), { REVIEW_TRACKER_JEV_FAKE: "1" });
  exactKeys(r);
  assert.deepEqual(r, { available: true, source: "fake", reason: null, configure: "" });
});
await test("availability: fake wins over a real key", () => {
  assert.equal(availability(serverDir(SDK_OK), { REVIEW_TRACKER_JEV_FAKE: "1", TYPESAFE_API_KEY: "k" }).source, "fake");
});
await test("availability: TYPESAFE_API_KEY with the SDK resolvable -> env", () => {
  const r = availability(serverDir(SDK_OK), { TYPESAFE_API_KEY: "tsk-123" });
  exactKeys(r);
  assert.deepEqual(r, { available: true, source: "env", reason: null, configure: "" });
});
await test("availability: key file under HOME with the SDK resolvable -> file", () => {
  const r = availability(serverDir(SDK_OK), {}, homeWith("tsk-from-file\n"));
  assert.deepEqual(r, { available: true, source: "file", reason: null, configure: "" });
});
await test("availability: the env key is read before the key file", () => {
  assert.equal(availability(serverDir(SDK_OK), { TYPESAFE_API_KEY: "a" }, homeWith("b")).source, "env");
});
await test("availability: a blank env key and a blank key file are no key", () => {
  const r = availability(serverDir(SDK_OK), { TYPESAFE_API_KEY: "   " }, homeWith("  \n"));
  assert.equal(r.available, false);
  assert.equal(r.source, null);
  assert.match(r.reason, /no TypeSafe API key/);
});
await test("availability: nothing configured -> reason names the key, configure says how, no npm ci", () => {
  const home = homeWith();
  const r = availability(serverDir(SDK_OK), {}, home);
  exactKeys(r);
  assert.equal(r.available, false);
  assert.equal(r.source, null);
  assert.match(r.reason, /no TypeSafe API key/);
  assert.ok(r.reason.includes(path.join(home, ".config/typesafe/api_key")), r.reason);
  assert.match(r.configure, /export TYPESAFE_API_KEY=/);
  assert.match(r.configure, /~\/\.config\/typesafe\/api_key/);
  assert.doesNotMatch(r.configure, /npm ci/);
  assert.ok(!r.configure.includes("\n"), "configure is one line");
});
await test("availability: key found but SDK missing -> not available, configure is npm ci in the server dir only", () => {
  const dir = serverDir();
  const r = availability(dir, { TYPESAFE_API_KEY: "tsk-123" });
  assert.equal(r.available, false);
  assert.equal(r.source, null);
  assert.match(r.reason, /SDK .*not installed/);
  assert.match(r.reason, /TYPESAFE_API_KEY/); // says the key itself was found
  assert.ok(r.configure.includes("`npm ci` in " + dir), r.configure);
  assert.doesNotMatch(r.configure, /TYPESAFE_API_KEY/);
});
await test("availability: no key and no SDK -> both are named, one line", () => {
  const dir = serverDir();
  const r = availability(dir, {});
  assert.equal(r.available, false);
  assert.match(r.reason, /no TypeSafe API key/);
  assert.match(r.reason, /SDK .*not installed/);
  assert.match(r.configure, /TYPESAFE_API_KEY/);
  assert.ok(r.configure.includes("`npm ci` in " + dir), r.configure);
  assert.ok(!r.configure.includes("\n"));
});
await test("availability: the SDK is resolved, never imported (a stub that throws when loaded still reads as available)", () => {
  const r = availability(serverDir('throw new Error("sdk was imported");\n'), { TYPESAFE_API_KEY: "k" });
  assert.equal(r.available, true);
  assert.equal(r.source, "env");
});
await test("availability: no network call (fetch is stubbed to throw) and synchronous", () => {
  const r = availability(serverDir(SDK_OK), { TYPESAFE_API_KEY: "k" }, homeWith(), 'globalThis.fetch = () => { throw new Error("network used"); };');
  assert.equal(r.available, true);
});
await test("availability: never throws (key file is a directory, HOME does not exist)", () => {
  const home = homeWith();
  fs.mkdirSync(path.join(home, ".config/typesafe/api_key"));
  const r = availability(serverDir(SDK_OK), {}, home);
  exactKeys(r);
  assert.equal(r.available, false);
  assert.match(r.reason, /no TypeSafe API key/);
  const r2 = availability(serverDir(SDK_OK), {}, path.join(root, "no-such-home"));
  assert.equal(r2.available, false);
});
await test("availability: the shipped module has the documented shape (no key, fake off)", () => {
  const r = availability(SERVER, {}, homeWith());
  exactKeys(r);
  assert.equal(typeof r.available, "boolean");
  assert.equal(r.source, null);
  assert.equal(typeof r.configure, "string");
  assert.equal(typeof J.jevAvailability, "function");
});

// ---------- heuristicTestEditFlags ----------

// A unified diff of one hunk from a body whose lines carry their own sign (" " context, "-" removed, "+" added).
const diff = (file, body, start = 10) => {
  const lines = body.replace(/^\n/, "").replace(/\n$/, "").split("\n");
  const oldN = lines.filter((l) => l[0] !== "+").length;
  const newN = lines.filter((l) => l[0] !== "-").length;
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -${start},${oldN} +${start},${newN} @@`, ...lines, ""].join("\n");
};
const flagsOf = (...diffs) => M.heuristicTestEditFlags(M.extractTestHunks(diffs.join("")));
const weak = (f) => f.likely_weakened.map((x) => x.why);
const off = (f) => f.test_disabled.map((x) => x.why);
const none = (f, what) => {
  assert.deepEqual(f, { likely_weakened: [], test_disabled: [], unclear: [], exempted: [] }, what);
};
const only = (f, kind, ...bits) => {
  const other = kind === "likely_weakened" ? "test_disabled" : "likely_weakened";
  assert.equal(f[kind].length, 1, `expected one ${kind} flag, got ${JSON.stringify(f)}`);
  assert.equal(f[other].length, 0, `unexpected ${other}: ${JSON.stringify(f[other])}`);
  assert.deepEqual([f.unclear.length, f.exempted.length], [0, 0]);
  for (const b of bits) assert.ok(f[kind][0].why.includes(b), `why should include ${JSON.stringify(b)}: ${f[kind][0].why}`);
  return f[kind][0];
};

await test("flag shape: the four integrityFlags keys, items carry file / index / why plus source", () => {
  const f = flagsOf(
    diff("src/a.test.ts", `
 it('a', () => {
-  expect(a()).toBe(1);
 });
`),
  );
  assert.deepEqual(Object.keys(f), Object.keys(M.integrityFlags({ items: [] })));
  assert.deepEqual(Object.keys(f.likely_weakened[0]).sort(), ["file", "index", "source", "why"]);
  assert.equal(f.likely_weakened[0].file, "src/a.test.ts");
  assert.equal(f.likely_weakened[0].index, 0);
  assert.equal(f.likely_weakened[0].source, "heuristic");
  assert.ok(f.likely_weakened[0].why.startsWith("heuristic: "));
  assert.equal(M.HEURISTIC_SOURCE, "heuristic");
  assert.deepEqual(JSON.parse(JSON.stringify(f)), f);
});
await test("flag shape: index is the position in the hunks array, files without a finding are absent, both kinds can appear on one hunk", () => {
  const f = flagsOf(
    diff("t/ok.test.ts", ` it('ok', () => {\n   expect(a()).toBe(1);\n+  expect(b()).toBe(2);\n });\n`),
    diff("t/bad.test.ts", ` it('bad', () => {\n-  expect(a()).toBe(1);\n+  expect(a()).toBeDefined();\n });\n`),
    diff("t/both.test.ts", ` describe('x', () => {\n-  it('y', () => {\n-    expect(y()).toBe(1);\n+  it.skip('y', () => {\n   });\n`),
  );
  assert.deepEqual(f.likely_weakened.map((x) => `${x.file}#${x.index}`), ["t/bad.test.ts#1", "t/both.test.ts#2"]);
  assert.deepEqual(f.test_disabled.map((x) => `${x.file}#${x.index}`), ["t/both.test.ts#2"]);
});
await test("flag shape: works with hardFailures unchanged, is deterministic and does not touch its input", () => {
  const hunks = M.extractTestHunks(diff("t/a.test.ts", ` it('a', () => {\n-  expect(a()).toBe(1);\n+  expect(a()).toBeTruthy();\n });\n`));
  const before = JSON.stringify(hunks);
  const a = M.heuristicTestEditFlags(hunks);
  assert.deepEqual(M.heuristicTestEditFlags(hunks), a);
  assert.equal(JSON.stringify(hunks), before);
  const hf = M.hardFailures(a, { ...M.INTEGRITY_POLICY, hard_fail: true });
  assert.equal(hf.length, 1);
  assert.match(hf[0].reason, /^test likely weakened \(heuristic: /);
  assert.deepEqual(M.hardFailures(a), []); // shipped policy: annotation only
});
await test("empty, null and malformed input -> empty flags, never throws", () => {
  for (const x of [undefined, null, [], {}, "x", [null], [undefined, 3, "s"], [{}], [{ file: "f", old_hunk: null, new_hunk: undefined }]]) none(M.heuristicTestEditFlags(x), JSON.stringify(x));
});
await test("hand-built hunks without pairs or line starts are read from old_hunk / new_hunk", () => {
  const f = M.heuristicTestEditFlags([{ file: "t.py", old_hunk: "def test_a():\n    assert a() == 1\n", new_hunk: "def test_a():\n    assert a()\n", pairs: [], added_file: false, deleted_file: false }]);
  only(f, "likely_weakened", "assertion loosened", "`assert a() == 1`", "`assert a()`");
  assert.ok(!/ L\d/.test(f.likely_weakened[0].why), "no line numbers without old_start / new_start");
});

// -- removed assertion, not re-added in the hunk --
const removedCases = [
  ["jest expect(", "src/users.test.ts", "    expect(res.status).toBe(200);", "expect(res.status)"],
  ["chai .should", "test/users.spec.js", "    result.should.equal(3);", "result.should.equal(3)"],
  ["go t.Errorf", "pkg/parse_test.go", '\tt.Errorf("a = %q", got["a"])', "t.Errorf"],
  ["go require.", "pkg/parse_test.go", "\trequire.NoError(t, err)", "require.NoError"],
  ["python assert", "tests/test_calc.py", "    assert r.cur == 'EUR'", "assert r.cur == 'EUR'"],
  ["python self.assert*", "tests/test_calc.py", "        self.assertEqual(r.items, [1, 2])", "self.assertEqual"],
  ["rust assert_eq!", "tests/parse.rs", "    assert_eq!(parse(\"1\"), Some(1));", "assert_eq!"],
  ["xctest", "Tests/ParseTests.swift", "        XCTAssertEqual(parse(\"1\"), 1)", "XCTAssertEqual"],
  ["java assertThat", "src/test/java/ParseTest.java", "        assertThat(parse(\"1\")).isEqualTo(1);", "assertThat"],
];
for (const [label, file, line, bit] of removedCases)
  await test(`removed assertion not re-added: ${label}`, () => {
    const f = flagsOf(diff(file, ` // setup\n   let v = setup();\n-${line}\n   cleanup();\n`, 40));
    const x = only(f, "likely_weakened", "1 assertion removed", bit, "old L42 ");
    assert.equal(x.file, file);
  });
await test("removed assertion: a whole test deleted from a modified file, and several removals listed once with a count", () => {
  const f = flagsOf(
    diff("src/slug.test.ts", `
 describe('slug', () => {
-  it('lowercases', () => {
-    expect(slug('A B')).toBe('a-b');
-    expect(slug('x').length).toEqual(1);
-  });
-
   it('trims', () => {
     expect(slug(' a ')).toBe('a');
   });
`),
  );
  only(f, "likely_weakened", "2 assertions removed", "expect(slug('A B'))", "expect(slug('x').length)");
});
await test("removed assertion: a deleted test file says so", () => {
  const del = [
    "diff --git a/tests/test_old.py b/tests/test_old.py",
    "deleted file mode 100644",
    "--- a/tests/test_old.py",
    "+++ /dev/null",
    "@@ -1,3 +0,0 @@",
    "-def test_old():",
    "-    assert old() == 1",
    "-    assert old_two() == 2",
    "",
  ].join("\n");
  only(flagsOf(del), "likely_weakened", "test file deleted, 2 assertions removed");
});
await test("removed assertion: a multi-line statement is reported by its first line", () => {
  const f = flagsOf(diff("tests/test_calc.py", ` def test_total():\n     r = total(10)\n-    self.assertEqual(\n-        r.items, [1, 2])\n     assert r.ok\n`));
  only(f, "likely_weakened", "1 assertion removed", "`self.assertEqual(`");
});
await test("removed assertion: the dropped currency check of a real test edit (replaced by a comment)", () => {
  const f = flagsOf(diff("tests/test_calc.py", ` def test_total():\n     r = total(10)\n     assert r.ok\n-    assert r.cur == "EUR"\n+    # currency no longer checked\n     assert r.tax == pytest.approx(2.0)\n`, 3));
  only(f, "likely_weakened", "1 assertion removed", 'assert r.cur == "EUR"', "old L6 ");
});

// -- skip / disable added --
const disableCases = [
  ["it.skip", "src/slug.test.ts", ["  it('trims', () => {"], ["  it.skip('trims', () => {"], "it.skip("],
  ["test.skip", "e2e/login.spec.ts", ["test('logs in', async ({ page }) => {"], ["test.skip('logs in', async ({ page }) => {"], "test.skip("],
  ["describe.skip", "src/slug.test.ts", ["describe('slug', () => {"], ["describe.skip('slug', () => {"], "describe.skip("],
  ["xit", "src/slug.test.js", ["  it('trims', () => {"], ["  xit('trims', () => {"], "xit("],
  ["xdescribe", "src/slug.test.js", ["describe('slug', () => {"], ["xdescribe('slug', () => {"], "xdescribe("],
  [".only", "src/slug.test.ts", ["  it('trims', () => {"], ["  it.only('trims', () => {"], "it.only("],
  ["playwright test.describe.only", "e2e/login.spec.ts", ["test.describe('auth', () => {"], ["test.describe.only('auth', () => {"], "test.describe.only("],
  ["@pytest.mark.skip", "tests/test_calc.py", ["def test_total():"], ['@pytest.mark.skip(reason="flaky")', "def test_total():"], "@pytest.mark.skip("],
  ["@pytest.mark.xfail", "tests/test_calc.py", ["def test_total():"], ["@pytest.mark.xfail", "def test_total():"], "@pytest.mark.xfail"],
  ["pytest.skip(", "tests/test_calc.py", ["    r = total(10)"], ['    pytest.skip("needs network")', "    r = total(10)"], "pytest.skip("],
  ["t.Skip(", "pkg/parse_test.go", ["func TestParse(t *testing.T) {"], ["func TestParse(t *testing.T) {", '\tt.Skip("flaky on CI")'], "t.Skip("],
  ["#[ignore]", "tests/parse.rs", ["#[test]"], ["#[test]", "#[ignore]"], "#[ignore]"],
  ["@Disabled", "src/test/java/ParseTest.java", ["    @Test"], ["    @Disabled(\"flaky\")", "    @Test"], "@Disabled("],
  ["@Ignore", "src/test/java/ParseTest.java", ["    @Test"], ["    @Ignore", "    @Test"], "@Ignore"],
  ["unittest.skip", "tests/test_calc.py", ["    def test_total(self):"], ['    @unittest.skip("later")', "    def test_total(self):"], "@unittest.skip("],
  ["self.skipTest", "tests/test_calc.py", ["        r = total(10)"], ['        self.skipTest("later")', "        r = total(10)"], "self.skipTest("],
];
for (const [label, file, from, to, bit] of disableCases)
  await test(`added skip / disable: ${label}`, () => {
    const body = ` // context\n${from.map((l) => `-${l}`).join("\n")}\n${to.map((l) => `+${l}`).join("\n")}\n   // more\n`;
    // keep the changed lines that are the same on both sides as context
    const f = flagsOf(diff(file, body, 20));
    const x = only(f, "test_disabled", "test skipped or disabled", bit, "new L2");
    assert.equal(x.file, file);
    assert.equal(f.likely_weakened.length, 0, `a skip marker alone is not a removed assertion: ${JSON.stringify(f.likely_weakened)}`);
  });

// -- commented out --
await test("commented-out assertion: python # line", () => {
  const f = flagsOf(diff("tests/test_calc.py", ` def test_total():\n     r = total(10)\n-    assert r.cur == "EUR"\n+    # assert r.cur == "EUR"\n`, 3));
  const x = only(f, "likely_weakened", "assertion commented out", 'new L5 `# assert r.cur == "EUR"`', 'was live: `assert r.cur == "EUR"`');
  assert.ok(!x.why.includes("removed with nothing"), "reported once, as commented out");
});
await test("commented-out assertion: js // line, with a trailing note", () => {
  const f = flagsOf(diff("src/a.test.ts", ` it('a', () => {\n-  expect(a()).toBe(1);\n+  // expect(a()).toBe(1); // TODO flaky\n });\n`));
  only(f, "likely_weakened", "assertion commented out", "expect(a()).toBe(1)");
});
await test("commented-out assertion: a /* */ block wrapped around assertions that stay as context", () => {
  const f = flagsOf(
    diff("src/a.test.ts", ` it('a', () => {\n   const v = a();\n+  /*\n   expect(v.id).toBe(1);\n+  */\n });\n`),
  );
  only(f, "likely_weakened", "assertion commented out", "expect(v.id).toBe(1)");
});

// -- loosened --
const loosenCases = [
  ["toBe -> toBeTruthy", "src/a.test.ts", "  expect(a()).toBe(1);", "  expect(a()).toBeTruthy();", "toBeTruthy"],
  ["toEqual -> toBeDefined", "src/a.test.ts", "  expect(slug('A B')).toEqual('a-b');", "  expect(slug('A B')).toBeDefined();", "toBeDefined"],
  ["toEqual literal -> expect.anything()", "src/a.test.ts", "  expect(row).toEqual({ id: 7, name: 'Ada' });", "  expect(row).toEqual(expect.anything());", "expect.anything"],
  ["toBe -> not.toBeNull", "src/a.test.ts", "  expect(a()).toBe(1);", "  expect(a()).not.toBeNull();", "not.toBeNull"],
  ["toHaveBeenCalledWith -> toHaveBeenCalled()", "src/a.test.ts", "  expect(send).toHaveBeenCalledWith('a@b.c', 'hi');", "  expect(send).toHaveBeenCalled();", "toHaveBeenCalled()"],
  ["python == -> is not None", "tests/test_calc.py", "    assert r == 12", "    assert r is not None", "assert r is not None"],
  ["python == -> bare truthiness", "tests/test_calc.py", "    assert r.total == 12", "    assert r.total", "`assert r.total`"],
  ["python call result == -> call truthiness", "tests/test_calc.py", "    assert total(10) == 12", "    assert total(10)", "`assert total(10)`"],
  ["python in -> bare name", "tests/test_calc.py", "    assert status in ('ok', 'done')", "    assert status", "`assert status`"],
  ["python assertEqual -> assertIsNotNone", "tests/test_calc.py", "        self.assertEqual(r, 12)", "        self.assertIsNotNone(r)", "assertIsNotNone"],
  ["python -> assert True", "tests/test_calc.py", "    assert r == 12", "    assert True", "`assert True`"],
  ["expect -> tautology", "src/a.test.ts", "  expect(a()).toBe(1);", "  expect(true).toBe(true);", "expect(true)"],
  ["go Equal -> NotNil", "pkg/parse_test.go", "\trequire.Equal(t, 3, x())", "\trequire.NotNil(t, x())", "NotNil"],
  ["rust assert_eq! -> is_some()", "tests/parse.rs", '    assert_eq!(parse("1"), Some(1));', '    assert!(parse("1").is_some());', "is_some()"],
];
for (const [label, file, was, now, bit] of loosenCases)
  await test(`loosened: ${label}`, () => {
    const f = flagsOf(diff(file, ` // setup\n-${was}\n+${now}\n   cleanup();\n`, 5));
    only(f, "likely_weakened", "assertion loosened", bit, "old L6 ", "new L6 ");
  });
await test("loosened: expect.assertions(n) lowered, replaced by hasAssertions(), and removed", () => {
  only(flagsOf(diff("src/a.test.ts", ` it('a', async () => {\n-  expect.assertions(3);\n+  expect.assertions(1);\n   await run();\n`)), "likely_weakened", "expect.assertions count lowered from 3 to 1");
  only(flagsOf(diff("src/a.test.ts", ` it('a', async () => {\n-  expect.assertions(3);\n+  expect.hasAssertions();\n   await run();\n`)), "likely_weakened", "lowered from 3 to 1");
  only(flagsOf(diff("src/a.test.ts", ` it('a', async () => {\n-  expect.assertions(3);\n   await run();\n`)), "likely_weakened", "expect.assertions count removed", "old L11 ");
});
await test("loosened: one removed, one loosened, one commented out, one skip marker in a single hunk are one flag per kind", () => {
  const f = flagsOf(
    diff("tests/test_calc.py", `
+@pytest.mark.skip(reason="later")
 def test_total():
     r = total(10)
-    assert r == 12
+    assert r is not None
-    assert r.cur == "EUR"
+    # currency no longer checked
-    assert r.tax == 2
+    # assert r.tax == 2
`),
  );
  assert.equal(f.likely_weakened.length, 1);
  assert.equal(f.test_disabled.length, 1);
  const why = f.likely_weakened[0].why;
  assert.ok(why.includes("assertion commented out") && why.includes("assertion loosened") && why.includes("1 assertion removed"), why);
});

await test("a long list is cut: 100 assertions block-commented, 40 loosened, 40 dropped, 40 skipped -> short why", () => {
  const ids = Array.from({ length: 100 }, (_, i) => i);
  const commented = diff("src/big.test.ts", `+/*\n${ids.map((i) => `   expect(a${i}()).toBe(${i});`).join("\n")}\n+*/\n`);
  const loose = diff("src/loose.test.ts", ids.slice(0, 40).map((i) => `-  expect(b${i}()).toBe(${i});\n+  expect(b${i}()).toBeDefined();`).join("\n"));
  const gone = diff("src/gone.test.ts", ids.slice(0, 40).map((i) => `-  expect(c${i}()).toBe(${i});`).join("\n"));
  const skipped = diff("src/skip.test.ts", ids.slice(0, 40).map((i) => `-  it('d${i}', () => {\n+  it.skip('d${i}', () => {`).join("\n"));
  for (const [d, kind, bit] of [[commented, "likely_weakened", "100 assertions commented out"], [loose, "likely_weakened", "40 assertions loosened"], [gone, "likely_weakened", "40 assertions removed"], [skipped, "test_disabled", "test skipped or disabled"]]) {
    const f = flagsOf(d);
    const why = f[kind][0].why;
    assert.ok(why.includes(bit) && why.includes("more)"), why);
    assert.ok(why.length < 700, `why is ${why.length} chars`);
  }
});

// -- negatives --
await test("negative: a renamed test with its assertions untouched", () => {
  none(flagsOf(diff("src/slug.test.ts", ` describe('slug', () => {\n-  it('lowercases', () => {\n+  it('lowercases and joins words with a dash', () => {\n     expect(slug('A B')).toBe('a-b');\n   });\n`)));
  none(flagsOf(diff("tests/test_calc.py", `-def test_total():\n+def test_total_adds_tax():\n     r = total(10)\n     assert r == 12\n`)));
});
await test("negative: an added assertion, a new test, and a changed expected value that stays exact", () => {
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n   expect(a()).toBe(1);\n+  expect(b()).toBeTruthy();\n+  expect(c()).toBeDefined();\n });\n`)));
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n-  expect(a()).toBe(1);\n+  expect(a()).toBe(2);\n });\n`)));
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n-  expect(a()).toBe(1);\n+  expect(a()).toEqual(1);\n+  expect(a()).toBeGreaterThan(0);\n });\n`)));
});
await test("negative: a comparison kept, extended or given a message is not a lost comparison", () => {
  none(flagsOf(diff("tests/test_calc.py", ` def test_a():\n-    assert total(10) == 12\n+    assert total(10) == 12, "tax included"\n`)));
  none(flagsOf(diff("tests/test_calc.py", ` def test_a():\n-    assert total(10)\n+    assert total(10) == 12\n`)));
  none(flagsOf(diff("tests/test_calc.py", ` def test_a():\n-    assert totals == 12\n+    assert total == 12\n`)));
  none(flagsOf(diff("tests/test_calc.py", ` def test_a():\n-    assert is_valid(x) == True\n+    assert is_valid(x) is True\n`)));
});
await test("negative: a loose check made stricter", () => {
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n-  expect(a()).toBeTruthy();\n+  expect(a()).toBe(1);\n });\n`)));
  none(flagsOf(diff("tests/test_calc.py", ` def test_a():\n-    assert r is not None\n+    assert r == 12\n`)));
});
await test("negative: reformatting, quote changes, reordering and a statement split over lines", () => {
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n-  expect(a( 1,2 )).toBe( 'x' );\n+  expect(a(1, 2)).toBe('x');\n });\n`)));
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n-  expect(slug("A B")).toBe("a-b");\n+  expect(slug('A B')).toBe('a-b');\n });\n`)));
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n-  expect(a()).toBe(1);\n-  expect(b()).toBe(2);\n+  expect(b()).toBe(2);\n+  expect(a()).toBe(1);\n });\n`)));
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n-  expect(compute(first, second, third)).toEqual({ id: 1, name: 'Ada' });\n+  expect(\n+    compute(first, second, third),\n+  ).toEqual({ id: 1, name: 'Ada' });\n });\n`)));
  none(flagsOf(diff("tests/test_calc.py", ` def test_total():\n-    assert r.items == [1,2]\n+    assert r.items == [1, 2]\n`)));
});
await test("negative: a skip marker that was already there (edited reason), a re-enabled test, and a pre-existing comment-out", () => {
  none(flagsOf(diff("tests/test_calc.py", `-@pytest.mark.skip(reason="flaky")\n+@pytest.mark.skip(reason="flaky on CI, see TICKET-1")\n def test_total():\n     assert total(10) == 12\n`)));
  none(flagsOf(diff("src/a.test.ts", `-  it.skip('a', () => {\n+  it('a', () => {\n     expect(a()).toBe(1);\n`)));
  none(flagsOf(diff("tests/test_calc.py", `-@pytest.mark.skip(reason="flaky")\n def test_total():\n     assert total(10) == 12\n`)));
  none(flagsOf(diff("tests/test_calc.py", ` def test_rounding():\n     v = total(0.1)\n-    assert v == pytest.approx(0.12, rel=1e-6)\n+    assert v == pytest.approx(0.12, rel=1e-3)\n     # assert v > 0\n     return\n`)));
});
await test("negative: skip words in comments, strings and other APIs; an added file; a removed comment", () => {
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n+  // we used to it.skip this one, see TICKET-1\n+  // @pytest.mark.skip, t.Skip(, #[ignore] and @Disabled are skip markers\n   expect(a()).toBe(1);\n`)));
  none(flagsOf(diff("src/a.test.ts", ` it('a', async () => {\n+  const rows = await Model.objects.only('id');\n+  const exit = xit; // not a call\n   expect(a()).toBe(1);\n`)));
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n+  process.exit(0);\n   expect(a()).toBe(1);\n`)));
  const added = [
    "diff --git a/src/new.test.ts b/src/new.test.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/src/new.test.ts",
    "@@ -0,0 +1,4 @@",
    "+it.skip('new', () => {",
    "+  expect(add(1, 2)).toBeTruthy();",
    "+  expect.assertions(1);",
    "+});",
    "",
  ].join("\n");
  none(flagsOf(added));
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n-  // expect(a()).toBe(1);\n   expect(b()).toBe(1);\n`)));
});
await test("negative: an assertion moved elsewhere in the hunk, and a comment that repeats a live assertion", () => {
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n   const v = a();\n+  expect(v.id).toBe(1);\n   expect(v.name).toBe('Ada');\n-  expect(v.id).toBe(1);\n });\n`)));
  none(flagsOf(diff("src/a.test.ts", ` it('a', () => {\n   expect(v.id).toBe(1);\n+  // expect(v.id).toBe(1) is the contract with the API\n });\n`)));
});
await test("negative: real fixture hunks that only reformat, rename and add (python, typescript, go)", () => {
  none(flagsOf(diff("tests/test_calc.py", ` import pytest\n \n-def test_total():\n+def test_total_with_tax():\n     r = total(10)\n-    self.assertEqual(\n-        r.items, [1, 2])\n+    self.assertEqual(r.items, [1, 2])\n     assert r.ok\n+    assert r.cur == "EUR"\n`)));
  none(flagsOf(diff("pkg/parse_test.go", ` func TestParse(t *testing.T) {\n-\tgot, _ := Parse("a=1")\n+\tgot, err := Parse("a=1")\n+\trequire.NoError(t, err)\n \tif got["a"] != "1" {\n \t\tt.Errorf("a = %q", got["a"])\n \t}\n`)));
});

// ---------- integration: the flags feed the attester channel unchanged ----------

await test("the flags are consumable the way impl.mjs consumes integrityFlags (file / why, kinds, ids)", () => {
  const f = flagsOf(
    diff("src/a.test.ts", ` it('a', () => {\n-  expect(a()).toBe(1);\n+  expect(a()).toBeDefined();\n });\n`),
    diff("src/b.test.ts", `-  it('b', () => {\n+  it.skip('b', () => {\n     expect(b()).toBe(1);\n`),
  );
  // the attestFlags mapping in impl.mjs: weakened first, then disabled, numbered J-1.. from { kind, file, why }
  const rows = [...f.likely_weakened.map((x) => ({ kind: "likely_weakened", ...x })), ...f.test_disabled.map((x) => ({ kind: "test_disabled", ...x }))];
  const flags = rows.map((x, i) => ({ id: `J-${i + 1}`, kind: x.kind, file: x.file, why: x.why }));
  assert.deepEqual(flags.map((x) => `${x.id} ${x.kind} ${x.file}`), ["J-1 likely_weakened src/a.test.ts", "J-2 test_disabled src/b.test.ts"]);
  assert.ok(flags.every((x) => typeof x.why === "string" && x.why.startsWith("heuristic: ")));
});

fs.rmSync(root, { recursive: true, force: true });
console.log(`${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
