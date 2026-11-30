import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

test("P-3.7 a mutation cannot write through a dependency link into the source tracker", (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "mutants-copy-boundary-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  for (const dir of ["bin", "server/node_modules", "test/helpers", "test/mutants"]) {
    fs.mkdirSync(path.join(fixture, dir), { recursive: true });
  }
  for (const file of ["mutants-run.mjs", "helpers/pbt.mjs", "helpers/node-report.mjs", "helpers/todo-body-marker.mjs"]) {
    fs.copyFileSync(new URL(`./${file}`, import.meta.url), path.join(fixture, "test", file));
  }
  const modules = fileURLToPath(new URL("./node_modules", import.meta.url));
  fs.symlinkSync(modules, path.join(fixture, "test", "node_modules"), "dir");
  fs.writeFileSync(path.join(fixture, "test", "control.test.mjs"),
    'import { test } from "node:test";\ntest("control", () => {});\n');

  const original = "export const answer = 1;\n";
  const privateTarget = "server/control.mjs";
  const linkedTarget = "server/node_modules/fixture.mjs";
  for (const target of [privateTarget, linkedTarget]) {
    fs.writeFileSync(path.join(fixture, target), original);
  }
  for (const [id, file] of [["private", privateTarget], ["linked", linkedTarget]]) {
    fs.writeFileSync(path.join(fixture, "test", "mutants", `${id}.json`), JSON.stringify({
      id, file, set: "tuning", find: original, replace: "export const answer = 2;\n",
      expect: {
        outcome: "survived",
        under: { kind: "node-test", file: "control.test.mjs", test: "control" },
        reason: "The control does not consume the export.",
      },
    }));
  }
  const run = (id) => spawnSync(process.execPath,
    [path.join(fixture, "test", "mutants-run.mjs"), "--only", id],
    { cwd: fixture, env: childEnv(), encoding: "utf8" });

  const control = run("private");
  assert.equal(control.status, 0, `${control.stdout}\n${control.stderr}`);
  assert.match(control.stdout, /^MUTANT private \[tuning\] survived:/m);
  assert.equal(fs.readFileSync(path.join(fixture, privateTarget), "utf8"), original);

  const linked = run("linked");
  assert.ifError(linked.error);
  assert.equal(linked.signal, null);
  assert.equal(fs.readFileSync(path.join(fixture, linkedTarget), "utf8"), original);
  assert.notEqual(linked.status, 0, linked.stdout);
  assert.match(linked.stdout, /^MUTANT linked \[tuning\] error:/m);
});
