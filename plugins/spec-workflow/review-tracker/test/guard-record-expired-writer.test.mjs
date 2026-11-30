import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const recorder = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);
const preload = (source) =>
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;

test("P-12.3 an expired writer cannot undo another entry's publication", async () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".guard-expired-writer-"));
  const tracker = path.join(root, "tracker.json");
  const knownIssues = path.join(root, "demo.known-issues.md");
  const guards = path.join(root, "demo.guards.md");
  const ready = path.join(root, "ready");
  const resume = path.join(root, "resume");

  function start(id, hook) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [
        "--import", preload(hook), recorder, root, "demo", id,
        path.join(root, "missing-model"), tracker,
      ], { stdio: "ignore", timeout: 12000 });
      child.once("error", reject);
      child.once("close", resolve);
    });
  }

  let first;
  let second;
  try {
    fs.writeFileSync(tracker, JSON.stringify({
      slug: "demo", status: "closed", outcome: "complete",
    }));
    fs.writeFileSync(knownIssues, [
      "| KI-1 | plan | a | a | a | guarded 2026-11-01 |",
      "| KI-2 | plan | b | b | b | guarded 2026-11-01 |",
      "",
    ].join("\n"));

    first = start("KI-1", `
      import fs from "node:fs";
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (to === ${JSON.stringify(knownIssues)}) {
          fs.writeFileSync(${JSON.stringify(ready)}, "");
          const wait = new Int32Array(new SharedArrayBuffer(4));
          const deadline = Date.now() + 9000;
          while (!fs.existsSync(${JSON.stringify(resume)}) && Date.now() < deadline) {
            Atomics.wait(wait, 0, 0, 10);
          }
        }
        return rename(from, to);
      };
    `);
    const deadline = Date.now() + 4000;
    while (!fs.existsSync(ready) && Date.now() < deadline) await delay(10);
    assert.ok(fs.existsSync(ready), "KI-1 reached its first publication write");

    second = start("KI-2", `
      const now = Date.now;
      Date.now = () => now() + 45000;
    `);
    await Promise.race([second, delay(2500, undefined, { ref: false })]);
    fs.writeFileSync(resume, "");

    assert.deepEqual(await Promise.all([first, second]), [2, 2]);
    const rows = fs.readFileSync(knownIssues, "utf8");
    const sections = fs.readFileSync(guards, "utf8");
    for (const id of ["KI-1", "KI-2"]) {
      assert.match(rows, new RegExp(`^\\| ${id} \\|.*\\| guard blocked `, "m"));
      assert.match(sections, new RegExp(`^## ${id}$`, "m"));
    }
  } finally {
    if (first && !fs.existsSync(resume)) fs.writeFileSync(resume, "");
    await Promise.allSettled([first, second]);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
