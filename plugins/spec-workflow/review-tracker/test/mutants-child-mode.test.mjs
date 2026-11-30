// F-003: a mutant child's backend is credited from the mode in that child's own SUMMARY, never from the label the runner requested.
// The runner is copied beside a stub impl-seq.mjs that prints a SUMMARY, so the child's report is the only thing that varies.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// SUMMARY_MODE: the mode the stub reports ("" = print no SUMMARY at all)
const STUB = `const a = process.argv.slice(2);
const at = (k) => a[a.indexOf("--" + k) + 1];
const mode = process.env.STUB_SUMMARY_MODE;
if (mode !== "") console.log("SUMMARY " + JSON.stringify({ mode, sequences: Number(at("count")), failed: 0 }));
`;

function runnerOutcome(t, requestedMode, reportedMode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mutants-child-mode-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const td = path.join(root, "test");
  fs.mkdirSync(path.join(root, "server"));
  fs.mkdirSync(td);
  fs.writeFileSync(path.join(root, "server", "x.mjs"), "export const x = 1;\n");
  fs.copyFileSync(path.join(HERE, "mutants-run.mjs"), path.join(td, "mutants-run.mjs"));
  fs.cpSync(path.join(HERE, "helpers"), path.join(td, "helpers"), { recursive: true });
  fs.symlinkSync(fs.realpathSync(path.join(HERE, "node_modules")), path.join(td, "node_modules"));
  fs.writeFileSync(path.join(td, "impl-seq.mjs"), STUB);
  const dir = path.join(root, "mutants");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "m.json"), JSON.stringify({
    id: "m", file: "server/x.mjs", find: "x = 1", replace: "x = 2", set: "tuning", note: "stub",
    expect: { outcome: "survived", under: { kind: "impl-seq", mode: requestedMode, gen: 1, from: 1, count: 2 }, reason: "stub" },
  }));
  const r = spawnSync(process.execPath, [path.join(td, "mutants-run.mjs"), "--set", "tuning", "--dir", dir], {
    env: { ...childEnv(), STUB_SUMMARY_MODE: reportedMode }, encoding: "utf8",
  });
  assert.ifError(r.error);
  return { status: r.status, out: `${r.stdout}${r.stderr}`, row: /^MUTANT m \[tuning\] (\w+): (.*)$/m.exec(r.stdout) };
}

test("F-003 control: a child that reports the mode the runner asked for is credited", (t) => {
  const r = runnerOutcome(t, "real", "real");
  assert.equal(r.row?.[1], "survived", r.out);
  assert.equal(r.status, 0, r.out);
});

test("F-003 a child asked for real mode that reports inproc is refused, not credited", (t) => {
  const r = runnerOutcome(t, "real", "inproc");
  assert.equal(r.row?.[1], "error", r.out);
  assert.match(r.row[2], /"inproc", not the requested "real"/);
  assert.notEqual(r.status, 0, r.out);
});

test("F-003 a child that prints no SUMMARY is refused, not credited", (t) => {
  const r = runnerOutcome(t, "real", "");
  assert.equal(r.row?.[1], "error", r.out);
  assert.match(r.row[2], /printed no SUMMARY/);
  assert.notEqual(r.status, 0, r.out);
});
