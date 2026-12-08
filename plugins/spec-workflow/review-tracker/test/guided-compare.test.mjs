import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "guided-compare.mjs");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

test("a frozen comparison accounts for every row and exports one observation per row", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-compare-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const held = path.join(root, "held");
  fs.mkdirSync(held);
  const mutant = { ...read(path.join(here, "mutants/impl-no-pause-off.json")), set: "heldout" };
  fs.writeFileSync(path.join(held, "trial.json"), JSON.stringify(mutant));
  const driver = path.join(root, "driver.mjs");
  fs.writeFileSync(driver, `import fs from "node:fs";
const args = process.argv;
const arg = (key) => args[args.indexOf(key) + 1];
fs.writeFileSync(arg("--out"), JSON.stringify({ spent_calls: 10 }));
process.exitCode = arg("--server").includes("/candidate/") ? 1 : 0;`);
  const out = path.join(root, "out");
  const call = (...args) => spawnSync(process.execPath, [cli, ...args, "--out", out], { encoding: "utf8", env: { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(root, "state") } });
  const assigned = call("assign", "--seeds", "1", "--budget-calls", "10", "--heldout-dir", held);
  assert.equal(assigned.status, 0, assigned.stderr);
  const file = path.join(held, "trial.json");
  fs.appendFileSync(file, " ");
  const refused = call("execute", "--driver", driver);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /held-out set changed/);
  assert.equal(fs.existsSync(path.join(out, "rows.jsonl")), false);

  fs.writeFileSync(file, JSON.stringify(mutant));
  const ran = call("execute", "--driver", driver);
  assert.equal(ran.status, 0, ran.stderr);
  const rows = read(path.join(out, "result.json")).rows;
  assert.deepEqual(rows.map((row) => row.outcome), ["survived", "killed", "survived", "killed"]);
  assert.equal(call("report").status, 0);
  const exported = call("export");
  assert.equal(exported.status, 0, exported.stderr);
  assert.equal(fs.readdirSync(path.join(out, "exports")).length, 2);
});
