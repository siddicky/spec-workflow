#!/usr/bin/env node
// rex-exec.mjs <spec.json>: the program a Rex lane block runs. It starts the lane's CLI as an interactive session on the
// block's terminal (stdio inherited), with the exact argv, env and cwd the companion built, and records it:
//   <pidfile>  "<pid> <pgid> <lstart>" (the SPEC_RALPH_CHILD_PIDFILE format), also written to SPEC_RALPH_CHILD_PIDFILE when set
//   <exitfile> {code, signal} once the CLI exits
// The CLI shares this process's group (the block's foreground group, so it keeps the terminal); a group kill reaches it.
// SIGINT/SIGTERM are ignored here so a stopped session can still print how to resume it; SIGHUP (block closed) ends both.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { PROC_TAG_ENV, writeTagFile } from "./process-tree.mjs";

const specFile = process.argv[2];
let spec;
try {
  spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
  fs.rmSync(specFile, { force: true }); // it holds the lane's environment
} catch (e) {
  process.stderr.write(`rex-exec: cannot read ${specFile}: ${e.message}\n`);
  process.exit(2);
}

function writeAtomic(file, text) {
  try {
    fs.writeFileSync(`${file}.tmp`, text);
    fs.renameSync(`${file}.tmp`, file);
  } catch {}
}

const tag = spec.env?.[PROC_TAG_ENV] ?? null;
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {});
const child = spawn(spec.cmd, spec.args, { cwd: spec.cwd, env: spec.env, stdio: "inherit" });
child.on("error", (e) => {
  process.stderr.write(`rex-exec: ${spec.cmd}: ${e.message}\n`);
  writeAtomic(spec.exitfile, JSON.stringify({ code: 127, signal: null, error: e.message, ...(tag ? { tag } : {}) }));
  process.exit(127);
});
if (child.pid) {
  const out = (spawnSync("ps", ["-o", "pgid=,lstart=", "-p", String(child.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).stdout || "").trim();
  const m = /^(\d+)(?:\s+(.*))?$/.exec(out);
  const pgid = m ? m[1] : String(process.pid);
  const lstart = m ? (m[2] || "").trim() : "";
  const rec = `${child.pid} ${pgid} ${lstart}\n`;
  writeAtomic(spec.pidfile, rec);
  if (tag) writeTagFile(spec.pidfile, tag);
  if (spec.env?.SPEC_RALPH_CHILD_PIDFILE) {
    writeAtomic(spec.env.SPEC_RALPH_CHILD_PIDFILE, rec);
    if (tag) writeTagFile(spec.env.SPEC_RALPH_CHILD_PIDFILE, tag);
  }
}
child.on("exit", (code, signal) => {
  writeAtomic(spec.exitfile, JSON.stringify({ code, signal, ...(tag ? { tag } : {}) }));
  if (spec.resume_hint) process.stdout.write(`\r\n[spec-workflow] session ended (${signal ?? `exit ${code}`}). Resume it with: ${spec.resume_hint}\r\n`);
  process.exit(code ?? 1);
});
