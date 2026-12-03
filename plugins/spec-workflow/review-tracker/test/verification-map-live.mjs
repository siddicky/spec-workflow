#!/usr/bin/env node
// Live check, run by hand (not a `.test.mjs`, so the test glob skips it): what the cold-start agent's execution left behind.
//
//   node test/verification-map-live.mjs <repo> --execution <id>
//
// It starts and changes nothing. It prints the execution record, the cleanup record and the evidence bundle's files with their
// sha256s, then lists `docker --context orbstack ps -a`, `volume ls` and `network ls` filtered by each Compose project label in
// that execution's own <stateDir>/orbstack/<id>/*/deployment.json. Anything listed after cleanup is residue.
// Exit: 0 printed, 1 a record or deployment file is missing or unreadable, 2 usage error.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { stateDirFor } from "../server/environment.mjs";
import { executionPath, cleanupPath, evidenceDir } from "../server/verification-map.mjs";

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const usage = () => { console.error("usage: node test/verification-map-live.mjs <repo> --execution <id>"); process.exit(2); };

const args = process.argv.slice(2);
const at = args.indexOf("--execution");
const executionId = at >= 0 ? args[at + 1] : undefined;
const repo = args.find((a, i) => !a.startsWith("--") && i !== at + 1);
if (!repo || !executionId || args.length !== 3) usage();

const stateDir = path.resolve(stateDirFor());
let problems = 0;
const missing = (what, file) => { problems += 1; console.log(`${what}: MISSING ${file}`); };

let files;
try {
  files = { execution: executionPath(stateDir, repo, executionId), cleanup: cleanupPath(stateDir, repo, executionId), bundle: evidenceDir(stateDir, repo, executionId) };
} catch (err) {
  console.error(err.message);
  process.exit(2);
}

console.log(`state dir: ${stateDir}`);
for (const [what, file] of [["execution record", files.execution], ["cleanup record", files.cleanup]]) {
  if (!fs.existsSync(file)) { missing(what, file); continue; }
  const bytes = fs.readFileSync(file);
  console.log(`${what}: ${file} sha256 ${sha256(bytes)}`);
  if (what === "execution record") {
    try {
      const r = JSON.parse(bytes.toString("utf8"));
      console.log(`  feature ${r.feature_id} status ${r.status} classification ${r.classification} revision ${r.revision}`);
    } catch { console.log("  (not JSON)"); }
  }
}

if (!fs.existsSync(files.bundle)) missing("evidence bundle", files.bundle);
else {
  console.log(`evidence bundle: ${files.bundle}`);
  for (const name of fs.readdirSync(files.bundle).sort()) {
    const file = path.join(files.bundle, name);
    if (fs.statSync(file).isFile()) console.log(`  ${file} sha256 ${sha256(fs.readFileSync(file))}`);
  }
}

// this execution's own deployments: <stateDir>/orbstack/<id>/*/deployment.json
const projects = [];
const depRoot = path.join(stateDir, "orbstack", executionId);
if (fs.existsSync(depRoot)) {
  for (const entry of fs.readdirSync(depRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(depRoot, entry.name, "deployment.json");
    if (!entry.isDirectory() || !fs.existsSync(file)) continue;
    try {
      const project = JSON.parse(fs.readFileSync(file, "utf8")).project;
      if (typeof project === "string" && project) projects.push(project);
    } catch { missing("deployment.json (unreadable)", file); }
  }
}
if (!projects.length) console.log(`deployments: none found under ${depRoot}`);

for (const project of projects) {
  console.log(`project ${project}`);
  for (const [what, cmd] of [["containers", ["ps", "-a"]], ["volumes", ["volume", "ls"]], ["networks", ["network", "ls"]]]) {
    const r = spawnSync("docker", ["--context", "orbstack", ...cmd, "--filter", `label=com.docker.compose.project=${project}`], { encoding: "utf8", timeout: 60_000 });
    if (r.status !== 0) { problems += 1; console.log(`  ${what}: docker failed (${r.status}) ${String(r.stderr ?? r.error?.message ?? "").trim().split("\n")[0]}`); continue; }
    console.log(`  ${what}:\n${r.stdout.trimEnd().split("\n").map((l) => `    ${l}`).join("\n")}`);
  }
}
process.exit(problems ? 1 : 0);
