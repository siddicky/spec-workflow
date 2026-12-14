import assert from "node:assert/strict";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));

test("the live check accepts an unchanged copy of the checkout fixture", () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "tlc-live-inventory-"));
  try {
    const jar = path.join(scratch, "test.jar");
    writeFileSync(jar, "The Java stub supplies the captured TLC output.\n");
    writeFileSync(path.join(scratch, "java"), `#!/bin/sh
if [ "$1" = -version ]; then
  echo 'openjdk version "21.0.1"' >&2
  exit 0
fi
while [ "$#" -gt 1 ] && [ "$1" != -config ]; do shift; done
case "$2" in
  Normal.cfg)
    if grep -q 'UseKey = FALSE' Normal.cfg; then fixture=normal-violated
    else fixture=pass-normal; fi ;;
  Witness.cfg)
    if grep -q 'MaxAttempts = 1' Witness.cfg; then fixture=witness-unreached
    else fixture=witness-reached; fi ;;
  Broken.cfg) fixture=broken-violated ;;
  *) exit 99 ;;
esac
cat "$CAPTURED/$fixture.out"
exit "$(cat "$CAPTURED/$fixture.rc")"
`, { mode: 0o755 });

    const env = {
      ...process.env,
      PATH: `${scratch}${path.delimiter}${process.env.PATH}`,
      TMPDIR: scratch,
      TLA2TOOLS_JAR: jar,
      TLC_EVIDENCE_DIR: "",
      CAPTURED: path.join(here, "fixtures/tlc/captured"),
    };
    delete env.RT_TD;
    delete env.RT_RUNNER;
    delete env.FORCE_CONTAINER;

    const result = spawnSync("zsh", [path.join(here, "tlc-live.sh")], {
      env,
      encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.match(result.stdout, /^PASS: \.\.\.exit 0$/m, result.stdout);
    assert.doesNotMatch(
      result.stdout,
      /^FAIL: \.\.\.and the copy holds only the files it started with$/m,
      result.stdout,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
