import fs from "node:fs";
import path from "node:path";
import { LogError } from "./errors.mjs";
import { listRotated } from "./files.mjs";
import { readManifest, writeManifest } from "./manifest.mjs";

const bare = (file) => file.replace(/\.gz$/, "");
const newestFirst = (a, b) => (a.stamp === b.stamp ? b.seq - a.seq : a.stamp < b.stamp ? 1 : -1);

function limit(label, value) {
  if (value === undefined) return Infinity;
  if (!Number.isInteger(value) || value < 0) throw new LogError("BAD_OPTION", `${label} must be a non-negative integer`);
  return value;
}

function holds(dir) {
  const file = path.join(dir, ".logrot-hold");
  if (!fs.existsSync(file)) return new Set();
  return new Set(fs.readFileSync(file, "utf8").split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#")));
}

// Removes the oldest rotated files of a log until the rest fits both limits. Files on hold stay and do not count.
export function prune(dir, name, { keep, maxBytes, dryRun = false } = {}) {
  if (keep === undefined && maxBytes === undefined) throw new LogError("BAD_OPTION", "prune needs keep or maxBytes");
  const most = limit("keep", keep), room = limit("maxBytes", maxBytes);
  const held = holds(dir);
  const kept = [], removed = [];
  let count = 0, bytes = 0, full = false;
  for (const { file } of listRotated(dir, name).sort(newestFirst)) {
    if (held.has(bare(file))) { kept.push(file); continue; }
    count += 1;
    bytes += fs.statSync(path.join(dir, file)).size;
    full ||= count > most || bytes > room;
    if (full) removed.unshift(file);
    else kept.push(file);
  }
  if (!dryRun && removed.length) {
    for (const file of removed) fs.rmSync(path.join(dir, file));
    // Bring the manifest in line with what is in the directory.
    const manifest = readManifest(dir);
    const present = new Set(listRotated(dir, name).map((r) => bare(r.file)));
    const entries = Object.entries(manifest.files), left = entries.filter(([file]) => present.has(file));
    if (left.length < entries.length) writeManifest(dir, { files: Object.fromEntries(left) });
  }
  return { removed, kept };
}
