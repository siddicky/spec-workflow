/**
 * Runs the tracker of the commit in the working directory through KI-2's scenarios and prints what it did.
 * Each logged value but `Gate` is read from the state files after the call. `Gate` is the answer of the tracker's `gate_status`.
 * A line is refused when the tracker threw.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runDriver } from "./processes.mjs";

const TRACKER = path.resolve("plugins/spec-workflow/review-tracker");
const load = (file) => import(pathToFileURL(path.join(TRACKER, file)));

const H = "hardening";
const P = "production";
const FINDING_SLOTS = 4;
const OPERATOR = null;
const ORIGINAL_REPORTERS = [OPERATOR, "codex", OPERATOR, "claude-blind"];
const LANES = ["claude-blind", "codex"];
const TASKS = ["T-1", "T-2"];
const SERVICES = { web: { build: { context: "." } } };
const CLAIM = { scope_kind: "requirement", scope_ref: "AC-1", trigger: "GET /", consequence: "no body", evidence: "ran it" };

const add = (k) => ["add", { k }];
const again = (f, k) => ["again", { f, k }];
const link = (f, g) => ["link", { f, g }];
const gate = ["gate", {}];
const next = ["next", {}];

const STARTS = {
  firstGate: [],
  settled: [add(H), gate, next],
  settledAndOpen: [add(H), add(P), gate, next],
  linkedAfterGate: [add(H), again(1, H), add(H), gate, link(1, 2), gate, next],
  reportedAfterGate: [add(P), again(1, H), add(H), gate, again(2, P), next],
};

const closings = (child, root) => [
  [gate],
  [link(child, root), gate],
  [link(root, child), next, gate],
];
const newerFindings = (child, root, newer) => [
  [add(H), link(root, newer), link(newer, child), gate],
  [add(P), gate, link(newer, root), gate],
];
const newerReports = (child, root) => [
  [again(root, P), gate],
  [again(child, H), gate, gate],
  [gate, again(child, P), gate],
];
const unknownFindings = (child, unknown) => [
  [link(child, unknown), again(unknown, H), link(unknown, child), gate],
];

const everyEnd = (child, root, newer) => [
  ...closings(child, root), ...newerFindings(child, root, newer), ...newerReports(child, root), ...unknownFindings(child, FINDING_SLOTS),
];
const joined = (heads, endsOf) => heads.flatMap(({ steps, child, root, newer }) => endsOf(child, root, newer).map((end) => [...steps, ...end]));
const bothWays = (steps, a, b, newer) => [
  { steps: [...steps, link(b, a)], child: b, root: a, newer },
  { steps: [...steps, link(a, b)], child: a, root: b, newer },
];

const SCENARIOS = [
  ["settled", joined([...bothWays([add(P)], 1, 2, 3), { steps: [add(H), link(2, 1)], child: 2, root: 1, newer: 3 }], everyEnd)],
  ["settledAndOpen", joined([
    ...bothWays([], 1, 2, 3),
    ...bothWays([add(P)], 1, 3, 4),
    { steps: [add(H), link(3, 2)], child: 3, root: 2, newer: 4 },
  ], (child, root, newer) => [closings(child, root)[1], newerFindings(child, root, newer)[1], ...newerReports(child, root).slice(0, 2)])],
  ["firstGate", [
    [gate, gate],
    [next, add(P), gate],
    ...joined([P, H].flatMap((first) => [P, H].flatMap((second) => bothWays([add(first), add(second)], 1, 2, 3))), (child, root, newer) => [
      closings(child, root)[2], ...newerFindings(child, root, newer), newerReports(child, root)[1],
    ]),
  ]],
  ["linkedAfterGate", joined([
    { steps: [add(P), link(3, 2)], child: 3, root: 2, newer: 4 },
    { steps: [add(P), link(3, 1)], child: 3, root: 2, newer: 4 },
    { steps: [add(H), link(2, 3), link(3, 1)], child: 3, root: 2, newer: 4 },
  ], (child, root, newer) => [closings(child, root)[0], newerFindings(child, root, newer)[1], newerReports(child, root)[0], newerReports(child, root)[2]])],
  ["reportedAfterGate", [
    ...joined(bothWays([], 1, 2, 3), (child, root, newer) => [closings(child, root)[0], ...newerFindings(child, root, newer)]),
    ...joined([P, H].map((k) => ({ steps: [add(k), link(3, 2)], child: 3, root: 2 })), closings),
  ]],
].flatMap(([start, continuations]) => continuations.map((steps) => ({ start, steps })));

const idOfNew = (f) => `F-${String(f).padStart(3, "0")}`;

async function openTracker() {
  process.env.REVIEW_TRACKER_REX = "0";
  const { setupTestEnv } = await load("test/helpers/env.mjs");
  const helpers = await load("test/helpers/realign.mjs");
  const env = setupTestEnv("replay-ki2-");
  const { tools, ToolError } = await load("server/review-tracker.mjs");
  const probes = Array.from({ length: FINDING_SLOTS }, (_, n) => idOfNew(n + 1)).map((id) => ({ when: `probe ${id}`, stdout: `${id}: wrong\n` }));
  helpers.installFakeDocker(env.root, { model: { services: SERVICES }, exec: [...probes, ...helpers.execRules(["AC-1", "AC-2"])] });
  return { env, helpers, ToolError, tools, drive: helpers.drivers(tools) };
}

function writeExecutor({ env, helpers }, n) {
  const file = path.join(env.root, `executor-${n}.sh`);
  helpers.write(file, `#!/bin/sh
mkdir -p src
echo ${n} > src/f${n}.txt
git add -A
git -c commit.gpgsign=false commit -qm f${n}
`);
  fs.chmodSync(file, 0o755);
  return file;
}

const classOf = ({ test_hardening }) => (test_hardening ? H : P);
const NO_FINDING = { ex: false, cyc: 0, cls: H, into: 0, st: { has: false, c: 0, keys: { $set: [] } } };

/** The values of the view that the two state files hold. Findings and reports are numbered in the order of the tracker's events. */
function readView({ helpers }, { build, gateFile }) {
  const { cycle, findings } = helpers.read(gateFile);
  const numberOf = (id) => findings.findIndex((finding) => finding.id === id) + 1;
  const reports = findings.flatMap((finding, n) => [
    { on: n + 1, kind: "original", cyc: finding.cycle_added, cls: classOf(finding), event: finding },
    ...finding.independent_reports.filter(({ from_finding }) => !from_finding)
      .map((report) => ({ on: n + 1, kind: "re-report", cyc: report.cycle, cls: classOf(report), event: report })),
  ]).sort((a, b) => a.event.seq - b.event.seq).map((report, n) => ({ ...report, seq: n + 1 }));
  const placeOf = new Map(reports.map(({ seq, cyc, event }) => [`${cyc}:${event.lane}:${event.seq}:${event.severity}`, seq]));
  const placesOf = (keys) => keys.map((key) => {
    if (!placeOf.has(key)) throw new Error(`a settlement names ${key}, which is no report`);
    return placeOf.get(key);
  });
  const settlementOf = ({ capped_settled: settled }) => (settled ? { has: true, c: settled.cycle, keys: { $set: placesOf(settled.settled_report_keys).sort((a, b) => a - b) } } : NO_FINDING.st);
  return {
    findings: Array.from({ length: FINDING_SLOTS }, (_, n) => {
      const finding = findings[n];
      if (!finding) return NO_FINDING;
      return { ex: true, cyc: finding.cycle_added, cls: classOf(finding), into: numberOf(finding.merged_into), st: settlementOf(finding) };
    }),
    reports: { $set: reports.map(({ seq, on, kind, cyc, cls }) => ({ seq, on, kind, cyc, cls })) },
    seq: reports.length,
    cycle,
    gated: Boolean(helpers.read(build.state_file).waves.at(-1).gate),
  };
}

async function runWave({ drive, helpers, ...tracker }, build, n) {
  const onBuild = { run_id: build.run_id };
  const task = TASKS[n - 1];
  await drive.call("route_wave", { ...onBuild, candidates: [task] });
  const { lane } = await drive.iterate(build, task, writeExecutor({ helpers, ...tracker }, n));
  const attest = await drive.call("assign_lane_attest", { ...onBuild, lane_id: lane.lane_id });
  helpers.write(attest.output_file, `PLAN: FOLLOWS\nATTEST ${task}: FIXED — looked at the change\n`);
  await drive.call("record_lane_attest", { ...onBuild, lane_id: lane.lane_id });
  await drive.merge(build);
  return drive.call("open_wave_gate", onBuild);
}

async function openCycle(tracker, build, n) {
  const { gate_run_id } = await runWave(tracker, build, n);
  const { deployment_id } = await tracker.drive.call("start_deployment", { run_id: gate_run_id });
  return { gateRun: gate_run_id, deployment: deployment_id, receipts: new Map() };
}

/** `opened` is what the driver made for the cycle: the gate run, its deployment, and the receipts it took from that. */
function stepsOf(tracker, place, emit, opened) {
  const { drive, helpers, ToolError } = tracker;
  let { gateRun, deployment, receipts } = { ...opened, receipts: new Map(opened.receipts) };
  const { build, gateFile } = place;
  const ledger = () => helpers.read(gateFile).findings;
  const idOf = (f) => ledger()[f - 1]?.id ?? idOfNew(f);

  const log = async (line) => {
    const state = readView(tracker, place);
    const { unadjudicated_must_fix: unadjudicated } = await drive.call("gate_status", { run_id: gateRun });
    const { refused, ...rest } = line;
    emit({ ...rest, state: { ...state, Gate: unadjudicated.length > 0 ? "HELD" : "OPEN" }, ...(refused ? { refused } : {}) });
  };
  const step = async (action, inputs, call) => {
    let refused = false;
    try {
      await call();
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      refused = true;
    }
    await log({ action, inputs, refused });
  };

  const receiptFor = async (id) => {
    if (!receipts.has(id)) {
      const { evidence_id } = await drive.call("run_claim_check", {
        run_id: gateRun, deployment_id: deployment, claim: id, verdict: "verified", service: "web",
        argv: ["probe", id], expected: `${id}: wrong`, observation: `${id}: wrong`,
      });
      receipts.set(id, evidence_id);
    }
    return receipts.get(id);
  };
  const liveRootOf = (id) => {
    const finding = ledger().find((one) => one.id === id);
    return finding?.merged_into ? liveRootOf(finding.merged_into) : finding;
  };
  const freeLane = (root) => {
    const lane = LANES.find((one) => one !== root?.lane && !root?.independent_reports.some((report) => report.lane === one));
    if (!lane) throw new Error(`every lane has reported ${root.id}`);
    return lane;
  };
  const report = (k, more) => drive.call("ledger_add", {
    run_id: gateRun, severity: "MAJOR", description: "the page is empty", ...CLAIM, ...(k === H ? { test_hardening: true } : {}), ...more,
  });

  const take = {
    add: ({ k }) => {
      const f = ledger().length + 1;
      const lane = ORIGINAL_REPORTERS[f - 1];
      return step("NewFinding", { f, k }, () => report(k, lane === OPERATOR ? {} : { lane }));
    },
    again: async ({ f, k }) => {
      const id = idOf(f);
      const root = liveRootOf(id);
      const evidence = await receiptFor(root?.id ?? id);
      await step("ReReport", { f, k }, () => report(k, { duplicate_of: id, lane: freeLane(root), evidence }));
    },
    link: async ({ f, g }) => {
      const finding_id = idOf(f);
      const evidence = await receiptFor(finding_id);
      await step("Link", { f, g }, () => drive.call("link_duplicate", { run_id: gateRun, finding_id, duplicate_of: idOf(g), evidence }));
    },
    gate: () => step("WaveGate", {}, () => drive.call("record_wave_gate", { run_id: build.run_id })),
    next: () => step("NextCycle", {}, async () => {
      const newer = await openCycle(tracker, build, helpers.read(gateFile).cycle + 1);
      ({ gateRun, deployment, receipts } = newer);
    }),
  };
  return {
    start: () => log({ action: "Init", inputs: {} }),
    take: ([kind, inputs]) => take[kind](inputs),
    takeReceipts: async () => {
      for (const { id } of ledger()) await receiptFor(id);
    },
    opened: () => ({ gateRun, deployment, receipts }),
  };
}

const isLeftAlone = (file) => path.basename(file) === "worktrees";
const copyFolder = (from, to) => fs.cpSync(from, to, { recursive: true, filter: (file) => !isLeftAlone(file) });

function saveFolders(folders, target) {
  const saved = folders.map((folder, n) => [folder, path.join(target, String(n))]);
  for (const [folder, copy] of saved) copyFolder(folder, copy);
  return () => {
    for (const [folder, copy] of saved) {
      for (const name of fs.readdirSync(folder)) if (!isLeftAlone(name)) fs.rmSync(path.join(folder, name), { recursive: true, force: true });
      copyFolder(copy, folder);
    }
  };
}

function findGateFile(build, gateRun) {
  const folder = path.dirname(build.state_file);
  const isOfGate = (file) => path.basename(file) === "tracker.json" && JSON.parse(fs.readFileSync(file, "utf8")).run_id === gateRun;
  const file = fs.globSync("*/gate/*/tracker.json", { cwd: folder }).map((name) => path.join(folder, name)).find(isOfGate);
  if (!file) throw new Error(`there is no state file of ${gateRun}`);
  return file;
}

async function makeStart(tracker, name) {
  const { env, helpers, tools } = tracker;
  const repo = helpers.makeRepo(env.root, name, { stateDir: env.stateDir });
  const build = await helpers.createNewRulesBuild(tools, env.root, {
    name,
    repo,
    plan_opts: { steps: TASKS.length },
    params: { monotonic_gate: true, plan_adherence: true },
  });
  const opened = await openCycle(tracker, build, 1);
  const place = { build, gateFile: findGateFile(build, opened.gateRun) };
  const lines = [];
  const steps = stepsOf(tracker, place, (line) => lines.push(line), opened);
  await steps.start();
  for (const one of STARTS[name]) await steps.take(one);
  await steps.takeReceipts();
  const restore = saveFolders([path.dirname(build.state_file), env.stateDir], path.join(env.root, `${name}.saved`));
  return { place, lines, restore, opened: steps.opened() };
}

async function makeShare(tracker, first, last, emit) {
  const starts = new Map();
  for (let run = first; run <= last; run++) {
    const { start: name, steps: wanted } = SCENARIOS[run - 1];
    if (!starts.has(name)) {
      process.env.REPLAY_RUN = `start ${starts.size + 1}`;
      starts.set(name, await makeStart(tracker, name));
    }
    const start = starts.get(name);
    process.env.REPLAY_RUN = String(run);
    start.restore();
    for (const line of start.lines) emit({ run, ...line });
    const steps = stepsOf(tracker, start.place, (line) => emit({ run, ...line }), start.opened);
    for (const one of wanted) await steps.take(one);
    emit({ run, end: true });
  }
}

async function makeRuns(first, last, emit) {
  if (last > SCENARIOS.length) throw new Error(`there are only ${SCENARIOS.length} scenarios`);
  const tracker = await openTracker();
  try {
    await makeShare(tracker, first, last, emit);
  } finally {
    tracker.env.cleanup();
  }
}

await runDriver(fileURLToPath(import.meta.url), makeRuns);
