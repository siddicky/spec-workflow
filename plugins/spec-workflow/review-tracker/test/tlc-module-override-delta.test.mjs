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

test("P-2.1 a second constant's module override invalidates the negative control", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tlc-module-override-"));
  try {
    const model = path.join(scratch, "model");
    fs.cpSync(path.join(fixtures, "checkout"), model, { recursive: true });
    const rules = path.join(model, "Rules.tla");
    fs.writeFileSync(
      rules,
      fs.readFileSync(rules, "utf8").replace(/^=+$/m, "OtherAttempts == 3\n===="),
    );
    fs.writeFileSync(path.join(model, "Broken.cfg"), [
      "SPECIFICATION Spec",
      "CONSTANTS",
      "  UseKey = FALSE",
      "  MaxAttempts <- [Checkout] OtherAttempts",
      "  MaxAttempts = 2",
      "INVARIANT AtMostOneCharge",
      "",
    ].join("\n"));
    fs.writeFileSync(path.join(model, "replay.map"), [
      "Normal.cfg pass-normal",
      "Witness.cfg witness-reached",
      "Broken.cfg broken-violated",
      "",
    ].join("\n"));

    const log = path.join(scratch, "tlc.log");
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
    // the refusal is made before any TLC run, so the log may not exist at all
    assert.doesNotMatch(fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "", /-config Broken\.cfg\b/);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
