// D7: a lane commit takes new files under a node_modules directory HEAD already tracks files under (a vendored
// directory), also when they are the whole change, and still leaves out files under any other node_modules.
// Driven through the real bin/lane-iter.mjs with a shell executor (SPEC_RALPH_EXECUTOR_CMD), no model call.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { commitWork, nearestNodeModulesDir, unstageUnvendoredNodeModules, vendoredNodeModulesDirs } from "../bin/lane-iter.mjs";

const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function fixture(t, { ignoreNodeModules = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-vendored-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "fixture@localhost");
  git(repo, "config", "user.name", "Fixture");
  fs.mkdirSync(path.join(repo, "server/node_modules/a"), { recursive: true });
  fs.writeFileSync(path.join(repo, "server/node_modules/a/index.js"), "module.exports = 'a';\n");
  fs.writeFileSync(path.join(repo, "README.md"), "fixture\n");
  if (ignoreNodeModules) fs.writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
  git(repo, "add", "-A");
  if (ignoreNodeModules) git(repo, "add", "-f", "server/node_modules/a/index.js");
  git(repo, "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const prompt = path.join(root, "prompt.md");
  fs.writeFileSync(prompt, "Implement the step\n");
  const checksFile = path.join(root, "checks.json");
  fs.writeFileSync(checksFile, JSON.stringify([{ ac: "AC-1", cmd: "true", check_kind: "static_assertion" }]));
  let n = 0;
  const lane = (executor) => {
    n += 1;
    const out = path.join(root, `out-${n}`), wt = path.join(root, `wt-${n}`), branch = `lane-${n}`;
    fs.mkdirSync(out);
    const args = [path.join(rt, "bin/lane-iter.mjs"), "--repo", repo, "--worktree", wt, "--branch", branch, "--base", "main",
      "--prompt-file", prompt, "--checks-file", checksFile, "--out-dir", out, "--iter", "1", "--path-env", process.env.PATH,
      "--hooks-dir", path.join(rt, "hooks/no-push")];
    const r = spawnSync(process.execPath, args, { env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor }, encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, 0, r.stderr || r.error?.message);
    const base = git(repo, "rev-parse", "main");
    const head = git(wt, "rev-parse", "HEAD");
    const files = git(wt, "ls-tree", "-r", "HEAD", "--name-only").split("\n");
    return { wt, base, head, files, result: JSON.parse(fs.readFileSync(path.join(out, "result.json"), "utf8")) };
  };
  return { repo, lane };
}

const write = (f) => `mkdir -p "$(dirname ${f})" && printf 'x\\n' > ${f}`;

test("P-9.1 a new file under a tracked node_modules directory is committed with the lane's other files", (t) => {
  const { lane } = fixture(t);
  const r = lane([write("server/node_modules/b/index.js"), write("src/x.txt"), write("web/node_modules/c/index.js")].join(" && "));
  assert.notEqual(r.head, r.base, "the iteration made a commit");
  assert.ok(r.files.includes("server/node_modules/b/index.js"), r.files.join(", "));
  assert.ok(r.files.includes("src/x.txt"), r.files.join(", "));
});

test("P-9.2 a new file under a node_modules directory HEAD tracks nothing under is left out of the commit", (t) => {
  const { lane } = fixture(t);
  const r = lane([write("server/node_modules/b/index.js"), write("src/x.txt"), write("web/node_modules/c/index.js")].join(" && "));
  assert.ok(r.files.includes("src/x.txt"), "the iteration committed its ordinary file");
  assert.ok(!r.files.includes("web/node_modules/c/index.js"), r.files.join(", "));
  assert.ok(!r.files.some((f) => f.startsWith("web/node_modules/")), r.files.join(", "));
  assert.deepEqual(vendoredNodeModulesDirs(r.wt).map(String), ["server/node_modules/"]);
});

test("P-9.3 an iteration whose only change is a vendored file still commits it", (t) => {
  const { lane } = fixture(t);
  const r = lane(write("server/node_modules/d/index.js"));
  assert.notEqual(r.head, r.base, "the iteration made a commit");
  assert.ok(r.files.includes("server/node_modules/d/index.js"), r.files.join(", "));
});

test("a vendored directory that .gitignore also ignores: the tracked change is committed, a new ignored file is not forced in", (t) => {
  const { lane } = fixture(t, { ignoreNodeModules: true });
  const r = lane([`printf 'changed\\n' > server/node_modules/a/index.js`, write("server/node_modules/b/index.js"), write("src/x.txt")].join(" && "));
  assert.notEqual(r.head, r.base, "the iteration made a commit");
  assert.ok(r.files.includes("src/x.txt"), r.files.join(", "));
  assert.ok(!r.files.includes("server/node_modules/b/index.js"), r.files.join(", "));
  assert.equal(fs.readFileSync(path.join(r.wt, "server/node_modules/a/index.js"), "utf8"), "changed\n");
  assert.equal(execFileSync("git", ["-C", r.wt, "status", "--porcelain", "--", "server/node_modules/a/index.js"], { encoding: "utf8" }), "",
    "the tracked vendored change is in the commit");
});

test("the rule follows each file's nearest enclosing node_modules, also for a file the executor staged itself", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "rt-vendored-nested-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  const put = (f) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), "x\n"); };
  git("init", "-q", "-b", "lane");
  git("config", "user.email", "fixture@localhost");
  git("config", "user.name", "Fixture");
  git("config", "core.hooksPath", path.join(repo, "no-hooks"));
  put("server/node_modules/a/index.js");
  git("add", "-A");
  git("-c", "commit.gpgsign=false", "commit", "-qm", "base");
  put("server/node_modules/b/index.js");
  put("server/node_modules/a/node_modules/n/index.js");
  put("server/node_modules/a/node_modules/m/index.js");
  git("add", "-f", "--", "server/node_modules/a/node_modules/m/index.js");
  assert.equal(commitWork(repo, "lane", 1), true);
  const files = git("ls-tree", "-r", "--name-only", "HEAD").trim().split("\n");
  assert.ok(files.includes("server/node_modules/b/index.js"), files.join(", "));
  assert.ok(!files.some((f) => f.startsWith("server/node_modules/a/node_modules/")), files.join(", "));
});

test("the nearest enclosing node_modules is computed on the exact path, whatever bytes its names hold", () => {
  const cases = [
    ["server/node_modules/a/index.js", "server/node_modules/"],
    ["node_modules/a.js", "node_modules/"],
    ["server/node_modules/a\nb/node_modules/c/index.js", "server/node_modules/a\nb/node_modules/"],
    ["x\ny/node_modules/a.js", "x\ny/node_modules/"],
    ["s p/\"q\"/node_modules/é/i.js", "s p/\"q\"/node_modules/"],
    ["a/node_modules\n/b.js", null],
    ["a/xnode_modules/b.js", null],
    ["src/node_modules", null],
    ["src/index.js", null],
  ];
  for (const [f, want] of cases) assert.equal(nearestNodeModulesDir(f)?.toString() ?? null, want, JSON.stringify(f));
});

function bareRepo(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "rt-vendored-bytes-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (args, input) => execFileSync("git", ["-C", repo, ...args], { input });
  git(["init", "-q", "-b", "lane"]);
  git(["config", "user.email", "fixture@localhost"]);
  git(["config", "user.name", "Fixture"]);
  git(["config", "core.excludesFile", path.join(repo, "no-excludes")]);
  git(["config", "core.hooksPath", path.join(repo, "no-hooks")]);
  const put = (f, body = "x\n") => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), body); };
  const commit = () => git(["-c", "commit.gpgsign=false", "commit", "-qm", "base"]);
  const blob = git(["hash-object", "-w", "--stdin"], "x\n").toString().trim();
  const stageIndexOnly = (...paths) => git(["update-index", "-z", "--index-info"],
    Buffer.concat(paths.flatMap((p) => [Buffer.from(`100644 ${blob}\t`), p, Buffer.alloc(1)])));
  const headPaths = () => git(["ls-tree", "-r", "-z", "--name-only", "HEAD"]).toString("latin1").split("\0").filter(Boolean);
  return { repo, git, put, commit, stageIndexOnly, headPaths };
}

test("a pre-staged unvendored node_modules file the executor edited after staging is unstaged, and the lane still commits", (t) => {
  const { repo, git, put, commit, headPaths } = bareRepo(t);
  put("server/node_modules/a/index.js");
  git(["add", "-A"]);
  commit();
  put("web/node_modules/c/index.js", "staged\n");
  git(["add", "-f", "--", "web/node_modules/c/index.js"]);
  put("web/node_modules/c/index.js", "edited after staging\n");
  put("src/x.txt");
  assert.equal(commitWork(repo, "lane", 1), true);
  const files = headPaths();
  assert.ok(files.includes("src/x.txt"), files.join(", "));
  assert.ok(!files.includes("web/node_modules/c/index.js"), files.join(", "));
  assert.equal(fs.readFileSync(path.join(repo, "web/node_modules/c/index.js"), "utf8"), "edited after staging\n");
});

test("vendored directories are told apart by raw path bytes, also when a name is not valid UTF-8", (t) => {
  const { repo, put, git, commit, stageIndexOnly, headPaths } = bareRepo(t);
  const raw = (...parts) => Buffer.concat(parts.map((p) => (typeof p === "number" ? Buffer.from([p]) : Buffer.from(p))));
  const trackedDir = raw(0xfe, "/node_modules/");
  const otherDir = raw(0xff, "/node_modules/");
  stageIndexOnly(raw(trackedDir, "a.js"));
  commit();
  assert.deepEqual(vendoredNodeModulesDirs(repo).map((d) => d.toString("hex")), [trackedDir.toString("hex")]);

  stageIndexOnly(raw(trackedDir, "c.js"), raw(otherDir, "b.js"));
  const dropped = unstageUnvendoredNodeModules(repo);
  assert.deepEqual(dropped.map((d) => d.toString("hex")), [raw(otherDir, "b.js").toString("hex")]);
  const index = git(["ls-files", "-z", "--cached"]).toString("hex");
  assert.ok(index.includes(raw(trackedDir, "c.js").toString("hex")), "the vendored addition stays staged");
  assert.ok(!index.includes(raw(otherDir, "b.js").toString("hex")), "the unvendored addition is unstaged");
});

test("a lane commit leaves out a staged file under an unvendored node_modules whose path is not valid UTF-8", (t) => {
  const { repo, put, git, commit, stageIndexOnly, headPaths } = bareRepo(t);
  const raw = (...parts) => Buffer.concat(parts.map((p) => (typeof p === "number" ? Buffer.from([p]) : Buffer.from(p))));
  const otherDir = raw(0xff, "/node_modules/");
  stageIndexOnly(raw(0xfe, "/node_modules/a.js"));
  commit();
  stageIndexOnly(raw(otherDir, "b.js"));
  put("src/x.txt");
  git(["update-index", "--add", "--", "src/x.txt"]);
  assert.equal(commitWork(repo, "lane", 1), true);
  const files = headPaths();
  assert.ok(files.includes("src/x.txt"), files.join(", "));
  assert.ok(!files.includes(raw(otherDir, "b.js").toString("latin1")), "the unvendored non-UTF-8 path was committed");
});
