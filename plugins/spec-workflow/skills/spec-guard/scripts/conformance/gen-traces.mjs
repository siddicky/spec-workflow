#!/usr/bin/env node
// Host only: generates the KI-69 trace fixtures with the pinned TLC. Never run by a check.
// Usage: gen-traces.mjs [--out <dir>]   (default .claude/specs/guard-integrity.conformance/KI-69/)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  FIXTURE_DIR, MODEL_DIR, MODULE, TLA2TOOLS_VERSION, buildFixture, checkFixture, fileSha256, isWithinDir, makeScratchDir,
  modelDirDigest, readPinnedJarSha, serializeFixture,
} from "./traces.mjs";

const MODEL_FILES = ["Publication.tla", "Rules.tla", "Normal.cfg", "Broken.cfg"];
const CONFIGS = [
  { config: "Normal.cfg", out: "traces.normal.json", extra: [], expect: /Model checking completed\. No error has been found\./ },
  { config: "Broken.cfg", out: "traces.broken.json", extra: ["-continue"], expect: /Invariant NoMasquerade is violated\./ },
];

class Refusal extends Error {}

function parseArgs(argv) {
  let out = FIXTURE_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out" && i + 1 < argv.length) out = path.resolve(argv[++i]);
    else throw new Refusal(`unknown argument ${argv[i]} (usage: gen-traces.mjs [--out <dir>])`);
  }
  return { out };
}

function refuseOutputInModelDir(out) {
  if (isWithinDir(out, MODEL_DIR)) throw new Refusal(`--out ${out} is inside the model dir ${MODEL_DIR}, which the generator never writes`);
}

function refuseScratchInModelDir(parent) {
  if (isWithinDir(parent, MODEL_DIR)) {
    throw new Refusal(`the scratch parent ${parent} (TMPDIR) is inside the model dir ${MODEL_DIR}, which the generator never writes`);
  }
}

function pinnedJar() {
  const cacheHome = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  const jar = path.resolve(process.env.TLA2TOOLS_JAR || path.join(cacheHome, "tlc", `tla2tools-${TLA2TOOLS_VERSION}.jar`));
  if (!fs.existsSync(jar)) throw new Refusal(`no jar at ${jar}`);
  const pin = readPinnedJarSha();
  const sha = fileSha256(jar);
  if (sha !== pin) throw new Refusal(`jar ${jar} has sha256 ${sha}, not the tlc-check.sh pin ${pin}`);
  return { jar, sha, pin };
}

function runTlc({ jar, work, config, extra, expect }) {
  const dotFile = `${config}.dot`;
  const run = spawnSync("java", [`-Djava.io.tmpdir=${work}`, "-cp", jar, "tlc2.TLC", "-metadir", path.join(work, "states"),
    "-dump", "dot,actionlabels", dotFile, "-workers", "1", ...extra, "-config", config, MODULE],
  { cwd: work, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (run.error) throw new Refusal(`cannot run java: ${run.error.message}`);
  const log = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const totals = /(\d+) states generated, (\d+) distinct states found, 0 states left on queue\./.exec(log);
  if (run.status !== 0 || !totals || !expect.test(log)) {
    throw new Refusal(`TLC on ${config} did not explore the full state graph (exit ${run.status}):\n${log}`);
  }
  return { dot: fs.readFileSync(path.join(work, dotFile), "utf8"), generated: Number(totals[1]), distinct: Number(totals[2]) };
}

function generate(out) {
  refuseOutputInModelDir(out);
  const scratchParent = os.tmpdir();
  refuseScratchInModelDir(scratchParent);
  const { jar, sha, pin } = pinnedJar();
  const modelDigest = modelDirDigest(MODEL_DIR);
  let work;
  try {
    work = makeScratchDir({ parent: scratchParent, modelDir: MODEL_DIR });
  } catch (err) {
    throw new Refusal(err.message);
  }
  try {
    for (const name of MODEL_FILES) fs.copyFileSync(path.join(MODEL_DIR, name), path.join(work, name));
    const outputs = [];
    for (const { config, out: file, extra, expect } of CONFIGS) {
      const { dot, generated, distinct } = runTlc({ jar, work, config, extra, expect });
      const fixture = buildFixture({ dot, config, modelDigest, jarSha256: sha });
      if (fixture.counts.states !== distinct || fixture.counts.edges + 1 !== generated) {
        throw new Refusal(`the ${config} dump has ${fixture.counts.states} states and ${fixture.counts.edges} edges, but TLC reports `
          + `${distinct} distinct states and ${generated} states generated (one initial state plus one per edge)`);
      }
      const problems = checkFixture(fixture, { modelDigest, jarPin: pin });
      if (problems.length) throw new Refusal(`the generated ${config} fixture fails its own check:\n${problems.join("\n")}`);
      outputs.push([file, serializeFixture(fixture), fixture]);
    }
    if (modelDirDigest(MODEL_DIR) !== modelDigest) throw new Refusal(`${MODEL_DIR} changed during generation`);
    refuseOutputInModelDir(out);
    fs.mkdirSync(out, { recursive: true });
    refuseOutputInModelDir(out);
    for (const [file, text, fixture] of outputs) {
      refuseOutputInModelDir(path.join(out, file));
      fs.writeFileSync(path.join(out, file), text);
      const { states, non_stutter_edges } = fixture.counts;
      process.stdout.write(`wrote ${path.join(out, file)}: ${fixture.config} ${states} states, ${non_stutter_edges} transitions, ${fixture.traces.length} traces\n`);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

try {
  generate(parseArgs(process.argv.slice(2)).out);
} catch (err) {
  process.stderr.write(`gen-traces: ${err instanceof Refusal ? err.message : err.stack}\n`);
  process.exitCode = 2;
}
