import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const generator = "plugins/spec-workflow/skills/spec-guard/scripts/conformance/gen-traces.mjs";
const model = path.resolve(".claude/specs/guard-integrity.guards/KI-69");

test("P-1.5 the generator refuses filesystem aliases before checking the jar", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trace-write-aliases-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, "out");
  fs.mkdirSync(out);

  function verifyRefusal(output, scratch, expected) {
    const result = spawnSync(process.execPath, [generator, "--out", output], {
      encoding: "utf8",
      env: { ...process.env, TMPDIR: scratch, TLA2TOOLS_JAR: path.join(root, "missing.jar") },
    });
    assert.equal(result.status, 2, result.stdout + result.stderr);
    for (const target of expected) {
      assert.ok(result.stderr.includes(`${target} is inside the model dir`), result.stderr);
    }
    assert.doesNotMatch(result.stderr, /no jar/);
  }

  const alternateCase = path.join(path.dirname(model), "ki-69");
  if (fs.existsSync(alternateCase)) {
    const actual = fs.statSync(model);
    const alias = fs.statSync(alternateCase);
    if (actual.dev === alias.dev && actual.ino === alias.ino) {
      await t.test("case-insensitive output and scratch paths", () => {
        verifyRefusal(alternateCase, alternateCase, [
          `--out ${alternateCase}`,
          `the scratch parent (TMPDIR) ${alternateCase}`,
        ]);
      });
    }
  }

  await t.test("a literal backslash in a POSIX symlink target", () => {
    const bridge = "model\\link";
    fs.symlinkSync(model, path.join(root, bridge));
    const scratch = path.join(root, "scratch");
    fs.symlinkSync(bridge, scratch);
    assert.equal(fs.realpathSync(scratch), fs.realpathSync(model));

    const output = path.join(out, "traces.normal.json");
    fs.symlinkSync(`../${bridge}/traces.normal.json`, output);
    verifyRefusal(out, scratch, [
      `output ${output}`,
      `the scratch parent (TMPDIR) ${scratch}`,
    ]);
  });
});
