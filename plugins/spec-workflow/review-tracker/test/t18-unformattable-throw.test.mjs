import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

const tracker = fileURLToPath(new URL("../", import.meta.url));
const driver = fileURLToPath(new URL("./impl-seq.mjs", import.meta.url));
const createRun = "    async run(params, preflight = false, generations = null) {\n";

test("an unformattable create_impl_run exception saves a replayable tape", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rt-t18-throw-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const source = path.join(tracker, "server");
  const server = path.join(scratch, "server");
  const modules = path.join(source, "node_modules");
  fs.cpSync(source, server, {
    recursive: true,
    filter: (entry) => entry !== modules,
  });
  fs.symlinkSync(modules, path.join(server, "node_modules"));
  // server/ imports ../bin/check-delta.mjs and ../companions/_shared/process-tree.mjs
  for (const sibling of ["bin", "companions"]) fs.cpSync(path.join(tracker, sibling), path.join(scratch, sibling), { recursive: true });

  const impl = path.join(server, "impl.mjs");
  const original = fs.readFileSync(impl, "utf8");
  assert.equal(original.split(createRun).length - 1, 1);

  function run(name, selection) {
    const result = spawnSync(process.execPath, [
      driver, "--server", server, "--work", path.join(scratch, name),
      "--mode", "inproc", "--no-shrink", ...selection,
    ], {
      encoding: "utf8",
      timeout: 120_000,
      env: childEnv({
        REVIEW_TRACKER_JEV_FAKE: "1",
        REVIEW_TRACKER_STATE_DIR: path.join(scratch, `${name}-state`),
        REVIEW_TRACKER_COMPANION_ROOT: path.join(tracker, "companions"),
        SPEC_RALPH_SERVER_ROOT: tracker,
      }),
    });
    assert.ifError(result.error);
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.status, 1, output);
    const diagnostic = output.match(/^  (driver error: .+)$/m)?.[1];
    assert.ok(diagnostic, output);
    const file = output.match(/^  counterexample: (.+)$/m)?.[1];
    return { diagnostic, file, tape: file && JSON.parse(fs.readFileSync(file, "utf8")).tape };
  }

  fs.writeFileSync(impl, original.replace(createRun, () =>
    `${createRun}      throw new Error("control exception");\n`));
  const control = run("control", ["--seeds", "1"]);
  assert.match(control.diagnostic, /control exception/);
  assert.ok(control.tape?.length > 1);

  fs.writeFileSync(impl, original.replace(createRun, () =>
    `${createRun}      throw { get [Symbol.toStringTag]() { throw new Error("tag getter"); } };\n`));
  const failure = run("generated", ["--seeds", "1"]);
  assert.deepEqual(failure.tape, control.tape);
  const replay = run("replay", ["--tape", failure.file]);
  assert.equal(replay.diagnostic, failure.diagnostic);
});
