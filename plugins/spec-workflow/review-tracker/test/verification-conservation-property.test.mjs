// Conservation of Verification obligations (AC-11): every declared non-manual Verification bullet keeps exactly one
// disposition (verified, pending, deferred, blocked, waived) through generated sequences of route, iterate, attest, merge,
// gate, tracker reload and impl_status; a manual bullet keeps its receipt requirement; `complete` is accepted only when
// every obligation is verified or waived, and whenever it is refused completion_blockers names each other one with its
// disposition. A waived obligation is reported apart from verified ones; a blocked one refuses completion.
//
// Every property case runs in a child process of this file (`--case <json>`), handled here before any test registers: the
// child builds one rules-2 build in its own temp directory with its own fake docker and exits 0 when the case holds.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
const TRACKER = path.join(HERE, "..");
const RED_TSC = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.\nFound 1 error.\n";
const DISPOSITIONS = ["verified", "pending", "deferred", "blocked", "waived"];
const KINDS = ["passing", "red", "producer", "suffix", "unresolvable", "waived", "manual"];

// The command of bullet i of a kind (manual bullets have none); a bullet may name its own.
const commandOf = (kind, i, b = {}) => b.cmd ?? ({
  passing: `bash scripts/pass-${i}.sh`,
  red: `bash scripts/red-${i}.sh`,
  producer: `bash scripts/made-${i}.sh`,
  suffix: `bash scripts/suf-${i}.sh`,
  unresolvable: `./tools/verify-${i}.sh`,
  waived: `bash scripts/waived-${i}.sh`,
})[kind] ?? null;

function planText(c) {
  const files = Array.from({ length: c.steps }, (_, s) => [`src/f${s + 1}.txt`, ...c.bullets.flatMap((b, i) => (b.kind === "producer" && b.step === s + 1 ? [`scripts/made-${i}.sh`] : []))]);
  const steps = files.map((fs_, s) => `### Step ${s + 1}. Add file ${s + 1}\nDepends on: none\nFiles: ${fs_.map((f) => `\`${f}\``).join(", ")}\n`).join("\n");
  const rows = files.map((_, s) => `| AC-${s + 1} | ${s + 1} | [static_assertion] [new] \`test -f src/f${s + 1}.txt\` |`).join("\n");
  const bullets = c.bullets.map((b, i) => b.kind === "manual" ? `- [manual:m${i}] Look at page ${i} and confirm it renders.`
    : b.kind === "suffix" ? `- \`${commandOf(b.kind, i, b)}\` after step ${b.step}` : `- \`${commandOf(b.kind, i, b)}\``).join("\n");
  return `# conservation fixture\n> Status: APPROVED by user on 2026-12-04\n\n## Steps\n\n${steps}\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${rows}\n\n## Verification\n\n${bullets}\n`;
}

async function runCase(c) {
  const problems = [];
  const want = (ok, what) => { if (!ok) problems.push(what); };
  const realign = await import("./helpers/realign.mjs");
  const { commandClaim } = await import("../server/orbstack.mjs");
  const root = realign.tmpRoot("rt-conservation-");
  const stateDir = path.join(root, "state");
  fs.mkdirSync(path.join(root, "home"));
  process.env.HOME = path.join(root, "home");
  for (const k of ["TYPESAFE_API_KEY", "REVIEW_TRACKER_JEV_FAKE", "SPEC_RALPH_EXECUTOR_CMD"]) delete process.env[k];
  Object.assign(process.env, { REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions") });
  const { tools } = await import("../server/review-tracker.mjs");
  const D = realign.drivers(tools);
  const dock = realign.installFakeDocker(root, {});

  const ok = "#!/bin/sh\necho ok\n";
  const baseFiles = {};
  c.bullets.forEach((b, i) => {
    if (["passing", "suffix", "waived"].includes(b.kind)) baseFiles[`scripts/${{ passing: "pass", suffix: "suf", waived: "waived" }[b.kind]}-${i}.sh`] = b.hostFails ? "#!/bin/sh\necho broken\nexit 1\n" : ok;
    if (b.kind === "red") baseFiles[`scripts/red-${i}.sh`] = `#!/bin/sh\nprintf '%s' '${RED_TSC}'\nexit 2\n`;
  });
  const template = path.join(root, "made.sh");
  realign.write(template, "#!/bin/sh\necho made ok\n");
  const repo = realign.makeRepo(root, "repo", { stateDir, files: baseFiles });
  const plan = path.join(root, "plan.md");
  realign.write(plan, planText(c));

  const commands = c.bullets.map((b, i) => commandOf(b.kind, i, b));
  const obligationClaims = commands.filter(Boolean).map(commandClaim);
  const manualClaims = c.bullets.flatMap((b, i) => (b.kind === "manual" ? [`manual:m${i}`] : []));
  const waived = Object.fromEntries(c.bullets.flatMap((b, i) => (b.kind === "waived" ? [[commandClaim(commandOf(b.kind, i, b)), "shown only on the deployed site"]] : [])));
  const redClaims = c.bullets.flatMap((b, i) => (b.kind === "red" ? [commandClaim(commandOf(b.kind, i))] : []));
  const checked = [...Array.from({ length: c.steps }, (_, s) => `AC-${s + 1}`), ...obligationClaims.filter((cl) => !Object.hasOwn(waived, cl))];
  const bypass = c.bullets.some((b) => b.kind === "unresolvable");
  const run = await realign.createNewRulesBuild(tools, root, {
    repo, plan,
    runtime: { checks: Object.fromEntries(checked.map((cl) => [cl, realign.checkFor(cl)])), ...(manualClaims.length ? { manual_checks: Object.fromEntries(manualClaims.map((m) => [m, `look at ${m}`])) } : {}) },
    ...(Object.keys(waived).length ? { unprovable: waived } : {}),
    params: bypass ? { preflight_verification: false, preflight_bypass_reason: "a Verification tool has no producer yet" } : { preflight_verification: true },
    probes: Object.fromEntries(redClaims.map((cl) => [cl, { exit: 2, output: RED_TSC }])),
  });
  const execs = run.preflight.dockerCalls.filter((call) => call.sub === "exec");
  if (bypass) {
    want(execs.length === 0, `a bypassed preflight issued ${execs.length} probe exec(s)`);
    want(realign.read(run.state_file).preflight_verification?.policy === "bypassed", "the bypassed run records policy bypassed");
  } else {
    for (const [i, b] of c.bullets.entries()) {
      if (b.kind !== "red") continue;
      const item = run.preflight.environment.find((e) => e.kind === "verification" && e.item === commandOf("red", i));
      want(item?.disposition === "baseline-captured", `red-on-base bullet ${i} preflighted ${item?.disposition}`);
    }
  }
  dock.setControl({ exec: [...redClaims.map((cl) => ({ when: `web echo ${cl}: ok`, status: 2, stdout: RED_TSC })), ...realign.execRules([...checked.filter((cl) => !redClaims.includes(cl)), ...manualClaims])] });

  const status = () => D.call("impl_status", { run_id: run.run_id });
  const reloaded = () => {
    const script = `const { tools } = await import(${JSON.stringify(path.join(TRACKER, "server", "review-tracker.mjs"))}); const r = await tools.impl_status.run({ run_id: ${JSON.stringify(run.run_id)} }); process.stdout.write(JSON.stringify({ verification_obligations: r.verification_obligations, completion_blockers: r.completion_blockers }));`;
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8", timeout: 120000 });
    if (child.status !== 0) throw new Error(`reload failed: ${child.stderr}`);
    return JSON.parse(child.stdout);
  };
  const allowed = c.allowed ?? DISPOSITIONS;
  const conserve = (view, where) => {
    const obligations = view.verification_obligations ?? [];
    for (const claim of obligationClaims) {
      const mine = obligations.filter((o) => o.claim === claim);
      want(mine.length === 1, `${where}: ${claim} appears ${mine.length} times`);
      if (mine.length === 1) want(allowed.includes(mine[0].disposition), `${where}: ${claim} has disposition ${mine[0].disposition}`);
    }
    want(obligations.length === obligationClaims.length, `${where}: ${obligations.length} obligations for ${obligationClaims.length} bullets`);
    for (const m of manualClaims) want(!obligations.some((o) => o.claim === m), `${where}: manual ${m} became an obligation`);
    const stored = realign.read(run.state_file);
    for (const m of manualClaims) want((stored.manual_verification ?? []).includes(m), `${where}: manual ${m} lost its receipt requirement`);
    if (stored.outcome) return;
    const blockers = view.completion_blockers ?? [];
    for (const o of obligations.filter((x) => x.disposition !== "verified" && x.disposition !== "waived")) {
      const lines = blockers.filter((l) => l.includes(o.claim));
      want(lines.length === 1 && lines[0].includes(`is ${o.disposition}`), `${where}: ${o.claim} (${o.disposition}) has blocker lines ${JSON.stringify(lines)}`);
    }
    if (!blockers.length) want(obligations.every((o) => o.disposition === "verified" || o.disposition === "waived"), `${where}: no blocker while an obligation is neither verified nor waived`);
  };

  const executor = (n) => [`mkdir -p src && echo ${n} > src/f${n}.txt`, ...c.bullets.flatMap((b, i) => (b.kind === "producer" && b.step === n && !b.forget ? [`mkdir -p scripts && cp '${template}' scripts/made-${i}.sh`] : []))].join(" && ");
  const stages = Array.from({ length: c.steps }, (_, s) => ["route", "iterate", "attest", "merge", "gate"].map((stage) => ({ stage, n: s + 1 }))).flat();
  let next = 0;
  let lane = null;
  let stuck = false;
  let merges = 0;
  let manualRefusals = 0;
  const advance = async () => {
    if (stuck || next >= stages.length) return;
    const { stage, n } = stages[next];
    const task = `T-${n}`;
    try {
      if (stage === "route") await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: task }] });
      if (stage === "iterate") lane = (await D.iterate(run, task, executor(n))).lane;
      if (stage === "attest") await D.attest(run, lane.lane_id, task);
      if (stage === "merge") {
        const assigned = await D.assignMerge(run);
        if (manualClaims.length) {
          const result = realign.read(assigned.result_path);
          const green = result.all_checks_passed === true && !result.conflicts?.length && !result.errors?.length;
          let recorded = false;
          try { await D.call("record_wave_merge", { run_id: run.run_id }); recorded = true; }
          catch (err) {
            for (const m of manualClaims) want(err.message.includes(m), `the merge refused without manual receipt names ${m}: ${err.message}`);
            if (manualClaims.every((m) => err.message.includes(m))) manualRefusals += 1;
          }
          if (recorded) {
            want(!green, `a green merge without the manual receipt for ${manualClaims.join(", ")} was not refused`);
            merges += 1;
            next += 1;
            return;
          }
        }
        for (const m of manualClaims) {
          const started = await D.call("start_deployment", { run_id: run.run_id });
          try { await D.call("run_claim_check", { run_id: run.run_id, deployment_id: started.deployment_id, claim: m, ...realign.checkFor(m) }); }
          finally { await D.call("stop_deployment", { run_id: run.run_id, deployment_id: started.deployment_id }); }
        }
        await D.call("record_wave_merge", { run_id: run.run_id });
        merges += 1;
      }
      if (stage === "gate") await D.gateReview(run);
      next += 1;
    } catch (err) {
      stuck = true;
      const noContainerBaseline = stage === "merge" && bypass && redClaims.some((cl) => err.message.includes(cl)) && /^OrbStack evidence required for /.test(err.message);
      if (!noContainerBaseline) problems.push(`${stage} ${task}: ${err.message}`);
    }
  };
  conserve(await status(), "after create");
  for (const op of c.ops) {
    if (op === "advance") await advance();
    if (op === "reload") {
      const fresh = reloaded();
      const here = await status();
      want(JSON.stringify(fresh.verification_obligations) === JSON.stringify(here.verification_obligations), "a reloaded tracker derives the same dispositions");
      conserve(fresh, "after reload");
    }
    conserve(await status(), `after ${op}`);
  }
  const before = await status();
  conserve(before, "before close");
  let closed = null;
  try { closed = await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" }); }
  catch (err) {
    want(err.message === `complete refused: ${before.completion_blockers[0]}`, `the refusal names the first blocker: ${err.message}`);
  }
  if (closed) {
    want(closed.outcome === "complete", `close returned ${closed.outcome}`);
    want(before.verification_obligations.every((o) => o.disposition === "verified" || o.disposition === "waived"), `complete accepted with ${JSON.stringify(before.verification_obligations.map((o) => o.disposition))}`);
  }
  if (c.check === "report") {
    const [waivedClaim] = Object.keys(waived);
    const report = fs.readFileSync(path.join(path.dirname(run.state_file), "report.md"), "utf8");
    const proof = report.split("\n## ").find((x) => x.startsWith("Proof")) ?? "";
    const list = (heading) => (proof.split(`${heading}\n\n`)[1] ?? "").split("\n\n")[0].split("\n").filter((l) => l.startsWith("- "));
    want(closed?.outcome === "complete", "the build with a waived obligation closed complete");
    want(list("Not shown locally:").some((l) => l.startsWith(`- ${waivedClaim}:`)), `the waived obligation is under Not shown locally: ${proof}`);
    const verifiedLines = (proof.split("Verified obligations:\n\n")[1] ?? "").split("\n\n")[0].split("\n");
    const others = obligationClaims.filter((cl) => cl !== waivedClaim);
    want(verifiedLines.length === others.length && others.every((cl, i) => verifiedLines[i].startsWith(`- ${cl}: `)), `exactly the other obligations are listed as verified: ${JSON.stringify(verifiedLines)}`);
    want(!verifiedLines.some((l) => l.includes(waivedClaim)), `the waived obligation is not listed as verified: ${proof}`);
  }
  if (c.check === "waived-host-fails") {
    const [waivedClaim] = Object.keys(waived);
    const o = before.verification_obligations.find((x) => x.claim === waivedClaim);
    want(o?.disposition === "pending", `a waived obligation whose host check fails is ${o?.disposition}, not waived`);
    want(!closed, "a failing host check of a waived obligation refuses complete");
  }
  if (c.check === "blocked") {
    const blocked = before.verification_obligations.find((o) => o.state === "blocked");
    want(!closed, "complete was refused");
    want(before.completion_blockers.length === 1, `the blocked obligation is the only blocker: ${JSON.stringify(before.completion_blockers)}`);
    want(before.completion_blockers[0] === `Verification obligation ${blocked?.claim} (\`${blocked?.cmd}\`) is blocked: ${blocked?.reason}`, `the blocker names it: ${before.completion_blockers[0]}`);
    want(blocked?.reason === `no declared producer for ${blocked?.named_paths?.[0]}`, `its reason: ${blocked?.reason}`);
  }
  process.stdout.write(`CASE ${closed ? "closed" : "refused"} merges=${merges} manual_refusals=${manualRefusals}\n`);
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
  return spawnSync(process.execPath, [SELF, "--case", JSON.stringify(c)], { env, encoding: "utf8", timeout: 300000 });
}
const outcomes = { closed: 0, refused: 0, merged: 0, manualRefused: 0 };
const holdsInChild = (c) => {
  const child = spawnCase(c);
  if (child.status !== 0) console.error(child.stderr);
  const m = /CASE (closed|refused) merges=(\d+)/.exec(child.stdout ?? "");
  if (m) { outcomes[m[1]] += 1; if (Number(m[2]) > 0) outcomes.merged += 1; }
  if (Number(/manual_refusals=(\d+)/.exec(child.stdout ?? "")?.[1] ?? 0) > 0) outcomes.manualRefused += 1;
  return child.status === 0;
};

const cases = fc.integer({ min: 1, max: 2 }).chain((steps) => fc.record({
  steps: fc.constant(steps),
  bullets: fc.array(fc.record({ kind: fc.constantFrom(...KINDS), step: fc.integer({ min: 1, max: steps }), forget: fc.boolean() }), { minLength: 1, maxLength: 6 }),
  ops: fc.array(fc.oneof({ arbitrary: fc.constant("advance"), weight: 6 }, { arbitrary: fc.constant("reload"), weight: 1 }, { arbitrary: fc.constant("status"), weight: 1 }), { minLength: 2, maxLength: 14 }),
}));
const control = { steps: 1, bullets: [{ kind: "producer", step: 1, forget: false }], ops: ["status"], allowed: ["verified"] };

test("P-11.1 every non-manual Verification bullet keeps exactly one disposition through generated create, route, merge, gate and reload sequences", () => {
  runProperty("P-11.1 obligation conservation", cases, holdsInChild, { numRuns: 50 });
  runProperty("P-11.1 obligation conservation (control)", fc.constant(control), holdsInChild, { expectFailure: true, numRuns: 1 });
  assert.ok(outcomes.closed + outcomes.refused >= 50, JSON.stringify(outcomes));
  assert.ok(outcomes.merged >= 10, `too few generated cases recorded a merge: ${JSON.stringify(outcomes)}`);
  assert.ok(outcomes.manualRefused >= 3, `too few generated cases saw a merge refused for a missing manual receipt: ${JSON.stringify(outcomes)}`);
  const manualOnly = spawnCase({ steps: 1, bullets: [{ kind: "manual", step: 1, forget: false }, { kind: "passing", step: 1, forget: false }], ops: Array(5).fill("advance") });
  assert.equal(manualOnly.status, 0, manualOnly.stderr);
  assert.match(manualOnly.stdout, /CASE closed merges=1 manual_refusals=1/, "a green merge is refused without the manual receipt, then records and closes once it is issued");
});

test("P-11.2 complete is accepted only when every obligation is verified or waived, and each refusal lists every other obligation", () => {
  const before = { ...outcomes };
  const complete = fc.integer({ min: 1, max: 2 }).chain((steps) => fc.record({
    steps: fc.constant(steps),
    bullets: fc.array(fc.record({ kind: fc.constantFrom(...KINDS), step: fc.integer({ min: 1, max: steps }), forget: fc.boolean() }), { minLength: 1, maxLength: 4 }),
    ops: fc.constant(Array.from({ length: 5 * steps }, () => "advance")),
  }));
  runProperty("P-11.2 completion needs every obligation verified or waived", complete, holdsInChild, { numRuns: 12 });
  runProperty("P-11.2 completion (control)", fc.constant(control), holdsInChild, { expectFailure: true, numRuns: 1 });
  assert.ok(outcomes.closed > 0, `no case closed complete: ${JSON.stringify(outcomes)}`);
  assert.ok(outcomes.refused > before.refused, `no case was refused: ${JSON.stringify(outcomes)}`);
  const closing = spawnCase({ steps: 1, bullets: [{ kind: "passing", step: 1, forget: false }, { kind: "producer", step: 1, forget: false }, { kind: "waived", step: 1, forget: false }], ops: Array(5).fill("advance") });
  assert.equal(closing.status, 0, closing.stderr);
  assert.match(closing.stdout, /CASE closed/, "a build with every obligation verified or waived closes complete");
  const refusing = spawnCase({ steps: 1, bullets: [{ kind: "producer", step: 1, forget: true }], ops: Array(5).fill("advance") });
  assert.equal(refusing.status, 0, refusing.stderr);
  assert.match(refusing.stdout, /CASE refused/, "a build whose script never appeared is refused");
});

test("P-11.3 a waived obligation is reported under Not shown locally and not as verified, and its host check still has to pass", () => {
  const waived = { kind: "waived", step: 1, forget: false };
  const reported = spawnCase({ steps: 1, bullets: [{ kind: "passing", step: 1, forget: false }, waived], ops: Array(5).fill("advance"), check: "report" });
  assert.equal(reported.status, 0, reported.stderr);
  assert.match(reported.stdout, /CASE closed/);
  const failing = spawnCase({ steps: 1, bullets: [{ ...waived, hostFails: true }], ops: Array(5).fill("advance"), check: "waived-host-fails" });
  assert.equal(failing.status, 0, failing.stderr);
  assert.match(failing.stdout, /CASE refused/);
});

test("P-11.4 a bypassed run whose ./tools/verify.sh obligation is blocked cannot close complete once every other check passes", () => {
  const child = spawnCase({ steps: 1, bullets: [{ kind: "passing", step: 1, forget: false }, { kind: "unresolvable", step: 1, forget: false, cmd: "./tools/verify.sh" }], ops: Array(5).fill("advance"), check: "blocked" });
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /CASE refused/);
});
