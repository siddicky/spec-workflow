import fs from "node:fs";
import path from "node:path";

const FILE = ".logrot.json";

// { files: { "<rotated name>": { log, rotatedAt, bytes } } }; empty when the directory has no manifest yet.
export function readManifest(dir) {
  const file = path.join(dir, FILE);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { files: {} };
}

export function writeManifest(dir, manifest) {
  const file = path.join(dir, FILE);
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}

// Drops the given entries; leaves a directory without any of them alone.
export function forget(dir, names) {
  const before = readManifest(dir);
  const drop = new Set(names);
  const files = Object.fromEntries(Object.entries(before.files).filter(([name]) => !drop.has(name)));
  if (Object.keys(files).length !== Object.keys(before.files).length) writeManifest(dir, { ...before, files });
}
