import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { candidateChanges, runSelection } from "../bin/mutation-select.mjs";

const T = setupTestEnv("rt-mutation-select-");
after(T.cleanup);

const CHECKS = [{ ac: "AC-1", cmd: "node --test test/a.test.mjs" }];
const MINUTE = 60_000;

let repoNo = 0;
// A repo with one commit of `before` and one that writes `after` over it; a null deletes the file.
function commits(before, after) {
  const repo = initGitRepo(path.join(T.root, `repo-${++repoNo}`), { "README.md": "readme\n", ...before });
  repo.git("add", "-A", "-f");
  repo.git("commit", "-q", "--allow-empty", "-m", "before");
  const base = repo.head();
  for (const [rel, text] of Object.entries(after)) {
    const file = path.join(repo.dir, rel);
    fs.rmSync(file, { force: true });
    if (text === null) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  repo.git("add", "-A", "-f");
  repo.git("commit", "-q", "-m", "after");
  return { ...repo, worktree: repo.dir, base, head: repo.head() };
}
const candidatesOf = ({ worktree, base, head }, options = {}) => candidateChanges({ worktree, base, head, checks: CHECKS, ...options });
const places = (changes) => [...new Set(changes.map(({ file, line }) => `${file}:${line}`))].sort();
const names = (changes) => changes.map(({ file, id }) => `${file} ${id}`);
const code = (...lines) => `${lines.join("\n")}\n`;

const A_BEFORE = code("export const small = (a) => a < 1;", "export const sum = (a, b) => a + b;", "export const both = (a, b) => a && b;", "export const last = 4;");
const A_AFTER = code("export const small = (a) => a < 1;", "export const sum = (a, b) => a - b;", "export const both = (a, b) => a || b;", "export const last = 4;");
const PLAIN = code("export const limit = 7;");

test("P-3.1 candidates lie only on the lines of production code that the commit changed", () => {
  const repo = commits({ "src/a.mjs": A_BEFORE }, {
    "src/a.mjs": A_AFTER,
    "test/a.test.mjs": PLAIN,
    "vitest.config.ts": "export default { test: { retry: 2 } };\n",
    "scripts/verify.mjs": PLAIN,
    ".claude/tool.mjs": PLAIN,
    "vendor/lib.mjs": PLAIN,
  });
  const candidates = candidatesOf(repo, { checks: [...CHECKS, { ac: "AC-2", cmd: "node scripts/verify.mjs" }] });
  assert.deepEqual(candidates.map(({ file, id, before, after }) => [file, id, before, after]).sort(), [
    ["src/a.mjs", "arithmetic@2:32", "export const sum = (a, b) => a - b;", "export const sum = (a, b) => a + b;"],
    ["src/a.mjs", "logical@3:33", "export const both = (a, b) => a || b;", "export const both = (a, b) => a && b;"],
  ]);
});

test("P-3.1 a file that a setup command, a script of the check or the plan's test globs name gives no candidates", () => {
  const repo = commits({ "package.json": JSON.stringify({ scripts: { test: "node tools/run-tests.mjs" } }) }, {
    "src/a.mjs": PLAIN, "tools/prepare.mjs": PLAIN, "tools/run-tests.mjs": PLAIN, "checks/b.mjs": PLAIN,
  });
  const options = { checks: [...CHECKS, { ac: "AC-2", cmd: "npm test" }], setup: ["node tools/prepare.mjs"], testGlobs: ["checks/**"] };
  assert.deepEqual(places(candidatesOf(repo, options)), ["src/a.mjs:1"]);
  assert.deepEqual(places(candidatesOf(repo)), ["checks/b.mjs:1", "src/a.mjs:1", "tools/prepare.mjs:1", "tools/run-tests.mjs:1"]);
});

test("P-3.1 installed and built code gives no candidates at any depth", () => {
  const repo = commits({}, {
    "src/a.mjs": PLAIN, "src/distance.mjs": PLAIN, "node_modules/x/index.js": PLAIN, "packages/p/node_modules/x/index.js": PLAIN,
    "packages/p/dist/index.js": PLAIN, "packages/p/vendor/index.js": PLAIN,
  });
  assert.deepEqual(places(candidatesOf(repo)), ["src/a.mjs:1", "src/distance.mjs:1"]);
});

test("P-3.1 a link, a deleted file, a file of an unknown language and one that is not UTF-8 give no candidates", () => {
  const repo = commits({ "src/old.mjs": PLAIN }, {
    "src/old.mjs": null, "src/a.mjs": code("export const other = 1;"), "src/a.rb": "LIMIT = 7\n",
    "src/latin1.mjs": Buffer.from("export const e = \"\xe9\" + 7;\n", "latin1"),
  });
  fs.symlinkSync("a.mjs", path.join(repo.worktree, "src/link.mjs"));
  repo.git("add", "-A");
  repo.git("commit", "-qm", "link");
  assert.deepEqual(places(candidatesOf({ ...repo, head: repo.git("rev-parse", "HEAD") })), ["src/a.mjs:1"]);
});

test("P-3.1 a renamed file gives candidates only on the lines that changed", () => {
  const repo = commits({ "src/a.mjs": A_BEFORE }, { "src/a.mjs": null, "src/b.mjs": A_BEFORE.replace("last = 4", "last = 5") });
  assert.deepEqual(places(candidatesOf(repo)), ["src/b.mjs:4"]);
});

test("P-3.1 a line separator inside a string does not move the changed lines", () => {
  const before = code("export const mark = \"\u2028\";", "export const one = 1;", "export const two = 2;", "export const three = 3;");
  const repo = commits({ "src/a.mjs": before }, { "src/a.mjs": before.replace("two = 2", "two = 5") });
  assert.deepEqual([...new Set(candidatesOf(repo).map((change) => change.before))], ["export const two = 5;"]);
});

test("P-3.1 the user's git configuration does not change the lines", () => {
  const repo = commits({ "src/a.mjs": A_BEFORE }, {
    "src/a.mjs": A_BEFORE.replace("a < 1", "a < 2").replace("last = 4", "last = 5"),
    ".gitattributes": "*.mjs -diff\n",
  });
  for (const [key, value] of [["diff.interHunkContext", "9"], ["diff.context", "9"], ["color.diff", "always"], ["diff.external", "false"]])
    repo.git("config", key, value);
  assert.deepEqual(places(candidatesOf(repo)), ["src/a.mjs:1", "src/a.mjs:4"]);
});

test("P-3.1 the texts come from the commit, not from the working files", () => {
  const repo = commits({ "src/a.mjs": A_BEFORE }, { "src/a.mjs": A_AFTER });
  const committed = candidatesOf(repo);
  fs.writeFileSync(path.join(repo.worktree, "src/a.mjs"), code("export const other = 1 < 2;", "export const more = 3 < 4;"));
  fs.writeFileSync(path.join(repo.worktree, "src/new.mjs"), PLAIN);
  assert.equal(committed.length, 2);
  assert.deepEqual(candidatesOf(repo), committed);
});

const KINDS = ["arithmetic", "boolean", "comparison", "logical", "negation"];
const longFile = (note) => code(
  `// ${note}`,
  ...Array(32).fill("check(a < b);"), ...Array(10).fill("check(a + b);"), ...Array(8).fill("check(a && b);"),
  ...Array(6).fill("check(true);"), ...Array(4).fill("check(!a);"),
);
const longRepo = (note) => commits({ "src/long.mjs": `// ${note}\n` }, { "src/long.mjs": longFile(note) });
const sixty = candidatesOf(longRepo("note a"));

const still = () => 0;
const caught = async () => ({ outcome: "caught" });

test("P-3.2 20 of 60 candidates are judged, with every kind among them, and the same ones for the same code", async () => {
  assert.equal(sixty.length, 60);
  const first = await runSelection({ candidates: sixty, judge: caught, now: still });
  assert.equal(first.rows.length, 20);
  assert.deepEqual([...new Set(first.rows.map(({ kind }) => kind))].sort(), KINDS);
  assert.equal(first.not_run, 40);
  assert.equal(first.not_run_reason, "the limit of 20");

  const again = await runSelection({ candidates: candidatesOf(longRepo("note a")), judge: caught, now: still });
  assert.deepEqual(again, first);
});

test("P-3.2 one other character in the file gives another order of the same candidates", () => {
  const other = candidatesOf(longRepo("note b"));
  assert.deepEqual(names(other).sort(), names(sixty).sort());
  assert.notDeepEqual(names(other), names(sixty));
});

test("P-3.2 a selection that runs every candidate has nothing left and no reason", async () => {
  const { rows, not_run, not_run_reason } = await runSelection({ candidates: sixty.slice(0, 20), judge: caught, now: still });
  assert.deepEqual([rows.length, not_run, not_run_reason], [20, 0, null]);
});

test("P-3.3 a change that did not load is listed and does not count toward the 20", async () => {
  let calls = 0;
  const judge = async () => (++calls % 2 ? { outcome: "caught" } : { outcome: "did not load", reason: "no test ran" });
  const { rows, not_run, not_run_reason } = await runSelection({ candidates: sixty, judge, now: still });
  assert.equal(rows.filter(({ outcome }) => outcome === "caught").length, 20);
  assert.equal(rows.filter(({ outcome, reason }) => outcome === "did not load" && reason === "no test ran").length, 19);
  assert.equal(not_run, 21);
  assert.equal(not_run_reason, "the limit of 20");
});

test("P-3.3 a kind whose first change did not load has a judged one when it has another place", async () => {
  const seen = new Set();
  const judge = async ({ kind }) => {
    if (seen.has(kind)) return { outcome: "survived" };
    seen.add(kind);
    return { outcome: "did not load" };
  };
  const { rows } = await runSelection({ candidates: sixty, judge, now: still, max: 5 });
  assert.equal(rows.length, 10);
  assert.deepEqual(rows.filter(({ outcome }) => outcome === "survived").map(({ kind }) => kind).sort(), KINDS);
});

test("P-3.3 a kind of which no change loads leaves the other kinds their places", async () => {
  const judge = async ({ kind }) => ({ outcome: kind === "comparison" ? "did not load" : "caught" });
  const { rows, not_run } = await runSelection({ candidates: sixty, judge, now: still });
  assert.equal(rows.filter(({ outcome }) => outcome === "caught").length, 20);
  assert.equal(rows.filter(({ kind }) => kind === "comparison").length, 32);
  assert.equal(not_run, 8);
});

test("P-3.3 a change that survived or timed out counts toward the 20", async () => {
  let calls = 0;
  const judge = async () => ({ outcome: ["caught", "survived", "timed out"][calls++ % 3] });
  assert.equal((await runSelection({ candidates: sixty, judge, now: still })).rows.length, 20);
});

test("P-3.4 no change is started after 10 minutes, and every other one is counted as not run", async () => {
  let clock = 5 * MINUTE;
  let started = 0;
  const judge = async () => {
    if (++started === 7) clock += 10 * MINUTE;
    return { outcome: "caught" };
  };
  const { rows, not_run, not_run_reason } = await runSelection({ candidates: sixty, judge, now: () => clock });
  assert.equal(started, 7);
  assert.deepEqual(names(rows), names(sixty.slice(0, 7)));
  assert.equal(rows[6].outcome, "caught");
  assert.equal(not_run, 53);
  assert.equal(not_run_reason, "the 10 minutes");
});

test("P-3.4 a change is still started just before the 10 minutes are over", async () => {
  let clock = 0;
  const judge = async () => {
    clock = 10 * MINUTE - 1;
    return { outcome: "caught" };
  };
  assert.equal((await runSelection({ candidates: sixty, judge, now: () => clock })).rows.length, 20);
});
