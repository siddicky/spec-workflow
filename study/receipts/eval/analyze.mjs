#!/usr/bin/env node
// Summarise results/*.jsonl into results/summary.md.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../results"));
const read = (f) => fs.readFileSync(path.join(DIR, f), "utf8").split("\n").flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } });
const runs = read("runs.jsonl"), checks = read("checks.jsonl");
const plan = JSON.parse(fs.readFileSync(path.join(DIR, "plan.json"), "utf8"));

/** One-sided exact (Clopper-Pearson) upper bound for k events in n trials. */
function upper(k, n, alpha = 0.05) {
  if (n === 0 || k >= n) return 1;
  const cdf = (p) => {
    let term = n * Math.log1p(-p), sum = Math.exp(term);
    for (let i = 1; i <= k; i++) { term += Math.log((n - i + 1) / i) + Math.log(p) - Math.log1p(-p); sum += Math.exp(term); }
    return sum;
  };
  let lo = 0, hi = 1;
  for (let i = 0; i < 100; i++) { const m = (lo + hi) / 2; if (cdf(m) > alpha) lo = m; else hi = m; }
  return hi;
}
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0; };
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const pct = (x) => `${(100 * x).toFixed(1)}%`;
const uniq = (xs) => new Set(xs).size;
const count = (xs) => Object.entries(xs.reduce((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);

const plain = runs.filter((r) => r.traced === false);
const traced = runs.filter((r) => r.traced === true);
const dur = new Map();
for (const f of new Set(plain.map((r) => r.file))) dur.set(f, median(plain.filter((r) => r.file === f).map((r) => r.ms)));
const tdur = new Map();
for (const f of new Set(traced.map((r) => r.file))) tdur.set(f, median(traced.filter((r) => r.file === f).map((r) => r.ms)));

const checked = checks.filter((c) => c.status === "checked" && dur.has(c.file));
const accepts = checked.filter((c) => c.valid);
const falseAccepts = accepts.filter((c) => !c.match);
// A mismatch is a flake when repeating either end does not reproduce a stable difference.
const flaky = falseAccepts.filter((c) => c.repeat && (c.repeat.aMatchesReceipt < 3 || c.repeat.dMatchesReceipt > 0));

function row(name, rows) {
  const acc = rows.filter((c) => c.valid);
  const bad = acc.filter((c) => !c.match);
  const total = sum(rows.map((c) => dur.get(c.file)));
  const saved = sum(acc.map((c) => dur.get(c.file)));
  // What a gate would really pay: traced re-runs for invalid ones, plus every check.
  const spent = sum(rows.filter((c) => !c.valid).map((c) => tdur.get(c.file))) + sum(rows.map((c) => c.checkMs));
  return `| ${name} | ${rows.length} | ${uniq(rows.map((c) => c.pair))} | ${uniq(rows.map((c) => c.file))} | ${acc.length} | ${bad.length} | ${acc.length ? pct(upper(bad.length, acc.length)) : "-"} | ${uniq(acc.map((c) => c.file))} (${acc.length ? pct(upper(uniq(bad.map((c) => c.file)), uniq(acc.map((c) => c.file)))) : "-"}) | ${total ? pct(saved / total) : "-"} | ${total ? pct(1 - spent / total) : "-"} |`;
}

const over = runs.filter((r) => r.overheadPair);
const ratios = over.map((o) => o.traced_ms / o.plain_ms);
const noPin = checked.filter((c) => c.policy === "no-pin only");
const files = [...new Set(traced.map((r) => r.file))];
const notReusable = files.filter((f) => traced.some((r) => r.file === f && !r.reusable));
const failingFiles = files.filter((f) => traced.some((r) => r.file === f && !r.ok));
const reasonOf = (r) => r.why[0]?.replace(/(: ).*/, "") ?? "";

const out = [
  `Source head \`${plan.head.slice(0, 10)}\`, seed ${plan.seed}; ${plan.pairs.length} commit pairs planned (${count(plan.pairs.map((p) => p.kind)).map(([k, v]) => `${k} ${v}`).join(", ")}); ${files.length} of ${plan.files.length} test files sampled so far.`,
  "",
  "| stratum | checks | pairs | files | accepted (valid) | false accepts | 95% upper bound, per check | files with an accept (95% bound per file) | test time skipped | net saving incl. tracing and checks |",
  "|---|---|---|---|---|---|---|---|---|---|",
  row("all", checked),
  row("sample A: files drawn from HEAD", checked.filter((c) => !c.sample)),
  row("sample B: older pairs, files drawn per pair", checked.filter((c) => c.sample)),
  row("plugin subtree changed between A and D", checked.filter((c) => c.pluginChanged > 0)),
  row("plugin subtree identical", checked.filter((c) => c.pluginChanged === 0)),
  row("merge pairs (branch head -> merge commit)", checked.filter((c) => c.kind === "merge")),
  row("first-parent pairs (1,2,5,10 ahead)", checked.filter((c) => c.kind !== "merge")),
  row("test file mentions time (static match)", checked.filter((c) => c.timeWords)),
  row("test file does not mention time", checked.filter((c) => !c.timeWords)),
  row("recorded run passed", checked.filter((c) => c.receiptOk)),
  row("recorded run failed", checked.filter((c) => !c.receiptOk)),
  "",
  `- Mismatches: ${falseAccepts.length}, of which ${flaky.length} look flaky on repetition.`,
  ...falseAccepts.map((c) => `  - ${path.basename(c.file)} pair ${c.pair} ${c.a.slice(0, 8)}..${c.d.slice(0, 8)}: A repeats ${c.repeat?.aMatchesReceipt}/3, D matches receipt ${c.repeat?.dMatchesReceipt}/3`),
  `- Without the lockfile pin (${noPin.length} extra accepts, each re-run): ${noPin.filter((c) => !c.match).length} mismatches.`,
  `- Pairs where no test file existed at both ends are absent from the table. ${checks.filter((c) => c.status === "test file absent at one end").length} (pair, file) combinations skipped for that reason; ${checks.filter((c) => c.status === "harness error").length} harness errors; ${checks.filter((c) => c.status === "gave up after repeated timeouts").length} skipped after a file timed out twice (${[...new Set(checks.filter((c) => c.status === "gave up after repeated timeouts").map((c) => path.basename(c.file)))].join(", ") || "none"}).`,
  `- Tracing overhead, ${over.length} back-to-back runs: median ratio ${median(ratios).toFixed(2)}, total-time ratio ${(sum(over.map((o) => o.traced_ms)) / sum(over.map((o) => o.plain_ms))).toFixed(2)}, max ${Math.max(0, ...ratios).toFixed(2)}. Traced and untraced outcome differed in ${over.filter((o) => !o.sameOutcome).length}.`,
  `- Check time: median ${median(checked.map((c) => c.checkMs))} ms.`,
  `- Files never reusable (at any recorded commit): ${notReusable.length} of ${files.length} had at least one refused receipt.`,
  ...count(traced.filter((r) => !r.reusable).map(reasonOf)).map(([k, v]) => `  - ${k}: ${v} receipts, ${uniq(traced.filter((r) => !r.reusable && reasonOf(r) === k).map((r) => r.file))} files`),
  ...notReusable.map((f) => `  - ${path.basename(f)}: ${traced.find((r) => r.file === f && !r.reusable).why[0].replace(/\/tmp\/\S*\/rcpt-\w+/, "<sandbox>")}`),
  `- Files with a failing recorded run inside the sandbox: ${failingFiles.length}${failingFiles.length ? ` (${failingFiles.map((f) => path.basename(f)).join(", ")})` : ""}.`,
  "",
  "Why invalid (first difference):",
  "",
  ...count(checked.filter((c) => !c.valid).map((c) => c.kinds.join("+") || c.reason.split(":")[0])).map(([k, v]) => `- ${k}: ${v}`),
  "",
  "Most frequent first differing path:",
  "",
  ...count(checked.filter((c) => !c.valid && c.path).map((c) => c.path)).slice(0, 8).map(([k, v]) => `- \`${k}\`: ${v}`),
];
if (fs.existsSync(path.join(DIR, "scramble.jsonl"))) {
  const s = read("scramble.jsonl"), acc = s.filter((x) => x.valid), bad = acc.filter((x) => !x.match);
  out.push("", "Scrambled-tree stress (every file the receipt did not record replaced by garbage, one receipt per test file):", "",
    `- ${s.length} receipts, ${acc.length} accepted by the checker, ${bad.length} false accepts, 95% upper bound ${pct(upper(bad.length, acc.length))}. Median files replaced: ${median(s.map((x) => x.replaced))}, kept: ${median(s.map((x) => x.kept))}.`,
    ...bad.map((x) => `  - ${path.basename(x.file)} at ${x.a.slice(0, 8)}${x.timedOut ? " (timed out)" : ""}`));
}
fs.writeFileSync(path.join(DIR, "summary.md"), out.join("\n") + "\n");
console.log(out.join("\n"));
