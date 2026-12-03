// guard-maintain.mjs, the coverage library (guard-lifecycle step 1): readCoverage validates a guard's Coverage.json,
// coverageState locates and hashes each covered item at its synced revision and at HEAD, driftReport turns that and the writer
// patterns into report lines. Pins P-1.1 to P-1.4 and P-1.9 of the guard-lifecycle plan.
// Sandbox: a temp git repo per test; commit S holds src/a.js with `function f() {` on line 3 and a 3-line body (lines 3-5),
// and every drift case is a child commit of S evaluated through the `head` option.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readCoverage, coverageState, driftReport } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const MAINTAIN = path.join(TD, "../../skills/spec-guard/scripts/guard-maintain.mjs");

const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const gitEnv = () => {
  const e = { ...process.env, ...GIT_ENV, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
  return e;
};
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", env: gitEnv() });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

// src/a.js at S: f on lines 3-5, other code after it
const F_BODY = ["function f() {", "  state.status = \"ok\";", "}"];
const A_AT_S = ["// module a", "", ...F_BODY, "", "export const other = 1;", ""].join("\n");
const F_SHA = sha256(F_BODY.join("\n"));     // the test's own hash of lines 3-5 joined by "\n"

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-"));
  const repo = path.join(root, "repo");
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.writeFileSync(path.join(repo, "src/a.js"), A_AT_S);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "S");
  const S = git(repo, "rev-parse", "HEAD");
  const model = path.join(root, "model");
  fs.mkdirSync(model);
  // a child commit of S built by edit(repo); returns its sha and resets the checkout to S
  const child = (edit) => {
    git(repo, "checkout", "-q", "--detach", S);
    edit(repo);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "--allow-empty", "-m", "child");
    const c = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "-q", "--detach", S);
    return c;
  };
  return { root, repo, S, model, child, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const coverageOf = (S, over = {}, item = {}) => ({
  schema_version: 1,
  repos: { repo: { synced: S } },
  items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5], ...item }],
  ...over,
});
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const replaceIn = (file, from, to) => fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(from, to));

// ===================================================================================================================
// P-1.1, P-1.9: readCoverage
// ===================================================================================================================

test("P-1.1 readCoverage: absent without Coverage.json, the coverage when valid", (t) => {
  const s = sandbox(); t.after(s.done);
  assert.deepEqual(readCoverage(s.model), { absent: true });
  const c = coverageOf(s.S);
  fs.writeFileSync(path.join(s.model, "Coverage.json"), JSON.stringify(c));
  assert.deepEqual(readCoverage(s.model), { coverage: c });
});

test("P-1.1 / P-1.9 readCoverage: each invalid Coverage.json gives its reason", (t) => {
  const s = sandbox(); t.after(s.done);
  const S = s.S;
  const cases = [
    ["{ not json", "Coverage.json is not valid JSON"],
    [coverageOf(S, { schema_version: 2 }), "Coverage.json schema_version must be 1"],
    [coverageOf(S, {}, { definition: undefined }), "Coverage.json item 0 is incomplete"],
    [coverageOf(S, {}, { lines: [10, 5] }), "Coverage.json item 0 is incomplete"],
    [coverageOf(S, {}, { pending: true, head_lines: [3, 5] }), "Coverage.json item 0 is pending and has head_lines; a pending item's lines are at HEAD"],
    [coverageOf(S, {}, { repo: "web" }), "Coverage.json names repo web, which repos does not list"],
    [coverageOf(S, {}, { definition: "(" }), "Coverage.json item 0 definition is not a valid pattern"],
    [coverageOf(S, { writers: [{ repo: "repo", pattern: "[" }] }), "Coverage.json writer 0 pattern is not a valid pattern"],
    [coverageOf(S, { writers: [{ repo: "web", pattern: "x" }] }), "Coverage.json names repo web, which repos does not list"],
    [coverageOf(S, { repos: { repo: { synced: "abc" } } }), "Coverage.json repos.repo.synced is not a commit"],
    [coverageOf(S, { excluded_writers: [{ repo: "repo", path: "src/d.js", text: "x", reason: "  " }] }), "Coverage.json excluded_writers 0 has no reason"],
    [coverageOf(S, { excluded_writers: [{ repo: "repo", path: "src/d.js", text: "x" }] }), "Coverage.json excluded_writers 0 has no reason"],
    [coverageOf(S, { excluded_writers: [{ repo: "web", path: "src/d.js", text: "x", reason: "r" }] }), "Coverage.json names repo web, which repos does not list"],
    [coverageOf(S, { replay: { repo: "repo", argv: [] } }), "Coverage.json replay has no argv"],
    [coverageOf(S, { replay: { repo: "web", argv: ["true"] } }), "Coverage.json names repo web, which repos does not list"],
    [coverageOf(S, { items: [] }), "Coverage.json has no items"],
  ];
  for (const [doc, reason] of cases) {
    fs.writeFileSync(path.join(s.model, "Coverage.json"), typeof doc === "string" ? doc : JSON.stringify(doc));
    assert.deepEqual(readCoverage(s.model), { reason }, `case ${reason}`);
  }
});

// ===================================================================================================================
// P-1.2, P-1.3: coverageState locates and classifies
// ===================================================================================================================

test("P-1.2 at HEAD = S the item has no drift and both hashes are the sha256 of lines 3-5", (t) => {
  const s = sandbox(); t.after(s.done);
  const st = coverageState(coverageOf(s.S), { repo: s.repo });
  assert.deepEqual(st, {
    repos: { repo: { synced: s.S, head: s.S } },
    items: [{ repo: "repo", path: "src/a.js", symbol: "f", synced_sha256: F_SHA, head_sha256: F_SHA, head_path: "src/a.js", head_line: 3, drift: null }],
  });
  assert.deepEqual(driftReport(coverageOf(s.S), { repo: s.repo }).lines, []);
});

test("P-1.3 two lines inserted above f: no drift, head_line 5", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.child((r) => replaceIn(path.join(r, "src/a.js"), "// module a\n", "// module a\nconst x = 1;\nconst y = 2;\n"));
  const [item] = coverageState(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } }).items;
  assert.equal(item.drift, null);
  assert.equal(item.head_line, 5);
  assert.equal(item.head_sha256, F_SHA);
  const rep = driftReport(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } });
  assert.deepEqual(rep.lines, []);
  assert.equal(rep.findings, 0);
});

test("P-1.3 line 4 changed: drift changed", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.child((r) => replaceIn(path.join(r, "src/a.js"), "\"ok\"", "\"done\""));
  const st = coverageState(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } });
  assert.equal(st.repos.repo.head, H);
  const [item] = st.items;
  assert.equal(item.drift, "changed");
  assert.equal(item.synced_sha256, F_SHA);
  assert.notEqual(item.head_sha256, F_SHA);
  assert.equal(item.renamed_from, undefined);
  const rep = driftReport(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } });
  assert.deepEqual(rep.lines, ["changed f src/a.js:3"]);
  assert.equal(rep.findings, 1);
});

test("P-1.3 src/a.js git mv'd to src/b.js unchanged: drift renamed, head_path src/b.js", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.child((r) => git(r, "mv", "src/a.js", "src/b.js"));
  const [item] = coverageState(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } }).items;
  assert.equal(item.drift, "renamed");
  assert.equal(item.head_path, "src/b.js");
  assert.equal(item.head_line, 3);
  assert.equal(item.head_sha256, F_SHA);
  assert.deepEqual(driftReport(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } }).lines, ["renamed src/a.js -> src/b.js"]);
});

test("F-054 a rename plus a body edit: drift changed with renamed_from, two report lines", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.child((r) => { git(r, "mv", "src/a.js", "src/b.js"); replaceIn(path.join(r, "src/b.js"), "\"ok\"", "\"done\""); });
  const [item] = coverageState(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } }).items;
  assert.equal(item.drift, "changed");
  assert.equal(item.renamed_from, "src/a.js");
  assert.equal(item.head_path, "src/b.js");
  const rep = driftReport(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } });
  assert.deepEqual(rep.lines, ["renamed src/a.js -> src/b.js", "changed f src/b.js:3"]);
  assert.equal(rep.findings, 2);
});

test("P-1.3 f moved unchanged into src/c.js: drift moved", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.child((r) => {
    replaceIn(path.join(r, "src/a.js"), F_BODY.join("\n") + "\n", "");
    write(path.join(r, "src/c.js"), ["// c", "", "", "", "", "", ...F_BODY, ""].join("\n"));
  });
  const [item] = coverageState(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } }).items;
  assert.equal(item.drift, "moved");
  assert.equal(item.head_path, "src/c.js");
  assert.equal(item.head_line, 7);
  assert.equal(item.head_sha256, F_SHA);
  assert.deepEqual(driftReport(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } }).lines, ["moved f -> src/c.js:7"]);
});

test("P-1.3 f renamed to g everywhere: drift unlocated", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.child((r) => replaceIn(path.join(r, "src/a.js"), "function f(", "function g("));
  const [item] = coverageState(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } }).items;
  assert.equal(item.drift, "unlocated");
  assert.equal(item.head_path, null);
  assert.equal(item.head_sha256, null);
  assert.deepEqual(driftReport(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } }).lines, ["unlocated f"]);
});

test("D8 a same-named f with another body elsewhere, the covered f removed: unlocated, never moved", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.child((r) => {
    replaceIn(path.join(r, "src/a.js"), F_BODY.join("\n") + "\n", "");
    write(path.join(r, "src/e.js"), ["function f() {", "  return 2;", "}", ""].join("\n"));
  });
  assert.deepEqual(driftReport(coverageOf(s.S), { repo: s.repo }, { head: { repo: H } }).lines, ["unlocated f"]);
});

test("pending items are validated at HEAD and reported; head_lines restates the range at HEAD", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.child((r) => {
    replaceIn(path.join(r, "src/a.js"), "  state.status = \"ok\";\n", "  state.status = \"ok\";\n  a();\n  b();\n");
    write(path.join(r, "src/d.js"), ["function g() {", "  state.status = \"x\";", "}", ""].join("\n"));
  });
  const g = { repo: "repo", symbol: "g", path: "src/d.js", definition: "^function g\\(", lines: [1, 3], pending: true };
  const cov = coverageOf(s.S, {}, { head_lines: [3, 7] });
  cov.items.push(g);
  const st = coverageState(cov, { repo: s.repo }, { head: { repo: H } });
  assert.equal(st.items[0].drift, "changed");
  assert.equal(st.items[0].head_sha256, sha256(["function f() {", "  state.status = \"ok\";", "  a();", "  b();", "}"].join("\n")));
  assert.deepEqual(st.items[1], { repo: "repo", path: "src/d.js", symbol: "g", synced_sha256: null, head_sha256: sha256(["function g() {", "  state.status = \"x\";", "}"].join("\n")), head_path: "src/d.js", head_line: 1, drift: "pending" });
  assert.deepEqual(driftReport(cov, { repo: s.repo }, { head: { repo: H } }).lines, ["changed f src/a.js:3", "pending g src/d.js:1"]);
  const H8 = H.slice(0, 8);
  assert.deepEqual(coverageState(coverageOf(s.S, {}, { head_lines: [4, 7] }), { repo: s.repo }, { head: { repo: H } }),
    { reason: `Coverage.json item f: definition is at line 3, not 4, at ${H8}` });
  const bad = coverageOf(s.S); bad.items.push({ ...g, path: "src/zz.js" });
  assert.deepEqual(coverageState(bad, { repo: s.repo }, { head: { repo: H } }), { reason: `Coverage.json item g: src/zz.js not found at ${H8}` });
  const off = coverageOf(s.S); off.items.push({ ...g, lines: [2, 3] });
  assert.deepEqual(coverageState(off, { repo: s.repo }, { head: { repo: H } }), { reason: `Coverage.json item g: definition is at line 1, not 2, at ${H8}` });
});

test("a range that ends past the file's last line is a finding at the revision it names, never truncated", (t) => {
  // src/a.js at S has 7 lines (its terminal newline adds none); f starts on line 3
  const s = sandbox(); t.after(s.done);
  const S8 = s.S.slice(0, 8);
  const rp = { repo: s.repo };
  assert.deepEqual(coverageState(coverageOf(s.S, {}, { lines: [3, 7] }), rp).items[0].drift, null);
  assert.deepEqual(coverageState(coverageOf(s.S, {}, { lines: [3, 8] }), rp),
    { reason: `Coverage.json item f: lines 3-8 end past the last line of src/a.js (7) at ${S8}` });
  assert.deepEqual(driftReport(coverageOf(s.S, {}, { lines: [3, 8] }), rp),
    { reason: `Coverage.json item f: lines 3-8 end past the last line of src/a.js (7) at ${S8}` });
  // HEAD: a restated range and a pending item are checked against the file at HEAD
  const H = s.child((r) => write(path.join(r, "src/d.js"), ["function g() {", "}", ""].join("\n")));
  const H8 = H.slice(0, 8);
  const hp = { head: { repo: H } };
  assert.deepEqual(coverageState(coverageOf(s.S, {}, { head_lines: [3, 8] }), rp, hp),
    { reason: `Coverage.json item f: lines 3-8 end past the last line of src/a.js (7) at ${H8}` });
  const pend = coverageOf(s.S);
  pend.items.push({ repo: "repo", symbol: "g", path: "src/d.js", definition: "^function g\\(", lines: [1, 3], pending: true });
  assert.deepEqual(coverageState(pend, rp, hp), { reason: `Coverage.json item g: lines 1-3 end past the last line of src/d.js (2) at ${H8}` });
  // without head_lines, a file cut short at HEAD so the synced length no longer fits is a change, not a match of fewer lines
  const T = s.child((r) => fs.writeFileSync(path.join(r, "src/a.js"), ["// module a", "", "function f() {", "  state.status = \"ok\";"].join("\n")));
  const st = coverageState(coverageOf(s.S), rp, { head: { repo: T } });
  assert.equal(st.items[0].drift, "changed");
  assert.equal(st.items[0].head_line, 3);
});

// ===================================================================================================================
// P-1.4: reasons at the synced revision, writer patterns
// ===================================================================================================================

test("P-1.4 coverageState and driftReport reasons for a wrong line, a missing path, a missing definition and a synced non-commit", (t) => {
  const s = sandbox(); t.after(s.done);
  const S8 = s.S.slice(0, 8);
  const rp = { repo: s.repo };
  assert.deepEqual(coverageState(coverageOf(s.S, {}, { lines: [4, 5] }), rp), { reason: `Coverage.json item f: definition is at line 3, not 4, at ${S8}` });
  assert.deepEqual(coverageState(coverageOf(s.S, {}, { path: "src/nope.js" }), rp), { reason: `Coverage.json item f: src/nope.js not found at ${S8}` });
  assert.deepEqual(coverageState(coverageOf(s.S, {}, { definition: "^function zz\\(" }), rp), { reason: `Coverage.json item f: definition not found in src/a.js at ${S8}` });
  const x = "0123456789abcdef0123456789abcdef01234567";
  assert.deepEqual(coverageState(coverageOf(x), rp), { reason: `Coverage.json repos.repo.synced ${x.slice(0, 8)} is not a commit of repo` });
  assert.deepEqual(driftReport(coverageOf(x), rp), { reason: `Coverage.json repos.repo.synced ${x.slice(0, 8)} is not a commit of repo` });
});

test("P-1.4 a writer pattern is a JavaScript regexp and a hit inside .claude/specs/ is never a new writer", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.child((r) => {
    write(path.join(r, "src/w.txt"), ["12 = state", "d+ = state", ""].join("\n"));
    write(path.join(r, ".claude/specs/demo.guards/KI-1/notes.md"), "12 = state\n");
  });
  // the pattern as it is written in the Coverage.json text: "\\d+ = state" in JSON is the regexp \d+ = state
  const text = JSON.stringify(coverageOf(s.S)).replace(/}$/, ',"writers":[{"repo":"repo","pattern":"\\\\d+ = state"}]}');
  assert.match(text, /"pattern":"\\\\d\+ = state"/);
  fs.writeFileSync(path.join(s.model, "Coverage.json"), text);
  const { coverage: cov } = readCoverage(s.model);
  assert.equal(cov.writers[0].pattern, "\\d+ = state");
  const rep = driftReport(cov, { repo: s.repo }, { head: { repo: H } });
  assert.deepEqual(rep.lines, ["new writer src/w.txt:1"]);
  assert.equal(rep.findings, 1);
  assert.deepEqual(rep.writers, [{ repo: "repo", path: "src/w.txt", line: 1 }]);
});

test("writer hits inside the located covered range (after a rename too) or excluded are not new writers; others are, after the items", (t) => {
  const s = sandbox(); t.after(s.done);
  const pattern = { writers: [{ repo: "repo", pattern: "state\\.status =" }] };
  assert.deepEqual(driftReport(coverageOf(s.S, pattern), { repo: s.repo }).lines, []);
  const H = s.child((r) => {
    git(r, "mv", "src/a.js", "src/b.js");
    write(path.join(r, "src/d.js"), ["// d", "state.status = \"x\";", ""].join("\n"));
  });
  const rp = { repo: s.repo }; const at = { head: { repo: H } };
  assert.deepEqual(driftReport(coverageOf(s.S, pattern), rp, at).lines, ["renamed src/a.js -> src/b.js", "new writer src/d.js:2"]);
  const excluded = { ...pattern, excluded_writers: [{ repo: "repo", path: "src/d.js", text: "state.status = \"x\";", reason: "test" }] };
  assert.deepEqual(driftReport(coverageOf(s.S, excluded), rp, at).lines, ["renamed src/a.js -> src/b.js"]);
});

test("a Coverage.json path is one canonical repo-relative path; an impossible one is a validation reason, never a throw", (t) => {
  const s = sandbox(); t.after(s.done);
  const rp = { repo: s.repo };
  // "./src/a.js", "src//a.js" and "src/./a.js/" name src/a.js: the same item, the same covered lines, the same exclusions
  const H = s.child((r) => write(path.join(r, "src/d.js"), ["// d", "state.status = \"x\";", ""].join("\n")));
  const writers = { writers: [{ repo: "repo", pattern: "state\\.status =" }] };
  for (const p of ["./src/a.js", "src//a.js", "src/./a.js/", ".//src/a.js"]) {
    const st = coverageState(coverageOf(s.S, {}, { path: p }), rp);
    assert.equal(st.reason, undefined, `path ${p}`);
    assert.equal(st.items[0].path, "src/a.js", `path ${p}`);
    assert.equal(st.items[0].drift, null, `path ${p}`);
    assert.equal(st.items[0].synced_sha256, F_SHA, `path ${p}`);
    const excluded = { ...writers, excluded_writers: [{ repo: "repo", path: "./src//d.js", text: "state.status = \"x\";", reason: "test" }] };
    assert.deepEqual(driftReport(coverageOf(s.S, excluded, { path: p }), rp, { head: { repo: H } }).lines, [], `path ${p}`);
  }
  // readCoverage returns the canonical form too
  fs.writeFileSync(path.join(s.model, "Coverage.json"), JSON.stringify(coverageOf(s.S, {}, { path: "./src//a.js" })));
  assert.equal(readCoverage(s.model).coverage.items[0].path, "src/a.js");
  // refused, from readCoverage and from coverageState / driftReport called directly
  const bad = ["", "/src/a.js", "src/../src/a.js", "..", "./", "src/a.js\0x", "src/\na.js", "src/a\u007f.js"];
  for (const p of bad) {
    const reason = "Coverage.json item 0 path is not a repo-relative file path";
    const doc = coverageOf(s.S, {}, { path: p });
    if (p !== "") {
      fs.writeFileSync(path.join(s.model, "Coverage.json"), JSON.stringify(doc));
      assert.deepEqual(readCoverage(s.model), { reason }, `path ${JSON.stringify(p)}`);
      assert.deepEqual(coverageState(doc, rp), { reason }, `path ${JSON.stringify(p)}`);
      assert.deepEqual(driftReport(doc, rp), { reason }, `path ${JSON.stringify(p)}`);
    } else assert.deepEqual(coverageState(doc, rp), { reason: "Coverage.json item 0 is incomplete" });
  }
  const badExcluded = coverageOf(s.S, { excluded_writers: [{ repo: "repo", path: "../d.js", text: "x", reason: "r" }] });
  assert.deepEqual(coverageState(badExcluded, rp), { reason: "Coverage.json excluded_writers 0 path is not a repo-relative file path" });
  // a canonical path that names a directory, not a file, at the synced commit is stale
  assert.deepEqual(coverageState(coverageOf(s.S, {}, { path: "./src/" }), rp), { reason: `Coverage.json item f: src not found at ${s.S.slice(0, 8)}` });
  // a symlink or a submodule entry at the path is not a file either, at the synced commit or at HEAD
  const withLink = s.child((r) => fs.symlinkSync("a.js", path.join(r, "src/link.js")));
  // the gitlink is committed from the index alone (an `add -A` would drop it: there is no checkout behind it)
  git(s.repo, "checkout", "-q", "--detach", withLink);
  git(s.repo, "update-index", "--add", "--cacheinfo", `160000,${s.S},src/sub`);
  git(s.repo, "commit", "-q", "-m", "gitlink");
  const L = git(s.repo, "rev-parse", "HEAD");
  git(s.repo, "checkout", "-q", "--detach", s.S);
  assert.match(git(s.repo, "ls-tree", "-r", L), /^120000 blob \S+\tsrc\/link\.js$/m);
  assert.match(git(s.repo, "ls-tree", "-r", L), /^160000 commit \S+\tsrc\/sub$/m);
  for (const p of ["src/link.js", "src/sub"]) {
    assert.deepEqual(coverageState(coverageOf(L, {}, { path: p }), rp), { reason: `Coverage.json item f: ${p} not found at ${L.slice(0, 8)}` });
    const pending = coverageOf(s.S, { items: [{ repo: "repo", symbol: "f", path: p, definition: "^function f\\(", lines: [3, 5], pending: true }] });
    assert.deepEqual(coverageState(pending, rp, { head: { repo: L } }), { reason: `Coverage.json item f: ${p} not found at ${L.slice(0, 8)}` });
  }
});

test("a tree that cannot be read fails closed: a reason, never a scan with files dropped", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.child((r) => write(path.join(r, "src/w.txt"), "state.status = 1\n"));
  const oid = git(s.repo, "rev-parse", `${H}:src/w.txt`);
  fs.rmSync(path.join(s.repo, ".git/objects", oid.slice(0, 2), oid.slice(2)));
  const rep = driftReport(coverageOf(s.S, { writers: [{ repo: "repo", pattern: "state\\.status =" }] }), { repo: s.repo }, { head: { repo: H } });
  assert.deepEqual(rep, { reason: `cannot read repo at ${H.slice(0, 8)}: src/w.txt is missing from the object store` });
});

test("file lines: a terminal newline ends the last line, CRLF is one break, an empty file has no lines", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.child((r) => {
    write(path.join(r, "src/empty.js"), "");
    write(path.join(r, "src/crlf.js"), "// c\r\nfunction g() {}\r\n");
    write(path.join(r, "src/gap.js"), "a\n\nb\n");
  });
  const rp = { repo: s.repo }; const at = { head: { repo: H } }; const H8 = H.slice(0, 8);
  const pendingItem = (item) => coverageOf(s.S, { items: [{ repo: "repo", symbol: "g", definition: "^function g\\(", pending: true, ...item }] });
  // only the real empty lines are writer hits, never a line after a terminal newline
  // (src/a.js is "// module a", "", f on 3-5, "", "export const other = 1;" and a terminal newline: empty lines 2 and 6)
  const empties = driftReport(coverageOf(s.S, { writers: [{ repo: "repo", pattern: "^$" }] }), rp, at);
  assert.deepEqual(empties.lines, ["new writer src/a.js:2", "new writer src/a.js:6", "new writer src/gap.js:2"]);
  assert.equal(empties.findings, 3);
  // a CRLF file: the definition is on line 2 and the covered line is hashed without its line break
  const crlf = coverageState(pendingItem({ path: "src/crlf.js", lines: [2, 2] }), rp, at);
  assert.equal(crlf.items[0].head_line, 2);
  assert.equal(crlf.items[0].head_sha256, sha256("function g() {}"));
  assert.deepEqual(driftReport(pendingItem({ path: "src/crlf.js", lines: [2, 2] }), rp, at).lines, ["pending g src/crlf.js:2"]);
  // an empty file has no line for any pattern, `^$` included
  assert.deepEqual(coverageState(pendingItem({ path: "src/empty.js", definition: "^$", lines: [1, 1] }), rp, at),
    { reason: `Coverage.json item g: definition not found in src/empty.js at ${H8}` });
});

test("running the module prints a usage line and exits 2", () => {
  const r = spawnSync("node", [MAINTAIN], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^usage: /);
});
