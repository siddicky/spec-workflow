// Baseline binding (plan preflight-lifecycle-finish step 5, AC-2; parent step 11, AC-16): no baseline ever comes from a
// revision other than the run's base. Falsifying example: a command first runnable at wave 2 receives a baseline captured
// at wave 2.
//
// Every case runs in a child process of this file (`--case <json>`), handled here before any test registers: the child
// builds one rules-2 build in its own temp directory with its own fake docker, drives it through generated waves, and exits
// 0 when the case holds (its problems on stderr otherwise). The run's base is read with git before the build is created,
// never from the tracker. Each red-on-base command is a script that appends `HEAD` of the tree it runs in to a hook file
// outside the repo (the test hook), prints a literal base output while no lane has landed, and a different output with the
// same failure lines once one has (base and candidate outputs differ). Each pinned body is one function registered under
// this plan's pin id and the parent plan's (P-2.1 and P-16.1, P-2.2 and P-16.2).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
const TRACKER = path.join(HERE, "..");

// The literal base output of red-on-base command i, its failure lines (the display form the tracker stores, written out
// here, never read from the code under test), and the candidate outputs: the same failure lines with other text around them.
const redOutput = (i) => `src/a${i}.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.\nFound 1 error.\n`;
const redSigs = (i) => ["Found <n> error.", `compiler:src/a${i}.ts:TS2590:Expression produces a union type that is too complex to represent.`];
const CANDIDATES = [
  (i) => `${redOutput(i)}Checked 3 projects in 41ms.\n`,
  (i) => `> tsc --noEmit\n\n${redOutput(i)}`,
  (i) => `${redOutput(i)}note: incremental build info written\n`,
];
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const canonical = (value) => Array.isArray(value) ? `[${value.map(canonical).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`
  : JSON.stringify(value);

// A case: `steps` plan steps, landed in `waves` (lists of step numbers, every step once, in the generated order);
// `reds` red-on-base commands (each with the candidate output it prints after a lane landed); `producers` scripts a step
// creates (deferred on it, absent at base); `suffixed` scripts present at base, run only `after step k`.
// `late` (P-2.2): the producer command whose first run is in a wave after 2; `lateRed` makes it print a red-on-base
// command's literal base output and exit 2. `control` (a negative control) takes the integration head after the second
// merge as the run's base, which is exactly the falsifying example, so the case must fail. `retryFirst` runs wave 1's merge
// command a second time before it is recorded (a retried attempt whose first try merged lanes but was never recorded):
// the retry finds the integration branch already past the base, and its baseline must still be the base's.
const commandOf = {
  red: (i) => `bash scripts/red-${i}.sh`,
  producer: (i) => `bash scripts/made-${i}.sh`,
  suffixed: (i) => `bash scripts/suf-${i}.sh`,
};

function planText(c) {
  const steps = Array.from({ length: c.steps }, (_, s) => {
    const n = s + 1;
    const files = [`src/f${n}.txt`, ...c.producers.flatMap((p, i) => (p.step === n ? [`scripts/made-${i}.sh`] : []))];
    return `### Step ${n}. Add file ${n}\nDepends on: none\nFiles: ${files.map((f) => `\`${f}\``).join(", ")}\n`;
  }).join("\n");
  const rows = Array.from({ length: c.steps }, (_, s) => `| AC-${s + 1} | ${s + 1} | [static_assertion] [new] \`test -f src/f${s + 1}.txt\` |`).join("\n");
  const bullets = [
    ...c.reds.map((_, i) => `- \`${commandOf.red(i)}\``),
    ...c.producers.map((_, i) => `- \`${commandOf.producer(i)}\``),
    ...c.suffixed.map((x, i) => `- \`${commandOf.suffixed(i)}\` after step ${x.step}`),
  ].join("\n");
  return `# baseline binding fixture\n> Status: APPROVED by user on 2026-12-07\n\n## Steps\n\n${steps}\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${rows}\n\n## Verification\n\n${bullets}\n`;
}

async function runCase(c) {
  const problems = [];
  const want = (ok, what) => { if (!ok) problems.push(what); };
  const realign = await import("./helpers/realign.mjs");
  const { commandClaim } = await import("../server/orbstack.mjs");
  const root = realign.tmpRoot("rt-baseline-binding-");
  const stateDir = path.join(root, "state");
  fs.mkdirSync(path.join(root, "home"));
  process.env.HOME = path.join(root, "home");
  for (const k of ["TYPESAFE_API_KEY", "REVIEW_TRACKER_JEV_FAKE", "SPEC_RALPH_EXECUTOR_CMD"]) delete process.env[k];
  Object.assign(process.env, { REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions") });
  const { tools } = await import("../server/review-tracker.mjs");
  const D = realign.drivers(tools);
  const dock = realign.installFakeDocker(root, {});

  // ---- the repo at its base
  const hookOf = (i) => path.join(root, `hook-red-${i}.log`);
  const quote = (text) => `'${text.replace(/'/g, `'\\''`)}'`;
  const baseFiles = {};
  c.reds.forEach((r, i) => {
    baseFiles[`scripts/red-${i}.sh`] = `#!/bin/sh\necho "$(git rev-parse HEAD)" >> ${quote(hookOf(i))}\nif [ -d src ]; then printf '%s' ${quote(CANDIDATES[r.candidate](i))}; else printf '%s' ${quote(redOutput(i))}; fi\nexit 2\n`;
  });
  c.suffixed.forEach((_, i) => { baseFiles[`scripts/suf-${i}.sh`] = "#!/bin/sh\necho suffixed ok\n"; });
  const repo = realign.makeRepo(root, "repo", { stateDir, files: baseFiles });
  // the run's base, read independently of the tracker before the build exists
  let base = realign.git(repo, "rev-parse", "main");
  const plan = path.join(root, "plan.md");
  realign.write(plan, planText(c));
  const producedOk = path.join(root, "made-ok.sh");
  realign.write(producedOk, "#!/bin/sh\necho made ok\n");
  const producedRed = path.join(root, "made-red.sh");
  realign.write(producedRed, `#!/bin/sh\nprintf '%s' ${quote(redOutput(0))}\nexit 2\n`);

  const redClaims = c.reds.map((_, i) => commandClaim(commandOf.red(i)));
  const producerClaims = c.producers.map((_, i) => commandClaim(commandOf.producer(i)));
  const suffixedClaims = c.suffixed.map((_, i) => commandClaim(commandOf.suffixed(i)));
  const deferredClaims = [...producerClaims, ...suffixedClaims];
  const acClaims = Array.from({ length: c.steps }, (_, s) => `AC-${s + 1}`);
  const checked = [...acClaims, ...redClaims, ...deferredClaims];
  const run = await realign.createNewRulesBuild(tools, root, {
    repo, plan,
    runtime: { checks: Object.fromEntries(checked.map((cl) => [cl, realign.checkFor(cl)])) },
    params: { preflight_verification: true },
    probes: Object.fromEntries(redClaims.map((cl, i) => [cl, { exit: 2, output: redOutput(i) }])),
  });
  for (const [i] of c.reds.entries()) {
    const item = run.preflight.environment.find((e) => e.kind === "verification" && e.item === commandOf.red(i));
    want(item?.disposition === "baseline-captured", `red-on-base command ${i} preflighted ${item?.disposition}`);
  }
  // the container answers every check after creation with the candidate output (same failure lines, other text)
  dock.setControl({ exec: [
    ...c.reds.map((r, i) => ({ when: `web echo ${redClaims[i]}: ok`, status: 2, stdout: CANDIDATES[r.candidate](i) })),
    ...realign.execRules([...acClaims, ...deferredClaims]),
  ] });

  const state = () => realign.read(run.state_file);
  const s0IntegrationBranch = () => state().integration_branch;
  const environment = sha256(fs.readFileSync(path.join(repo, ".spec-ralph", "environment.json")));
  const created = state();
  const containerAtCreate = JSON.stringify(created.verification_baseline_container ?? null);

  // ---- the container baselines: one record per red-on-base claim, captured on the base, none for a deferred claim
  const checkContainer = (s, where) => {
    want(s.base_sha === base, `${where}: the run's base_sha ${s.base_sha} is not the base ${base}`);
    const records = s.verification_baseline_container ?? [];
    for (const [i, claim] of redClaims.entries()) {
      const mine = records.filter((r) => r?.claim === claim);
      want(mine.length === 1, `${where}: ${mine.length} container records for red-on-base claim ${claim}`);
      if (mine.length !== 1) continue;
      const fields = { claim, base_commit: base, sigs: redSigs(i), capped: false, truncated: false, environment, comparator: 1 };
      want(JSON.stringify(mine[0]) === JSON.stringify({ ...fields, digest: sha256(canonical(fields)) }), `${where}: container record of ${claim} is ${JSON.stringify(mine[0])}, not the base's ${JSON.stringify(fields)}`);
    }
    for (const claim of deferredClaims) want(!records.some((r) => r?.claim === claim), `${where}: deferred claim ${claim} has a container baseline`);
    want(records.length === redClaims.length, `${where}: ${records.length} container records for ${redClaims.length} red-on-base claims`);
    want(JSON.stringify(s.verification_baseline_container ?? null) === containerAtCreate, `${where}: the container baselines changed after creation`);
  };
  checkContainer(created, "after create");

  // ---- the host baseline: captured in wave 1's merge, on the base, never again
  let hostAtCapture = null;
  const captureLogs = [];
  const checkHost = (s, where) => {
    const vb = s.verification_baseline;
    want(!!vb, `${where}: no host verification_baseline`);
    if (!vb) return;
    want(vb.sha === base, `${where}: host verification_baseline.sha ${vb.sha} is not the base ${base}`);
    for (const [i, claim] of redClaims.entries()) {
      const rows = vb.checks.filter((b) => b.cmd === commandOf.red(i));
      want(rows.length === 1, `${where}: ${rows.length} host baseline rows for ${commandOf.red(i)}`);
      if (rows.length !== 1) continue;
      want(JSON.stringify(rows[0].sigs) === JSON.stringify(redSigs(i)), `${where}: host row of ${claim} has sigs ${JSON.stringify(rows[0].sigs)}`);
      want(rows[0].digest === sha256(redOutput(i)), `${where}: host row of ${claim} has log digest ${rows[0].digest}, not the base output's`);
      // the log the row names, read again now: still the literal base output
      const stored = fs.existsSync(rows[0].log) ? sha256(fs.readFileSync(rows[0].log)) : null;
      want(stored === sha256(redOutput(i)), `${where}: the stored log ${rows[0].log} of ${claim}'s host baseline hashes to ${stored}, not the base output's`);
      if (hostAtCapture === null) want(rows[0].log === captureLogs[i], `${where}: host row of ${claim} names log ${rows[0].log}, not the one captured in wave 1 (${captureLogs[i]})`);
    }
    for (const [i] of c.producers.entries()) want(!vb.checks.some((b) => b.cmd === commandOf.producer(i)), `${where}: deferred ${commandOf.producer(i)} has a host baseline row`);
    for (const [i] of c.suffixed.entries()) want(!vb.checks.some((b) => b.cmd === commandOf.suffixed(i)), `${where}: deferred ${commandOf.suffixed(i)} has a host baseline row`);
    if (hostAtCapture === null) hostAtCapture = JSON.stringify(vb);
    else want(JSON.stringify(vb) === hostAtCapture, `${where}: the host baseline changed after capture`);
  };

  // ---- the waves
  const executor = (n) => [`mkdir -p src && echo ${n} > src/f${n}.txt`, ...c.producers.flatMap((p, i) => (p.step === n
    ? [`mkdir -p scripts && cp '${c.lateRed && i === c.late ? producedRed : producedOk}' scripts/made-${i}.sh`] : []))].join(" && ");
  const hookLength = (i) => (fs.existsSync(hookOf(i)) ? fs.readFileSync(hookOf(i), "utf8").split("\n").filter(Boolean).length : 0);
  const lateRows = [];
  let merges = 0;
  for (const [w, wave] of c.waves.entries()) {
    const tasks = wave.map((n) => `T-${n}`);
    await D.call("route_wave", { run_id: run.run_id, candidates: tasks.map((task_id) => ({ task_id })) });
    const lanes = [];
    for (const [k, task] of tasks.entries()) lanes.push((await D.iterate(run, task, executor(wave[k]))).lane);
    for (const [k, task] of tasks.entries()) await D.attest(run, lanes[k].lane_id, task);
    let hooksBefore = c.reds.map((_, i) => hookLength(i));
    const assigned = await D.assignMerge(run);
    if (w === 0 && c.retryFirst) {
      const firstHead = realign.git(repo, "rev-parse", s0IntegrationBranch());
      want(firstHead !== base, `wave 1's first attempt left the integration branch on the base ${base}: the retry would not be past it`);
      hooksBefore = c.reds.map((_, i) => hookLength(i));
      const again = spawnSync("/bin/sh", ["-c", assigned.command], { encoding: "utf8", timeout: 120000, env: process.env });
      want(again.status === 0, `wave 1's retried merge exited ${again.status}: ${again.stderr}`);
    }
    const result = realign.read(assigned.result_path);
    if (w === 0) {
      // at capture: the tree the baseline ran in had the base checked out, and its log holds the literal base output
      for (const [i] of c.reds.entries()) {
        const lines = fs.existsSync(hookOf(i)) ? fs.readFileSync(hookOf(i), "utf8").split("\n").filter(Boolean) : [];
        const captureHead = lines[hooksBefore[i]];
        want(captureHead === base, `the base worktree's HEAD when ${commandOf.red(i)}'s baseline was captured is ${captureHead}, not the base ${base}`);
        const rows = (result.baseline ?? []).filter((b) => b.cmd === commandOf.red(i));
        want(rows.length === 1, `wave 1's merge result has ${rows.length} baseline rows for ${commandOf.red(i)}`);
        captureLogs[i] = rows[0]?.log ?? null;
        if (rows.length === 1) want(fs.readFileSync(rows[0].log, "utf8") === redOutput(i), `the source log of ${commandOf.red(i)}'s host baseline is ${JSON.stringify(fs.readFileSync(rows[0].log, "utf8"))}`);
      }
    } else {
      want(!result.baseline, `wave ${w + 1}'s merge ran a baseline again`);
    }
    await D.call("record_wave_merge", { run_id: run.run_id });
    merges += 1;
    const s = state();
    const merge = s.waves.at(-1).merge;
    if (c.control && w === 1) base = merge.head_sha;
    // a red-on-base command whose candidate output carries only base failure lines is pre-existing at every merge
    for (const [i] of c.reds.entries()) want((merge.preexisting ?? []).some((p) => p.cmd === commandOf.red(i)), `wave ${w + 1}: ${commandOf.red(i)} is not judged pre-existing: ${JSON.stringify(merge.failing)}`);
    if (c.late !== undefined) {
      const cmd = commandOf.producer(c.late);
      const rows = [...(merge.verification ?? []), ...(merge.activated_verification ?? [])].filter((r) => r.cmd === cmd);
      lateRows.push({ wave: w + 1, rows, preexisting: (merge.preexisting ?? []).some((p) => p.cmd === cmd), failing: merge.all_checks_passed === false && rows.some((r) => r.exit !== 0),
        head: merge.head_sha, evidence: merge.runtime_evidence?.[producerClaims[c.late]] ?? null });
    }
    checkContainer(s, `after wave ${w + 1}`);
    checkHost(s, `after wave ${w + 1}`);
    await D.gateReview(run);
    checkContainer(state(), `after wave ${w + 1}'s gate`);
    checkHost(state(), `after wave ${w + 1}'s gate`);
  }

  // ---- receipts: a red-on-base claim's are judged against its base record; a deferred claim's never carry a baseline
  const receipts = realign.receiptsOf(stateDir, run.run_id);
  const records = Object.fromEntries((created.verification_baseline_container ?? []).map((r) => [r.claim, r]));
  for (const r of receipts) {
    if (redClaims.includes(r.claim)) {
      want(r.strategy === "baseline-delta", `receipt ${r.evidence_id} of red-on-base ${r.claim} has strategy ${r.strategy}`);
      want(r.baseline_digest === records[r.claim]?.digest, `receipt ${r.evidence_id} of ${r.claim} carries baseline_digest ${r.baseline_digest}, not the base record's`);
    }
    if (deferredClaims.includes(r.claim)) {
      want(r.strategy === "absolute", `receipt ${r.evidence_id} of deferred ${r.claim} has strategy ${r.strategy}`);
      want(!Object.hasOwn(r, "baseline_digest"), `receipt ${r.evidence_id} of deferred ${r.claim} carries baseline_digest ${r.baseline_digest}`);
    }
  }
  const redReceipts = receipts.filter((r) => redClaims.includes(r.claim)).length;
  let lateReceipts = 0;
  if (c.late !== undefined) {
    const claim = producerClaims[c.late];
    const mine = receipts.filter((r) => r.claim === claim);
    lateReceipts = mine.length;
    const step = c.producers[c.late].step;
    const landed = c.waves.findIndex((wave) => wave.includes(step)) + 1;
    want(landed > 2, `the late command's producer landed in wave ${landed}, not after wave 2`);
    // `staleLate` (a negative control): from the wave after the producer landed, each merge is read as citing the receipt
    // the producer's own merge recorded, which is bound to an earlier head, so the case must fail
    if (c.staleLate) {
      const first = lateRows.find((r) => r.wave === landed)?.evidence ?? null;
      for (const r of lateRows) if (r.wave > landed) r.evidence = first;
    }
    for (const { wave, rows, preexisting, failing, head, evidence } of lateRows) {
      if (wave < landed) { want(rows.length === 0, `wave ${wave}: the late command ran before its producer landed`); continue; }
      // the merge's own runtime evidence for the claim: a verified absolute receipt bound to this merged head, no baseline.
      // A merge the late command failed on the host (lateRed) records no runtime evidence; any receipt it does cite is still
      // absolute, without a baseline, and bound to its head.
      const receipt = evidence ? receipts.find((r) => r.evidence_id === evidence) : null;
      if (!c.lateRed || evidence) want(!!receipt, `wave ${wave}: the merge at ${head} recorded no receipt for the late claim ${claim} (runtime_evidence ${evidence})`);
      if (receipt) {
        want(receipt.claim === claim, `wave ${wave}: the merge's evidence ${evidence} for ${claim} is a receipt of ${receipt.claim}`);
        if (!c.lateRed) want(receipt.outcome === "verified", `wave ${wave}: the late claim's receipt ${evidence} has outcome ${receipt.outcome}`);
        want(receipt.strategy === "absolute", `wave ${wave}: the late claim's receipt ${evidence} has strategy ${receipt.strategy}`);
        want(!Object.hasOwn(receipt, "baseline_digest"), `wave ${wave}: the late claim's receipt ${evidence} carries baseline_digest ${receipt.baseline_digest}`);
        const heads = Object.values(receipt.source?.heads ?? {});
        want(heads.includes(head), `wave ${wave}: the late claim's receipt ${evidence} is bound to ${JSON.stringify(heads)}, not the merged head ${head}`);
      }
      want(rows.length >= 1, `wave ${wave}: the late command was not run at the merge`);
      for (const row of rows) {
        want(row.strategy === "absolute", `wave ${wave}: the late command's host row has strategy ${row.strategy}`);
        want(!Object.hasOwn(row, "baseline_count") && !Object.hasOwn(row, "new_sigs"), `wave ${wave}: the late command's host row was judged by delta: ${JSON.stringify({ baseline_count: row.baseline_count, new_sigs: row.new_sigs })}`);
      }
      want(!preexisting, `wave ${wave}: the late command was judged pre-existing`);
      if (c.lateRed) want(failing, `wave ${wave}: the late command printed a base failure and exited 2, but the merge did not fail it`);
    }
    if (!c.lateRed) want(lateReceipts >= 1 && mine.every((r) => r.strategy === "absolute" && !Object.hasOwn(r, "baseline_digest")), `the late command's receipts: ${JSON.stringify(mine.map((r) => ({ strategy: r.strategy, baseline_digest: r.baseline_digest })))}`);
  }
  process.stdout.write(`CASE merges=${merges} red_receipts=${redReceipts} late_receipts=${lateReceipts}\n`);
  return problems;
}

const caseAt = process.argv.indexOf("--case");
if (caseAt >= 0) {
  const c = JSON.parse(process.argv[caseAt + 1]);
  let code = 1;
  try {
    const problems = await runCase(c);
    if (problems.length) console.error(problems.join("\n"));
    code = problems.length ? 1 : 0;
  } catch (err) { console.error(err?.stack ?? err); }
  process.exit(code);
}

// ---- the parent: the pins
const { default: test } = await import("node:test");
const { default: assert } = await import("node:assert/strict");
const { fc, runProperty } = await import("./helpers/pbt.mjs");

function spawnCase(c) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [SELF, "--case", JSON.stringify(c)], { env, encoding: "utf8", timeout: 600000 });
}
const seen = { cases: 0, multiWave: 0, groupedWave: 0, redReceipts: 0 };
const holdsInChild = (c) => {
  const child = spawnCase(c);
  if (child.status !== 0) console.error(child.stderr);
  const m = /CASE merges=(\d+) red_receipts=(\d+)/.exec(child.stdout ?? "");
  if (m) {
    seen.cases += 1;
    if (Number(m[1]) > 1) seen.multiWave += 1;
    if (c.waves.some((w) => w.length > 1)) seen.groupedWave += 1;
    if (Number(m[2]) > 0) seen.redReceipts += 1;
  }
  return child.status === 0;
};

// Plans with at least one red-on-base command, deferred commands of both kinds, and generated merge orders: a permutation
// of the steps cut into waves of one or more tasks.
const cases = fc.integer({ min: 1, max: 3 }).chain((steps) => fc.record({
  steps: fc.constant(steps),
  order: fc.shuffledSubarray(Array.from({ length: steps }, (_, s) => s + 1), { minLength: steps, maxLength: steps }),
  cuts: fc.array(fc.boolean(), { minLength: steps, maxLength: steps }),
  reds: fc.array(fc.record({ candidate: fc.integer({ min: 0, max: CANDIDATES.length - 1 }) }), { minLength: 1, maxLength: 2 }),
  producers: fc.array(fc.record({ step: fc.integer({ min: 1, max: steps }) }), { maxLength: 2 }),
  suffixed: fc.array(fc.record({ step: fc.integer({ min: 1, max: steps }) }), { maxLength: 1 }),
  retryFirst: fc.boolean(),
})).map(({ order, cuts, ...c }) => {
  const waves = [];
  for (const [k, n] of order.entries()) { if (k === 0 || cuts[k]) waves.push([]); waves[waves.length - 1].push(n); }
  return { ...c, waves };
});

const bindingCase = { steps: 3, waves: [[2], [1, 3]], reds: [{ candidate: 0 }, { candidate: 1 }], producers: [{ step: 1 }], suffixed: [{ step: 3 }] };

// The same retry in a workspace merge: two repos, each with its own run base (changed_from). Wave 1's merge runs twice before
// it is recorded; both attempts measure every repo's baseline on that repo's base, and the result binds the baseline to it.
function workspaceRetryHolds() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "rt-baseline-ws-retry-")));
  try {
    const gitIn = (repo, ...args) => spawnSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).stdout.trim();
    const ws = path.join(root, "merge");
    const repos = ["api", "web"].map((alias, i) => {
      const repo = path.join(root, alias);
      fs.mkdirSync(path.join(repo, "scripts"), { recursive: true });
      gitIn(repo, "init", "-q", "-b", "main");
      gitIn(repo, "config", "user.email", "fixture@example.invalid");
      gitIn(repo, "config", "user.name", "fixture");
      fs.writeFileSync(path.join(repo, "scripts", "red.sh"), `git rev-parse HEAD\nprintf '%s' '${redOutput(i)}'\nexit 2\n`);
      gitIn(repo, "add", ".");
      gitIn(repo, "commit", "-qm", "base");
      const changed_from = gitIn(repo, "rev-parse", "HEAD");
      gitIn(repo, "branch", "integration");
      gitIn(repo, "checkout", "-qb", "lane");
      fs.writeFileSync(path.join(repo, `lane-${alias}.txt`), "lane change\n");
      gitIn(repo, "add", ".");
      gitIn(repo, "commit", "-qm", "lane change");
      return { alias, repo, changed_from, worktree: path.join(ws, alias), branch: "integration", lanes: [{ id: `L-${i + 1}`, task_id: `T-${i + 1}`, branch: "lane" }] };
    });
    const manifest = path.join(root, "manifest.json");
    fs.writeFileSync(manifest, JSON.stringify({ wave: 1, baseline: true, lanes: [], repos, checks: { verification: repos.map((r) => ({ cmd: `SR_REPO=${r.alias} bash scripts/red.sh` })) } }));
    const attempt = (n) => {
      const out = path.join(root, `out-${n}`);
      const ran = spawnSync(process.execPath, [path.join(TRACKER, "bin", "wave-merge.mjs"), "--workspace-root", ws, "--manifest", manifest, "--out-dir", out,
        "--path-env", process.env.PATH ?? "/usr/bin:/bin"], { encoding: "utf8", timeout: 120000 });
      return JSON.parse(fs.readFileSync(path.join(out, "result.json"), "utf8") || "null") ?? assert.fail(ran.stderr);
    };
    // both attempts run first; the tree each baseline ran on is checked before the binding the result reports
    const results = [attempt(1), attempt(2)];
    for (const [k, result] of results.entries()) {
      const n = k + 1;
      assert.equal(result.baseline?.length, repos.length, `attempt ${n}: ${JSON.stringify(result)}`);
      repos.forEach((r, i) => {
        if (n === 2) assert.notEqual(result.repos[r.alias].base_sha, r.changed_from, `attempt 2 found ${r.alias}'s integration branch on its base: not a retry past it`);
        assert.equal(fs.readFileSync(result.baseline[i].log, "utf8"), `${r.changed_from}\n${redOutput(i)}`, `attempt ${n}: ${r.alias}'s baseline ran off its run base`);
      });
    }
    for (const r of repos) assert.equal(gitIn(r.worktree, "rev-parse", "--abbrev-ref", "HEAD"), "integration", `${r.alias}'s worktree left its integration branch`);
    for (const [k, result] of results.entries())
      for (const r of repos) assert.equal(result.repos[r.alias].baseline_sha, r.changed_from, `attempt ${k + 1}: ${r.alias}'s baseline is bound to ${result.repos[r.alias].baseline_sha}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

let p21 = null;
const bodyP21 = () => (p21 ??= (async () => {
  runProperty("P-2.1 every baseline is bound to the run's base", cases, holdsInChild, { numRuns: 8 });
  // the falsifying example as a negative control: a baseline taken as the integration head after the second merge fails
  runProperty("P-2.1 baseline binding (control)", fc.constant({ ...bindingCase, waves: [[1], [2], [3]], control: true }), holdsInChild, { expectFailure: true, numRuns: 1 });
  // the control's failures name the base bindings themselves, not only the run's base_sha
  const control = spawnCase({ ...bindingCase, waves: [[1], [2], [3]], control: true });
  assert.notEqual(control.status, 0);
  assert.match(control.stderr, /after wave 2: container record of /);
  assert.match(control.stderr, /after wave 2: host verification_baseline\.sha /);
  assert.ok(seen.cases >= 9, JSON.stringify(seen));
  assert.ok(seen.multiWave >= 2, `too few generated cases had more than one merge: ${JSON.stringify(seen)}`);
  assert.ok(seen.groupedWave >= 1, `no generated case merged two tasks in one wave: ${JSON.stringify(seen)}`);
  assert.ok(seen.redReceipts >= 2, `too few cases judged a red-on-base claim in the container: ${JSON.stringify(seen)}`);
  const fixed = spawnCase(bindingCase);
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.match(fixed.stdout, /CASE merges=2 red_receipts=[1-9]/);
  // wave 1's merge run twice before it is recorded: the retry's baseline is still captured on the base
  const retried = spawnCase({ ...bindingCase, retryFirst: true });
  assert.equal(retried.status, 0, retried.stderr);
  assert.match(retried.stdout, /CASE merges=2 red_receipts=[1-9]/);
  workspaceRetryHolds();
})());

// a four-step build landing one step per wave: the late command's producer, step 3, lands in wave 3, and wave 4 follows
const lateCase = (lateRed) => ({ steps: 4, waves: [[1], [2], [3], [4]], reds: [{ candidate: 0 }], producers: [{ step: 3 }], suffixed: [], late: 0, lateRed });
let p22 = null;
const bodyP22 = () => (p22 ??= (async () => {
  const passing = spawnCase(lateCase(false));
  assert.equal(passing.status, 0, passing.stderr);
  assert.match(passing.stdout, /CASE merges=4 red_receipts=[1-9]\d* late_receipts=[1-9]/, "the late command was checked in the container after it landed");
  // the late command prints red-on-base command 0's literal base output and exits 2: borrowing any baseline would make it
  // pre-existing, judged absolutely it fails
  const red = spawnCase(lateCase(true));
  assert.equal(red.status, 0, red.stderr);
  assert.match(red.stdout, /CASE merges=4/);
  // negative control: every merge after the producer's reads as citing the producer merge's receipt, bound to an earlier
  // head. Some late receipt still exists and is absolute, but the merged head it should bind to has none, so the case fails.
  const stale = spawnCase({ ...lateCase(false), staleLate: true });
  assert.notEqual(stale.status, 0, "a late receipt bound to an earlier head was accepted for a later merge");
  assert.match(stale.stderr, /wave 4: the late claim's receipt E-[0-9a-f]{32} is bound to \[.*\], not the merged head [0-9a-f]{40}/);
})());

test("P-2.1 Property: every container and host baseline of a red-on-base command is captured on the run's base and stays byte-identical through generated merge orders; deferred obligations have none", bodyP21);
test("P-16.1 Property: every container and host baseline of a red-on-base command is captured on the run's base and stays byte-identical through generated merge orders; deferred obligations have none", bodyP21);
test("P-2.2 a Verification command first runnable after wave 2 is judged absolute at every merge and its receipts never carry baseline_digest", bodyP22);
test("P-16.2 a Verification command first runnable after wave 2 is judged absolute at every merge and its receipts never carry baseline_digest", bodyP22);
