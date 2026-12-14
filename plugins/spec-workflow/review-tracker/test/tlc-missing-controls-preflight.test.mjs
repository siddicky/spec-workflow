import assert from "node:assert/strict";
import os from "node:os";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "fixtures/tlc");
const runner = path.resolve(here, "../../skills/spec-guard/scripts/tlc-check.sh");

test("P-3.1 preflight refuses a model with too few negative controls", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tlc-missing-controls-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const model = path.join(scratch, "model");
  const log = path.join(scratch, "tlc.log");
  fs.cpSync(path.join(fixtures, "checkout"), model, { recursive: true });
  fs.appendFileSync(path.join(model, "Rules.tla"), "");
  for (const name of ["Normal.cfg", "Broken.cfg"]) {
    fs.appendFileSync(path.join(model, name), "INVARIANT ExtraRuleA ExtraRuleB\n");
  }
  const rules = path.join(model, "Rules.tla");
  fs.writeFileSync(rules, fs.readFileSync(rules, "utf8").replace(
    /^====.*$/m,
    "ExtraRuleA == TRUE\nExtraRuleB == TRUE\n====",
  ));
  fs.writeFileSync(path.join(model, "replay.map"), [
    "Normal.cfg pass-normal",
    "Witness.cfg witness-reached",
    "Broken.cfg broken-violated",
    "",
  ].join("\n"));

  const result = spawnSync("sh", [runner, "P-3.1", model], {
    encoding: "utf8",
    env: {
      ...process.env,
      TMPDIR: scratch,
      TLC_CMD: path.join(fixtures, "fake-tlc.sh"),
      TLC_EVIDENCE_DIR: "",
      FAKE_FIXTURES: path.join(fixtures, "captured"),
      FAKE_LOG: log,
    },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /^P-3\.1: NOT CHECKED \(/m);
  assert.equal(fs.existsSync(log), false, `TLC ran:\n${result.stdout}`);
});
