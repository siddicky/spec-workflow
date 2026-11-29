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
const model = fileURLToPath(new URL("./fixtures/tlc/checkout/", import.meta.url));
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
  const replayFailure = preload(`
    import childProcess from "node:child_process";
    import fs from "node:fs";
    import path from "node:path";
    import { syncBuiltinESMExports } from "node:module";
    const run = childProcess.spawnSync;
    childProcess.spawnSync = (cmd, args, options) => {
      if (cmd === "git") return {
        status: 0,
        stdout: args[0] === "rev-parse" ? ${JSON.stringify(head + "\n")} : "",
      };
      if (cmd !== "sh" || !args[0].endsWith("/tlc-check.sh")) return run(cmd, args, options);
      const evidence = options.env.TLC_EVIDENCE_DIR;
      fs.writeFileSync(path.join(evidence, "P-1.1.normal.out"), "State 1: violation\\n");
      fs.writeFileSync(path.join(evidence, "P-1.1.normal.rc"), "12\\n");
      return {
        status: 1,
        signal: null,
        stdout: Buffer.from([
          "tlc-check: checker mode local",
          "tlc-check: checker jar sha256 ${"a".repeat(64)} pinned yes tla2tools 1.7.4",
          "tlc-check: checker runtime openjdk 21",
          "State 1: violation",
          "P-1.1: VIOLATED",
        ].join("\\n")),
        stderr: Buffer.alloc(0),
      };
    };
    syncBuiltinESMExports();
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
  let newer;
  try {
    fs.writeFileSync(tracker, JSON.stringify({
      slug: "demo", status: "closed", outcome: "complete", repo: root, final_head: head,
    }));
    fs.writeFileSync(knownIssues, "| KI-1 | plan | a | a | a | open |\n");

    older = start(pauseOlder, path.join(root, "missing-model"), "old-fix");
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(ready) && Date.now() < deadline) await delay(10);
    assert.ok(fs.existsSync(ready), "the older recorder wrote its attempt");

    newer = start(replayFailure, model, "new-fix");
    await Promise.race([newer, delay(2000, undefined, { ref: false })]);
    fs.writeFileSync(resume, "");

    const [blocked, failed] = await Promise.all([older, newer]);
    assert.equal(blocked.status, 2, blocked.stderr);
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(fs.readFileSync(path.join(root, "demo.guards.md"), "utf8"),
      /^- Current result: failed$/m);
    assert.match(fs.readFileSync(knownIssues, "utf8"),
      /\| guard failed \d{4}-\d{2}-\d{2}: new-fix \|/);
  } finally {
    if (older && !fs.existsSync(resume)) fs.writeFileSync(resume, "");
    await Promise.allSettled([older, newer]);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
