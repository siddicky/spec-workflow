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
          fs.appendFileSync(${JSON.stringify(audit)}, outcome + "\\n");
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

  // the nested test must have really run: its own report shows at least one pass and no fail
  const report = run.stdout + run.stderr;
  const count = (name) => Number(new RegExp(`^(?:ℹ |# )${name} (\\d+)$`, "m").exec(report)?.[1] ?? NaN);
  assert.ok(count("tests") >= 1, `the nested overlap test ran at least one test:\n${report}`);
  assert.ok(count("pass") >= 1, `the nested overlap test passed at least once:\n${report}`);
  assert.equal(count("fail"), 0, `the nested overlap test failed none:\n${report}`);

  // the observer must have seen the recorder's blocked result write, else it observed nothing
  const written = fs.existsSync(audit)
    ? fs.readFileSync(audit, "utf8").trim().split("\n").filter(Boolean)
    : [];
  assert.ok(written.includes("blocked"), `the observer saw a blocked result write; saw: ${JSON.stringify(written)}`);

  const credited = written.filter((outcome) => outcome === "pass" || outcome === "failed");
  assert.deepEqual(credited, [], "the offline overlap check must create no credited attempts");
});
