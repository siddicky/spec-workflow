import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { BIN, read, setup } from "./routing-ac1011-flow.mjs";

test("both routing commands refuse a tracker of another state format", async () => {
  const { root, TRACKER_FORMAT, build, plan } = await setup("cli-format");
  const b = await build("format", plan({
    slug: "format",
    steps: [{ files: "src/a.mjs", check: "test -f README.md" }],
  }), { routing: "off" });
  const current = read(b.run.state_file);
  assert.equal(current.tracker_format, TRACKER_FORMAT);
  assert.deepEqual(current.routing.decisions, []);

  const incompatible = path.join(root, "incompatible.json");
  fs.writeFileSync(incompatible, JSON.stringify({
    ...current,
    tracker_format: TRACKER_FORMAT - 1,
  }));

  const failures = [];
  for (const command of ["replay", "export"]) {
    const run = (file) => spawnSync(process.execPath, [BIN, command, file], {
      encoding: "utf8",
    });
    const control = run(b.run.state_file);
    assert.equal(control.status, 0, control.stderr);
    const result = run(incompatible);
    if (!Number.isInteger(result.status) || result.status === 0) {
      failures.push(`${command} exited ${result.status}`);
    }
  }
  assert.deepEqual(failures, []);
});
