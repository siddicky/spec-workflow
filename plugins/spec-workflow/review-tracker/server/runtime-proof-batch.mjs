// runtime-proof-batch.mjs — file-level memoization and runner batching for OrbStack runtime claim checks.
//
// In a wave merge, dozens of claims often name overlapping subsets of the same Encore/Vitest or PHP test files
// on one immutable merged revision. This module decomposes structured or recognized shell-chained claim checks
// into atomic file steps, batches distinct Vitest/Encore files into a single runner process per service with
// strict per-file JSON report verification (falling back to solo execution if a batch fails or omits a file),
// memoizes each distinct file result per (deployment fingerprint, service, cwd, step), and lets every claim
// emit its own revision-bound E-* receipt pointing to the executed run(s).
//
// Proof integrity invariants:
//   - Zero-test, missing-file, or failing runs never pass and are never cached as passing.
//   - Every file path is validated strictly (no "..", no shell metacharacters).
//   - Unrecognized shell logic, artifact_path checks, non-verified verdicts, and baseline-delta checks
//     return null from parseDecomposableCheck() and run through the ordinary container exec path untouched.
import crypto from "node:crypto";
import path from "node:path";

export const STRUCTURED_RUNNERS = ["encore-vitest", "vitest", "php-assert"];
const SAFE_PATH_RE = /^[A-Za-z0-9._/@-]+$/;
const SAFE_CWD_RE = /^\/[A-Za-z0-9._/@-]+$/;
const SAFE_TMP_RE = /^\/tmp\/[A-Za-z0-9._-]+$/;
const PHP_ASSERT_RE = /^[1-9][0-9]* assertions, 0 failures$/m;
export const JSON_BEGIN = "__SR_VITEST_JSON_BEGIN__";
export const JSON_END = "__SR_VITEST_JSON_END__";

export function isSafeRelPath(p) {
  if (typeof p !== "string" || !p || p.length > 500 || !SAFE_PATH_RE.test(p)) return false;
  const parts = p.split("/");
  return !parts.includes("..") && !parts.includes("") || (p.startsWith("/") && !parts.includes(".."));
}

function isSafeNonEmptyFile(p) {
  if (typeof p !== "string" || !p || p.length > 500 || !SAFE_PATH_RE.test(p)) return false;
  if (p.startsWith("-")) return false;
  const parts = p.split("/");
  return !parts.includes("..");
}

function unquoteShell(s) {
  const t = s.trim();
  if (t.length >= 2 && ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"')))) {
    return t.slice(1, -1);
  }
  return t;
}

function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// Default argv synthesis when a structured runtime check specifies { runner, files } without raw argv.
export function synthesizeCheckArgv(def) {
  if (Array.isArray(def?.argv) && def.argv.length) return def.argv;
  if (!def || !STRUCTURED_RUNNERS.includes(def.runner) || !Array.isArray(def.files) || !def.files.length) return null;
  const cwd = def.cwd || (def.runner === "php-assert" ? "/repo" : "/app");
  const expected = def.expected || "passed";
  if (def.runner === "encore-vitest") {
    return ["sh", "-c", `cd ${shq(cwd)} && CI=true encore test ${def.files.map(shq).join(" ")} && echo ${shq(expected)}`];
  }
  if (def.runner === "vitest") {
    const cmd = def.prefix
      ? `npm --prefix ${shq(def.prefix)} test -- ${def.files.map(shq).join(" ")}`
      : `npx vitest run ${def.files.map(shq).join(" ")}`;
    return ["sh", "-c", `cd ${shq(cwd)} && ${cmd} && echo ${shq(expected)}`];
  }
  if (def.runner === "php-assert") {
    const parts = def.files.map((f) => `php ${shq(f)}`);
    return ["sh", "-c", `cd ${shq(cwd)} && ${parts.join(" && ")} && echo ${shq(expected)}`];
  }
  return null;
}

// Validate optional structured check fields ({ runner, files, cwd?, prefix? }). Returns error string or null.
export function structuredCheckProblem(def) {
  if (!def || (def.runner === undefined && def.files === undefined)) return null;
  if (!STRUCTURED_RUNNERS.includes(def.runner)) return `runner must be one of ${STRUCTURED_RUNNERS.join(", ")}`;
  if (!Array.isArray(def.files) || !def.files.length || !def.files.every(isSafeNonEmptyFile))
    return "files must be a non-empty array of safe test file paths";
  if (def.cwd !== undefined && (typeof def.cwd !== "string" || !SAFE_CWD_RE.test(def.cwd) || def.cwd.split("/").includes("..")))
    return "cwd must be an absolute path without '..'";
  if (def.prefix !== undefined && (typeof def.prefix !== "string" || !isSafeNonEmptyFile(def.prefix)))
    return "prefix must be a safe relative directory path";
  return null;
}

// Parse a check into atomic memoizable steps, or return null to run it verbatim through store.check.
// Returns { steps: [{ kind, cwd, prefix?, file }], source: "structured" | "parsed" } | null.
export function parseDecomposableCheck(check) {
  if (!check || typeof check !== "object") return null;
  if (check.artifact_path) return null;
  if (check.verdict && check.verdict !== "verified") return null;
  if (check.strategy === "baseline-delta") return null;

  // Path A: explicit structured check ({ runner, files, cwd?, prefix? })
  if (check.runner !== undefined || check.files !== undefined) {
    if (structuredCheckProblem(check)) return null;
    const cwd = check.cwd || (check.runner === "php-assert" ? "/repo" : "/app");
    const prefix = check.prefix || null;
    const steps = check.files.map((file) => ({
      kind: check.runner,
      cwd,
      ...(prefix ? { prefix } : {}),
      file,
    }));
    return { steps, source: "structured" };
  }

  // Path B: strict recognizer for existing sh -c test-file chains
  const argv = check.argv;
  if (!Array.isArray(argv) || argv.length !== 3 || (argv[0] !== "sh" && argv[0] !== "/bin/sh") || argv[1] !== "-c") return null;
  const cmd = argv[2];
  if (typeof cmd !== "string" || !cmd.trim() || typeof check.expected !== "string" || !check.expected.trim()) return null;

  // Pattern 1: Encore/Vitest helper chain
  // cd /app;t(){ rm -f /tmp/r.json;CI=true encore test $1 --reporter=json --outputFile=/tmp/r.json>/tmp/l 2>&1;node -e 'r=require(process.argv[1]);process.exit(r.numTotalTests>0&&r.numTotalTests==r.numPassedTests?0:1)' /tmp/r.json;};[c(){ ... };]<chain>&&echo <expected>
  const encoreHeadRe = /^cd\s+(\/[A-Za-z0-9._/@-]+)\s*;\s*t\(\)\{\s*rm -f (\/tmp\/[A-Za-z0-9._-]+)\s*;\s*CI=true encore test \$1 --reporter=json --outputFile=\2\s*>\/tmp\/[A-Za-z0-9._-]+ 2>&1\s*;\s*node -e 'r=require\(process\.argv\[1\]\);process\.exit\(r\.numTotalTests>0&&r\.numTotalTests==r\.numPassedTests\?0:1\)' \2\s*;?\s*\}\s*;\s*(.*)$/s;
  const mEncore = encoreHeadRe.exec(cmd.trim());
  if (mEncore) {
    const cwd = mEncore[1];
    if (!SAFE_CWD_RE.test(cwd) || cwd.split("/").includes("..")) return null;
    let rest = mEncore[3].trim();
    let cPrefix = null;
    const cDefRe = /^c\(\)\{\s*rm -f (\/tmp\/[A-Za-z0-9._-]+)\s*;\s*npm --prefix ([A-Za-z0-9._/@-]+) test -- \$1 --reporter=json --outputFile=\1\s*>\/tmp\/[A-Za-z0-9._-]+ 2>&1\s*;\s*node -e 'r=require\(process\.argv\[1\]\);process\.exit\(r\.numTotalTests>0&&r\.numTotalTests==r\.numPassedTests\?0:1\)' \1\s*;?\s*\}\s*;\s*(.*)$/s;
    const mC = cDefRe.exec(rest);
    if (mC) {
      if (!isSafeNonEmptyFile(mC[2])) return null;
      cPrefix = mC[2];
      rest = mC[3].trim();
    }
    // Reject any shell meta outside && chains
    if (/[;|$`()\n\r]/.test(rest)) return null;
    const parts = rest.split(/\s*&&\s*/).map((s) => s.trim()).filter(Boolean);
    if (parts.length < 2) return null;
    const last = parts.pop();
    const echoMatch = /^echo\s+(.+)$/.exec(last);
    if (!echoMatch || unquoteShell(echoMatch[1]) !== check.expected) return null;
    const steps = [];
    for (const part of parts) {
      let m;
      if ((m = /^t\s+([A-Za-z0-9._/@-]+)$/.exec(part))) {
        if (!isSafeNonEmptyFile(m[1])) return null;
        steps.push({ kind: "encore-vitest", cwd, file: m[1] });
      } else if (cPrefix && (m = /^c\s+([A-Za-z0-9._/@-]+)$/.exec(part))) {
        if (!isSafeNonEmptyFile(m[1])) return null;
        steps.push({ kind: "vitest", cwd, prefix: cPrefix, file: m[1] });
      } else if ((m = /^bash\s+([A-Za-z0-9._/@-]+)\s*>(\/tmp\/[A-Za-z0-9._-]+)\s+2>&1$/.exec(part))) {
        if (!isSafeNonEmptyFile(m[1]) || !SAFE_TMP_RE.test(m[2])) return null;
        steps.push({ kind: "bash-script", cwd, file: m[1] });
      } else {
        return null;
      }
    }
    return steps.length ? { steps, source: "parsed" } : null;
  }

  // Pattern 2: PHP assertion chain
  // cd /repo && php <script> >/tmp/p.log 2>&1 && grep -Eq '^[1-9][0-9]* assertions, 0 failures$' /tmp/p.log && ... && echo '<expected>'
  const phpHeadRe = /^cd\s+(\/[A-Za-z0-9._/@-]+)\s*&&\s*(.*)$/s;
  const mPhp = phpHeadRe.exec(cmd.trim());
  if (mPhp) {
    const cwd = mPhp[1];
    if (!SAFE_CWD_RE.test(cwd) || cwd.split("/").includes("..")) return null;
    const rest = mPhp[2].trim();
    if (/[;|`()\n\r]/.test(rest)) return null;
    const parts = rest.split(/\s*&&\s*/).map((s) => s.trim()).filter(Boolean);
    if (parts.length < 3) return null;
    const last = parts.pop();
    const echoMatch = /^echo\s+(.+)$/.exec(last);
    if (!echoMatch || unquoteShell(echoMatch[1]) !== check.expected) return null;
    if (parts.length % 2 !== 0) return null;
    const steps = [];
    for (let i = 0; i < parts.length; i += 2) {
      const mRun = /^php\s+([A-Za-z0-9._/@-]+)\s*>(\/tmp\/[A-Za-z0-9._-]+)\s+2>&1$/.exec(parts[i]);
      const mGrep = /^grep -Eq '\^\[1-9\]\[0-9\]\* assertions, 0 failures\$'\s+(\/tmp\/[A-Za-z0-9._-]+)$/.exec(parts[i + 1]);
      if (!mRun || !mGrep || mRun[2] !== mGrep[1] || !isSafeNonEmptyFile(mRun[1])) return null;
      steps.push({ kind: "php-assert", cwd, file: mRun[1] });
    }
    return steps.length ? { steps, source: "parsed" } : null;
  }

  return null;
}

export function stepCacheKey(fingerprint, service, step) {
  return JSON.stringify([fingerprint, service, step.kind, step.cwd, step.prefix ?? null, step.file]);
}

export function deploymentFingerprint(info, images) {
  const imageVector = Object.entries(images).sort(([a], [b]) => a.localeCompare(b));
  if (!imageVector.length || imageVector.some(([, v]) => !v.image)) return null;
  return JSON.stringify([info.target, info.source, info.recipe_digest, info.environment_sha256, imageVector]);
}

// Extract Vitest JSON object emitted between JSON_BEGIN and JSON_END markers (or raw JSON stdout fallback).
export function extractVitestJson(stdout) {
  const text = String(stdout ?? "");
  const start = text.lastIndexOf(JSON_BEGIN);
  const end = start >= 0 ? text.indexOf(JSON_END, start + JSON_BEGIN.length) : -1;
  const candidate = start >= 0 && end > start ? text.slice(start + JSON_BEGIN.length, end).trim() : text.trim();
  if (!candidate) return null;
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

// Strictly verify per-file outcomes from a Vitest JSON report.
// Exactly the requested files must appear in report.testResults (no missing files and no unexpected extra files),
// and each requested file must have >0 assertions, >0 passed, 0 failed, and suite status "passed".
export function verifyVitestJsonReport(report, baseDir, requestedFiles) {
  const passed = new Map();
  const failed = new Map();
  const missing = [];
  const unexpected = [];
  if (!report || typeof report !== "object" || !Array.isArray(report.testResults)) {
    return { passed, failed, missing: [...requestedFiles], unexpected };
  }
  const norm = (p) => path.posix.normalize(path.posix.isAbsolute(p) ? p : path.posix.join(baseDir, p));
  const wantedSet = new Set(requestedFiles.map(norm));
  const byPath = new Map();
  for (const entry of report.testResults) {
    if (!entry || typeof entry.name !== "string") continue;
    const normalized = norm(entry.name);
    if (!wantedSet.has(normalized)) {
      unexpected.push(normalized);
      continue;
    }
    byPath.set(normalized, entry);
  }
  if (unexpected.length > 0) {
    const preview = unexpected.slice(0, 5).join(", ") + (unexpected.length > 5 ? ` (+${unexpected.length - 5} more)` : "");
    const reason = `unexpected test file(s) ran outside requested set: ${preview}`;
    for (const file of requestedFiles) failed.set(file, `${file}: ${reason}`);
    return { passed, failed, missing, unexpected };
  }
  for (const file of requestedFiles) {
    const wanted = norm(file);
    const entry = byPath.get(wanted);
    if (!entry) {
      missing.push(file);
      continue;
    }
    const assertions = Array.isArray(entry.assertionResults) ? entry.assertionResults : [];
    const totalCount = assertions.length;
    const passedCount = assertions.filter((a) => a?.status === "passed").length;
    const failedCount = assertions.filter((a) => a?.status === "failed").length;
    const durationMs = typeof entry.endTime === "number" && typeof entry.startTime === "number"
      ? Math.max(0, Math.round(entry.endTime - entry.startTime))
      : null;
    if (totalCount === 0) {
      failed.set(file, `${file}: runner reported 0 tests`);
    } else if (failedCount > 0) {
      failed.set(file, `${file}: ${failedCount} of ${totalCount} test(s) failed`);
    } else if (entry.status !== "passed" || passedCount === 0) {
      failed.set(file, `${file}: suite status ${entry.status ?? "unknown"} (${passedCount}/${totalCount} passed)`);
    } else {
      passed.set(file, { passedCount, totalCount, durationMs });
    }
  }
  return { passed, failed, missing, unexpected };
}

// Build container argv to run a Vitest/Encore batch (or single file) and print its JSON report cleanly.
export function buildVitestRunnerArgv({ kind, cwd, prefix = null, files }) {
  const id = crypto.randomBytes(6).toString("hex");
  const report = `/tmp/sr-vt-${id}.json`;
  const log = `/tmp/sr-vt-${id}.log`;
  const quotedFiles = files.map(shq).join(" ");
  let runCmd;
  if (kind === "encore-vitest") {
    // Pass files directly as positional filters WITHOUT `--`: `encore test` invokes `npm test -- <args>`,
    // so adding `--` here produces `vitest run -- <files>` which makes Vitest ignore all file filters
    // and run the entire repository test suite.
    runCmd = `CI=true encore test ${quotedFiles} --reporter=json --outputFile=${report}`;
  } else if (prefix) {
    runCmd = `npm --prefix ${shq(prefix)} test -- ${quotedFiles} --reporter=json --outputFile=${report}`;
  } else {
    runCmd = `npx vitest run ${quotedFiles} --reporter=json --outputFile=${report}`;
  }
  // Compact the JSON report before printing so large multi-file batches stay well under the 512 KB exec buffer
  // while keeping every testResults[i].name (so unexpected files are always detected) and per-assertion statuses.
  const emitReport = `node -e 'const r=require(process.argv[1]);process.stdout.write(JSON.stringify({numTotalTests:r.numTotalTests,numPassedTests:r.numPassedTests,numFailedTests:r.numFailedTests,testResults:(r.testResults||[]).map(t=>({name:t.name,status:t.status,startTime:t.startTime,endTime:t.endTime,assertionResults:(t.assertionResults||[]).map(a=>({status:a.status}))}))}))' ${report} 2>/dev/null || cat ${report}`;
  const script = [
    `cd ${shq(cwd)}`,
    `rm -f ${report} ${log}`,
    `${runCmd} >${log} 2>&1; rc=$?`,
    `if [ -s ${report} ]; then printf '\\n${JSON_BEGIN}\\n'; ${emitReport}; printf '\\n${JSON_END}\\n'; else cat ${log}; fi`,
    `rm -f ${report} ${log}`,
    `exit $rc`,
  ].join("; ");
  return ["sh", "-c", script];
}

export function buildPhpAssertArgv({ cwd, file }) {
  const id = crypto.randomBytes(6).toString("hex");
  const log = `/tmp/sr-php-${id}.log`;
  const script = `cd ${shq(cwd)} && rm -f ${log}; php ${shq(file)} >${log} 2>&1; rc=$?; cat ${log}; rm -f ${log}; exit $rc`;
  return ["sh", "-c", script];
}

export function buildBashScriptArgv({ cwd, file }) {
  return ["sh", "-c", `cd ${shq(cwd)} && bash ${shq(file)}`];
}

export function verifyPhpAssertOutput(stdout, stderr, exitCode) {
  if (exitCode !== 0) return { ok: false, reason: `php exited ${exitCode}` };
  const combined = `${stdout ?? ""}\n${stderr ?? ""}`;
  if (!PHP_ASSERT_RE.test(combined)) return { ok: false, reason: "expected php assertion summary absent or 0 assertions" };
  return { ok: true };
}

// Run items with a bounded concurrency limit, preserving order.
export async function runWithLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const n = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}

// Pre-execute all distinct decomposable file steps for one service on a ready deployment.
// Populates `batch.fileResults` (Map<stepCacheKey, FileResult>) and returns timing/stats summary.
//
// `execInService(argv, timeoutSec)` -> Promise<{ stdout, stderr, exitCode, killed, durationMs }>
// `writeBatchReceipt(meta)` -> string (evidence_id of the backing execution receipt, or generated id)
export async function prewarmServiceSteps({
  service,
  fingerprint,
  steps,
  timeoutSec = 300,
  phpConcurrency = 2,
  batch,
  execInService,
}) {
  if (!batch.fileResults) batch.fileResults = new Map();
  const seen = new Set();
  const todo = [];
  for (const step of steps) {
    const k = stepCacheKey(fingerprint, service, step);
    if (batch.fileResults.has(k) || seen.has(k)) continue;
    seen.add(k);
    todo.push({ step, key: k });
  }
  if (!todo.length) return { executed: 0, batched: 0, solo: 0 };

  const stats = { executed: 0, batched: 0, solo: 0 };

  // Group encore-vitest and vitest steps by (kind, cwd, prefix) for runner batching
  const vitestGroups = new Map();
  const phpSteps = [];
  const bashSteps = [];
  for (const item of todo) {
    const { step } = item;
    if (step.kind === "encore-vitest" || step.kind === "vitest") {
      const gk = JSON.stringify([step.kind, step.cwd, step.prefix ?? null]);
      if (!vitestGroups.has(gk)) vitestGroups.set(gk, { kind: step.kind, cwd: step.cwd, prefix: step.prefix ?? null, items: [] });
      vitestGroups.get(gk).items.push(item);
    } else if (step.kind === "php-assert") {
      phpSteps.push(item);
    } else if (step.kind === "bash-script") {
      bashSteps.push(item);
    }
  }

  // 1. Run each Vitest/Encore group (serial per group: Encore shares local test DBs)
  for (const group of vitestGroups.values()) {
    const baseDir = group.prefix ? path.posix.join(group.cwd, group.prefix) : group.cwd;
    let remaining = group.items;

    // Try a single batched runner process when >= 2 distinct files exist
    if (remaining.length >= 2) {
      const batchId = "E-" + crypto.randomBytes(16).toString("hex");
      const files = remaining.map((x) => x.step.file);
      const argv = buildVitestRunnerArgv({ kind: group.kind, cwd: group.cwd, prefix: group.prefix, files, batched: true });
      const batchTimeout = Math.min(Math.max(timeoutSec, files.length * 30), 900);
      const run = await execInService(argv, batchTimeout);
      stats.executed++;
      stats.batched++;
      const report = extractVitestJson(run.stdout);
      const verified = verifyVitestJsonReport(report, baseDir, files);
      if (verified.unexpected.length > 0) {
        // Fail fast: the runner ignored file filters and executed unrequested files; do not fall back to N solo runs.
        for (const item of remaining) {
          batch.fileResults.set(item.key, {
            ok: false,
            evidenceId: batchId,
            exitCode: run.exitCode ?? 1,
            reason: verified.failed.get(item.step.file) ?? `${item.step.file}: unexpected test files ran`,
            wallMs: run.durationMs,
            batched: true,
          });
        }
        remaining = [];
      } else {
        const nextRemaining = [];
        for (const item of remaining) {
          const hit = verified.passed.get(item.step.file);
          if (hit && run.exitCode === 0) {
            batch.fileResults.set(item.key, {
              ok: true,
              evidenceId: batchId,
              exitCode: 0,
              passedCount: hit.passedCount,
              totalCount: hit.totalCount,
              durationMs: hit.durationMs,
              wallMs: run.durationMs,
              batched: true,
              batchSize: files.length,
            });
          } else {
            // Any missing file, failed file, or non-zero batch exit falls back to solo verification
            // so we get clean per-file proof and never silently accept an incomplete batch.
            nextRemaining.push(item);
          }
        }
        remaining = nextRemaining;
      }
    }

    // Solo run for any single-file group or batch fallback files (strictly serial for Encore)
    for (const item of remaining) {
      const soloId = "E-" + crypto.randomBytes(16).toString("hex");
      const argv = buildVitestRunnerArgv({ kind: group.kind, cwd: group.cwd, prefix: group.prefix, files: [item.step.file], batched: false });
      const run = await execInService(argv, timeoutSec);
      stats.executed++;
      stats.solo++;
      const report = extractVitestJson(run.stdout);
      const verified = verifyVitestJsonReport(report, baseDir, [item.step.file]);
      const hit = verified.passed.get(item.step.file);
      if (run.exitCode === 0 && hit) {
        batch.fileResults.set(item.key, {
          ok: true,
          evidenceId: soloId,
          exitCode: 0,
          passedCount: hit.passedCount,
          totalCount: hit.totalCount,
          durationMs: hit.durationMs,
          wallMs: run.durationMs,
          batched: false,
          batchSize: 1,
        });
      } else {
        const reason = run.killed
          ? `${item.step.file}: check exceeded its time or output limit`
          : verified.failed.get(item.step.file)
            ?? (verified.missing.length ? `${item.step.file}: missing from vitest JSON report (exit ${run.exitCode ?? "unknown"})` : `${item.step.file}: runner exited ${run.exitCode ?? "unknown"}`);
        batch.fileResults.set(item.key, {
          ok: false,
          evidenceId: soloId,
          exitCode: run.exitCode,
          reason,
          wallMs: run.durationMs,
          batched: false,
        });
      }
    }
  }

  // 2. Run distinct bash-script selftests serially
  for (const item of bashSteps) {
    const id = "E-" + crypto.randomBytes(16).toString("hex");
    const argv = buildBashScriptArgv({ cwd: item.step.cwd, file: item.step.file });
    const run = await execInService(argv, timeoutSec);
    stats.executed++;
    stats.solo++;
    batch.fileResults.set(item.key, run.exitCode === 0
      ? { ok: true, evidenceId: id, exitCode: 0, wallMs: run.durationMs, batched: false }
      : { ok: false, evidenceId: id, exitCode: run.exitCode, reason: `${item.step.file}: exited ${run.exitCode ?? "unknown"}`, wallMs: run.durationMs, batched: false });
  }

  // 3. Run distinct PHP assertion scripts with bounded concurrency (each has an isolated temp log)
  if (phpSteps.length) {
    await runWithLimit(phpSteps, phpConcurrency, async (item) => {
      const id = "E-" + crypto.randomBytes(16).toString("hex");
      const argv = buildPhpAssertArgv({ cwd: item.step.cwd, file: item.step.file });
      const run = await execInService(argv, timeoutSec);
      stats.executed++;
      stats.solo++;
      const verdict = verifyPhpAssertOutput(run.stdout, run.stderr, run.exitCode);
      batch.fileResults.set(item.key, verdict.ok
        ? { ok: true, evidenceId: id, exitCode: 0, wallMs: run.durationMs, batched: false }
        : { ok: false, evidenceId: id, exitCode: run.exitCode, reason: `${item.step.file}: ${run.killed ? "exceeded time or output limit" : verdict.reason}`, wallMs: run.durationMs, batched: false });
    });
  }

  return stats;
}
