// companions/_shared/companion-core.mjs as Grok and Muse use it: a base ref is validated before a review, a
// timed-out run exits 124 and its whole process group is stopped, and --resume-last follows the session per repo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const C = { grok: path.join(TD, "../companions/grok/0.3.0/scripts/grok-companion.mjs"), muse: path.join(TD, "../companions/muse/0.3.0/scripts/muse-companion.mjs") };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-core-"));
const sh = (cmd, cwd) => spawnSync("sh", ["-c", cmd], { cwd, encoding: "utf8" });

function repo(name) {
  const d = path.join(root, name);
  fs.mkdirSync(d, { recursive: true });
  sh("git init -q -b main && git config user.email t@t && git config user.name t && echo a > a && git add a && git commit -qm a", d);
  return d;
}

// a fake CLI: "hang" starts a grandchild that writes its pid and sleeps; "ok" answers
const fake = path.join(root, "fake-cli");
fs.writeFileSync(fake, `#!/bin/sh
case "$FAKE_MODE" in
  hang) sh -c 'echo $$ > "$FAKE_PIDFILE"; exec sleep 60' & sleep 60 ;;
  *) echo '{"text":"done","stopReason":"end_turn"}' ;;
esac
`);
fs.chmodSync(fake, 0o755);

function run(cli, args, { cwd, env = {} }) {
  return spawnSync(process.execPath, [C[cli], ...args], {
    cwd, encoding: "utf8", timeout: 30000,
    env: { ...process.env, GROK_BIN: fake, MUSE_BIN: fake, COMPANION_NO_SANDBOX: "1", GROK_COMPANION_NO_SANDBOX: "1",
      GROK_PLUGIN_STATE_DIR: path.join(root, "gs"), MUSE_PLUGIN_STATE_DIR: path.join(root, "ms"), SPEC_LANE_META: "", REVIEW_TRACKER_REX: "0", ...env },
  });
}

for (const cli of ["grok", "muse"]) {
  test(`${cli}: a review against a base ref that does not exist is refused`, () => {
    const d = repo(`${cli}-base`);
    const r = run(cli, ["review", "--base", "no-such-ref"], { cwd: d });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /base ref not found: no-such-ref/);
  });

  test(`${cli}: a timed-out run exits 124 and stops the whole process group`, async () => {
    const d = repo(`${cli}-hang`);
    const pidfile = path.join(root, `${cli}-grandchild.pid`);
    const r = run(cli, ["task", "--read-only", "--fresh", "--timeout-sec", "1", "go"], { cwd: d, env: { FAKE_MODE: "hang", FAKE_PIDFILE: pidfile } });
    assert.equal(r.status, 124, r.stderr);
    const pid = Number(fs.readFileSync(pidfile, "utf8"));
    await new Promise((res) => setTimeout(res, 300));
    assert.throws(() => process.kill(pid, 0), "the grandchild is gone");
  });

  test(`${cli}: --resume-last follows the session of this repo, not another`, () => {
    const a = repo(`${cli}-ra`), b = repo(`${cli}-rb`);
    assert.equal(run(cli, ["task", "--read-only", "--fresh", "go"], { cwd: a }).status, 0);
    const r = run(cli, ["task", "--read-only", "--resume-last", "again"], { cwd: b });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(`no previous ${cli}-companion session to resume`));
  });
}
