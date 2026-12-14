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

test("P-5.6 TLC still decides the pin when the evidence output cannot be opened", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tlc-evidence-fallback-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const model = path.join(scratch, "model");
  const evidence = path.join(scratch, "evidence");
  fs.cpSync(path.join(fixtures, "checkout"), model, { recursive: true });
  fs.mkdirSync(evidence);
  fs.writeFileSync(path.join(model, "replay.map"), [
    "Normal.cfg pass-normal",
    "Witness.cfg witness-reached",
    "Broken.cfg broken-violated",
    "",
  ].join("\n"));

  // A valid pin ID whose evidence basename exceeds the filesystem component limit.
  const pin = `P-3.${"1".repeat(300)}`;
  const result = spawnSync("sh", [runner, pin, model], {
    encoding: "utf8",
    env: {
      ...process.env,
      TMPDIR: scratch,
      TLC_CMD: path.join(fixtures, "fake-tlc.sh"),
      TLC_EVIDENCE_DIR: evidence,
      FAKE_FIXTURES: path.join(fixtures, "captured"),
      FAKE_LOG: path.join(scratch, "tlc.log"),
    },
  });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const lines = result.stdout.trimEnd().split("\n");
  assert.equal(lines.at(-1), `${pin}: holds`);
  assert.deepEqual(
    lines.filter((line) => line.startsWith(`${pin}: evidence `)),
    ["normal", "witness", "broken"].map((run) => `${pin}: evidence ${run} not written`),
  );
});
