#!/usr/bin/env node
// Did any agent outside the sealed author group see confirmatory content? exposure-audit.mjs <corpus dir> <transcripts dir> <sealed transcript file or dir>...
// Looks for long lines of every spec, plan, evaluator and control in every other transcript. Prints counts and ids only, never content.
import fs from "node:fs";
import path from "node:path";
const [corpus, logs, ...sealedPaths] = process.argv.slice(2).map((p) => path.resolve(p));
const isSealed = (f) => sealedPaths.some((p) => f.startsWith(p));
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const kit = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const known = ["scenarios", "kit", "lib"].flatMap((d) => walk(path.join(kit, d))).concat([path.join(kit, "AUTHORING.md")]).map((f) => fs.readFileSync(f, "utf8")).join("\n"); // boilerplate shared with public scenarios proves nothing
const needles = new Map(); // line -> {id, born}: a line another transcript held before the scenario file existed went the other way and proves no exposure
for (const id of fs.readdirSync(corpus)) for (const f of walk(path.join(corpus, id))) { const born = fs.statSync(path.join(corpus, id)).birthtimeMs; for (const l of fs.readFileSync(f, "utf8").split("\n")) {
  const t = l.trim(); if (t.length < 60 || known.includes(t)) continue;
  needles.set(JSON.stringify(t.slice(0, 160)).slice(1, -1).replaceAll("\\", ""), { id, born });
} }
const all = walk(logs), sealedText = all.filter(isSealed).map((f) => fs.readFileSync(f, "utf8")).join("\n");
// long tool outputs are spilled into a shared directory: a spilled file belongs to the sealed group when a sealed transcript names it as its own output
const files = all.filter((f) => !isSealed(f) && /\.(jsonl|json|txt|output)$/.test(f) && !(f.includes("/tool-results/") && sealedText.includes(path.basename(f))));
const spilled = all.filter((f) => f.includes("/tool-results/") && !files.includes(f)).length;
const hits = [], earlier = new Set();
const texts = files.map((f) => { const raw = fs.readFileSync(f, "utf8"); return { f, flat: raw.replaceAll("\\", ""), rows: f.endsWith(".jsonl") ? raw.split("\n") : null }; });
for (const [n, { id, born }] of needles) {
  const found = texts.filter((t) => t.flat.includes(n)); if (!found.length) continue;
  const first = Math.min(...found.flatMap((t) => (t.rows ?? []).filter((r) => r.replaceAll("\\", "").includes(n)).map((r) => Date.parse(JSON.parse(r).timestamp ?? "") || Infinity)));
  if (first < born) { earlier.add(n); continue; }
  hits.push({ scenario: id, files: found.map((t) => path.relative(logs, t.f)) });
}
console.log(JSON.stringify({ scenarios: new Set([...needles.values()].map((x) => x.id)).size, lines_searched: needles.size, transcripts: files.length, spilled_outputs_of_the_sealed_group: spilled, lines_written_elsewhere_first: earlier.size, exposed: hits }, null, 1));
