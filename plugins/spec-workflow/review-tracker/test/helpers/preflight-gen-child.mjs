// Support for test/preflight-generation-model.test.mjs: one preflight-generation call, and a child process that makes them.
//
// perform(env, msg) makes one call of the three functions under test (reservePassGeneration, writePassRecord, deletePassRecord) and
// answers with a JSON value. A message that has no `generation` key calls the function without that argument; `generation: null`,
// "" and numbers are passed through as they are. A delete with `all: true` is the call without a generation.
//
// As a program (`node preflight-gen-child.mjs <control directory>`) it is a child process the test steps one call at a time: the
// parent writes <n>.req (a JSON message) into the control directory, the child answers with <n>.res ({ value } or { error }), for
// n = 0, 1, 2, ... in order. The files are written under a temporary name and renamed, so the other side never reads half a file.
// The parent waits on the files and not on a pipe, so a synchronous property can drive two such children in an order it generates.
// The child keeps nothing between calls: whatever it knows about the generations is on disk.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importRT } from "./pbt.mjs";

export function perform(env, msg) {
  const generation = "generation" in msg ? [msg.generation] : [];
  let value;
  if (msg.op === "reserve") value = env.reservePassGeneration(msg.stateDir, msg.repo);
  else if (msg.op === "write") value = env.writePassRecord(msg.stateDir, msg.repo, msg.record, ...generation);
  else if (msg.op === "delete") value = msg.all ? env.deletePassRecord(msg.stateDir, msg.repo) : env.deletePassRecord(msg.stateDir, msg.repo, ...generation);
  else throw new Error(`unknown op ${msg.op}`);
  return value ?? null;
}

const IDLE_LIMIT_MS = 120_000; // a child whose parent went away stops by itself

async function serve(ctl) {
  const env = await importRT("server/environment.mjs");
  let next = 0, lastWork = Date.now();
  const tick = () => {
    const req = path.join(ctl, `${next}.req`);
    if (fs.existsSync(req)) {
      let answer;
      try { answer = { pid: process.pid, value: perform(env, JSON.parse(fs.readFileSync(req, "utf8"))) }; } catch (e) { answer = { pid: process.pid, error: String(e?.stack ?? e) }; }
      const res = path.join(ctl, `${next}.res`);
      fs.writeFileSync(`${res}.tmp`, JSON.stringify(answer));
      fs.renameSync(`${res}.tmp`, res);
      next++;
      lastWork = Date.now();
    } else if (Date.now() - lastWork > IDLE_LIMIT_MS) process.exit(0);
    setTimeout(tick, 1);
  };
  tick();
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) await serve(process.argv[2]);
