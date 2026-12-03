// S03 step 8: the helper of the first real feature, verification/drive-review-run.mjs, run on the host against this checkout's
// review-tracker server with a temporary VMAP_ROOT. Names that start with a pin id (P-2.n) are the pins the AC-2 check requires.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpRoot, write } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HELPER = path.join(HERE, "..", "verification", "drive-review-run.mjs");
const root = tmpRoot("vmap-helper-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

let counter = 0;
const freshRoot = () => path.join(root, `case-${++counter}`, "vmap");
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const run = (sub, { vmapRoot, server, cwd = root } = {}) => {
  const env = { ...process.env };
  delete env.VMAP_ROOT;
  delete env.VMAP_SERVER;
  if (vmapRoot) env.VMAP_ROOT = vmapRoot;
  if (server) env.VMAP_SERVER = server;
  const r = spawnSync("node", [HELPER, sub], { cwd, env, encoding: "utf8", timeout: 60_000 });
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr };
};
// every file under a directory with its sha256 (empty when the directory does not exist)
const tree = (dir) => {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = sha(p);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
};
// a stand-in MCP server whose create_run answers `result` (the text of its single content item)
const fakeServer = (result) => {
  const file = path.join(root, `fake-server-${++counter}.mjs`);
  write(file, `import readline from "node:readline";
const out = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") out(m.id, { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake", version: "0" } });
  else if (m.method === "tools/call") out(m.id, { content: [{ type: "text", text: ${JSON.stringify(result)} }] });
});
`);
  return file;
};

test("P-2.5 before, drive, after and visible on a fresh VMAP_ROOT: absent, create_run ok with an r- run_id and evidence.json, present, recorded; the read-only ones change nothing", () => {
  const vmapRoot = freshRoot();
  const readOnly = (sub, expected) => {
    const before = tree(vmapRoot);
    const r = run(sub, { vmapRoot });
    assert.equal(r.stdout, expected, `${sub}: ${r.stderr}`);
    assert.equal(r.status, 0, sub);
    assert.deepEqual(tree(vmapRoot), before, `${sub} changed a file`);
  };

  // `before` on a root that does not exist creates nothing, not even the root
  readOnly("before", "review-run tracker.json: absent");
  assert.equal(fs.existsSync(vmapRoot), false);
  // the default root is <cwd>/.vmap-review-run
  const cwd = path.join(root, "cwd-default");
  fs.mkdirSync(cwd);
  assert.equal(run("before", { cwd }).stdout, "review-run tracker.json: absent");
  assert.deepEqual(fs.readdirSync(cwd), []);

  const driven = run("drive", { vmapRoot });
  assert.equal(driven.stdout, "create_run: ok", driven.stderr);
  assert.equal(driven.status, 0);
  const evidence = JSON.parse(fs.readFileSync(path.join(vmapRoot, "evidence.json"), "utf8"));
  assert.match(evidence.run_id, /^r-/);
  const tracker = path.join(vmapRoot, "base", "review-run", "tracker.json");
  assert.equal(JSON.parse(fs.readFileSync(tracker, "utf8")).run_id, evidence.run_id);
  assert.equal(evidence.tracker_json_sha256, sha(tracker));

  readOnly("after", "review-run tracker.json: present");
  readOnly("visible", "create_run run_id: recorded");

  // the default root works the same way, from the working directory
  const rooted = run("drive", { cwd });
  assert.equal(rooted.stdout, "create_run: ok", rooted.stderr);
  assert.ok(fs.existsSync(path.join(cwd, ".vmap-review-run", "evidence.json")));

  // falsifiers: `create_run: ok` needs a run_id that starts with r-; `visible` needs the recorded hash to match tracker.json now
  for (const [label, text] of [["no run_id", JSON.stringify({ status: "ok" })], ["a run_id without the r- prefix", JSON.stringify({ run_id: "x-1" })], ["a reply that is not JSON", "created"]]) {
    const bad = freshRoot();
    const r = run("drive", { vmapRoot: bad, server: fakeServer(text) });
    assert.notEqual(r.stdout, "create_run: ok", label);
    assert.equal(r.stdout, "create_run: failed", label);
    assert.notEqual(r.status, 0, label);
    assert.equal(fs.existsSync(path.join(bad, "evidence.json")), false, `${label}: evidence.json written`);
  }
  fs.appendFileSync(tracker, " ");
  const tampered = run("visible", { vmapRoot });
  assert.notEqual(tampered.status, 0);
  assert.equal(tampered.stdout, "");
});

test("P-2.6 doctor prints review-tracker: initialize ok and exits 0; with VMAP_SERVER at a missing file it exits non-zero without that line", () => {
  const ok = run("doctor", { vmapRoot: freshRoot() });
  assert.equal(ok.stdout, "review-tracker: initialize ok", ok.stderr);
  assert.equal(ok.status, 0);

  const bad = run("doctor", { vmapRoot: freshRoot(), server: path.join(root, "no-such-server.mjs") });
  assert.notEqual(bad.status, 0);
  assert.equal(bad.stdout.includes("review-tracker: initialize ok"), false);
  const precondition = run("precondition", { vmapRoot: freshRoot(), server: path.join(root, "no-such-server.mjs") });
  assert.notEqual(precondition.status, 0);
  assert.equal(precondition.stdout, "");
});
