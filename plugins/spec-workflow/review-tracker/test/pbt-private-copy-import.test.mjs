import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { childEnv } from "./helpers/node-report.mjs";

test("P-6.7 importRT uses the caller's registered private copy", () => {
  const helper = new URL("./helpers/pbt.mjs", import.meta.url);
  const code = `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import path from "node:path";
    import { importRT, makeTrackerCopy } from ${JSON.stringify(helper.href)};

    const copy = makeTrackerCopy();
    try {
      const modulePath = "private-copy-import-probe.mjs";
      fs.writeFileSync(path.join(copy, modulePath), 'export default "from private copy";');
      process.env.RT_TRACKER_ROOT = copy;
      process.env.RT_ALLOW_TRACKER_ROOT = "1";
      assert.equal((await importRT(modulePath)).default, "from private copy");
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    env: childEnv(),
    encoding: "utf8",
  });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
