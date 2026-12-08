// Opt-in preload for observing what a guided run and its child processes read.
import fs from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

const target = process.env.S08_FS_TRACE;
if (target) {
  const append = fs.appendFileSync;
  const emit = (op, value) => {
    const field = Array.isArray(value) ? { argv: value.map(String) } : { path: value instanceof URL ? fileURLToPath(value) : String(value) };
    append(target, JSON.stringify({ pid: process.pid, ppid: process.ppid, script: process.argv[1], op, ...field }) + "\n");
  };
  const wrap = (object, name, get) => {
    const original = object[name];
    object[name] = function (...args) {
      emit(name, get(args));
      return Reflect.apply(original, this, args);
    };
  };
  for (const op of ["open", "readFile", "readdir", "opendir", "stat", "lstat", "realpath"]) {
    wrap(fs, op, ([file]) => file);
    wrap(fs, op + "Sync", ([file]) => file);
    wrap(fs.promises, op, ([file]) => file);
  }
  for (const op of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
    wrap(childProcess, op, ([file, args]) => [file, ...(Array.isArray(args) ? args : [])]);
  }
  syncBuiltinESMExports();
}
