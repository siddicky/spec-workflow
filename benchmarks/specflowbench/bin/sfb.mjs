#!/usr/bin/env node
// sfb.mjs lint|qualify <scenario-dir>... | digest <dir> | plan <scenario-dir>...
import path from "node:path";
import { lint, load, digest } from "../lib/scenario.mjs";
import { qualify } from "../lib/evaluate.mjs";
const [cmd, ...dirs] = process.argv.slice(2);
let failed = false;
for (const d of dirs.map((x) => path.resolve(x))) {
  if (cmd === "digest") { console.log(digest(d)); continue; }
  const problems = lint(d);
  if (cmd === "plan" && !problems.length) { const { checkPlan } = await import("../lib/tracker.mjs"); problems.push(...await checkPlan(load(d))); }
  if (cmd === "qualify" && !problems.length) { const q = qualify(load(d)); problems.push(...q.problems); if (q.ok) console.log(`${q.id}: qualified on ${q.controls.length} controls`); }
  if (problems.length) { failed = true; console.log(`${path.basename(d)}:\n  - ${problems.join("\n  - ")}`); } else if (cmd !== "qualify") console.log(`${path.basename(d)}: ok`);
}
process.exit(failed ? 1 : 0); // the tracker module keeps stdin open
