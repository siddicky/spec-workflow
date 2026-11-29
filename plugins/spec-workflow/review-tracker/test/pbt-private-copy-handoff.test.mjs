import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { HANDOFF_ENV, HANDOFF_FILE, handoffEnv, makeTrackerCopy } from "./helpers/pbt.mjs";
import { childEnv } from "./helpers/node-report.mjs";

const helper = new URL("./helpers/pbt.mjs", import.meta.url);
// a fresh child process: it has no memory of the parent's registration and sees the copy only through RT_TRACKER_ROOT and the handoff variable
const child = (copy, extra) => {
  const code = `
    import { importRT } from ${JSON.stringify(helper.href)};
    console.log((await importRT("probe.mjs")).default);
  `;
  return spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    env: childEnv({ RT_TRACKER_ROOT: copy, RT_ALLOW_TRACKER_ROOT: "1", ...extra }),
    encoding: "utf8",
  });
};
const withCopy = (t) => {
  const copy = makeTrackerCopy();
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  fs.writeFileSync(path.join(copy, "probe.mjs"), 'export default "from parent copy";');
  return copy;
};

test("P-6.7 a child process uses the private copy its parent hands over", (t) => {
  const copy = withCopy(t);
  const run = child(copy, { [HANDOFF_ENV]: handoffEnv(copy) });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(run.stdout.trim(), "from parent copy");
});

test("P-6.7 a child process refuses a copy without the handoff, with a forged token, or that was replaced", (t) => {
  const copy = withCopy(t);
  const good = JSON.parse(handoffEnv(copy));
  const refused = (run, why) => {
    assert.ifError(run.error);
    assert.notEqual(run.status, 0, `${why}: the child accepted the copy\n${run.stdout}`);
    assert.match(run.stderr, /RT_TRACKER_ROOT/, why);
  };
  refused(child(copy, {}), "no handoff variable");
  refused(child(copy, { [HANDOFF_ENV]: JSON.stringify({ ...good, token: "0".repeat(64) }) }), "forged token in the variable");
  refused(child(copy, { [HANDOFF_ENV]: JSON.stringify({ ...good, ino: good.ino + 1 }) }), "wrong inode in the variable");
  refused(child(copy, { [HANDOFF_ENV]: "not json" }), "malformed variable");
  // a copy whose token file was rewritten by hand no longer matches the variable
  const saved = fs.readFileSync(path.join(copy, HANDOFF_FILE), "utf8");
  fs.writeFileSync(path.join(copy, HANDOFF_FILE), JSON.stringify({ ...JSON.parse(saved), token: "f".repeat(64) }));
  refused(child(copy, { [HANDOFF_ENV]: JSON.stringify(good) }), "token file replaced");
  fs.writeFileSync(path.join(copy, HANDOFF_FILE), saved);
  // a hand-made directory carrying a consistent-looking file is not the copy the variable names
  const other = `${copy}-hand`;
  t.after(() => fs.rmSync(other, { recursive: true, force: true }));
  fs.cpSync(copy, other, { recursive: true });
  refused(child(other, { [HANDOFF_ENV]: JSON.stringify(good) }), "hand-made copy");
  // and the handoff itself is only made for a copy this process made
  assert.throws(() => handoffEnv(other), /handoffEnv/);
});
