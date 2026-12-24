#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { enrollExperiment, exportExperiment, recordObservation, validateObservation } from "../server/experiment.mjs";
import { exportPieces, writePieces } from "../server/experiment-export.mjs";

// init accepts a protocol JSON with all required fields except schema_version/episode_id.
// export is read-only; redirect stdout to keep analysis separate from frozen evidence.
try {
  const [command, ...args] = process.argv.slice(2);
  const options = command === "export" ? args.filter((arg) => arg.startsWith("--")) : [];
  const [file, observationFile] = args.filter((arg) => !options.includes(arg));
  if (!file || !["init", "export", "observe"].includes(command) || options.some((option) => option !== "--histories")) throw new Error("Usage: experiment.mjs init <protocol.json> | export <manifest.json|archive> [--histories] | observe <manifest.json> <observation.json>");
  const stateDir = process.env.REVIEW_TRACKER_STATE_DIR || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "review-tracker");
  if (command === "init") {
    const protocol = JSON.parse(fs.readFileSync(file, "utf8"));
    const manifest = { ...protocol, schema_version: 1, episode_id: protocol.episode_id ?? crypto.randomUUID() };
    const out = path.resolve(path.dirname(file), `${manifest.episode_id}.experiment.json`);
    fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    try { enrollExperiment(out, stateDir); } catch (e) { fs.unlinkSync(out); throw e; }
    process.stdout.write(out + "\n");
  } else {
    // Validate the observation before anything that can write (enrollment freezes manifest.json), so a refusal leaves the state directory untouched.
    const observation = command === "observe" ? JSON.parse(fs.readFileSync(observationFile, "utf8")) : undefined;
    if (command === "observe") validateObservation(observation);
    const resolved = path.resolve(file);
    const existingOnly = command === "export" || (command === "observe" && ["evaluator_qualification", "corpus_exposure"].includes(observation.kind));
    const dryRun = command === "observe" && ["evaluator_qualification", "corpus_exposure"].includes(observation.kind);
    const experiment = fs.statSync(resolved).isDirectory()
      ? { root: resolved }
      : enrollExperiment(resolved, stateDir, { existingOnly, dryRun });
    if (command === "observe") process.stdout.write(JSON.stringify(recordObservation(experiment, observation), null, 2) + "\n");
    else await writePieces(process.stdout, exportPieces(exportExperiment(experiment.root), { histories: options.includes("--histories") }));
  }
} catch (e) { process.stderr.write(e.message + "\n"); process.exitCode = 1; }
