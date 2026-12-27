import { LogError } from "./errors.mjs";

const TAIL = /^\.(\d{8}T\d{6}Z)(?:-([2-9]|[1-9]\d+))?(\.gz)?$/;

export function checkName(name) {
  if (typeof name !== "string" || !name || name.includes("/") || name.startsWith(".")) throw new LogError("BAD_NAME", `not a log name: ${name}`);
}

// 2026-01-05T10:15:00.123Z -> 20260105T101500Z
export const stampOf = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");

export const rotatedName = (name, stamp, seq) => `${name}.${stamp}${seq > 1 ? `-${seq}` : ""}`;

// The parts of a rotated file's name, or null when `file` is not a rotated file of the log `name`.
export function parseRotated(name, file) {
  if (!file.startsWith(name)) return null;
  const m = TAIL.exec(file.slice(name.length));
  return m && { file, stamp: m[1], seq: m[2] ? Number(m[2]) : 1, gz: Boolean(m[3]) };
}
