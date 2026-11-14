#!/usr/bin/env node
// Run the held-out cases against one implementation file; print {total, passed, failed: [{id, ac, name, error}]}.
// usage: node run-hidden.mjs <path to intervals.mjs>
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cases } from "./cases.mjs";

const file = path.resolve(process.argv[2] ?? "");
let api;
let loadError = null;
try {
  api = { ...(await import(pathToFileURL(file).href)) };
} catch (err) {
  loadError = String(err?.message ?? err);
}
const failed = [];
for (const c of cases) {
  try {
    if (loadError) throw new Error(`module did not load: ${loadError}`);
    c.run(api);
  } catch (err) {
    failed.push({ id: c.id, ac: c.ac, name: c.name, error: String(err?.message ?? err).split("\n")[0].slice(0, 200) });
  }
}
process.stdout.write(JSON.stringify({ total: cases.length, passed: cases.length - failed.length, failed }) + "\n");
