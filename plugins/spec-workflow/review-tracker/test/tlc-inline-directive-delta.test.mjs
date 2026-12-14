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

test("P-2.2 changing an inline directive invalidates a negative control", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tlc-inline-directive-"));
  try {
    const model = path.join(scratch, "model");
    fs.cpSync(path.join(fixtures, "checkout"), model, { recursive: true });
    const config = (value) => [
      "SPECIFICATION Spec",
      `CONSTANTS MaxAttempts = 2 UseKey = ${value} CHECK_DEADLOCK ${value}`,
      "INVARIANT AtMostOneCharge",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(model, "Normal.cfg"), config("TRUE"));
    fs.writeFileSync(path.join(model, "Broken.cfg"), config("FALSE"));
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
        FAKE_LOG: "",
      },
    });

    assert.ifError(result.error);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stdout, /^P-3\.1: NOT CHECKED \(/m);
    assert.doesNotMatch(result.stdout, /^P-3\.1: negative control:/m);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
