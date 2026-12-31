import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** The version in a plugin manifest, or null when the file has none that can be read. */
export function pluginVersion(file) {
  try {
    const { version } = JSON.parse(fs.readFileSync(file, "utf8"));
    return typeof version === "string" && version ? version : null;
  } catch {
    return null;
  }
}

export const recordPath = (stateDir, runId) => path.join(stateDir, "records", runId, "tracker.json");

function replaceFile(file, data) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, data, { mode: 0o600 });
    fs.chmodSync(temporary, 0o600);
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/**
 * Copies a run's tracker file, and its report when that report names the run, under the state folder.
 * Returns null, or the error text when the copy failed.
 */
export function keepRecord({ stateDir, run, report }) {
  try {
    const tracker = recordPath(stateDir, run.run_id);
    const folder = path.dirname(tracker);
    if (fs.mkdirSync(folder, { recursive: true, mode: 0o700 })) fs.chmodSync(folder, 0o700);
    replaceFile(tracker, fs.readFileSync(run.tracker_file));
    const text = fs.existsSync(report) ? fs.readFileSync(report, "utf8") : "";
    if (text.includes(run.run_id)) replaceFile(path.join(folder, "report.md"), text);
    return null;
  } catch (err) {
    return err.message;
  }
}
