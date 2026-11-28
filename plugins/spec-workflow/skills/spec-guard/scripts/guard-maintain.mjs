#!/usr/bin/env node
// guard-maintain.mjs: keep recorded guards honest after the code moves on.
//
// Usage:
//   node guard-maintain.mjs drift <specs-dir> <slug> <tracker-file> [--write]
//       Per recorded guard: `current`, or `stale` with why (a covered file changed or is gone, a covered symbol is no
//       longer in its file, the model directory changed). For a stale guard it prints the diff command to read and every
//       other tracked file that names a covered symbol (a new caller or writer outside the covered files), so the operator
//       can tell model drift from a real change. --write marks each stale guard in the manifest (status stale, the earlier
//       result kept as last_verified, the synced revisions not advanced), its section in <slug>.guards.md, and its
//       Status cell (`guard stale <date>`).
//       Exit 0 when every guard is current, 2 when any is stale (or on a usage error).
//   node guard-maintain.mjs check <specs-dir> <slug> <tracker-file>
//       drift --write, then guard-record.mjs --recheck on every guard that has not drifted. One summary line per guard.
//       Exit 0 when every guard is current and holds; 1 when any is violated; 2 when any is stale or not checked.
// Never advances a synced revision itself: only a re-record (guard-record.mjs) that ends in pass or failed does.
// Environment: the runner's (TLC_CMD, TLA2TOOLS_JAR, TLC_FORCE_CONTAINER, TLC_IMAGE, TMPDIR), passed to guard-record.mjs.
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as G from "../../../review-tracker/server/guards.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RECORD = path.join(HERE, "guard-record.mjs");
const USAGE = "usage: guard-maintain.mjs drift <specs> <slug> <tracker-file> [--write] | check <specs> <slug> <tracker-file>";

function die(msg) {
  console.error(`guard-maintain: ${msg}`);
  process.exit(2);
}

function setup(specs, slug, trackerFile) {
  if (!specs || !slug || !trackerFile) die(USAGE);
  let run;
  let doc;
  try {
    run = G.trackerRun(trackerFile, slug);
    doc = G.readManifest(specs, slug);
  } catch (err) {
    die(err.message);
  }
  if (!doc.guards.length) die(`no guards recorded for ${slug} (${G.manifestPath(specs, slug)})`);
  return { roots: G.repoRoots(run, trackerFile, specs), doc };
}

// what to read for a stale guard: the diff of its covered files and the other files naming its symbols
function detail(g, roots) {
  const out = [];
  for (const [alias, sha] of Object.entries(g.synchronized_revisions ?? {})) {
    const root = roots[alias];
    if (!root) continue;
    const paths = (g.coverage ?? []).filter((c) => (c.repo ?? G.SOLO) === alias).map((c) => c.path);
    out.push(`  read: git -C ${root} diff ${sha}..HEAD -- ${paths.join(" ")}`);
    const all = G.changedFiles(root, sha);
    if (all) {
      const others = all.filter((f) => !paths.includes(f));
      if (others.length) out.push(`  also changed since ${sha.slice(0, 12)}: ${others.slice(0, 12).join(", ")}${others.length > 12 ? `, ... (${others.length} files)` : ""}`);
    }
    for (const c of (g.coverage ?? []).filter((x) => (x.repo ?? G.SOLO) === alias)) {
      for (const sym of c.symbols ?? []) {
        const elsewhere = G.filesNaming(root, sym).filter((f) => !paths.includes(f));
        if (elsewhere.length) out.push(`  ${sym} is also named in: ${elsewhere.slice(0, 12).join(", ")}${elsewhere.length > 12 ? `, ... (${elsewhere.length} files)` : ""}`);
      }
    }
  }
  return out;
}

function markStale(specs, slug, g, reasons) {
  const reason = `drift: ${reasons.join("; ")}`;
  if (g.status === "stale" && g.stale_reason === reason) return g;
  const stale = {
    ...g,
    status: "stale",
    date: G.today(),
    checked_at: new Date().toISOString(),
    stale_reason: reason,
    last_verified: g.last_verified ?? (g.status === "model_checked" || g.status === "violated" ? { status: g.status, date: g.date, checked_at: g.checked_at, synchronized_revisions: g.synchronized_revisions } : undefined),
  };
  G.updateManifest(specs, slug, (doc) => G.putGuard(doc, stale));
  G.writeSection(specs, slug, stale);
  G.setStatus(specs, slug, g.known_issue, G.statusCell(stale));
  return stale;
}

function drift(specs, slug, trackerFile, write) {
  const { roots, doc } = setup(specs, slug, trackerFile);
  const results = [];
  for (const g of doc.guards) {
    const d = G.drift(g, { roots, specsDir: specs });
    if (!d.stale && g.status === "stale") {
      // the code and the model are as recorded, but the guard is still stale (its last check was blocked): check re-runs it
      console.log(`${g.known_issue} stale (${g.stale_reason ?? "recorded stale"}); the code and the model are unchanged, check re-runs it`);
      results.push({ g, stale: false, recorded_stale: true });
      continue;
    }
    if (!d.stale) {
      console.log(`${g.known_issue} current (${g.status} ${g.date}): ${g.property}`);
      results.push({ g, stale: false });
      continue;
    }
    console.log(`${g.known_issue} stale: ${d.reasons.join("; ")}`);
    for (const l of detail(g, roots)) console.log(l);
    if (write) markStale(specs, slug, g, d.reasons);
    results.push({ g, stale: true });
  }
  return results;
}

const [cmd, specs, slug, trackerFile, ...rest] = process.argv.slice(2);
if (cmd === "drift") {
  if (rest.some((a) => a !== "--write")) die(USAGE);
  const results = drift(specs, slug, trackerFile, rest.includes("--write"));
  process.exitCode = results.some((r) => r.stale || r.recorded_stale) ? 2 : 0;
} else if (cmd === "check") {
  if (rest.length) die(USAGE);
  const results = drift(specs, slug, trackerFile, true);
  let worst = 0;
  const lines = [];
  for (const { g, stale } of results) {
    if (stale) {
      lines.push(`${g.known_issue}: stale (re-record after updating the model: /spec-guard ${slug} --maintain)`);
      worst = Math.max(worst, 2);
      continue;
    }
    const r = spawnSync(process.execPath, [RECORD, "--recheck", specs, slug, g.known_issue, path.resolve(specs, g.model_dir), trackerFile, g.fix_slug ?? `${slug}-ki-${g.known_issue.slice(3)}`], {
      encoding: "utf8",
      env: process.env,
    });
    const said = (r.stdout || r.stderr || "").trim().split("\n").pop();
    const rank = r.status === 0 ? 0 : r.status === 1 ? 3 : 2;
    lines.push(`${g.known_issue}: ${r.status === 0 ? "holds" : r.status === 1 ? "VIOLATED" : r.status === 2 ? "not checked" : "refused"}: ${said}`);
    worst = Math.max(worst, rank);
  }
  console.log("");
  for (const l of lines) console.log(l);
  process.exitCode = worst === 3 ? 1 : worst;
} else die(USAGE);
