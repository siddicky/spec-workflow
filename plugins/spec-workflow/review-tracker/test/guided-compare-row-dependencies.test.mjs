import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function runCampaign(t, probePaths, editFirstRow = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-row-dependencies-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tracker = path.join(root, "tracker");
  for (const name of ["server", "bin", "companions", "test"]) {
    fs.cpSync(path.join(here, "..", name), path.join(tracker, name), {
      recursive: true, dereference: true,
    });
  }
  for (const rel of probePaths) {
    const file = path.join(tracker, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "assigned bytes\n");
  }

  const out = path.join(root, "out");
  const held = path.join(root, "held");
  fs.mkdirSync(held);
  const mutant = read(path.join(here, "mutants/impl-no-pause-off.json"));
  fs.writeFileSync(path.join(held, "trial.json"), JSON.stringify({ ...mutant, set: "heldout" }));
  const driver = path.join(root, "driver.mjs");
  fs.writeFileSync(driver, `
import fs from "node:fs";
import path from "node:path";

const arg = (key) => process.argv[process.argv.indexOf(key) + 1];
const probes = ${JSON.stringify(probePaths)};
const files = (server) => probes.map((rel) => path.join(path.dirname(server), rel));
const contents = (server) => files(server).map((file) =>
  fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);

const clean = contents(arg("--clean-server"));
const candidate = contents(arg("--server"));
if (${editFirstRow} && arg("--arm") === "seeded" && path.basename(arg("--work")) === "clean") {
  fs.appendFileSync(files(arg("--server"))[0], "row-local edit");
}
fs.writeFileSync(arg("--out"), JSON.stringify({
  spent_calls: Number(arg("--budget-calls")), detection: null, clean, candidate,
}));
`);

  const cli = path.join(tracker, "test", "guided-compare.mjs");
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, "--out", out], {
    encoding: "utf8",
    env: { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
    timeout: 120000,
  });
  const assigned = run("assign", "--seeds", "1", "--budget-calls", "2", "--heldout-dir", held);
  assert.equal(assigned.status, 0, assigned.stderr);
  const ran = run("execute", "--driver", driver);
  assert.equal(ran.status, 0, ran.stderr);
  const { rows } = read(path.join(out, "result.json"));
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.equal(row.outcome, "survived", `${row.row_id} ${row.reason}`);
    const result = read(row.driver_result);
    const expected = probePaths.map(() => "assigned bytes\n");
    assert.deepEqual(result.clean, expected, `${row.row_id} clean source`);
    assert.deepEqual(result.candidate, expected, `${row.row_id} candidate source`);
  }
}

test("verified nested server and bin dependencies reach every row", (t) => {
  runCampaign(t, [
    "server/s08-fixture/node_modules/proof.txt",
    "bin/s08-fixture/node_modules/proof.txt",
  ]);
});

test("a row-local dependency write does not change the bytes seen by later rows", (t) => {
  runCampaign(t, ["server/node_modules/s08-fixture/proof.txt"], true);
});
