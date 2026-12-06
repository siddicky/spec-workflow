import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCheck } from "../bin/lane-iter.mjs";

// `SR_REPO=<alias> ` leads a check command in a workspace run (the alias names the repo the check belongs to).
// A negated check must still run: `SR_REPO=api ! cmd` is not valid sh, so the prefix goes in the child environment.
function run(t, cmd, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-check-prefix-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, "check.log");
  return runCheck(cmd, { cwd: dir, pathEnv: process.env.PATH, timeoutSec: 30, log, ...opts }).then((r) => ({ ...r, out: fs.readFileSync(log, "utf8") }));
}

test("a negated check behind an SR_REPO prefix passes when the command fails", async (t) => {
  assert.equal((await run(t, "SR_REPO=api ! false")).exit, 0);
});

test("a negated check behind an SR_REPO prefix still fails when the command passes", async (t) => {
  assert.equal((await run(t, "SR_REPO=api ! true")).exit, 1);
});

test("a negated subshell behind an SR_REPO prefix keeps its meaning", async (t) => {
  assert.equal((await run(t, "SR_REPO=api ! (true && false)")).exit, 0);
  assert.equal((await run(t, "SR_REPO=api ! (true && true)")).exit, 1);
});

test("the alias reaches the command's environment, prefixed or not", async (t) => {
  assert.equal((await run(t, 'SR_REPO=web-app.2 ! test "$SR_REPO" != web-app.2')).exit, 0);
  assert.equal((await run(t, 'SR_REPO=api sh -c \'echo "[$SR_REPO]"\'')).out.trim(), "[api]");
});

test("a command without the prefix runs as written", async (t) => {
  assert.equal((await run(t, "! false")).exit, 0);
  assert.equal((await run(t, "echo SR_REPO=api ! true")).out.trim(), "SR_REPO=api ! true");
});

test("the prefix is honoured on the pipefail path too", async (t) => {
  const r = await run(t, "SR_REPO=api ! false | cat", { pipefail: true });
  assert.equal(typeof r.exit, "number");
  assert.notEqual(r.exit, 127);
});
