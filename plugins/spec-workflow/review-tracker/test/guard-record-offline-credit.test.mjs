import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("P-12.5 the offline overlap check creates no credited recorder attempt", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".guard-credit-audit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const audit = path.join(root, "credited-outcomes");
  const overlap = fileURLToPath(
    new URL("./guard-record-overlap-fix-slug.test.mjs", import.meta.url),
  );
  const observer = `
    import fs from "node:fs";
    import { basename } from "node:path";

    if (basename(process.argv[1] ?? "") === "guard-record.mjs") {
      const write = fs.writeFileSync;
      fs.writeFileSync = (file, ...args) => {
        const written = write(file, ...args);
        if (typeof file === "string" && basename(file) === "result.json") {
          const { outcome } = JSON.parse(fs.readFileSync(file, "utf8"));
          if (outcome === "pass" || outcome === "failed") {
            fs.appendFileSync(${JSON.stringify(audit)}, outcome + "\\n");
          }
        }
        return written;
      };
    }
  `;
  const preload = `data:text/javascript;base64,${Buffer.from(observer).toString("base64")}`;
  const env = { ...process.env, NODE_OPTIONS: `--import=${preload}` };
  delete env.NODE_TEST_CONTEXT;

  const run = spawnSync(process.execPath, ["--test", overlap], {
    env,
    encoding: "utf8",
    timeout: 20000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);

  const credited = fs.existsSync(audit)
    ? fs.readFileSync(audit, "utf8").trim().split("\n")
    : [];
  assert.deepEqual(credited, [], "the offline overlap check must create no credited attempts");
});
