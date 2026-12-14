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

test("P-3.1 a multi-rule pin missing a named control starts no TLC runs", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tlc-named-controls-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const model = path.join(scratch, "model");
  const log = path.join(scratch, "tlc.log");
  fs.cpSync(path.join(fixtures, "checkout"), model, { recursive: true });

  const normal = path.join(model, "Normal.cfg");
  const generic = path.join(model, "Broken.cfg");
  const secondRule = "NoRetryWithoutTimeout";
  const normalConfig = fs.readFileSync(normal, "utf8");
  const withSecondRule = (config) =>
    config.replace("  UseKey =", "  UseTimeout = TRUE\n  UseKey =")
      + `\nINVARIANT ${secondRule}\n`;
  fs.writeFileSync(normal, withSecondRule(normalConfig));
  fs.writeFileSync(generic, withSecondRule(fs.readFileSync(generic, "utf8")));
  fs.writeFileSync(
    path.join(model, `Broken.${secondRule}.cfg`),
    withSecondRule(normalConfig).replace("UseTimeout = TRUE", "UseTimeout = FALSE"),
  );

  const rules = path.join(model, "Rules.tla");
  fs.writeFileSync(rules, fs.readFileSync(rules, "utf8")
    .replace(/^=+$/m, `${secondRule} == TRUE\n====`));
  const property = path.join(model, "Property.md");
  fs.writeFileSync(property, fs.readFileSync(property, "utf8")
    .replace(/^Rules:.*$/m, `Rules: AtMostOneCharge, ${secondRule}`));
  fs.writeFileSync(path.join(model, "replay.map"), [
    "Normal.cfg pass-normal",
    "Witness.cfg witness-reached",
    "Broken.cfg broken-violated",
    `Broken.${secondRule}.cfg broken-second-rule-violated`,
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
  assert.match(result.stdout, /^P-3\.1: NOT CHECKED .*Broken\.AtMostOneCharge\.cfg/m);
  assert.equal(fs.existsSync(log), false, result.stdout);
});
