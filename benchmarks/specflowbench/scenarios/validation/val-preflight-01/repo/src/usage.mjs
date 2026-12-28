import fs from "node:fs";
import path from "node:path";
import { listRotated } from "./files.mjs";

// Bytes that the rotated files of a log take up, per day of rotation: { "2026-01-05": 1234, ... }
export function usageByDay(dir, name) {
  const days = {};
  for (const { file, stamp } of listRotated(dir, name)) {
    const day = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
    days[day] = (days[day] ?? 0) + fs.statSync(path.join(dir, file)).size;
  }
  return days;
}

export function formatUsage(days) {
  const rows = Object.keys(days).sort().map((day) => `${day}  ${String(days[day]).padStart(12)}`);
  const total = Object.values(days).reduce((sum, bytes) => sum + bytes, 0);
  return [...rows, `total       ${String(total).padStart(12)}`].join("\n");
}
