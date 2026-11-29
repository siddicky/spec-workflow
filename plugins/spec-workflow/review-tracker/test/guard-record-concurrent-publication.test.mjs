import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const record = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);

test("P-12.3 overlapping blocked publications preserve both Status updates and sections", async () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".guard-record-race-"));
  const tracker = path.join(root, "tracker.json");
  const knownIssues = path.join(root, "demo.known-issues.md");
  const ready = path.join(root, "ready");
  const resume = path.join(root, "resume");

  const hook = `
    import fs from "node:fs";
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to === ${JSON.stringify(knownIssues)}) {
        fs.writeFileSync(${JSON.stringify(ready)}, "");
        const wait = new Int32Array(new SharedArrayBuffer(4));
        const deadline = Date.now() + 8000;
        while (!fs.existsSync(${JSON.stringify(resume)}) && Date.now() < deadline) {
          Atomics.wait(wait, 0, 0, 10);
        }
      }
      return rename(from, to);
    };
  `;
  const preload = `data:text/javascript;base64,${Buffer.from(hook).toString("base64")}`;

  function start(id, options = []) {
    const args = [record, root, "demo", id, path.join(root, "missing-model"), tracker];
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [...options, ...args], { stdio: "ignore" });
      child.once("error", reject);
      child.once("close", resolve);
    });
  }

  let first;
  let second;
  try {
    fs.writeFileSync(tracker, JSON.stringify({
      kind: "implement", slug: "demo", status: "closed", outcome: "complete",
    }));
    fs.writeFileSync(knownIssues, [
      "| KI | From | Trigger | Signal | Fix | Status |",
      "|---|---|---|---|---|---|",
      "| KI-1 | plan | a | a | a | guarded 2026-11-01 |",
      "| KI-2 | plan | b | b | b | guarded 2026-11-01 |",
      "",
    ].join("\n"));

    first = start("KI-1", ["--import", preload]);
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(ready) && Date.now() < deadline) await delay(10);
    assert.ok(fs.existsSync(ready), "KI-1 reached publication");

    second = start("KI-2");
    // Let KI-2 publish first if the recorder permits it. A serialized
    // recorder can hold KI-2 until KI-1 resumes.
    await Promise.race([second, delay(2000, undefined, { ref: false })]);
    fs.writeFileSync(resume, "");

    assert.deepEqual(await Promise.all([first, second]), [2, 2]);
    const rows = fs.readFileSync(knownIssues, "utf8");
    const guards = fs.readFileSync(path.join(root, "demo.guards.md"), "utf8");
    for (const id of ["KI-1", "KI-2"]) {
      assert.match(rows, new RegExp(
        `^\\| ${id} \\|[^\\n]*\\| guard blocked \\d{4}-\\d{2}-\\d{2} \\(last pass 2026-11-01\\) \\|$`, "m",
      ));
      assert.match(guards, new RegExp(`^## ${id}$`, "m"));
    }
  } finally {
    if (first && !fs.existsSync(resume)) fs.writeFileSync(resume, "");
    await Promise.allSettled([first, second]);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
