#!/usr/bin/env node
// Host only: generates the KI-69 trace fixtures with the pinned TLC. Never run by a check.
// Usage: gen-traces.mjs [--out <dir>]   (default .claude/specs/guard-integrity.conformance/KI-69/)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  FIXTURE_DIR, MODEL_DIR, MODULE, TLA2TOOLS_VERSION, buildFixture, checkFixture, fileSha256, modelDirDigest,
  readPinnedJarSha, serializeFixture,
} from "./traces.mjs";

const MODEL_FILES = ["Publication.tla", "Rules.tla", "Normal.cfg", "Broken.cfg"];
const CONFIGS = [
  { config: "Normal.cfg", out: "traces.normal.json", extra: [], expect: /Model checking completed\. No error has been found\./ },
  { config: "Broken.cfg", out: "traces.broken.json", extra: ["-continue"], expect: /Invariant NoMasquerade is violated\./ },
];

function die(message) {
  process.stderr.write(`gen-traces: ${message}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  let out = FIXTURE_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out" && i + 1 < argv.length) out = path.resolve(argv[++i]);
    else die(`unknown argument ${argv[i]} (usage: gen-traces.mjs [--out <dir>])`);
  }
  return { out };
}

function main() {
  const { out } = parseArgs(process.argv.slice(2));
  const cacheHome = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  const jar = process.env.TLA2TOOLS_JAR || path.join(cacheHome, "tlc", `tla2tools-${TLA2TOOLS_VERSION}.jar`);
  if (!fs.existsSync(jar)) die(`no jar at ${jar}`);
  const pin = readPinnedJarSha();
  const jarSha = fileSha256(jar);
  if (jarSha !== pin) die(`jar ${jar} has sha256 ${jarSha}, not the tlc-check.sh pin ${pin}`);

  const modelDigest = modelDirDigest(MODEL_DIR);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "gen-traces-"));
  try {
    for (const name of MODEL_FILES) fs.copyFileSync(path.join(MODEL_DIR, name), path.join(work, name));
    const texts = [];
    for (const { config, out: file, extra, expect } of CONFIGS) {
      const dotFile = `${config}.dot`;
      const run = spawnSync("java", ["-cp", jar, "tlc2.TLC", "-dump", "dot,actionlabels", dotFile, "-workers", "1",
        ...extra, "-config", config, MODULE], { cwd: work, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
      const log = `${run.stdout ?? ""}${run.stderr ?? ""}`;
      if (run.error) die(`cannot run java: ${run.error.message}`);
      if (run.status !== 0 || !/\b0 states left on queue\b/.test(log) || !expect.test(log)) {
        die(`TLC on ${config} did not explore the full state graph (exit ${run.status}):\n${log}`);
      }
      const fixture = buildFixture({ dot: fs.readFileSync(path.join(work, dotFile), "utf8"), config, modelDigest, jarSha256: jarSha });
      const problems = checkFixture(fixture, { modelDigest, jarPin: pin });
      if (problems.length) die(`the generated ${config} fixture fails its own check:\n${problems.join("\n")}`);
      texts.push([file, serializeFixture(fixture), fixture]);
    }
    if (modelDirDigest(MODEL_DIR) !== modelDigest) die(`${MODEL_DIR} changed during generation`);
    fs.mkdirSync(out, { recursive: true });
    for (const [file, text, fixture] of texts) {
      fs.writeFileSync(path.join(out, file), text);
      const { states, non_stutter_edges } = fixture.counts;
      process.stdout.write(`wrote ${path.join(out, file)}: ${fixture.config} ${states} states, ${non_stutter_edges} transitions, ${fixture.traces.length} traces\n`);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main();
