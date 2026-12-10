// missingNamedTests lists the worktree once per call and finds tails and selected projects through the last path segment.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { missingNamedTests } from "../bin/lane-iter.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-perf-missing-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const bin = path.join(root, "bin");
  const log = path.join(root, "git.log");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const wt = path.join(root, "wt");
  const put = (rel, text = "x\n") => {
    fs.mkdirSync(path.dirname(path.join(wt, rel)), { recursive: true });
    fs.writeFileSync(path.join(wt, rel), text);
  };
  put("packages/api/package.json", JSON.stringify({ name: "@acme/api" }));
  put("packages/api/src/a.test.ts");
  put("packages/web/package.json", JSON.stringify({ name: "web" }));
  put("packages/web/src/b.test.ts");
  put("tools/one/only.test.ts");
  put("tools/one/dup.test.ts");
  put("tools/two/dup.test.ts");
  put("apps/proj/c.test.ts");
  execFileSync("git", ["-C", wt, "init", "-q"]);
  return { wt, bin, log };
}

function run(ctx, fn) {
  fs.rmSync(ctx.log, { force: true });
  const saved = process.env.PATH;
  process.env.PATH = `${ctx.bin}${path.delimiter}${saved}`;
  try {
    return fn();
  } finally {
    process.env.PATH = saved;
  }
}
const lists = (ctx) => (fs.existsSync(ctx.log) ? fs.readFileSync(ctx.log, "utf8").split("\n").filter((c) => / ls-files /.test(c)) : []);

test("selectors and tails resolve from one listing per call", (t) => {
  const ctx = fixture(t);
  // package selector: a.test.ts is under @acme/api, b.test.ts is not
  assert.deepEqual(run(ctx, () => missingNamedTests(ctx.wt, "pnpm --filter @acme/api test src/a.test.ts src/b.test.ts src/gone.test.ts")), ["src/b.test.ts", "src/gone.test.ts"]);
  assert.equal(lists(ctx).length, 1);
  // directory-name selector with no manifest (an Nx project)
  assert.deepEqual(run(ctx, () => missingNamedTests(ctx.wt, "nx test --filter proj c.test.ts d.test.ts")), ["d.test.ts"]);
  assert.equal(lists(ctx).length, 1);
  // unresolved selector looks for the tail anywhere in the listing
  assert.deepEqual(run(ctx, () => missingNamedTests(ctx.wt, "pnpm --filter nowhere test src/a.test.ts src/zzz.test.ts")), ["src/zzz.test.ts"]);
  assert.equal(lists(ctx).length, 1);
  // no selector, no directory named: a token is present when it is the tail of exactly one file
  assert.deepEqual(run(ctx, () => missingNamedTests(ctx.wt, "run-tests only.test.ts dup.test.ts src/a.test.ts b.test.ts nope.test.ts")), ["dup.test.ts", "nope.test.ts"]);
  assert.equal(lists(ctx).length, 1);
});
