// guard-maintain.mjs CLI (guard-lifecycle step 2): `report <model-dir>` prints the drift report of a guard's Coverage.json and
// `drift: <n> finding(s)`, exit 0 without a finding, 1 with one, 2 on a usage or Coverage.json problem; `entries <specs-dir>
// <slug>` lists the entries to recheck. Pins P-4.1 to P-4.4 and the `entries` part of P-2.7.
// Sandbox: a temp git repo per test (under os.tmpdir()); commit S holds src/a.js with `function f() {` on lines 3-5 (one
// `state.status =` writer hit inside f) and the model dir .claude/specs/demo.guards/KI-1/ with Coverage.json synced at S. Each
// drift case is a commit on top of S, checked out, so the CLI evaluates it at the repo's real HEAD.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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

const F_BODY = ["function f() {", "  state.status = \"ok\";", "}"];
const A_AT_S = ["// module a", "", ...F_BODY, "", "export const other = 1;", ""].join("\n");
const MODEL_REL = ".claude/specs/demo.guards/KI-1";

const coverageOf = (S, over = {}) => ({
  schema_version: 1,
  repos: { repo: { synced: S } },
  items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5] }],
  writers: [{ repo: "repo", pattern: "state\\.status =" }],
  ...over,
});

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-maintain-report-"));
  const repo = path.join(root, "repo");
  const model = path.join(repo, MODEL_REL);
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(model, { recursive: true });
  fs.writeFileSync(path.join(repo, "src/a.js"), A_AT_S);
  fs.writeFileSync(path.join(model, "Model.tla"), "---- MODULE Model ----\n====\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "S");
  const S = git(repo, "rev-parse", "HEAD");
  const setCoverage = (c) => fs.writeFileSync(path.join(model, "Coverage.json"), typeof c === "string" ? c : `${JSON.stringify(c, null, 2)}\n`);
  setCoverage(coverageOf(S));
  // a commit on top of the current HEAD made by edit(repo); the checkout stays on it
  const commit = (edit) => {
    edit(repo);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "--allow-empty", "-m", "change");
    return git(repo, "rev-parse", "HEAD");
  };
  return { root, repo, model, S, setCoverage, commit, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const run = (...args) => spawnSync("node", [MAINTAIN, ...args], { encoding: "utf8", cwd: os.tmpdir() });
const report = (s, ...extra) => run("report", s.model, ...extra);
const linesOf = (r) => r.stdout.split("\n").filter((l) => l !== "");
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test("P-4.1 report: a file renamed unchanged prints exactly the rename and one finding, exit 1", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit((repo) => git(repo, "mv", "src/a.js", "src/b.js"));
  const r = report(s);
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(linesOf(r), ["renamed src/a.js -> src/b.js", "drift: 1 finding(s)"]);
  assert.equal(r.stderr, "");
});

test("P-4.1 report: the same with the repo named by --repo and the model dir outside it", (t) => {
  const s = sandbox(); t.after(s.done);
  const outside = path.join(s.root, "model");
  fs.mkdirSync(outside);
  fs.copyFileSync(path.join(s.model, "Coverage.json"), path.join(outside, "Coverage.json"));
  s.commit((repo) => git(repo, "mv", "src/a.js", "src/b.js"));
  const r = run("report", outside, "--repo", `repo=${s.repo}`);
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(linesOf(r), ["renamed src/a.js -> src/b.js", "drift: 1 finding(s)"]);
  // outside a repo and without --repo there is no repo path: a usage problem
  const u = run("report", outside);
  assert.equal(u.status, 2);
  assert.equal(u.stdout, "");
  assert.notEqual(u.stderr, "");
});

test("P-4.2 report: f moved unchanged into src/c.js at line 7 prints the move", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit((repo) => {
    fs.writeFileSync(path.join(repo, "src/a.js"), ["// module a", "", "export const other = 1;", ""].join("\n"));
    fs.writeFileSync(path.join(repo, "src/c.js"), ["// c", "", "", "", "", "", ...F_BODY, ""].join("\n"));
  });
  const r = report(s);
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(linesOf(r), ["moved f -> src/c.js:7", "drift: 1 finding(s)"]);
});

test("P-4.3 report: a new writer line is reported unless excluded; a copy inside .claude/specs/ never is", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit((repo) => write(path.join(repo, "src/d.js"), ["// d", "state.status = \"x\";", ""].join("\n")));
  const r = report(s);
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(linesOf(r), ["new writer src/d.js:2", "drift: 1 finding(s)"]);

  // excluded: the Coverage.json carrying the writer line's text is committed under .claude/specs/, and is never reported
  s.setCoverage(coverageOf(s.S, {
    excluded_writers: [{ repo: "repo", path: "src/d.js", text: "state.status = \"x\";", reason: "test" }],
  }));
  s.commit(() => {});
  assert.match(git(s.repo, "show", `HEAD:${MODEL_REL}/Coverage.json`), /state\.status = \\"x\\";/);
  const x = report(s);
  assert.equal(x.status, 0, x.stdout + x.stderr);
  assert.deepEqual(linesOf(x), ["drift: 0 finding(s)"]);
});

test("P-4.4 report: f deleted everywhere is unlocated", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit((repo) => fs.writeFileSync(path.join(repo, "src/a.js"), ["// module a", "", "export const other = 1;", ""].join("\n")));
  const r = report(s);
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(linesOf(r), ["unlocated f", "drift: 1 finding(s)"]);
});

test("P-4.4 report: no change at all prints only `drift: 0 finding(s)` and exits 0", (t) => {
  const s = sandbox(); t.after(s.done);
  const r = report(s);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "drift: 0 finding(s)\n");
  assert.equal(r.stderr, "");
});

test("P-4.4 report: an invalid Coverage.json exits 2 with the reason on stderr", (t) => {
  const s = sandbox(); t.after(s.done);
  s.setCoverage("{ not json");
  const r = report(s);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "Coverage.json is not valid JSON\n");
});

test("P-4.4 report: usage problems exit 2", (t) => {
  const s = sandbox(); t.after(s.done);
  fs.rmSync(path.join(s.model, "Coverage.json"));
  for (const args of [["report"], ["report", s.model], ["report", s.model, "--repo", "noequals"], ["nope", s.model], []]) {
    const r = run(...args);
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}`);
    assert.equal(r.stdout, "");
    assert.notEqual(r.stderr, "");
  }
});

test("P-2.7 entries: lists the guards with Coverage.json or coverage in their evidence history, sorted by KI number", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-maintain-entries-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const specs = path.join(root, "specs");
  write(path.join(specs, "demo.guards/KI-1/Coverage.json"), "{}\n");
  write(path.join(specs, "demo.guards/KI-2/Model.tla"), "---- MODULE Model ----\n====\n");
  write(path.join(specs, "demo.guards.evidence/KI-2/20261101T000000Z-1/result.json"), JSON.stringify({ outcome: "pass", coverage: { repos: {}, items: [] } }));
  write(path.join(specs, "demo.guards/KI-3/Model.tla"), "---- MODULE Model ----\n====\n");
  write(path.join(specs, "demo.guards.evidence/KI-3/20261101T000000Z-1/result.json"), JSON.stringify({ outcome: "pass", coverage: null }));
  // the pin's layout: exactly KI-1 and KI-2
  const pin = run("entries", specs, "demo");
  assert.equal(pin.status, 0, pin.stderr);
  assert.equal(pin.stdout, "KI-1\nKI-2\n");
  assert.equal(pin.stderr, "");
  // numeric order (KI-10 after KI-2), an entry found in both places listed once, an unreadable result.json is no coverage
  write(path.join(specs, "demo.guards/KI-10/Coverage.json"), "{}\n");
  write(path.join(specs, "demo.guards.evidence/KI-10/a/result.json"), JSON.stringify({ coverage: { items: [] } }));
  write(path.join(specs, "demo.guards.evidence/KI-4/a/result.json"), "{ broken");
  // another slug's entries are not listed
  write(path.join(specs, "other.guards/KI-5/Coverage.json"), "{}\n");
  const before = spawnSync("find", [specs, "-print"], { encoding: "utf8" }).stdout;

  const r = run("entries", specs, "demo");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "KI-1\nKI-2\nKI-10\n");
  assert.equal(spawnSync("find", [specs, "-print"], { encoding: "utf8" }).stdout, before, "entries writes nothing");

  const empty = run("entries", specs, "none");
  assert.equal(empty.status, 0);
  assert.equal(empty.stdout, "");
  for (const args of [["entries", specs], ["entries", path.join(root, "nope"), "demo"], ["entries", specs, "demo", "x"]]) {
    const u = run(...args);
    assert.equal(u.status, 2, args.join(" "));
    assert.equal(u.stdout, "");
  }
});

// Every input is taken exactly as written: a Coverage.json integer is never rounded or coerced, an argument the recorder
// would refuse is a usage problem. `raw` is the Coverage.json text with each "@name@" string replaced by the given JSON text.
const rawCoverage = (S, over, subs) => {
  let text = `${JSON.stringify(coverageOf(S, over), null, 2)}\n`;
  for (const [k, v] of Object.entries(subs)) text = text.replace(`"@${k}@"`, v);
  return text;
};

test("exact input: an integer field written as a float, an exponent or above 2^53 exits 2 with that field's reason", (t) => {
  const s = sandbox(); t.after(s.done);
  const itemWith = () => ({ items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: "@L@" }] });
  for (const [over, subs, reason] of [
    [itemWith(), { L: "[3, 9007199254740993]" }, "Coverage.json item 0 is incomplete"],
    [itemWith(), { L: "[3.0, 5]" }, "Coverage.json item 0 is incomplete"],
    [itemWith(), { L: "[3, 5e0]" }, "Coverage.json item 0 is incomplete"],
    [{ items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5], head_lines: "@L@" }] }, { L: "[3, 5.0]" }, "Coverage.json item 0 is incomplete"],
    [{ schema_version: "@V@" }, { V: "1.0" }, "Coverage.json schema_version must be 1"],
    [{ schema_version: "@V@" }, { V: "1e0" }, "Coverage.json schema_version must be 1"],
    [{ replay: { argv: ["node", "r.mjs"], reproduces_exit: "@E@" } }, { E: "1.0" }, "Coverage.json replay is incomplete"],
  ]) {
    s.setCoverage(rawCoverage(s.S, over, subs));
    const r = report(s);
    assert.equal(r.status, 2, `${JSON.stringify(subs)}: ${r.stdout}`);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, `${reason}\n`, JSON.stringify(subs));
  }
  // the same fields written as plain integers, and a float where the schema allows one, are clean
  s.setCoverage(rawCoverage(s.S, { replay: { argv: ["node", "r.mjs"], reproduces_exit: "@E@", timeout_sec: "@T@" } }, { E: "1", T: "1.5" }));
  const ok = report(s);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.deepEqual(linesOf(ok), ["drift: 0 finding(s)"]);
});

test("exact input: a --repo alias the recorder's alias pattern refuses exits 2", (t) => {
  const s = sandbox(); t.after(s.done);
  for (const alias of [" repo", "repo ", "re po", ".repo", "-repo"]) {
    // Coverage.json names the same alias, so only the alias itself can be refused
    const c = coverageOf(s.S);
    s.setCoverage({ ...c, repos: { [alias]: c.repos.repo }, items: c.items.map((i) => ({ ...i, repo: alias })), writers: c.writers.map((w) => ({ ...w, repo: alias })) });
    const r = report(s, "--repo", `${alias}=${s.repo}`);
    assert.equal(r.status, 2, JSON.stringify(alias));
    assert.equal(r.stdout, "");
    assert.notEqual(r.stderr, "");
  }
  s.setCoverage(coverageOf(s.S));
  const ok = report(s, "--repo", `repo=${s.repo}`);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

test("exact input: entries refuses a slug the recorder refuses and orders KI numbers exactly", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-maintain-entries-exact-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const specs = path.join(root, "specs");
  write(path.join(specs, "demo.guards/KI-1/Coverage.json"), "{}\n");
  for (const slug of [" demo", "demo ", "demo\n", "de mo", ".demo", "-demo", "_demo", "", "de/mo"]) {
    const r = run("entries", specs, slug);
    assert.equal(r.status, 2, JSON.stringify(slug));
    assert.equal(r.stdout, "");
  }
  // numbers beyond 2^53 and the same number written with a leading zero: by exact value, then by name
  write(path.join(specs, "demo.guards/KI-9007199254740993/Coverage.json"), "{}\n");
  write(path.join(specs, "demo.guards/KI-9007199254740992/Coverage.json"), "{}\n");
  write(path.join(specs, "demo.guards/KI-01/Coverage.json"), "{}\n");
  write(path.join(specs, "demo.guards/KI-2/Coverage.json"), "{}\n");
  const r = run("entries", specs, "demo");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "KI-01\nKI-1\nKI-2\nKI-9007199254740992\nKI-9007199254740993\n");
});

test("exact input: an empty <model-dir> is a usage problem, never the working directory", (t) => {
  const s = sandbox(); t.after(s.done);
  for (const cmd of ["report", "resync"]) {
    const before = fs.readFileSync(path.join(s.model, "Coverage.json"));
    const r = spawnSync("node", [MAINTAIN, cmd, ""], { encoding: "utf8", cwd: s.model });
    assert.equal(r.status, 2, `${cmd}: ${r.stdout}`);
    assert.equal(r.stdout, "");
    assert.deepEqual(fs.readFileSync(path.join(s.model, "Coverage.json")), before);
  }
});
