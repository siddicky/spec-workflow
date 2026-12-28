import { readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { LogError } from "./errors.mjs";
import { listRotated } from "./files.mjs";
import { rotatedName } from "./naming.mjs";
import { forget } from "./manifest.mjs";

function heldNames(dir) {
  let text = "";
  try { text = readFileSync(join(dir, ".logrot-hold"), "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "" && l[0] !== "#");
}

// Decides first, then deletes.
function plan(dir, name, keep, maxBytes) {
  const held = heldNames(dir);
  const files = listRotated(dir, name).map((r) => {
    const original = rotatedName(name, r.stamp, r.seq);
    return { file: r.file, original, order: `${r.stamp}-${String(r.seq).padStart(12, "0")}`, held: held.includes(original) };
  }).sort((a, b) => (a.order < b.order ? -1 : 1));
  const free = files.filter((f) => !f.held);
  let first = free.length; // index of the oldest file that stays
  for (let total = 0; first > 0 && free.length - first < (keep ?? Infinity); first--) {
    total += statSync(join(dir, free[first - 1].file)).size;
    if (total > (maxBytes ?? Infinity)) break;
  }
  const out = free.slice(0, first);
  return { out, stay: files.filter((f) => !out.includes(f)).reverse() };
}

export function prune(dir, name, options = {}) {
  const given = ["keep", "maxBytes"].filter((k) => options[k] !== undefined);
  if (!given.length || given.some((k) => !Number.isInteger(options[k]) || options[k] < 0)) throw new LogError("BAD_OPTION", "keep and maxBytes must be whole numbers from 0 on, and one of them is needed");
  const { out, stay } = plan(dir, name, options.keep, options.maxBytes);
  if (options.dryRun !== true) {
    out.forEach((f) => unlinkSync(join(dir, f.file)));
    forget(dir, out.map((f) => f.original));
  }
  return { removed: out.map((f) => f.file), kept: stay.map((f) => f.file) };
}
