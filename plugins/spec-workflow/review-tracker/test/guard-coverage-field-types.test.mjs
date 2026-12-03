// guard-maintain.mjs field types: coverage validation never throws. Every Coverage.json field (and every caller argument of
// coverageState and driftReport) fed a value of the wrong type, a missing required value or an unknown shape gives a
// "Coverage.json ..." reason (the entry is stale) from both APIs, with no exception (operator replan rule of 2026-12-03, R-2).
// Sandbox: one temp git repo under os.tmpdir(); its single commit holds src/a.js with `function f() {` on lines 3-5.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { coverageState, driftReport } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

const gitEnv = () => {
  const e = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete e[k];
  return e;
};
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", env: gitEnv() });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-field-types-"));
const repo = path.join(root, "repo");
fs.mkdirSync(path.join(repo, "src"), { recursive: true });
fs.writeFileSync(path.join(repo, "src/a.js"), ["// module a", "", "function f() {", "  state.status = \"ok\";", "}", ""].join("\n"));
git(repo, "init", "-q", "-b", "main");
git(repo, "add", "-A");
git(repo, "commit", "-q", "-m", "S");
const S = git(repo, "rev-parse", "HEAD");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// a valid Coverage.json using every field of the schema
const base = () => ({
  schema_version: 1,
  repos: { repo: { synced: S } },
  items: [{ repo: "repo", path: "src/a.js", symbol: "f", definition: "^function f\\(", lines: [3, 5] }],
  writers: [{ repo: "repo", pattern: "state\\.status =", label: "the status" }],
  excluded_writers: [{ repo: "repo", path: "src/a.js", text: "state.status = \"ok\";", reason: "covered elsewhere" }],
  replay: { repo: "repo", argv: ["true"], reproduces_exit: 1, timeout_sec: 600 },
});
const rp = { repo };

// a copy of base() with the value at keys set to v (v === MISSING deletes it)
const MISSING = Symbol("missing");
function withValue(keys, v) {
  const c = base();
  let o = c;
  for (const k of keys.slice(0, -1)) o = o[k];
  const last = keys[keys.length - 1];
  if (v === MISSING) delete o[last]; else o[last] = v;
  return c;
}

// wrong-typed values: the reviewer's hostile object (no toString) is in every list
const hostile = () => ({ toString: null });
const notString = [{}, [], 1, 0, null, true, hostile(), ["repo"]];
const notNumber = ["1", {}, [], null, true, hostile(), [1]];
const notRange = ["3,5", {}, [], [3], [3, "5"], ["3", 5], [3, 5, 7], [5, 3], [0, 1], [3.5, 5], null, 3, true, hostile()];
const notList = ["x", {}, 1, null, true, hostile()];
const notObject = ["x", [], 1, null, true];

const FIELDS = [
  [["schema_version"], ["1", {}, [], null, true, 2, hostile(), MISSING]],
  [["repos"], [...notObject, {}, MISSING]],
  [["repos", "repo"], [...notObject, {}, hostile()]],
  [["repos", "repo", "synced"], [...notString, "abc", MISSING]],
  [["repos", "repo", "other"], [1]],
  [["items"], [...notList, [], MISSING]],
  [["items", 0], [...notObject, {}, hostile()]],
  [["items", 0, "repo"], [...notString, "", MISSING]],
  [["items", 0, "path"], [...notString, "", MISSING]],
  [["items", 0, "symbol"], [...notString, "", MISSING]],
  [["items", 0, "definition"], [...notString, "", "(", MISSING]],
  [["items", 0, "lines"], [...notRange, MISSING]],
  [["items", 0, "head_lines"], notRange],
  [["items", 0, "pending"], ["true", 1, 0, {}, [], null, hostile()]],
  [["items", 0, "other"], [1]],
  [["writers"], notList],
  [["writers", 0], [...notObject, {}, hostile()]],
  [["writers", 0, "repo"], [...notString, "", MISSING]],
  [["writers", 0, "pattern"], [...notString, "", "(", MISSING]],
  [["writers", 0, "label"], [{}, [], 1, null, true, hostile()]],
  [["writers", 0, "other"], [1]],
  [["excluded_writers"], notList],
  [["excluded_writers", 0], [...notObject, {}, hostile()]],
  [["excluded_writers", 0, "repo"], [...notString, "", MISSING]],
  [["excluded_writers", 0, "path"], [...notString, "", MISSING]],
  [["excluded_writers", 0, "text"], [{}, [], 1, null, true, hostile(), MISSING]],
  [["excluded_writers", 0, "reason"], [...notString, "", "  ", MISSING]],
  [["excluded_writers", 0, "other"], [1]],
  [["replay"], [...notObject, {}, hostile()]],
  [["replay", "repo"], [...notString, ""]],
  [["replay", "argv"], ["true", {}, [], [1], [null], [{}], null, 1, hostile(), MISSING]],
  [["replay", "reproduces_exit"], [...notNumber, 1.5, -1, 256]],
  [["replay", "timeout_sec"], [...notNumber, 0, -1, Infinity]],
  [["replay", "other"], [1]],
];

const show = (v) => (v === MISSING ? "missing" : Array.isArray(v) ? `array ${JSON.stringify(v)}` : v === null ? "null"
  : typeof v === "object" ? (Object.hasOwn(v, "toString") ? "object without toString" : `object ${JSON.stringify(v)}`) : `${typeof v} ${String(v)}`);

for (const check of [coverageState, driftReport]) {
  test(`${check.name}: the valid base coverage has no reason`, () => {
    const r = check(base(), rp);
    assert.equal(r.reason, undefined);
  });

  for (const [keys, values] of FIELDS) {
    test(`${check.name}: ${keys.join(".")} of the wrong type gives a Coverage.json reason, no exception`, () => {
      for (const v of values) {
        let r;
        assert.doesNotThrow(() => { r = check(withValue(keys, v), rp); }, `${keys.join(".")} = ${show(v)}`);
        assert.equal(typeof r?.reason, "string", `${keys.join(".")} = ${show(v)}: ${JSON.stringify(r)?.slice(0, 200)}`);
        assert.match(r.reason, /^Coverage\.json /, `${keys.join(".")} = ${show(v)}`);
      }
    });
  }

  test(`${check.name}: the whole Coverage.json of the wrong type gives a reason, no exception`, () => {
    for (const v of ["x", [], 1, null, true, undefined, hostile()]) {
      let r;
      assert.doesNotThrow(() => { r = check(v, rp); }, show(v));
      assert.match(r.reason, /^Coverage\.json /, show(v));
    }
  });

  test(`${check.name}: a wrong-typed repo path or head revision gives a reason, no exception`, () => {
    const args = [
      [{ repo: {} }, undefined], [{ repo: 1 }, undefined], [{ repo: null }, undefined], [{ repo: hostile() }, undefined],
      [{ repo: [] }, undefined], [null, undefined], ["x", undefined], [hostile(), undefined],
      [rp, { head: { repo: {} } }], [rp, { head: { repo: 1 } }], [rp, { head: { repo: hostile() } }], [rp, { head: { repo: [] } }],
      [rp, { head: "HEAD" }], [rp, { head: [] }], [rp, { head: 1 }], [rp, { head: { repo: "" } }],
    ];
    for (const [paths, opts] of args) {
      let r;
      assert.doesNotThrow(() => { r = check(base(), paths, opts); }, `${show(paths)} ${show(opts?.head)}`);
      assert.equal(typeof r?.reason, "string", `${show(paths)} ${show(opts?.head)}`);
    }
  });
}
