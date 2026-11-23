#!/usr/bin/env node
// rex-turn-end.mjs <log file> [payload]: the turn-end hook of a lane running as a live CLI session in a Rex block.
// Claude's Stop hook pipes its JSON on stdin; codex's notify program gets it as the last argument. Each call appends
// one line {at, payload} to the log, which the waiting companion reads. Never fails the CLI: errors are swallowed.
import fs from "node:fs";

const [logFile, arg] = process.argv.slice(2);
function append(raw) {
  try {
    let payload = null;
    try { payload = JSON.parse(raw); } catch { payload = { raw }; }
    fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), payload }) + "\n");
  } catch {}
}
if (!logFile) process.exit(0);
if (arg !== undefined) append(arg);
else {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => (buf += d));
  process.stdin.on("end", () => append(buf));
  process.stdin.on("error", () => process.exit(0));
}
