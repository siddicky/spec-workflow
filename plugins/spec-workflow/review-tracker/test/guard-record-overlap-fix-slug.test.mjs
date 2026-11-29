import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { publishResult } from "../../skills/spec-guard/scripts/guard-record.mjs";

const recorder = fileURLToPath(
  new URL("../../skills/spec-guard/scripts/guard-record.mjs", import.meta.url),
);
const preload = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;

test("P-12.5 an older blocked recorder preserves the newer failed attempt's fix slug", async () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".guard-overlap-fix-"));
  const tracker = path.join(root, "tracker.json");
  const knownIssues = path.join(root, "demo.known-issues.md");
  const ready = path.join(root, "ready");
  const resume = path.join(root, "resume");
  const head = "a".repeat(40);

  const pauseOlder = preload(`
    import fs from "node:fs";
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, ...args) => {
      write(file, ...args);
      if (!String(file).endsWith("/result.json")) return;
      write(${JSON.stringify(ready)}, "");
      const wait = new Int32Array(new SharedArrayBuffer(4));
      const deadline = Date.now() + 12000;
      while (!fs.existsSync(${JSON.stringify(resume)}) && Date.now() < deadline) {
        Atomics.wait(wait, 0, 0, 10);
      }
    };
  `);
  function start(hook, modelDir, fixSlug) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [
        "--import", hook, recorder, root, "demo", "KI-1", modelDir, tracker, fixSlug,
      ], { stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (data) => { stderr += data; });
      child.once("error", reject);
      child.once("close", (status) => resolve({ status, stderr }));
    });
  }

  let older;
  try {
    fs.writeFileSync(tracker, JSON.stringify({
      slug: "demo", status: "closed", outcome: "complete", repo: root, final_head: head,
    }));
    fs.writeFileSync(knownIssues, "| KI-1 | plan | a | a | a | open |\n");

    older = start(pauseOlder, path.join(root, "missing-model"), "old-fix");
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(ready) && Date.now() < deadline) await delay(10);
    assert.ok(fs.existsSync(ready), "the older recorder wrote its attempt");

    // The newer recording finishes while the older one is paused. No test credits an attempt (only the pinned live run does), so
    // the newer attempt is planted as an already-written failed result.json and published through the publication seam.
    const failed = {
      schema_version: 1, entry: "KI-1", slug: "demo", attempt: "20991231T000000Z-001", date: "2026-11-29",
      outcome: "failed", reason: "P-1.1: VIOLATED", fix_slug: "new-fix",
      repos: [{ alias: null, path: root, build_head: head, head, specs_changes: [], dirty_outside_specs: false }],
      model_digest: "m".repeat(64), configs: { "Normal.cfg": "n".repeat(64) },
      checker: { mode: "local", jar_sha256: "a".repeat(64), pinned: true, tla2tools: "1.7.4", runtime: "openjdk 21" },
      property: { sha256: "p".repeat(64), sentence: "One charge at most." },
      rule_text: ["P-1.1"], bounds: ["MaxAttempts = 2"], negative_controls: [], trace: "State 1: violation",
    };
    const attemptDir = path.join(root, "demo.guards.evidence", "KI-1", failed.attempt);
    fs.mkdirSync(attemptDir, { recursive: true });
    fs.writeFileSync(path.join(attemptDir, "result.json"), `${JSON.stringify(failed, null, 2)}\n`);
    publishResult({ specsDir: root, slug: "demo", id: "KI-1", fixSlug: "new-fix", result: failed, words: { rules: ["P-1.1"], bounds: ["MaxAttempts = 2"] } });
    fs.writeFileSync(resume, "");

    const blocked = await older;
    assert.equal(blocked.status, 2, blocked.stderr);
    assert.match(fs.readFileSync(path.join(root, "demo.guards.md"), "utf8"),
      /^- Current result: failed$/m);
    assert.match(fs.readFileSync(knownIssues, "utf8"),
      /\| guard failed \d{4}-\d{2}-\d{2}: new-fix \|/);
  } finally {
    if (older && !fs.existsSync(resume)) fs.writeFileSync(resume, "");
    await Promise.allSettled([older]);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
