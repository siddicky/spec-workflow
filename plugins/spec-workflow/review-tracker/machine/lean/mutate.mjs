// Does the comparison notice a broken rule? Each mutation breaks one rule in a copy of the server and must produce a difference.
//   node mutate.mjs [states-N] [tools-N]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const HERE = path.dirname(fileURLToPath(import.meta.url)), TRACKER = path.resolve(HERE, "../.."), PLUGIN = path.dirname(TRACKER);
const [statesN = "6000", toolsN = "400"] = process.argv.slice(2);
const GM = "server/gate-model.mjs", RT = "server/review-tracker.mjs";
// [name, file, from, to, mode]
const M = [
  ["none (control: must find nothing)", null, "", "", "states"],
  ["none (control: must find nothing)", null, "", "", "tools"],
  ["a later report no longer reopens a dismissed defect", GM, "if (at > seq && (i === 0", "if (at > -Infinity && (i === 0", "states"],
  ["an adjudication of the root speaks for a finding merged in later", GM, "(i === 0 || joined < at)", "(i === 0 || true)", "states"],
  ["a report after the fix does not reopen it", GM, "live.filter((r) => r.seq > fix.seq)", "live.filter((r) => r.seq > Infinity)", "states"],
  ["an attestation older than the fix counts", GM, "!authors.includes(a.lane) && num(a.seq) > fix.seq", "!authors.includes(a.lane)", "states"],
  ["the author of the fix may attest it", GM, "!a.superseded && !authors.includes(a.lane)", "!a.superseded", "states"],
  ["a review of a revision declared before the fix confirms it", GM, "r.target_seq > fix.seq", "r.target_seq > -Infinity", "states"],
  ["a dead or abandoned review confirms a fix", GM, "if (r.dead || r.abandoned || r.failed === true) continue;", "", "states"],
  ["an attack lane's review confirms a fix", GM, "if (!VOTING_ROLES.has(l.role)) continue;", "", "states"],
  ["a CRITICAL can be capped", GM, ' || severity === "CRITICAL") return none', ") return none", "states"],
  ["a gate defect can be capped", GM, "if (!live.length || isGateDefect || isStakes", "if (!live.length || isStakes", "states"],
  ["a settlement covers reports it never saw", GM, "keys.includes(reportKey(r))", "true", "states"],
  ["an outside-diff CRITICAL is late", GM, 'severity === "MAJOR" && resolved && scope', "mustFix && resolved && scope", "states"],
  ["one outside-diff report makes the defect outside", GM, 'scoped.every((r) => r.outside) ? "outside_diff"', 'scoped.some((r) => r.outside) ? "outside_diff"', "states"],
  ["the last-cycle release ignores the cap", GM, "&& capCounter(state).n >= state.cycle_cap", "", "states"],
  ["the severity is the first report's, not the highest", GM, "? r.severity : best), null)", "&& best === null ? r.severity : best), null)", "states"],
  ["the gate forgets the uncovered fixes", RT, "if (uncovered.length && h.confirmation)", "if (false)", "states"],
  ["the gate forgets the unadjudicated", RT, "if (h.unadjudicated.length) {", "if (h.unadjudicated.length > 1) {", "states"],
  ["the stale CRITICAL attestation passes", RT, "if (h.stale_critical.includes(d)) unresolved.push", "if (false) unresolved.push", "states"],
  ["a defect is scoped to a variant by its first entry alone", GM, " || d.reports.some((r) => r.live && r.variant_id === state.current_variant)", "", "states"],
  ["the caller's cycle_fixed decides which attestation is stale", GM, "gated && d.fix.recorded === cycle", "gated && d.fix.cycle === cycle", "states"],
  ["a re-report does not say which variant it was made on", RT, '...(state.cycle_scope === "variant" ? { variant_id: state.current_variant } : {}),', "", "tools"],
  ["a re-report is recorded without its stamp", GM, "const rec = { ...report, seq: nextSeq(state) };\n  root.independent_reports", "const rec = { ...report, seq: 0 };\n  root.independent_reports", "tools"],
  ["a review is stamped with the end of the ledger when it returns", RT, "target: lane.task?.target ?? null,\n      returned_at", "target: lane.task?.target ? { ...lane.task.target, seq: state.event_seq } : null,\n      returned_at", "tools"],
  ["a merge drops the merged finding's own reports", RT, "write: () => G.recordMerge(state, f, o) });", 'write: () => G.recordMerge(state, f, o) }); f.severity = "NOTE";', "tools"],
  ["next_cycle does not declare a new review target", RT, "  declareCycleTarget(state); // next_cycle declares it again once the cycle's plan diff is known", "", "tools"],
  ["a re-report aimed at a merged finding stays on it", RT, "const orig = liveFinding(state, params.duplicate_of);", "const orig = state.findings.find((x) => x.id === params.duplicate_of) ?? liveFinding(state, params.duplicate_of);", "tools"],
  ["carried stamps are not moved below the new run", GM, "Number.isFinite(s) ? s + seqShift : s", "s", "tools"],
];
let missed = 0;
for (const [name, file, from, to, mode] of M) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-mutant-"));
  try {
    const rt = path.join(dir, "review-tracker");
    for (const e of fs.readdirSync(PLUGIN)) if (e !== "review-tracker") fs.symlinkSync(path.join(PLUGIN, e), path.join(dir, e));
    fs.mkdirSync(rt);
    for (const e of fs.readdirSync(TRACKER)) if (e !== "server") fs.symlinkSync(path.join(TRACKER, e), path.join(rt, e));
    fs.cpSync(path.join(TRACKER, "server"), path.join(rt, "server"), { recursive: true, filter: (s) => path.basename(s) !== "node_modules" });
    fs.symlinkSync(fs.realpathSync(path.join(TRACKER, "server/node_modules")), path.join(rt, "server/node_modules"));
    if (file) {
      const f = path.join(rt, file), text = fs.readFileSync(f, "utf8");
      if (text.split(from).length !== 2) throw new Error(`${name}: the text to break occurs ${text.split(from).length - 1} times in ${file}`);
      fs.writeFileSync(f, text.replace(from, () => to));
    }
    const r = spawnSync(process.execPath, [path.join(HERE, "compare.mjs"), mode, mode === "states" ? statesN : toolsN, "7", `--server=${rt}`, "--stop=1"], { encoding: "utf8", maxBuffer: 1 << 28 });
    const found = /^DIFFERENCE (.*)/m.exec(r.stdout)?.[1];
    if (!found && r.status !== 0) throw new Error(`${name}: ${r.stderr.slice(0, 800)}`);
    const ok = Boolean(found) === Boolean(file);
    if (!ok) missed++;
    console.log(`${ok ? "ok    " : "MISSED"} ${mode.padEnd(6)} ${name}: ${found ?? "no difference"}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
console.log(`${M.length - 2} mutations, ${missed ? `${missed} wrong verdict(s)` : "all caught; both controls clean"}`);
process.exit(missed ? 1 : 0);
