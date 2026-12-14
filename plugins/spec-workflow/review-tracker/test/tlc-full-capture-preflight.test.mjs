import assert from "node:assert/strict";
import os from "node:os";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "fixtures/tlc");

test("full capture produces the normal violation and unreachable witness", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tlc-full-capture-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const mirror = path.join(scratch, "review-tracker/test/fixtures/tlc");
  const scripts = path.join(scratch, "skills/spec-guard/scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.cpSync(fixtures, mirror, { recursive: true });
  fs.copyFileSync(
    path.resolve(here, "../../skills/spec-guard/scripts/tlc-check.sh"),
    path.join(scripts, "tlc-check.sh"),
  );
  for (const name of ["normal-violated", "witness-unreached"]) {
    for (const ext of ["out", "rc"]) {
      fs.unlinkSync(path.join(mirror, "captured", `${name}.${ext}`));
    }
  }

  const jar = path.join(scratch, "stub.jar");
  fs.writeFileSync(jar, "Java is stubbed for the capture workflow test.\n");
  fs.writeFileSync(path.join(scratch, "java"), `#!/bin/sh
variant=\${REC_DIR%/rec}
variant=\${variant##*/}
while [ "$#" -gt 1 ] && [ "$1" != -config ]; do shift; done
case "$variant:$2" in
  normal-violated:Normal.cfg|continue-violations:Normal.cfg|initial-state-violated:Normal.cfg|normal-deadlock:Normal.cfg|zero-states:Normal.cfg|parse-error:Normal.cfg|witness-unreached:Witness.cfg|broken-clean:Broken.cfg|broken-deadlock:Broken.cfg|broken-cfg-error:Broken.cfg|broken-other-rule:Broken.cfg|broken-second-rule-violated:Broken.NoRetryWithoutTimeout.cfg)
    fixture=$variant ;;
  Normal.cfg:*) exit 99 ;;
  *:Normal.cfg) fixture=pass-normal ;;
  *:Witness.cfg) fixture=witness-reached ;;
  *:Broken.cfg) fixture=broken-violated ;;
  *) exit 99 ;;
esac
cat "$CAPTURED/$fixture.out"
exit "$(cat "$CAPTURED/$fixture.rc")"
`, { mode: 0o755 });

  const result = spawnSync("sh", [path.join(mirror, "capture.sh")], {
    encoding: "utf8",
    env: {
      ...process.env,
      CAPTURE_DRY_RUN: "",
      CAPTURED: path.join(fixtures, "captured"),
      PATH: `${scratch}${path.delimiter}${process.env.PATH}`,
      TLA2TOOLS_JAR: jar,
      TLC_EVIDENCE_DIR: "",
      TMPDIR: scratch,
    },
  });
  assert.ifError(result.error);
  for (const [name, rc] of [["normal-violated", "12"], ["witness-unreached", "0"]]) {
    const output = path.join(mirror, "captured", `${name}.out`);
    assert.ok(fs.existsSync(output), result.stdout + result.stderr);
    assert.equal(
      fs.readFileSync(path.join(mirror, "captured", `${name}.rc`), "utf8").trim(),
      rc,
    );
  }
});
