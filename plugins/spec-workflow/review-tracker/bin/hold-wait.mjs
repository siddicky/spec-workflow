#!/usr/bin/env node
// Waits out hold_timeout_sec for one lane held under hold_policy ask_timeout. It reads the tracker file and changes nothing.
// Usage: node hold-wait.mjs --state <tracker.json> --lane <L-n>
// Prints one line and exits 0: "timed_out: ..." when the time passed with the lane still held, "answered: ..." as soon as it is no
// longer held. Exits 2 on a usage error, or when the lane has no hold to wait for. The full time counts from this start, so the
// operator has it from the moment the question was shown.
import fs from "node:fs";
import { holdPolicyOf, holdTimeoutOf } from "../server/hold-policy.mjs";

const args = process.argv.slice(2);
const usage = (why) => { process.stderr.write(`hold-wait: ${why}\nusage: node hold-wait.mjs --state <tracker.json> --lane <L-n>\n`); process.exit(2); };
const opt = {};
for (let i = 0; i < args.length; i += 2) {
  if (!["--state", "--lane"].includes(args[i]) || args[i + 1] === undefined) usage(`unexpected ${args[i]}`);
  opt[args[i].slice(2)] = args[i + 1];
}
if (!opt.state || !opt.lane) usage("--state and --lane are needed");
// the tracker replaces its file atomically; a read that fails is tried again on the next tick
const read = () => { try { return JSON.parse(fs.readFileSync(opt.state, "utf8")); } catch { return null; } };
const laneOf = (s) => (s?.lanes ?? []).find((l) => l.id === opt.lane);

const first = read();
if (!first) usage(`cannot read ${opt.state}`);
if (!laneOf(first)) usage(`no lane ${opt.lane} in ${opt.state}`);
if (laneOf(first).status !== "held") { console.log(`answered: ${opt.lane} is ${laneOf(first).status}, not held`); process.exit(0); }
const seconds = holdTimeoutOf(first);
if (seconds === null) usage(`the run's hold_policy is ${holdPolicyOf(first)}: only ask_timeout has a time to wait`);

const until = Date.now() + seconds * 1000;
while (Date.now() < until) {
  await new Promise((r) => setTimeout(r, Math.min(500, Math.max(1, until - Date.now()))));
  const lane = laneOf(read());
  if (lane && lane.status !== "held") { console.log(`answered: ${opt.lane} is ${lane.status}, not held`); process.exit(0); }
}
console.log(`timed_out: no answer for ${opt.lane} in ${seconds} s`);
