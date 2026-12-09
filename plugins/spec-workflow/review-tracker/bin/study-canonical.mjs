// Canonical JSON and sha256 helpers shared by the study tools.
import crypto from "node:crypto";

// Sorted object keys (code-unit order, so the result does not depend on locale), no whitespace.
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    const text = JSON.stringify(value);
    if (text === undefined) throw new Error("value cannot be written as canonical JSON");
    return text;
  }
  if (typeof value.toJSON === "function") return canonicalJson(value.toJSON());
  if (Array.isArray(value)) return `[${Array.from(value, (v) => (v === undefined || typeof v === "function" ? "null" : canonicalJson(v))).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined && typeof value[k] !== "function").sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

export function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}


// Only preregistered assignment fields enter the roster hash. Paths and archive hashes are recorded separately.
export function rosterDigest(episodes) {
  return sha256(canonicalJson(episodes.map(({ block_id, task_id, arm_id, episode_id, evaluator_id, task_revision }) => ({
    block_id, task_id, arm_id, episode_id, evaluator_id, task_revision,
  }))));
}
