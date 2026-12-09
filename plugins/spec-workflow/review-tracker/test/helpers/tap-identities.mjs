#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function outcomes(tap) {
  const result = new Map();
  const context = new Map();
  for (const line of tap.split(/\r?\n/)) {
    const subtest = /^(\s*)# Subtest: (.+)$/.exec(line);
    if (subtest) {
      const depth = subtest[1].length;
      for (const prior of context.keys()) if (prior >= depth) context.delete(prior);
      context.set(depth, subtest[2].trim());
      continue;
    }
    const test = /^(\s*)(ok|not ok) \d+(?:\s+-\s+(.*))?$/.exec(line);
    if (!test) continue;
    const depth = test[1].length;
    const [name, directive] = (test[3] ?? "(unnamed)").split(/\s+#\s+(?=skip\b|todo\b)/i, 2);
    const identity = [...context].filter(([indent]) => indent < depth).map(([, label]) => label).concat(name).join(" > ");
    const status = directive?.split(/\s+/)[0].toLowerCase() ?? test[2];
    const entries = result.get(identity) ?? [];
    entries.push(status);
    result.set(identity, entries);
  }
  return result;
}

export function compareTap(base, head) {
  const previous = outcomes(base), current = outcomes(head);
  if (!previous.size || !current.size) throw new Error("TAP comparison requires results from both runs");
  const changed = [], added = [];
  for (const [name, statuses] of previous) {
    const actual = [...(current.get(name) ?? [])];
    for (const status of statuses) {
      const index = actual.indexOf(status);
      if (index < 0) changed.push(`${name}: baseline ${status}; head ${actual.join(", ") || "missing"}`);
      else actual.splice(index, 1);
    }
    for (const status of actual) added.push(`${name}: ${status}`);
  }
  for (const [name, statuses] of current) if (!previous.has(name)) for (const status of statuses) added.push(`${name}: ${status}`);
  return { changed, added };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [base, head] = process.argv.slice(2);
  if (!base || !head) throw new Error("usage: tap-identities.mjs <base.tap> <head.tap>");
  const comparison = compareTap(fs.readFileSync(base, "utf8"), fs.readFileSync(head, "utf8"));
  for (const change of comparison.changed) console.error(`changed ${change}`);
  for (const name of comparison.added) console.log(`added ${name}`);
  if (comparison.changed.length) process.exitCode = 1;
}
