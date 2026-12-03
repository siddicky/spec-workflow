// guard-maintain.mjs CLI (guard-lifecycle step 2): `resync <model-dir>` refuses (exit 1, Coverage.json byte-identical) while the
// drift report has an `unlocated` or `new writer` line or a changed item without `head_lines`; otherwise it rewrites only
// Coverage.json to the code at HEAD (paths, lines, synced; pending and head_lines removed; every other key kept) and prints
// `resynced <alias> <old8> -> <new8>`. Pins P-5.1 to P-5.9.
// Sandbox: a temp git repo per test (under os.tmpdir()); commit S holds src/a.js with `function f() {` on lines 3-5 (one
// `state.status =` writer hit inside f); the specs dir .claude/specs/ holds the model dir demo.guards/KI-1/ with Coverage.json
// synced at S. Each change is a commit on top of the current HEAD, checked out, so the CLI evaluates the repo's real HEAD.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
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
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

const F_BODY = ["function f() {", "  state.status = \"ok\";", "}"];
const A_REST = ["", "export const other = 1;", ""];
const A_AT_S = ["// module a", "", ...F_BODY, ...A_REST].join("\n");
// f grown by two lines inside it: lines 3-7 (its writer line stays on line 4, inside the synced-length range at HEAD)
const F_GROWN = ["function f() {", "  state.status = \"ok\";", "  const a = 1;", "  const b = 2;", "}"];
const A_GROWN = ["// module a", "", ...F_GROWN, ...A_REST].join("\n");
const SPECS_REL = ".claude/specs";
const MODEL_REL = `${SPECS_REL}/demo.guards/KI-1`;

const coverageOf = (S, over = {}, item = {}) => ({
  schema_version: 1,
  repos: { repo: { synced: S } },
  items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5], ...item }],
  writers: [{ repo: "repo", pattern: "state\\.status =", label: "status writes" }],
  replay: { argv: ["node", "test/replay.mjs"], reproduces_exit: 1 },
  ...over,
});

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-maintain-resync-"));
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
  const covFile = path.join(model, "Coverage.json");
  const setCoverage = (c) => fs.writeFileSync(covFile, `${JSON.stringify(c, null, 2)}\n`);
  const coverage = () => JSON.parse(fs.readFileSync(covFile, "utf8"));
  const covSha = () => sha256(fs.readFileSync(covFile));
  setCoverage(coverageOf(S));
  const commit = (edit) => {
    edit(repo);
    git(repo, "add", "-A", "--", "src");
    git(repo, "commit", "-q", "--allow-empty", "-m", "change");
    return git(repo, "rev-parse", "HEAD");
  };
  return { root, repo, model, S, covFile, setCoverage, coverage, covSha, commit, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const run = (...args) => spawnSync("node", [MAINTAIN, ...args], { encoding: "utf8", cwd: os.tmpdir() });
const resync = (s) => run("resync", s.model);
const report = (s) => run("report", s.model);
const linesOf = (r) => r.stdout.split("\n").filter((l) => l !== "");
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const REFUSED = "resync refused: resolve these in Coverage.json first";
// the files of the model dir other than Coverage.json: a resync leaves no temp file behind
const modelFiles = (s) => fs.readdirSync(s.model).sort();

// a refused resync: exit 1, the listed lines then the refusal, Coverage.json byte-identical
function assertRefused(s, expectLines) {
  const before = s.covSha();
  const r = resync(s);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(linesOf(r), [...expectLines, REFUSED]);
  assert.equal(s.covSha(), before, "Coverage.json is byte-identical");
  assert.deepEqual(modelFiles(s), ["Coverage.json", "Model.tla"]);
}

const addWriter = (repo) => write(path.join(repo, "src/d.js"), ["// d", "state.status = \"x\";", ""].join("\n"));
const dropF = (repo) => fs.writeFileSync(path.join(repo, "src/a.js"), ["// module a", ...A_REST].join("\n"));

test("P-5.1 resync: an unacknowledged new writer refuses and leaves Coverage.json byte-identical", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit(addWriter);
  assertRefused(s, ["new writer src/d.js:2"]);
  assert.equal(s.coverage().repos.repo.synced, s.S, "synced is not advanced while a new writer is unacknowledged");
});

test("P-5.1 resync: a new writer alongside a resyncable rename still refuses", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit((repo) => { git(repo, "mv", "src/a.js", "src/b.js"); addWriter(repo); });
  assertRefused(s, ["new writer src/d.js:2"]);
});

test("P-5.2 resync: an unlocated item refuses, Coverage.json byte-identical", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit(dropF);
  assertRefused(s, ["unlocated f"]);
});

test("P-5.3 resync: a rename advances synced, sets path and lines, keeps every other key and touches no other file", (t) => {
  const s = sandbox(); t.after(s.done);
  // a planted `guard stale` Status, guards section and evidence attempt beside the model dir
  const specs = path.join(s.repo, SPECS_REL);
  const kiFile = path.join(specs, "demo.known-issues.md");
  write(kiFile, ["# Known issues", "", "| ID | Issue | Status |", "|---|---|---|", "| KI-1 | f races | guard stale 2026-11-20 (last pass 2026-11-01) |", ""].join("\n"));
  write(path.join(specs, "demo.guards.md"), "# Guards\n\n## KI-1\n- Current result: stale\n");
  write(path.join(specs, "demo.guards.evidence/KI-1/20261120T000000Z-1/result.json"), JSON.stringify({ outcome: "stale" }));
  write(path.join(specs, "demo.guards.evidence/KI-1/20261101T000000Z-1/result.json"), JSON.stringify({ outcome: "pass" }));
  const others = () => {
    const out = {};
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (p !== s.covFile) out[path.relative(specs, p)] = sha256(fs.readFileSync(p));
      }
    };
    walk(specs);
    return out;
  };

  // an unknown top-level key is carried unchanged
  s.setCoverage({ ...coverageOf(s.S), notes: { kept: [1, 2] } });
  const before = s.coverage();
  const othersBefore = others();
  const H = s.commit((repo) => git(repo, "mv", "src/a.js", "src/b.js"));

  const r = resync(s);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(linesOf(r), [`resynced repo ${s.S.slice(0, 8)} -> ${H.slice(0, 8)}`]);
  const after = s.coverage();
  assert.equal(after.items[0].path, "src/b.js");
  assert.deepEqual(after.items[0].lines, [3, 5]);
  assert.equal(after.repos.repo.synced, H);
  const strip = (c) => {
    const o = structuredClone(c);
    delete o.items[0].path; delete o.items[0].lines; delete o.repos.repo.synced;
    return o;
  };
  assert.deepEqual(strip(after), strip(before));
  assert.deepEqual(others(), othersBefore, "known-issues file, guards file and evidence dir are byte-identical");
  assert.match(fs.readFileSync(kiFile, "utf8"), /\| KI-1 \| f races \| guard stale /);
  assert.deepEqual(modelFiles(s), ["Coverage.json", "Model.tla"]);

  const again = report(s);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.deepEqual(linesOf(again), ["drift: 0 finding(s)"]);
});

test("P-5.3 resync: a function shifted by an edit above it gets its located range at HEAD (same length)", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.commit((repo) => fs.writeFileSync(path.join(repo, "src/a.js"), ["// module a", "// one", "// two", "", ...F_BODY, ...A_REST].join("\n")));
  const r = resync(s);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(s.coverage().items[0], { repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [5, 7] });
  assert.equal(s.coverage().repos.repo.synced, H);
});

test("P-5.4 resync: an exclusion with an empty reason exits 2 and leaves Coverage.json byte-identical", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit(addWriter);
  s.setCoverage(coverageOf(s.S, { excluded_writers: [{ repo: "repo", path: "src/d.js", text: "state.status = \"x\";", reason: "" }] }));
  const before = s.covSha();
  const r = resync(s);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "Coverage.json excluded_writers 0 has no reason\n");
  assert.equal(s.covSha(), before);
});

test("P-5.4 resync: the same exclusion with a reason resyncs", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.commit(addWriter);
  const x = [{ repo: "repo", path: "src/d.js", text: "state.status = \"x\";", reason: "test" }];
  s.setCoverage(coverageOf(s.S, { excluded_writers: x }));
  const r = resync(s);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(s.coverage(), coverageOf(H, { excluded_writers: x }));
});

test("P-5.5 resync: a grown function needs head_lines; with them lines is restated and later edits are drift again", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit((repo) => fs.writeFileSync(path.join(repo, "src/a.js"), A_GROWN));
  assertRefused(s, ["changed f src/a.js:3"]);

  s.setCoverage(coverageOf(s.S, {}, { head_lines: [3, 7] }));
  const r = resync(s);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const item = s.coverage().items[0];
  assert.deepEqual(item.lines, [3, 7]);
  assert.equal("head_lines" in item, false);
  const clean = report(s);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.deepEqual(linesOf(clean), ["drift: 0 finding(s)"]);

  // a further commit editing line 7 (the last line of the restated range)
  s.commit((repo) => fs.writeFileSync(path.join(repo, "src/a.js"), A_GROWN.replace("  const b = 2;\n}", "  const b = 2;\n} // end")));
  const d = report(s);
  assert.equal(d.status, 1, d.stdout + d.stderr);
  assert.deepEqual(linesOf(d), ["changed f src/a.js:3", "drift: 1 finding(s)"]);
});

test("P-5.6 resync: a new writer covered by a pending item is reported pending, then resynced into an ordinary item", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.commit((repo) => write(path.join(repo, "src/d.js"), ["function g() {", "  state.status = \"x\";", "}", ""].join("\n")));
  const g = { repo: "repo", symbol: "g", path: "src/d.js", definition: "^function g\\(", lines: [1, 3], pending: true };
  const base = coverageOf(s.S);
  s.setCoverage({ ...base, items: [...base.items, g] });
  const r = report(s);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(linesOf(r), ["pending g src/d.js:1", "drift: 1 finding(s)"]);

  const rs = resync(s);
  assert.equal(rs.status, 0, rs.stdout + rs.stderr);
  const after = s.coverage();
  assert.equal(after.repos.repo.synced, H);
  assert.deepEqual(after.items[1], { repo: "repo", symbol: "g", path: "src/d.js", definition: "^function g\\(", lines: [1, 3] });
  // validated at the new synced revision: no finding left
  const again = report(s);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.deepEqual(linesOf(again), ["drift: 0 finding(s)"]);
});

test("P-5.7 resync: another f with a different body elsewhere is unlocated, never moved, and resync refuses", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit((repo) => { dropF(repo); write(path.join(repo, "src/e.js"), ["function f() {", "  return 2;", "}", ""].join("\n")); });
  const r = report(s);
  assert.equal(r.status, 1);
  assert.deepEqual(linesOf(r), ["unlocated f", "drift: 1 finding(s)"]);
  assertRefused(s, ["unlocated f"]);
});

test("P-5.8 resync: a rename plus a grown body reports both and needs head_lines", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.commit((repo) => { git(repo, "mv", "src/a.js", "src/b.js"); fs.writeFileSync(path.join(repo, "src/b.js"), A_GROWN); });
  const r = report(s);
  assert.equal(r.status, 1);
  assert.deepEqual(linesOf(r), ["renamed src/a.js -> src/b.js", "changed f src/b.js:3", "drift: 2 finding(s)"]);
  assertRefused(s, ["renamed src/a.js -> src/b.js", "changed f src/b.js:3"]);

  s.setCoverage(coverageOf(s.S, {}, { head_lines: [3, 7] }));
  const rs = resync(s);
  assert.equal(rs.status, 0, rs.stdout + rs.stderr);
  assert.deepEqual(s.coverage(), coverageOf(H, {}, { path: "src/b.js", lines: [3, 7] }));
  assert.deepEqual(linesOf(report(s)), ["drift: 0 finding(s)"]);
});

test("P-5.9 resync: f renamed to g is fixed by replacing the item with a pending g; report is then clean", (t) => {
  const s = sandbox(); t.after(s.done);
  const H = s.commit((repo) => fs.writeFileSync(path.join(repo, "src/a.js"), A_AT_S.replace("function f()", "function g()")));
  // with f unlocated, its writer line is outside every covered range too
  assertRefused(s, ["unlocated f", "new writer src/a.js:4"]);

  s.setCoverage(coverageOf(s.S, {}, { symbol: "g", definition: "^function g\\(", pending: true }));
  const rs = resync(s);
  assert.equal(rs.status, 0, rs.stdout + rs.stderr);
  assert.deepEqual(linesOf(rs), [`resynced repo ${s.S.slice(0, 8)} -> ${H.slice(0, 8)}`]);
  assert.deepEqual(s.coverage(), coverageOf(H, {}, { symbol: "g", definition: "^function g\\(" }));
  const r = report(s);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, "drift: 0 finding(s)\n");
});

test("P-4.2 resync: a move found below an earlier same-named definition in its file is not written (it would not validate)", (t) => {
  const s = sandbox(); t.after(s.done);
  // src/c.js: a different f on line 1, the covered f unchanged on lines 5-7; the move scan finds the covered body at line 5,
  // but a range must start on the definition's first match, so the resynced Coverage.json could never be read
  s.commit((repo) => {
    dropF(repo);
    write(path.join(repo, "src/c.js"), ["function f() {", "  return 2;", "}", "", ...F_BODY, ""].join("\n"));
  });
  const r = report(s);
  assert.deepEqual(linesOf(r), ["moved f -> src/c.js:5", "drift: 1 finding(s)"]);
  const before = s.covSha();
  const rs = resync(s);
  assert.equal(rs.status, 2, rs.stdout + rs.stderr);
  assert.equal(rs.stdout, "");
  assert.match(rs.stderr, /^resync refused: the resynced Coverage\.json would not validate: Coverage\.json item f: definition is at line 1, not 5, at [0-9a-f]{8}\n$/);
  assert.equal(s.covSha(), before);
  assert.deepEqual(modelFiles(s), ["Coverage.json", "Model.tla"]);
});

test("P-4.2 resync: f moved unchanged into src/c.js at line 7 is resynced to its new path and range; report is then clean", (t) => {
  const s = sandbox(); t.after(s.done);
  // P-4.2's ordinary move: src/a.js keeps only its other export, src/c.js holds the covered f unchanged at line 7
  const H = s.commit((repo) => {
    fs.writeFileSync(path.join(repo, "src/a.js"), ["// module a", "", "export const other = 1;", ""].join("\n"));
    fs.writeFileSync(path.join(repo, "src/c.js"), ["// c", "", "", "", "", "", ...F_BODY, ""].join("\n"));
  });
  const r = report(s);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(linesOf(r), ["moved f -> src/c.js:7", "drift: 1 finding(s)"]);

  const before = s.coverage();
  const rs = resync(s);
  assert.equal(rs.status, 0, rs.stdout + rs.stderr);
  assert.deepEqual(linesOf(rs), [`resynced repo ${s.S.slice(0, 8)} -> ${H.slice(0, 8)}`]);
  const after = s.coverage();
  assert.equal(after.items[0].path, "src/c.js");
  // the located range at HEAD, same length as the synced [3, 5]
  assert.deepEqual(after.items[0].lines, [7, 9]);
  assert.equal(after.repos.repo.synced, H);
  const strip = (c) => {
    const o = structuredClone(c);
    delete o.items[0].path; delete o.items[0].lines; delete o.repos.repo.synced;
    return o;
  };
  assert.deepEqual(strip(after), strip(before));
  assert.deepEqual(modelFiles(s), ["Coverage.json", "Model.tla"]);

  const again = report(s);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.deepEqual(linesOf(again), ["drift: 0 finding(s)"]);
});

test("exact input: head_lines written as a float exits 2 and leaves Coverage.json byte-identical", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit((repo) => fs.writeFileSync(path.join(repo, "src/a.js"), A_GROWN));
  const text = `${JSON.stringify(coverageOf(s.S, {}, { head_lines: "@H@" }), null, 2)}\n`.replace('"@H@"', "[3.0, 7]");
  fs.writeFileSync(s.covFile, text);
  const before = s.covSha();
  const r = resync(s);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "Coverage.json item 0 is incomplete\n");
  assert.equal(s.covSha(), before, "Coverage.json is byte-identical");
  assert.deepEqual(modelFiles(s), ["Coverage.json", "Model.tla"]);
});

test("exact input: a line number above 2^53 exits 2 and leaves Coverage.json byte-identical", (t) => {
  const s = sandbox(); t.after(s.done);
  s.commit((repo) => git(repo, "mv", "src/a.js", "src/b.js"));
  const text = `${JSON.stringify(coverageOf(s.S, {}, { lines: "@L@" }), null, 2)}\n`.replace('"@L@"', "[3, 9007199254740993]");
  fs.writeFileSync(s.covFile, text);
  const before = s.covSha();
  const r = resync(s);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(r.stderr, "Coverage.json item 0 is incomplete\n");
  assert.equal(s.covSha(), before, "Coverage.json is byte-identical");
});
