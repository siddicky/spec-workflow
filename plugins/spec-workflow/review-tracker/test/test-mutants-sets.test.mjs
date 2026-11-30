// F-005: test-mutants.sh credits each mutant set on its own summary: a set that ran no test fails the shard whatever the other set did.
// RT_TD points the shard at a directory whose mutants-run.mjs is a stub that prints the summary a test chooses per set.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "test-mutants.sh");

// the stub prints $STUB_<SET>_SUMMARY (nothing when empty) and exits $STUB_<SET>_RC
const STUB = `const i = process.argv.indexOf("--set");
const set = process.argv[i + 1].toUpperCase();
const line = process.env["STUB_" + set + "_SUMMARY"];
if (line) console.log("\\n" + line);
process.exit(Number(process.env["STUB_" + set + "_RC"] ?? 0));
`;

function shard(t, { tuning, history, tuningRc = 0, historyRc = 0 }) {
  const td = fs.mkdtempSync(path.join(os.tmpdir(), "test-mutants-sets-"));
  t.after(() => fs.rmSync(td, { recursive: true, force: true }));
  fs.writeFileSync(path.join(td, "mutants-run.mjs"), STUB);
  const r = spawnSync("zsh", [SCRIPT], {
    env: { ...childEnv(), RT_TD: td, STUB_TUNING_SUMMARY: tuning, STUB_HISTORY_SUMMARY: history, STUB_TUNING_RC: String(tuningRc), STUB_HISTORY_RC: String(historyRc) },
    encoding: "utf8",
  });
  assert.ifError(r.error);
  return { status: r.status, out: `${r.stdout}${r.stderr}`, last: r.stdout.split("\n").filter((l) => l.trim()).pop() };
}

test("F-005 control: both sets pass, the shard prints the aggregate", (t) => {
  const r = shard(t, { tuning: "3 passed, 0 failed", history: "4 passed, 0 failed" });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.last, "7 passed, 0 failed");
});

test("F-005 a tuning set that ran no test fails the shard though history passes", (t) => {
  const r = shard(t, { tuning: "0 passed, 0 failed", history: "4 passed, 0 failed" });
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /tuning set summary is "0 passed, 0 failed"/);
  assert.doesNotMatch(r.last, /^[1-9]\d* passed, 0 failed$/, "no aggregate line a shard could be credited from");
});

test("F-005 a tuning set that prints no summary fails the shard", (t) => {
  const r = shard(t, { tuning: "", history: "4 passed, 0 failed" });
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /tuning set printed no/);
});

test("F-005 a history set that ran no test fails the shard though tuning passes", (t) => {
  const r = shard(t, { tuning: "3 passed, 0 failed", history: "0 passed, 0 failed" });
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /history set summary is "0 passed, 0 failed"/);
});

test("F-005 a set with a failure fails the shard", (t) => {
  const r = shard(t, { tuning: "3 passed, 1 failed", history: "4 passed, 0 failed", tuningRc: 1 });
  assert.notEqual(r.status, 0, r.out);
});
