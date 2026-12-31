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

const recordPath = (stateDir, runId) => path.join(stateDir, "records", runId, "tracker.json");

/** The `record_path` field of a listed run: present only when the copied tracker file is a file. */
export function recordFields(stateDir, runId) {
  const file = recordPath(stateDir, runId);
  try {
    return fs.statSync(file).isFile() ? { record_path: file } : {};
  } catch {
    return {};
  }
}

/**
 * Copies a run's tracker file, and its report when the report's `run:` line names the run, under the state folder.
 * A failed copy leaves the earlier one in place. Returns null, or the error text.
 */
export function keepRecord({ stateDir, run, report }) {
  const staged = [];
  const stage = (file, data) => {
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    staged.push({ temporary, file });
    fs.writeFileSync(temporary, data, { mode: 0o600 });
    fs.chmodSync(temporary, 0o600);
  };
  try {
    const tracker = recordPath(stateDir, run.run_id);
    const folder = path.dirname(tracker);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    fs.chmodSync(folder, 0o700);
    const snapshot = fs.readFileSync(run.tracker_file);
    const text = fs.existsSync(report) ? fs.readFileSync(report) : null;
    if (text?.toString().match(/^- run: (\S+)/m)?.[1] === run.run_id) stage(path.join(folder, "report.md"), text);
    stage(tracker, snapshot);
    for (const { temporary, file } of staged) fs.renameSync(temporary, file);
    return null;
  } catch (err) {
    return err.message;
  } finally {
    for (const { temporary } of staged) fs.rmSync(temporary, { force: true });
  }
}
