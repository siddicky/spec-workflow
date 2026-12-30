// runtime-proof-batch.mjs — file-level memoization and runner batching for OrbStack runtime claim checks.
//
// In a wave merge, dozens of claims often name overlapping subsets of the same Encore/Vitest, PHP, or Playwright
// test files/pins on one immutable merged revision. This module decomposes structured or recognized shell-chained
// (and digest-verified Playwright claim-wrapper) checks into atomic steps, batches distinct files/pins into a
// single runner process per service with strict JSON report verification (falling back to solo execution or
// recursive bisection if a batch fails or omits an item), memoizes each distinct step result per
// (deployment fingerprint, service, cwd, step), and lets every claim emit its own revision-bound E-* receipt
// pointing to the executed run(s).
//
// Proof integrity invariants:
//   - Zero-test, missing-file, skipped, flaky, or failing runs never pass and are never cached as passing.
//   - Every file path and pin token is validated strictly (no "..", no shell metacharacters).
//   - Playwright claim-wrapper batching verifies /usr/local/bin/claim by SHA-256 digest and /app/web presence
//     before running; any mismatch falls back verbatim to the original command.
//   - Unrecognized shell logic, artifact_path checks, non-verified verdicts, and baseline-delta checks
//     return null from parseDecomposableCheck() and run through the ordinary container exec path untouched.
import crypto from "node:crypto";
import path from "node:path";

export const STRUCTURED_RUNNERS = ["encore-vitest", "vitest", "php-assert"];
const SAFE_PATH_RE = /^[A-Za-z0-9._/@-]+$/;
const SAFE_CWD_RE = /^\/[A-Za-z0-9._/@-]+$/;
const SAFE_TMP_RE = /^\/tmp\/[A-Za-z0-9._-]+$/;
const SAFE_CLAIM_ID_RE = /^[A-Za-z0-9._-]+$/;
const STRICT_PIN_RE = /^P-\d+\.\d+$/;
const PHP_ASSERT_RE = /^[1-9][0-9]* assertions, 0 failures$/m;
export const JSON_BEGIN = "__SR_VITEST_JSON_BEGIN__";
export const JSON_END = "__SR_VITEST_JSON_END__";
export const PW_JSON_BEGIN = "__SR_PW_JSON_BEGIN__";
export const PW_JSON_END = "__SR_PW_JSON_END__";
export const PW_PREBUILD_FAILED = "__SR_PW_PREBUILD_FAILED__";
export const CLAIM_PROBE_PREFIX = "__SR_CLAIM_PROBE__";
// Verified SHA-256 digests of known /usr/local/bin/claim wrappers safe to batch for Playwright e2e/cmd checks.
export const KNOWN_PLAYWRIGHT_CLAIM_SHA256 = new Set([
  "3523ca174173bf4fb6b3d5b75d75e781b904d6e32941dd33c27535bed2b40d0c",
]);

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

// The strict Vitest JSON-report predicate a synthesized check ends with (node, no single quote, so it sits in a
// single-quoted shell word). argv: <report> <rc> <files...> [-- <pins...>]. Each named file must be in the report with at
// least 1 passed test and none failed, skipped, todo or pending; each pin needs at least one test whose title names it,
// every one of them passed; the runner must have exited 0. It prints a `FAIL  <file> > <test>` line per failed test (at most
// 50, so a baseline compares tests, not files) and what failed, or a one-line summary when all held.
// A run in which no test executed (a -t filter that matches nothing, a file the runner skipped) therefore never passes.
export const STRICT_VITEST_PREDICATE = [
  'const fs=require("fs");const a=process.argv.slice(1);const rep=a[0],rc=a[1];const rest=a.slice(2);',
  'const k=rest.indexOf("--");const files=k<0?rest:rest.slice(0,k);const pins=k<0?[]:rest.slice(k+1);',
  'let r;try{r=JSON.parse(fs.readFileSync(rep,"utf8"))}catch(e){console.log("strict: no JSON report (runner exit "+rc+")");process.exit(1)}',
  'const res=Array.isArray(r.testResults)?r.testResults:[];const bad=[];const fails=[];let passed=0;const mine=[];',
  'for(const f of files){const e=res.find(t=>typeof t.name==="string"&&(t.name===f||t.name.endsWith("/"+f.replace(/^[.][/]/,""))));',
  'if(!e){bad.push(f+": not in the report");continue}const as=Array.isArray(e.assertionResults)?e.assertionResults:[];mine.push(...as);',
  'const p=as.filter(x=>x&&x.status==="passed").length;const fl=as.filter(x=>x&&x.status==="failed").length;const o=as.length-p-fl;passed+=p;',
  'if(!p)bad.push(f+": 0 tests passed"+(e.message?" ("+String(e.message).slice(0,200)+")":""));if(fl)bad.push(f+": "+fl+" failed");',
  'if(o)bad.push(f+": "+o+" skipped, todo or pending");',
  'for(const x of as)if(x&&x.status==="failed"&&fails.length<50)fails.push("FAIL  "+f+" > "+String(x.fullName||x.title||"(unnamed)").slice(0,300))}',
  'for(const pin of pins){const re=new RegExp("(^|[^0-9A-Za-z_.])"+pin.replace(/[.]/g,"[.]")+"([^0-9]|$)");',
  'const t=mine.filter(x=>x&&re.test(String(x.fullName||x.title||"")));if(!t.length)bad.push(pin+": no test titled with it");',
  'else if(t.some(x=>x.status!=="passed"))bad.push(pin+": its test did not pass ("+t.map(x=>x.status).join(",")+")")}',
  'if(String(rc)!=="0")bad.push("runner exited "+rc);',
  'if(bad.length){for(const l of fails)console.log(l);console.log("strict: "+bad.slice(0,20).join("; "));process.exit(1)}',
  'console.log("strict: "+files.length+" file(s), "+passed+" passed, 0 skipped, 0 failed"+(pins.length?", pins "+pins.join(","):""))',
].join("");

// Default argv synthesis when a structured runtime check specifies { runner, files, pins? } without raw argv. A Vitest
// runner writes its JSON report and the check prints `expected` only when STRICT_VITEST_PREDICATE holds over it.
export function synthesizeCheckArgv(def) {
  if (Array.isArray(def?.argv) && def.argv.length) return def.argv;
  if (!def || !STRUCTURED_RUNNERS.includes(def.runner) || !Array.isArray(def.files) || !def.files.length) return null;
  const cwd = def.cwd || (def.runner === "php-assert" ? "/repo" : "/app");
  const expected = def.expected || "passed";
  if (def.runner === "encore-vitest" || def.runner === "vitest") {
    const files = def.files.map(shq).join(" ");
    // encore test: positional files WITHOUT `--` (it runs `npm test -- <args>` itself; see buildVitestRunnerArgv)
    const run = def.runner === "encore-vitest" ? `CI=true encore test ${files}`
      : def.prefix ? `npm --prefix ${shq(def.prefix)} test -- ${files}`
      : `npx vitest run ${files}`;
    const pins = Array.isArray(def.pins) && def.pins.length ? ` -- ${def.pins.map(shq).join(" ")}` : "";
    return ["sh", "-c", [
      `cd ${shq(cwd)}`,
      `R=$(mktemp /tmp/sr-strict-XXXXXX); L=$(mktemp /tmp/sr-strict-XXXXXX)`,
      `${run} --reporter=json --outputFile=$R >$L 2>&1; rc=$?`,
      `node -e ${shq(STRICT_VITEST_PREDICATE)} "$R" "$rc" ${files}${pins}; ok=$?`,
      `[ $ok -eq 0 ] || tail -20 $L`,
      `rm -f $R $L`,
      `[ $ok -eq 0 ] && echo ${shq(expected)}`,
    ].join("; ")];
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
  if (def.pins !== undefined && (def.runner === "php-assert" || !Array.isArray(def.pins) || !def.pins.length || !def.pins.every((pin) => typeof pin === "string" && STRICT_PIN_RE.test(pin))))
    return "pins must be a non-empty array of pin ids (P-n.m) on a Vitest runner";
  return null;
}

// Parse a check into atomic memoizable steps, or return null to run it verbatim through store.check.
// Returns { steps: [{ kind, cwd, prefix?, file }], source: "structured" | "parsed" } | null.
export function parseDecomposableCheck(check) {
  if (!check || typeof check !== "object") return null;
  if (check.artifact_path) return null;
  if (check.verdict && check.verdict !== "verified") return null;
  if (check.strategy === "baseline-delta") return null;

  // Path A: explicit structured check ({ runner, files, cwd?, prefix? }); one with pins runs whole (the batch proves files only)
  if (check.runner !== undefined || check.files !== undefined) {
    if (structuredCheckProblem(check) || check.pins !== undefined) return null;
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

  // Path B: strict recognizer for existing test-file/pin chains
  const argv = check.argv;
  if (!Array.isArray(argv) || !argv.length || typeof check.expected !== "string" || !check.expected.trim()) return null;

  // Pattern 3 (narrow v1): digest-verified `claim` wrapper Playwright checks
  //   - ["claim", "e2e", "P-1.1"] with expected "P-1.1: pass"
  //   - ["claim", "cmd", "<id>", "cd web&&o=$(npx playwright test <file> --reporter=line 2>&1);..."] with expected "<id>: pass"
  if (argv[0] === "claim") {
    if (argv.length === 3 && argv[1] === "e2e") {
      const pin = argv[2];
      if (typeof pin === "string" && STRICT_PIN_RE.test(pin) && check.expected === `${pin}: pass`) {
        return {
          steps: [{ kind: "playwright-claim-pin", cwd: "/app/web", pin }],
          source: "parsed",
        };
      }
      return null;
    }
    if (argv.length === 4 && argv[1] === "cmd") {
      const id = argv[2];
      const shellCmd = argv[3];
      if (typeof id !== "string" || !SAFE_CLAIM_ID_RE.test(id) || check.expected !== `${id}: pass` || typeof shellCmd !== "string") {
        return null;
      }
      const cdMatch = /^cd\s+web\s*&&\s*(.*)$/s.exec(shellCmd.trim());
      if (!cdMatch) return null;
      let rest = cdMatch[1].trim();
      if (!rest || /[\n\r`]/.test(rest)) return null;
      const segRe = /^o=\$\(npx playwright test ([A-Za-z0-9._/@-]+) --reporter=line 2>&1\);echo "\$o"\|tail -\d+;echo "\$o"\|grep -qE '\[1-9\]\[0-9\]\* passed'&&! echo "\$o"\|grep -qE '\[0-9\]\+ \(skipped\|failed\|flaky\|did not run\)'(?:\s*&&\s*(.*))?$/;
      const steps = [];
      while (rest) {
        const m = segRe.exec(rest);
        if (!m || !isSafeNonEmptyFile(m[1])) return null;
        steps.push({ kind: "playwright-claim-file", cwd: "/app/web", file: m[1] });
        rest = (m[2] ?? "").trim();
      }
      return steps.length ? { steps, source: "parsed" } : null;
    }
    return null;
  }

  if (argv.length !== 3 || (argv[0] !== "sh" && argv[0] !== "/bin/sh") || argv[1] !== "-c") return null;
  const cmd = argv[2];
  if (typeof cmd !== "string" || !cmd.trim()) return null;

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
  return JSON.stringify([
    fingerprint,
    service,
    step.kind,
    step.cwd,
    step.prefix ?? null,
    step.file ?? null,
    ...(step.pin !== undefined ? [step.pin] : []),
  ]);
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
// and each requested file must have >0 assertions, >0 passed, 0 failed, 0 skipped/todo/pending, and suite status "passed".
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
    const otherCount = totalCount - passedCount - failedCount;
    const durationMs = typeof entry.endTime === "number" && typeof entry.startTime === "number"
      ? Math.max(0, Math.round(entry.endTime - entry.startTime))
      : null;
    if (totalCount === 0) {
      failed.set(file, `${file}: runner reported 0 tests`);
    } else if (failedCount > 0) {
      failed.set(file, `${file}: ${failedCount} of ${totalCount} test(s) failed`);
    } else if (otherCount > 0) {
      failed.set(file, `${file}: ${otherCount} of ${totalCount} test(s) skipped, todo or pending`);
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

// Probe /usr/local/bin/claim inside the container: return resolved path, SHA-256 digest, and /app/web presence.
export function buildClaimProbeArgv() {
  const hashNode = `node -e 'const fs=require("fs"),c=require("crypto");process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))'`;
  const script = [
    `p=$(command -v claim 2>/dev/null) || exit 0`,
    `[ -f "$p" ] || exit 0`,
    `h=$(${hashNode} "$p" 2>/dev/null) || exit 0`,
    `w=0; [ -d /app/web ] && w=1`,
    `printf '${CLAIM_PROBE_PREFIX} %s %s %s\\n' "$p" "$h" "$w"`,
  ].join("; ");
  return ["sh", "-c", script];
}

export function parseClaimProbeOutput(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^__SR_CLAIM_PROBE__\s+(\S+)\s+([a-f0-9]{64})\s+([01])$/.exec(lines[i].trim());
    if (m) return { path: m[1], sha256: m[2], hasWebDir: m[3] === "1" };
  }
  return null;
}

// Build container argv to run a Playwright file batch or pin-token batch with strict JSON output compaction.
export function buildPlaywrightRunnerArgv({ cwd = "/app/web", files = null, pins = null, preBuildNext = true }) {
  const id = crypto.randomBytes(6).toString("hex");
  const report = `/tmp/sr-pw-${id}.json`;
  const log = `/tmp/sr-pw-${id}.log`;
  let selectorArgs = "";
  if (Array.isArray(files) && files.length) {
    selectorArgs = files.map(shq).join(" ");
  } else if (Array.isArray(pins) && pins.length) {
    const escaped = pins.map((p) => `${p.replace(/\./g, "\\.")} `);
    const pattern = escaped.length === 1 ? escaped[0] : `(?:${escaped.join("|")})`;
    selectorArgs = `-g ${shq(pattern)}`;
  } else {
    throw new Error("buildPlaywrightRunnerArgv requires non-empty files or pins");
  }
  const emitReport = `node -e 'const r=require(process.argv[1]);const specs=[];const walk=(s,file,titles)=>{const cf=s.file||file||null;const nt=s.title&&s.title!==s.file?[...titles,s.title]:titles;for(const sp of s.specs||[]){specs.push({file:sp.file||cf,titles:nt,title:sp.title||"",tests:(sp.tests||[]).map(t=>({projectId:t.projectId||"",projectName:t.projectName||"",status:t.status??null,expectedStatus:t.expectedStatus??null,results:Array.isArray(t.results)?t.results.map(x=>({status:x?.status??null,duration:Number(x?.duration)||0})):null}))});}for(const c of s.suites||[])walk(c,cf,nt);};for(const s of r.suites||[])walk(s,null,[]);process.stdout.write(JSON.stringify({config:r.config&&typeof r.config==="object"?{rootDir:r.config.rootDir??null}:null,errors:Array.isArray(r.errors)?r.errors.map(e=>({message:String(e?.message||e||"").slice(0,300)})):null,specs}));' ${report} 2>/dev/null`;
  const parts = [
    `export NO_COLOR=1 FORCE_COLOR=0 CI=1`,
    `cd ${shq(cwd)} || exit 1`,
    `rm -f ${report} ${log}`,
  ];
  if (preBuildNext) {
    parts.push(`if [ ! -f .next/BUILD_ID ]; then npx next build >/tmp/claim-build.log 2>&1 || { echo '${PW_PREBUILD_FAILED}'; tail -n 40 /tmp/claim-build.log; exit 1; }; fi`);
  }
  parts.push(
    `PLAYWRIGHT_JSON_OUTPUT_FILE=${report} PLAYWRIGHT_JSON_OUTPUT_NAME=${report} npx playwright test ${selectorArgs} --reporter=json >${log} 2>&1; rc=$?`,
    `if [ -s ${report} ]; then printf '\\n${PW_JSON_BEGIN}\\n'; ${emitReport}; printf '\\n${PW_JSON_END}\\n'; else tail -n 60 ${log}; fi`,
    `rm -f ${report} ${log}`,
    `exit $rc`,
  );
  return ["sh", "-c", parts.join("; ")];
}

// Extract compacted Playwright JSON object emitted between PW_JSON_BEGIN and PW_JSON_END markers (or raw JSON fallback).
export function extractPlaywrightJson(stdout) {
  const text = String(stdout ?? "");
  const start = text.lastIndexOf(PW_JSON_BEGIN);
  const end = start >= 0 ? text.indexOf(PW_JSON_END, start + PW_JSON_BEGIN.length) : -1;
  const candidate = start >= 0 && end > start ? text.slice(start + PW_JSON_BEGIN.length, end).trim() : text.trim();
  if (!candidate) return null;
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function isStrictPlaywrightTestPass(t) {
  return Boolean(
    t &&
    t.status === "expected" &&
    t.expectedStatus === "passed" &&
    Array.isArray(t.results) &&
    t.results.length === 1 &&
    t.results[0]?.status === "passed",
  );
}

function playwrightReportEnvelopeProblem(report) {
  if (!report || typeof report !== "object") return "playwright JSON report missing or malformed";
  if (!report.config || typeof report.config.rootDir !== "string" || !path.posix.isAbsolute(report.config.rootDir)) {
    return "playwright JSON report missing absolute config.rootDir";
  }
  if (!Array.isArray(report.errors)) return "playwright JSON report missing errors array";
  if (report.errors.length > 0) {
    const first = String(report.errors[0]?.message ?? report.errors[0] ?? "unknown error").slice(0, 200);
    return `playwright reported top-level error(s): ${first}`;
  }
  if (!Array.isArray(report.specs)) return "playwright JSON report missing specs array";
  return null;
}

// Strictly verify per-file outcomes from a compacted Playwright JSON report.
// Every executed spec must resolve inside requestedFiles (fail fast on unexpected extra files),
// and each requested file must have >0 tests with every test strictly passing (no skips, flaky retries, or expected failures).
export function verifyPlaywrightFileReport(report, workDir, requestedFiles) {
  const passed = new Map();
  const failed = new Map();
  const missing = [];
  const unexpected = [];
  const envelopeError = playwrightReportEnvelopeProblem(report);
  if (envelopeError) {
    for (const file of requestedFiles) failed.set(file, `${file}: ${envelopeError}`);
    return { passed, failed, missing: [], unexpected, envelopeError };
  }
  const rootDir = path.posix.normalize(report.config.rootDir);
  const normReq = (p) => path.posix.normalize(path.posix.isAbsolute(p) ? p : path.posix.join(workDir, p));
  const normSpec = (p) => path.posix.normalize(path.posix.isAbsolute(p) ? p : path.posix.join(rootDir, p));
  const wantedSet = new Set(requestedFiles.map(normReq));
  const aggByPath = new Map();
  for (const sp of report.specs) {
    if (!sp || typeof sp.file !== "string" || !sp.file.trim()) {
      unexpected.push("<missing-file>");
      continue;
    }
    const normalized = normSpec(sp.file);
    if (!wantedSet.has(normalized)) {
      if (!unexpected.includes(normalized)) unexpected.push(normalized);
      continue;
    }
    let acc = aggByPath.get(normalized);
    if (!acc) {
      acc = { total: 0, passed: 0, durationMs: 0 };
      aggByPath.set(normalized, acc);
    }
    const tests = Array.isArray(sp.tests) ? sp.tests : [];
    for (const t of tests) {
      acc.total++;
      if (isStrictPlaywrightTestPass(t)) acc.passed++;
      if (Array.isArray(t?.results)) {
        for (const r of t.results) acc.durationMs += Number(r?.duration) || 0;
      }
    }
  }
  if (unexpected.length > 0) {
    const preview = unexpected.slice(0, 5).join(", ") + (unexpected.length > 5 ? ` (+${unexpected.length - 5} more)` : "");
    const reason = `unexpected test file(s) ran outside requested set: ${preview}`;
    for (const file of requestedFiles) failed.set(file, `${file}: ${reason}`);
    return { passed, failed, missing, unexpected, envelopeError: null };
  }
  for (const file of requestedFiles) {
    const wanted = normReq(file);
    const acc = aggByPath.get(wanted);
    if (!acc) {
      missing.push(file);
      continue;
    }
    if (acc.total === 0) {
      failed.set(file, `${file}: playwright reported 0 tests`);
    } else if (acc.passed !== acc.total) {
      failed.set(file, `${file}: ${acc.total - acc.passed} of ${acc.total} test(s) did not pass strictly`);
    } else {
      passed.set(file, { passedCount: acc.passed, totalCount: acc.total, durationMs: Math.round(acc.durationMs) });
    }
  }
  return { passed, failed, missing, unexpected, envelopeError: null };
}

// Strictly verify per-pin outcomes from a compacted Playwright JSON report for literal /^P-\d+\.\d+$/ pin tokens.
// Credits each pin independently when >=1 matching spec ran (handling multi-pin tests like "P-1.8 P-1.9 ...")
// and every matched test across all matching specs/projects passed strictly.
export function verifyPlaywrightPinReport(report, requestedPins) {
  const passed = new Map();
  const failed = new Map();
  const missing = [];
  const unexpected = [];
  const envelopeError = playwrightReportEnvelopeProblem(report);
  if (envelopeError) {
    for (const pin of requestedPins) failed.set(pin, `${pin}: ${envelopeError}`);
    return { passed, failed, missing: [], unexpected, envelopeError };
  }
  for (const pin of requestedPins) {
    if (!STRICT_PIN_RE.test(pin)) {
      failed.set(pin, `${pin}: unsupported pin selector`);
      continue;
    }
    const tokenRe = new RegExp(`(?:^|\\s)${pin.replace(/\./g, "\\.")}(?:\\s|$)`);
    let total = 0;
    let strictPassed = 0;
    let durationMs = 0;
    for (const sp of report.specs) {
      if (!sp || typeof sp.title !== "string" || !tokenRe.test(sp.title)) continue;
      const tests = Array.isArray(sp.tests) ? sp.tests : [];
      for (const t of tests) {
        total++;
        if (isStrictPlaywrightTestPass(t)) strictPassed++;
        if (Array.isArray(t?.results)) {
          for (const r of t.results) durationMs += Number(r?.duration) || 0;
        }
      }
    }
    if (total === 0) {
      missing.push(pin);
    } else if (strictPassed !== total) {
      failed.set(pin, `${pin}: ${total - strictPassed} of ${total} matching test(s) did not pass strictly`);
    } else {
      passed.set(pin, { passedCount: strictPassed, totalCount: total, durationMs: Math.round(durationMs) });
    }
  }
  return { passed, failed, missing, unexpected, envelopeError: null };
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

// Run a Playwright file or pin batch with zero-exit credit, prebuild/unexpected-file fail-fast,
// and recursive bisection on ordinary non-zero test failures.
async function runPlaywrightBisectGroup({ mode, cwd, items, timeoutSec, batch, execInService, stats }) {
  if (!items.length) return;
  const isFile = mode === "file";
  const selectors = items.map((x) => (isFile ? x.step.file : x.step.pin));
  const argv = buildPlaywrightRunnerArgv({
    cwd,
    files: isFile ? selectors : null,
    pins: isFile ? null : selectors,
    preBuildNext: true,
  });
  const run = await execInService(argv, timeoutSec);
  const execId = run.executionId ?? "PW-" + crypto.randomBytes(8).toString("hex");
  stats.executed++;
  if (items.length > 1) stats.batched++;
  else stats.solo++;

  // Fail fast if conditional Next.js prebuild failed before Playwright even started.
  if (run.exitCode !== 0 && String(run.stdout ?? "").includes(PW_PREBUILD_FAILED)) {
    for (const item of items) {
      const label = isFile ? item.step.file : item.step.pin;
      batch.fileResults.set(item.key, {
        ok: false,
        evidenceId: execId,
        batchExecutionId: execId,
        exitCode: run.exitCode ?? 1,
        reason: `${label}: playwright prebuild (next build) failed`,
        wallMs: run.durationMs,
        batched: items.length > 1,
      });
    }
    return;
  }

  const report = extractPlaywrightJson(run.stdout);
  const verified = isFile
    ? verifyPlaywrightFileReport(report, cwd, selectors)
    : verifyPlaywrightPinReport(report, selectors);

  // Fail fast on unexpected extra files (filter ignored): never retry N times.
  if (verified.unexpected.length > 0) {
    for (const item of items) {
      const label = isFile ? item.step.file : item.step.pin;
      batch.fileResults.set(item.key, {
        ok: false,
        evidenceId: execId,
        batchExecutionId: execId,
        exitCode: run.exitCode ?? 1,
        reason: verified.failed.get(label) ?? `${label}: unexpected test files ran`,
        wallMs: run.durationMs,
        batched: items.length > 1,
      });
    }
    return;
  }

  // Zero-exit clean batch: credit every verified passing item; bisect/re-check any missing item.
  if (run.exitCode === 0 && !run.killed && !verified.envelopeError) {
    const remaining = [];
    for (const item of items) {
      const label = isFile ? item.step.file : item.step.pin;
      const hit = verified.passed.get(label);
      if (hit) {
        batch.fileResults.set(item.key, {
          ok: true,
          evidenceId: execId,
          batchExecutionId: execId,
          exitCode: 0,
          passedCount: hit.passedCount,
          totalCount: hit.totalCount,
          durationMs: hit.durationMs,
          wallMs: run.durationMs,
          batched: items.length > 1,
          batchSize: items.length,
        });
      } else {
        remaining.push(item);
      }
    }
    if (!remaining.length) return;
    if (items.length === 1) {
      const item = remaining[0];
      const label = isFile ? item.step.file : item.step.pin;
      const reason = verified.failed.get(label)
        ?? (verified.missing.includes(label) ? `${label}: missing from playwright JSON report (0 matching tests)` : `${label}: playwright verification failed`);
      batch.fileResults.set(item.key, {
        ok: false,
        evidenceId: execId,
        batchExecutionId: execId,
        exitCode: 1,
        reason,
        wallMs: run.durationMs,
        batched: false,
      });
      return;
    }
    if (remaining.length < items.length) {
      await runPlaywrightBisectGroup({ mode, cwd, items: remaining, timeoutSec, batch, execInService, stats });
      return;
    }
    // Every item missed on exit 0 (e.g. 0 tests matched in batch): bisect to report clean per-item failures.
    const mid = Math.ceil(items.length / 2);
    await runPlaywrightBisectGroup({ mode, cwd, items: items.slice(0, mid), timeoutSec, batch, execInService, stats });
    await runPlaywrightBisectGroup({ mode, cwd, items: items.slice(mid), timeoutSec, batch, execInService, stats });
    return;
  }

  // Non-zero exit, timeout/kill, or report envelope error: record solo failure or bisect into two halves.
  if (items.length === 1) {
    const item = items[0];
    const label = isFile ? item.step.file : item.step.pin;
    const reason = run.killed
      ? `${label}: check exceeded its time or output limit`
      : verified.failed.get(label)
        ?? verified.envelopeError
        ?? (verified.missing.includes(label) ? `${label}: missing from playwright JSON report (exit ${run.exitCode ?? "unknown"})` : `${label}: playwright exited ${run.exitCode ?? "unknown"}`);
    batch.fileResults.set(item.key, {
      ok: false,
      evidenceId: execId,
      batchExecutionId: execId,
      exitCode: run.exitCode ?? 1,
      reason,
      wallMs: run.durationMs,
      batched: false,
    });
    return;
  }

  const mid = Math.ceil(items.length / 2);
  await runPlaywrightBisectGroup({ mode, cwd, items: items.slice(0, mid), timeoutSec, batch, execInService, stats });
  await runPlaywrightBisectGroup({ mode, cwd, items: items.slice(mid), timeoutSec, batch, execInService, stats });
}

// Pre-execute all distinct decomposable file/pin steps for one service on a ready deployment.
// Populates `batch.fileResults` (Map<stepCacheKey, FileResult>) and returns timing/stats summary.
//
// `execInService(argv, timeoutSec)` -> Promise<{ stdout, stderr, exitCode, killed, durationMs, executionId? }>; the results of a run
// carry its `executionId` as their `evidenceId`, or a generated one when it has none
// `writeBatchReceipt(meta)` -> string (evidence_id of the backing execution receipt, or generated id)
export async function prewarmServiceSteps({
  service,
  fingerprint,
  steps,
  timeoutSec = 300,
  ceiling = timeoutSec,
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
  const pwClaimFileSteps = [];
  const pwClaimPinSteps = [];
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
    } else if (step.kind === "playwright-claim-file") {
      pwClaimFileSteps.push(item);
    } else if (step.kind === "playwright-claim-pin") {
      pwClaimPinSteps.push(item);
    }
  }

  // 1. Run each Vitest/Encore group (serial per group: Encore shares local test DBs)
  for (const group of vitestGroups.values()) {
    const baseDir = group.prefix ? path.posix.join(group.cwd, group.prefix) : group.cwd;
    let remaining = group.items;

    // Try a single batched runner process when >= 2 distinct files exist
    if (remaining.length >= 2) {
      const files = remaining.map((x) => x.step.file);
      const argv = buildVitestRunnerArgv({ kind: group.kind, cwd: group.cwd, prefix: group.prefix, files, batched: true });
      // Keep the historical 900-second batch allowance even for shorter individual checks.
      const batchTimeout = Math.min(Math.max(timeoutSec, files.length * 30), Math.max(ceiling, 900));
      const run = await execInService(argv, batchTimeout);
      const batchId = run.executionId ?? "E-" + crypto.randomBytes(16).toString("hex");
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
      const argv = buildVitestRunnerArgv({ kind: group.kind, cwd: group.cwd, prefix: group.prefix, files: [item.step.file], batched: false });
      const run = await execInService(argv, timeoutSec);
      const soloId = run.executionId ?? "E-" + crypto.randomBytes(16).toString("hex");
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
    const argv = buildBashScriptArgv({ cwd: item.step.cwd, file: item.step.file });
    const run = await execInService(argv, timeoutSec);
    const id = run.executionId ?? "E-" + crypto.randomBytes(16).toString("hex");
    stats.executed++;
    stats.solo++;
    batch.fileResults.set(item.key, run.exitCode === 0
      ? { ok: true, evidenceId: id, exitCode: 0, wallMs: run.durationMs, batched: false }
      : { ok: false, evidenceId: id, exitCode: run.exitCode, reason: `${item.step.file}: exited ${run.exitCode ?? "unknown"}`, wallMs: run.durationMs, batched: false });
  }

  // 3. Run distinct PHP assertion scripts with bounded concurrency (each has an isolated temp log)
  if (phpSteps.length) {
    await runWithLimit(phpSteps, phpConcurrency, async (item) => {
      const argv = buildPhpAssertArgv({ cwd: item.step.cwd, file: item.step.file });
      const run = await execInService(argv, timeoutSec);
      const id = run.executionId ?? "E-" + crypto.randomBytes(16).toString("hex");
      stats.executed++;
      stats.solo++;
      const verdict = verifyPhpAssertOutput(run.stdout, run.stderr, run.exitCode);
      batch.fileResults.set(item.key, verdict.ok
        ? { ok: true, evidenceId: id, exitCode: 0, wallMs: run.durationMs, batched: false }
        : { ok: false, evidenceId: id, exitCode: run.exitCode, reason: `${item.step.file}: ${run.killed ? "exceeded time or output limit" : verdict.reason}`, wallMs: run.durationMs, batched: false });
    });
  }

  // 4. Digest-verified Playwright claim-wrapper batches (file batch and pin batch kept separate)
  if (pwClaimFileSteps.length || pwClaimPinSteps.length) {
    if (!batch.claimProbes) batch.claimProbes = new Map();
    const probeKey = JSON.stringify([fingerprint, service]);
    let probe = batch.claimProbes.get(probeKey);
    if (!probe) {
      const probeRun = await execInService(buildClaimProbeArgv(), 30);
      const parsed = probeRun.exitCode === 0 && !probeRun.killed ? parseClaimProbeOutput(probeRun.stdout) : null;
      probe = {
        eligible: Boolean(parsed && parsed.path === "/usr/local/bin/claim" && KNOWN_PLAYWRIGHT_CLAIM_SHA256.has(parsed.sha256) && parsed.hasWebDir),
        parsed,
      };
      batch.claimProbes.set(probeKey, probe);
    }
    if (!probe.eligible) {
      for (const item of [...pwClaimFileSteps, ...pwClaimPinSteps]) {
        batch.fileResults.set(item.key, { fallbackVerbatim: true });
      }
    } else {
      if (pwClaimFileSteps.length) {
        await runPlaywrightBisectGroup({
          mode: "file",
          cwd: "/app/web",
          items: pwClaimFileSteps,
          timeoutSec,
          batch,
          execInService,
          stats,
        });
      }
      if (pwClaimPinSteps.length) {
        await runPlaywrightBisectGroup({
          mode: "pin",
          cwd: "/app/web",
          items: pwClaimPinSteps,
          timeoutSec,
          batch,
          execInService,
          stats,
        });
      }
    }
  }

  return stats;
}
