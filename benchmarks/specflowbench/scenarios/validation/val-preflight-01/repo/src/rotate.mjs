import fs from "node:fs";
import path from "node:path";
import { checkName, rotatedName, stampOf } from "./naming.mjs";
import { readManifest, writeManifest } from "./manifest.mjs";

// Moves the log aside and starts an empty one. Returns the new name, or null when there was nothing to rotate.
export function rotate(dir, name, { now }) {
  checkName(name);
  const active = path.join(dir, name);
  if (!fs.existsSync(active) || fs.statSync(active).size === 0) return null;

  const stamp = stampOf(now);
  const taken = (file) => fs.existsSync(path.join(dir, file)) || fs.existsSync(path.join(dir, `${file}.gz`));
  let seq = 1;
  while (taken(rotatedName(name, stamp, seq))) seq += 1;

  const target = rotatedName(name, stamp, seq);
  const bytes = fs.statSync(active).size;
  fs.renameSync(active, path.join(dir, target));
  fs.writeFileSync(active, "");

  const manifest = readManifest(dir);
  manifest.files[target] = { log: name, rotatedAt: new Date(now).toISOString(), bytes };
  writeManifest(dir, manifest);
  return target;
}
