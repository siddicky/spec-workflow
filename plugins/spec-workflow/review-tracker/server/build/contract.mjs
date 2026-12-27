// The plan's contract: its statuses, holds and receipts, and the drift between the plan's snapshot and the spec file.
import * as Orb from "../orbstack.mjs";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseSpecContracts, parseSpecAssumptions, contractSha256, assumptionsSha256, classifyContractChanges, classifyAssumptionChanges } from "../contract.mjs";
import { obligationStatuses, assumptionStatuses } from "../obligations.mjs";
import { create, fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import {
  CONTRACT_BLOCKER_PREFIX, OPEN_TASK, SR_REPO_RE, buildContractObligations, checkRepo, commandNamesFile,
  headsSnapshot, receiptRevision, runtimeDeclaresStructured, taskFindings,
} from "./base.mjs";

export function installContract(C) {
  const { H } = C;
  const requireDirty = (repo, alias = null) => {
    const dirty = C.git(repo, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=no"]);
    if (dirty) refuse("repo.dirty", `${alias ? `repo ${alias} (${repo}): ` : ""}working tree is dirty (tracked changes); commit or stash first:\n${dirty.split("\n").slice(0, 10).join("\n")}`);
  };

  const integrationHead = (s, id = C.SOLO) => {
    const r = C.repoOf(s, id);
    return C.git(r.path, ["rev-parse", "--verify", `refs/heads/${r.integration_branch}`]);
  };
  const integrationHeadOrNull = (s, id = C.SOLO) => {
    const r = C.repoOf(s, id);
    return C.git(r.path, ["rev-parse", "--verify", "-q", `refs/heads/${r.integration_branch}`], { allowFail: true });
  };
  // the integration heads of every repo, {alias: sha} (a workspace run) — the one head of a single-repo run is bases[null]
  const integrationHeads = (s) => Object.fromEntries(C.repoIds(s).map((id) => [id, integrationHead(s, id)]));
  // the head(s) a new wave is routed from: base_sha for a single-repo run, bases {alias: sha} for a workspace run
  const routedFrom = (s) => (C.multi(s) ? { base: null, bases: integrationHeads(s) } : { base: integrationHead(s), bases: null });
  // the head a wave's merge left in a repo (wave.merge.heads for a workspace run)
  const mergedHead = (s, wave, id = C.SOLO) => (C.multi(s) ? (wave?.merge?.heads?.[id] ?? null) : (wave?.merge?.head_sha ?? null));
  const changedSince = (s) => {
    const last = s.waves.filter((w) => w.merge).at(-1) ?? null;
    const sinceOf = (id) => mergedHead(s, last, id) ?? C.repoOf(s, id).base_sha ?? null;
    if (!C.multi(s)) return sinceOf(C.SOLO);
    const heads = Object.fromEntries(C.repoIds(s).map((id) => [id, sinceOf(id)]));
    return Object.values(heads).every(Boolean) ? heads : null;
  };
  const contractAssumptions = (s) => s.contract?.assumptions ?? {};
  const assumptionCheckRows = (s) => Object.entries(contractAssumptions(s))
    .filter(([, entry]) => typeof entry?.check === "string" && entry.check)
    .sort(([a], [b]) => Number(a.slice(2)) - Number(b.slice(2)))
    .map(([assumption, entry]) => ({ assumption, cmd: entry.check }));
  // One string for the heads of every repo, the gate's snapshot of a workspace run: "api@<12 hex>+web@<12 hex>", sorted
  // by alias. Compared only for equality; past 300 characters (many repos) it is the sha256 of that string instead.
  // How a failing Verification command of a workspace run was traced to a repo's change (wave-merge), for a person.
    const allRunReceipts = (s) => {
      const memo = C.scopeFor(s);
      if (memo?.allReceipts) return memo.allReceipts;
      const list = H.runtimeStore.receipts(s.run_id);
      if (memo) memo.allReceipts = list;
      return list;
    };
    const currentIntegrationHead = (s) => {
      const heads = Object.fromEntries(C.repoIds(s).map((id) => [id, integrationHeadOrNull(s, id)]));
      if (C.multi(s)) {
        if (Object.values(heads).every(Boolean)) return headsSnapshot(heads);
        const fallback = s.final_heads ?? s.integration_heads;
        return fallback ? headsSnapshot(fallback) : null;
      }
      return Object.values(heads)[0] ?? s.final_head ?? s.integration_head ?? null;
    };
    const contractReceipts = (s, claims) => {
      if (!claims.length || !s.runtime) return {};
      let envHash = null;
      if (s.rules === 2) {
        const required = C.requiredEnvironment(s);
        if (required.problem) return {};
        envHash = required.hash;
      }
      const all = allRunReceipts(s);
      const ceiling = Orb.claimCheckCeiling(s);
      const replays = C.replayDefinitions(s, claims, ceiling);
      const out = {};
      for (const claim of claims) {
        const checkDef = replays.get(claim) ?? (Object.hasOwn(s.runtime.checks ?? {}, claim) ? s.runtime.checks[claim] : null);
        const manualProc = !checkDef && C.isObject(s.runtime.manual_checks?.[claim]) && Array.isArray(s.runtime.manual_checks[claim].argv)
          ? s.runtime.manual_checks[claim]
          : null;
        if (!checkDef && !manualProc) continue;
        const matching = all
          .filter((r) => {
            if (r.claim !== claim) return false;
            if (typeof r.target !== "string" || !r.target.startsWith("merge:")) return false;
            if (envHash !== null && r.environment_sha256 !== envHash) return false;
            if (checkDef) {
              return r.service === checkDef.service
                && JSON.stringify(r.argv) === JSON.stringify(checkDef.argv)
                && r.expected === checkDef.expected;
            }
            return Orb.manualReceiptMatches(manualProc, r);
          })
          .sort((a, b) => String(a.finished_at ?? "").localeCompare(String(b.finished_at ?? "")));
        const latest = matching.at(-1);
        if (!latest) continue;
        out[claim] = {
          evidence_id: latest.evidence_id,
          outcome: latest.outcome,
          revision: receiptRevision(s, latest),
          ...(latest.observation_class ? { observation_class: latest.observation_class } : {}),
          ...(latest.reason ? { reason: latest.reason } : {}),
        };
      }
      return out;
    };
    const taskAcCommands = (s, t) => {
      const cmds = [];
      const add = (cmd) => { if (cmd && !cmds.includes(cmd)) cmds.push(cmd); };
      for (const c of t.local_checks ?? []) if (c.ac && c.cmd) add(c.cmd);
      const refs = new Set(t.ac_refs ?? []);
      for (const c of s.merge_checks ?? []) if (c.ac && refs.has(c.ac) && c.cmd) add(c.cmd);
      for (const a of s.acs ?? []) if (refs.has(a.ac) && a.check?.cmd) add(a.check.cmd);
      return cmds;
    };
    const obligationAcs = (def) => {
      const acs = new Set();
      if (def.acceptance_criterion) acs.add(def.acceptance_criterion);
      for (const p of def.pins ?? []) {
        const m = /^P-(\d+)\./.exec(String(p));
        if (m) acs.add(`AC-${m[1]}`);
      }
      return acs;
    };
    const contractHolds = (s) => {
      const holds = new Map();
      const addHold = (obId, text) => {
        let list = holds.get(obId);
        if (!list) holds.set(obId, (list = []));
        if (!list.includes(text)) list.push(text);
      };
      for (const sourceTask of s.tasks ?? []) {
        const lane = (s.lanes ?? []).findLast((l) => l.task_id === sourceTask.id);
        if (!lane) continue;
        const fl = lane.facts?.integrity_flags;
        if (!fl) continue;
        const tiFlags = [
          ...(fl.likely_weakened ?? []).map((x) => ({ kind: "likely_weakened", file: x.file })),
          ...(fl.test_disabled ?? []).map((x) => ({ kind: "test_disabled", file: x.file })),
        ].map((x, i) => ({ id: `J-${i + 1}`, kind: x.kind, file: x.file }));
        if (!tiFlags.length) continue;

        const lastAttest = (lane.history ?? []).findLast((h) => h.attest !== undefined);
        const coversLatest = Boolean(
          lastAttest
          && (Number.isInteger(lastAttest.reviewed_iter)
            ? lastAttest.reviewed_iter === lane.facts?.iter
            : lastAttest.snapshot === lane.last_head_sha),
        );
        const openFlags = tiFlags.filter((f) => {
          if (!coversLatest) return true;
          const answered = (lastAttest.flags ?? []).find((af) => af.id === f.id && af.file === f.file && af.kind === f.kind);
          return answered?.answer !== "OK";
        });
        if (!openFlags.length) continue;

        const flagRepo = C.taskRepo(s, sourceTask);
        for (const flag of openFlags) {
          const normFile = flag.file ? path.posix.normalize(flag.file) : null;
          const affectedAcs = new Set();
          for (const t of s.tasks ?? []) {
            if (C.multi(s) && C.taskRepo(s, t) !== flagRepo) continue;
            const matches = t.id === sourceTask.id
              || (normFile && (t.files_line ?? []).some((p) => path.posix.normalize(p) === normFile))
              || (normFile && taskAcCommands(s, t).some((cmd) => commandNamesFile(cmd, normFile)));
            if (matches) {
              for (const ac of t.ac_refs ?? []) affectedAcs.add(ac);
            }
          }
          if (!affectedAcs.size) continue;
          const holdText = `${flag.id} ${flag.file}: ${flag.kind}`;
          for (const def of s.contract_obligations ?? []) {
            const obAcs = obligationAcs(def);
            if ([...obAcs].some((ac) => affectedAcs.has(ac))) addHold(def.id, holdText);
          }
        }
      }
      return holds;
    };
    const checkRowsOf = (merge) => [...(merge.verification ?? []), ...(merge.merge_checks ?? []), ...(merge.local_checks ?? [])];
    const newestRowsByKey = (attempts, rowsOf, keyOf) => {
      const seen = new Set();
      const out = [];
      for (const attempt of [...attempts].reverse()) {
        const rows = rowsOf(attempt);
        out.unshift(...rows.filter((row) => !seen.has(keyOf(row))));
        for (const row of rows) seen.add(keyOf(row));
      }
      return out;
    };
    // Where a head_sha enters the evidence ledger, what its changed_paths are diffed from, and whether
    // evidence or a review judgment at that head may carry to a later head (obligations.mjs `carries`):
    //
    //   head_sha source                              changed_paths diffed from              carry origin
    //   wave.merge (final wave merge)                previous final wave merge (changedSince) yes; scanned
    //   wave.verification_attempts[].merge, same     same as wave.merge (rows join its entry)  yes (as wave.merge)
    //     head as wave.merge
    //   wave.verification_attempts[].merge, other    previous final wave merge, not the       no (final: false);
    //     head, or no wave.merge yet (retry pending)   attempt before it                        not scanned
    //   review landing head (landingHead)            the merge it names, one of the above     only if that merge is final
    //   receipt revision                             none                                   no (receipts take the head rule)
    //   lane head, attestation snapshot              none                                   no (judgment identity only)
    const attemptsAtHead = (w) => {
      const groups = [];
      for (const merge of [...(w.verification_attempts ?? []).map((a) => a?.merge), w.merge]) {
        if (!merge) continue;
        const head = merge.head_sha ?? null;
        if (groups.at(-1)?.head_sha === head) groups.at(-1).attempts.push(merge);
        else groups.push({ head_sha: head, attempts: [merge] });
      }
      return groups;
    };
    const ledgerMerges = (s) => (s.waves ?? []).flatMap((w) => attemptsAtHead(w).map(({ head_sha, attempts }) => ({
      wave: w.n,
      head_sha,
      final: Boolean(w.merge) && attempts.at(-1) === w.merge,
      seq: attempts[0].seq ?? 0,
      rows: newestRowsByKey(attempts, checkRowsOf, (row) => row?.cmd),
      changed_paths: attempts.at(-1).changed_paths,
      assumption_checks: newestRowsByKey(attempts, (m) => m.assumption_checks ?? [], (row) => `${row?.assumption}\0${row?.cmd}`),
    })));
    const referencedAssumptionIds = (s) => Object.values(s.contract?.snapshot ?? {}).flatMap((c) => c?.assumes ?? []);
    function contractAssumptionStatuses(s) {
      if (!s.contract) return [];
      const memo = C.scopeFor(s);
      if (memo?.assumptionStatuses) return memo.assumptionStatuses;
      const out = assumptionStatuses({
        registry: contractAssumptions(s),
        referenced: referencedAssumptionIds(s),
        merges: ledgerMerges(s),
        currentHead: currentIntegrationHead(s),
        obligations: s.contract_obligations ?? [],
      });
      if (memo) memo.assumptionStatuses = out;
      return out;
    }
    const lastIterationRow = (lane) => (lane?.history ?? []).findLast((h) => Number.isInteger(h.iter) && h.attest === undefined) ?? null;
    const reviewJudgedLane = (s, t) => {
      if (t.status !== "done") return null;
      const lane = (s.lanes ?? []).findLast((l) => l.task_id === t.id);
      const judgment = lane?.history?.findLast((h) => h.attest) ?? (lane?.attest?.stance ? { attest: lane.attest.stance, snapshot: lane.attest.snapshot } : null);
      const finalHead = lane?.last_head_sha ?? lastIterationRow(lane)?.head_sha ?? null;
      return judgment?.attest === "FIXED" && finalHead && judgment.snapshot === finalHead ? lane : null;
    };
    const mergesOf = (w) => [...(w.verification_attempts ?? []).map((a) => a?.merge), w.merge].filter(Boolean);
    const landsLane = (merge, laneIds) => [...(merge.merged ?? []), ...(merge.already ?? [])].some((id) => laneIds.has(id));
    const landingHead = (s, laneIds) => {
      let head = null;
      for (const m of (s.waves ?? []).flatMap(mergesOf)) if (landsLane(m, laneIds)) head = m.head_sha ?? head;
      return head;
    };
    const runBaseHead = (s) => (C.multi(s)
      ? headsSnapshot(Object.fromEntries(C.repoIds(s).map((id) => [id, C.repoOf(s, id).base_sha])))
      : s.base_sha ?? null);
    const landingWave = (s, lane) => {
      if (!lane) return null;
      const laneIds = new Set([lane.id]);
      return (s.waves ?? []).find((w) => mergesOf(w).some((m) => landsLane(m, laneIds)))?.n ?? null;
    };
    const HANDED_OVER = new Set(["landed_by", "superseded_by"]);
    const workHolder = (s, task) => {
      const seen = new Set();
      let holder = task;
      while (C.isClosed(holder) && HANDED_OVER.has(holder.resolution?.kind) && !seen.has(holder.id)) {
        seen.add(holder.id);
        const next = s.tasks.find((t) => t.id === holder.resolution.by_task);
        if (!next) break;
        holder = next;
      }
      return holder;
    };
    const canRejudge = (s, t) => {
      if (t.source !== "proposed") return false;
      if (s.proposal_gate) return Boolean(t.proposal) && t.proposal.covers_findings === undefined && t.proposal.failed_check === undefined;
      return !taskFindings(t).length && !t.resolution?.handed?.findings?.length;
    };
    const routedAcs = (s, t) => {
      if (!C.isClosed(t)) return t.ac_refs ?? [];
      if (Array.isArray(t.proposal?.ac_refs)) return t.proposal.ac_refs;
      const inherited = new Set(s.tasks.filter((x) => C.isClosed(x) && x.resolution?.handed?.to === t.id).flatMap((x) => x.resolution.handed.acs ?? []));
      return (t.resolution?.handed?.acs ?? []).filter((ac) => !inherited.has(ac));
    };
    const reviewClauseTasks = (s, ac) => {
      const tasks = s.tasks ?? [];
      const steps = new Set((s.acs ?? []).filter((a) => a.ac === ac).flatMap((a) => a.steps ?? []).map(String));
      const planned = tasks.filter((t) => t.source === "plan" && steps.has(String(t.plan_step)));
      const proposed = tasks.filter((t) => canRejudge(s, t) && routedAcs(s, t).includes(ac));
      const holders = new Set([...planned, ...proposed].map((t) => workHolder(s, t)));
      return { counting: tasks.filter((t) => holders.has(t)), rejudges: new Set(proposed.filter((t) => holders.has(t))) };
    };
    const reviewStanding = (s, task) => {
      if (OPEN_TASK.has(task.status)) return { task, kind: "open", lane: null, landed: null };
      const judged = reviewJudgedLane(s, task);
      const lane = judged ?? (C.isClosed(task) ? null : (s.lanes ?? []).findLast((l) => l.task_id === task.id) ?? null);
      const ruled = task.resolution?.kind === (C.isClosed(task) ? "waived" : C.ACCEPTED);
      return { task, kind: judged ? "judged" : ruled ? "ruled" : "unreviewed", lane, landed: landingWave(s, lane) };
    };
    const startedAfter = (s, rejudge, { task, landed }) => {
      const first = (s.lanes ?? []).find((l) => l.task_id === rejudge.task.id);
      if (!first) return false;
      if (!C.isClosed(task)) return landed !== null && first.wave > landed;
      const wave = (s.waves ?? []).find((w) => w.n === first.wave);
      return Date.parse(wave?.started_at) > Date.parse(task.resolution?.at);
    };
    const rulingReason = (s, task) => {
      const ruling = task.resolution.with ? s.tasks.find((t) => t.id === task.resolution.with)?.resolution : task.resolution;
      return ruling?.reason ?? "no reason recorded";
    };
    const reviewClauseState = (s, ac, { counting, rejudges }) => {
      const pending = (reason, extra = {}) => ({ state: "pending", reason, ...extra });
      const awaiting = "awaiting an accepted attestation";
      const standings = counting.map((t) => reviewStanding(s, t));
      if (!standings.length) return pending(awaiting);
      const open = standings.filter((x) => x.kind === "open");
      if (open.length) return pending(`${awaiting}: ${open.map(({ task }) => `${task.id} (${task.status})`).join(", ")}`);

      const landedRejudges = standings.filter((x) => rejudges.has(x.task) && x.landed !== null);
      const settlerOf = (x, kind) => landedRejudges.find((r) => r.kind === kind && r !== x && startedAfter(s, r, x));
      const unjudged = standings.filter((x) => x.kind !== "judged" && !settlerOf(x, "judged"));
      const ruled = unjudged.filter((x) => x.kind === "ruled");
      const unreviewed = unjudged.filter((x) => x.kind === "unreviewed");
      const outstanding = unreviewed.filter((x) => !settlerOf(x, "ruled"));
      const established = [...standings.filter((x) => x.kind === "judged"), ...ruled];
      if (established.some((x) => !C.isClosed(x.task) && x.landed === null)) return pending("awaiting the merge that lands the attested lane");

      if (outstanding.length) {
        const why = ({ task }) => (C.isClosed(task) ? "was closed on_base and nobody reviewed it" : "is done with no FIXED judgment of its final head");
        return pending(outstanding.map((x) => `${x.task.id} ${why(x)}: route a new task for ${ac} to re-judge it`).join("; "), { needs_rejudge: true });
      }

      const laneIds = new Set(established.flatMap((x) => (x.lane ? [x.lane.id] : [])));
      if (ruled.length) {
        const settledBy = (r) => unreviewed.filter((x) => settlerOf(x, "ruled") === r)
          .map((x) => `${x.task.id} ${C.isClosed(x.task) ? "was closed on_base" : "had no FIXED judgment"}`).join(", ");
        const words = ruled.map((x) => {
          const settled = settledBy(x);
          return `${x.task.id} ${C.isClosed(x.task) ? "waived" : "accepted"}${settled ? ` (${settled})` : ""}: ${rulingReason(s, x.task)}`;
        });
        return {
          state: "operator_accepted",
          reason: `accepted by the operator: ${words.join("; ")}`,
          revision: landingHead(s, laneIds),
          ruling_seq: Math.max(...ruled.map(({ task }) => task.resolution.seq ?? 0)),
          base_head: runBaseHead(s),
        };
      }
      for (const t of s.tasks) {
        const lane = !counting.includes(t) && (t.ac_refs ?? []).includes(ac) ? reviewJudgedLane(s, t) : null;
        if (lane) laneIds.add(lane.id);
      }
      return { state: "satisfied", reason: null, revision: landingHead(s, laneIds) };
    };
    const CHECKER_PROGRAMS = new Set(["node", "bash", "sh", "python", "python3", "ruby", "deno", "bun"]);
    const PLAIN_LITERAL_RE = /^[A-Za-z0-9_./+@,%:-]+$/;
    const outsideRepoTree = (norm) => norm === "." || norm === ".." || norm.startsWith("../") || norm.startsWith("/");
    const normalizedPath = (p) => path.posix.normalize(p).replace(/(.)\/+$/, "$1");
    const isTreePath = (word) =>
      word.includes("/") && !word.startsWith("-") && PLAIN_LITERAL_RE.test(word) && !outsideRepoTree(normalizedPath(word));
    const isAllowedOption = (word) => word === "--test" || word === "--";
    const LITERAL_PATH_FORMS = ["", "/"];
    const NODE_SCRIPT_FORMS = [
      ...LITERAL_PATH_FORMS,
      ".js", ".mjs", ".cjs", ".json", ".node",
      "/index.js", "/index.mjs", "/index.cjs", "/package.json",
    ];
    const BUN_SCRIPT_FORMS = [
      ...NODE_SCRIPT_FORMS,
      ".ts", ".tsx", ".jsx", ".mts", ".cts",
      "/index.ts", "/index.tsx", "/index.jsx", "/index.mts", "/index.cts",
    ];
    const RESOLVED_SCRIPT_FORMS = { node: NODE_SCRIPT_FORMS, bun: BUN_SCRIPT_FORMS };
    const rootRelativeOperands = (cmd) => {
      const [program, ...rest] = cmd.replace(SR_REPO_RE, "").split(/[ \t]+/).filter(Boolean);
      if (!program) return null;
      const programIsPath = isTreePath(program);
      if (!programIsPath && !CHECKER_PROGRAMS.has(program)) return null;
      const operands = programIsPath ? [{ word: program, forms: LITERAL_PATH_FORMS }] : [];
      let scriptForms = programIsPath ? null : RESOLVED_SCRIPT_FORMS[program] ?? null;
      for (const word of rest) {
        if (word === "--test" && scriptForms && program === "node") scriptForms = null;
        if (isAllowedOption(word)) continue;
        if (!isTreePath(word)) return null;
        operands.push({ word, forms: scriptForms ?? LITERAL_PATH_FORMS });
        scriptForms = null;
      }
      return operands.length ? operands : null;
    };
    const workspaceRepoPath = (s, rootRel) => {
      let best = null;
      for (const id of C.repoIds(s)) {
        const rel = normalizedPath(String(C.repoOf(s, id).rel ?? ""));
        const inside = rel === "." || rootRel.startsWith(`${rel}/`);
        if (inside && (!best || rel.length > best.rel.length)) best = { id, rel };
      }
      if (!best) return null;
      return { repo: best.id, path: best.rel === "." ? rootRel : rootRel.slice(best.rel.length + 1) };
    };
    const repoResolver = (repo) => (word) => {
      const norm = normalizedPath(word);
      return outsideRepoTree(norm) ? null : { repo, path: norm };
    };
    const hostCommandResolver = (s, cmd) => {
      if (!C.multi(s)) return repoResolver(null);
      const alias = checkRepo(cmd);
      if (alias === null) return (word) => {
        const norm = normalizedPath(word);
        return outsideRepoTree(norm) ? null : workspaceRepoPath(s, norm);
      };
      return Object.hasOwn(s.repos ?? {}, alias) ? repoResolver(alias) : null;
    };
    const dependencySetOf = (s, def, reviewTasks = null) => {
      const ac = def.acceptance_criterion;
      const acTasks = (s.tasks ?? []).filter((t) => (t.ac_refs ?? []).includes(ac) || (C.isClosed(t) && reviewTasks?.counting.includes(t)));
      const entries = [];
      const add = (repo, p) => {
        const entry = repo ? `${repo}:${p}` : p;
        if (!entries.includes(entry)) entries.push(entry);
      };
      const deps = def.dependencies ?? [];
      if (C.multi(s)) {
        const listed = new Set();
        for (const t of acTasks) {
          const repo = C.taskRepo(s, t);
          if (!repo) continue;
          for (const f of t.files_line ?? []) {
            if (!deps.includes(f)) continue;
            add(repo, f);
            listed.add(f);
          }
        }
        if (deps.some((f) => !listed.has(f))) return [];
      } else for (const f of deps) add(null, f);
      for (const entry of def.checker ?? []) {
        if (typeof entry !== "string" || !entry || entry.startsWith("receipt:")) continue;
        const operands = rootRelativeOperands(entry);
        const resolve = hostCommandResolver(s, entry);
        if (!operands || !resolve) return [];
        for (const { word, forms } of operands) {
          const mapped = resolve(word);
          if (!mapped) return [];
          for (const form of forms) add(mapped.repo, `${mapped.path}${form}`);
        }
      }
      return entries;
    };
    const contractOracles = (s) => {
      if (!s.reference_oracles?.length) return null;
      return Object.fromEntries(s.reference_oracles.map((o) => [o.ac, {
        frozen: Boolean(s.reference_freeze?.[o.ac]),
        digest: s.reference_freeze?.[o.ac]?.digest ?? null,
        cmd: C.oracleCommand(s, o.ac),
        cmds: C.oracleCommands(s, o.ac),
      }]));
    };
    function contractStatuses(s) {
      if (!s.contract || !Array.isArray(s.contract_obligations) || !s.contract_obligations.length) return [];
      const memo = C.scopeFor(s);
      if (memo?.contractStatuses) return memo.contractStatuses;
      const merges = ledgerMerges(s);
      const currentHead = currentIntegrationHead(s);
      const reviewAcs = [...new Set(s.contract_obligations.filter((def) => def.verify === "review").map((def) => def.acceptance_criterion))];
      const reviewTasks = Object.fromEntries(reviewAcs.map((ac) => [ac, reviewClauseTasks(s, ac)]));
      const reviewStates = Object.fromEntries(reviewAcs.map((ac) => [ac, reviewClauseState(s, ac, reviewTasks[ac])]));
      const receiptClaims = [];
      const effectiveDefs = s.contract_obligations.map((def) => {
        const checker = [];
        for (const entry of def.checker ?? []) {
          if (typeof entry === "string" && entry.startsWith("receipt:")) {
            const claim = entry.slice("receipt:".length);
            if (!runtimeDeclaresStructured(s.runtime, claim)) continue;
            if (!receiptClaims.includes(claim)) receiptClaims.push(claim);
          }
          checker.push(entry);
        }
        return { ...def, checker };
      });
      const receipts = contractReceipts(s, receiptClaims);
      const holds = contractHolds(s);
      const assumptionStatus = Object.fromEntries(contractAssumptionStatuses(s).map((a) => [a.id, a.status]));
      const computed = obligationStatuses({
        obligations: effectiveDefs.map((def) => ({ ...def, dependency_set: dependencySetOf(s, def, def.verify === "review" ? reviewTasks[def.acceptance_criterion] : null) })),
        merges,
        currentHead,
        reviewStates,
        holds,
        receipts,
        assumptionStatus,
        oracles: contractOracles(s),
      });
      const out = computed.map((item, i) => ({ ...item, checker: s.contract_obligations[i].checker }));
      if (memo) memo.contractStatuses = out;
      return out;
    }
    const SETTLED_OBLIGATION = new Set(["satisfied", "operator_accepted"]);
    const contractBlocker = (s) => {
      const outstanding = contractStatuses(s).filter((o) => !SETTLED_OBLIGATION.has(o.status));
      if (!outstanding.length) return null;
      return `${CONTRACT_BLOCKER_PREFIX}${outstanding.map((o) => `${o.id} (${o.status})`).join(", ")}`;
    };

    const DISPOSITION_STATUS = {
      block: "blocked",
      pending_approval: "held",
      needs_justification: "held",
      permitted: "permitted",
    };
    const DISPOSITION_EVENT = { blocked: "found_blocking", held: "found_needing_approval", permitted: "found_permitted" };
    const CONTRACT_CHANGE_DROPS = /(?<![a-z_])(?:route_wave|assign_wave_merge|close_impl_run)(?![a-z_])/;
    const contractChangeTarget = (c) => (c.assumption ? c.assumption : c.ac && c.clause ? `${c.ac}.${c.clause}` : c.ac ? c.ac : String(c.after ?? "spec"));
    const contractChangeRefusal = (s, c) =>
      c.status === "blocked"
        ? `contract change ${c.id} blocks the build: ${c.kind} ${contractChangeTarget(c)}; restore it in ${s.contract?.spec_path ?? "the spec"}`
        : `contract change ${c.id} is held for an operator decision: approve_contract_change`;
    const openContractChanges = (s) => (s.contract_changes ?? []).filter((c) => c.status === "blocked" || c.status === "held");
    const openContractChangeError = (s) => {
      const open = openContractChanges(s);
      if (!open.length) return null;
      const ordered = [...open.filter((c) => c.status === "blocked"), ...open.filter((c) => c.status === "held")];
      return ordered.map((c) => contractChangeRefusal(s, c)).join("; ");
    };
    const requireNoOpenContractChanges = (s) => {
      const err = openContractChangeError(s);
      if (err) refuse("contract.change_open", err);
    };
    const statePins = (s) => (s.acs ?? []).flatMap((a) => (a.pins ?? []).map((p) => ({ ...p, ac: a.ac })));
    function syncObligationsWithSnapshot(s) {
      if (!s.contract?.snapshot) return;
      const existingById = new Map((s.contract_obligations ?? []).map((o) => [o.id, o]));
      const rebuilt = buildContractObligations(s.contract.snapshot, {
        tasks: s.tasks,
        mergeChecks: s.merge_checks,
        pins: statePins(s),
        runtime: s.runtime,
        referenceOracles: s.reference_oracles,
      });
      s.contract_obligations = rebuilt.map((fresh) => {
        const prev = existingById.get(fresh.id);
        if (!prev) return fresh;
        const kept = { ...prev };
        delete kept.oracle;
        return {
          ...kept,
          predicate: fresh.predicate,
          assumptions: fresh.assumptions,
          verify: fresh.verify,
          ...(fresh.oracle ? { oracle: fresh.oracle } : {}),
        };
      });
      const memo = C.scopeFor(s);
      if (memo) {
        memo.contractStatuses = null;
        memo.assumptionStatuses = null;
        memo.blockers = null;
      }
    }
    const isAssumptionChange = (c) => typeof c?.kind === "string" && c.kind.startsWith("assumption");
    function applyAssumptionChange(s, change) {
      const registry = (s.contract.assumptions ??= {});
      const id = change.assumption;
      switch (change.kind) {
        case "assumption_added":
          registry[id] = structuredClone(change.after);
          break;
        case "assumption_removed":
          delete registry[id];
          break;
        case "assumption_claim_changed":
          if (!Object.hasOwn(registry, id)) return;
          registry[id] = { ...registry[id], claim: change.after };
          break;
        case "assumption_check_added":
        case "assumption_check_changed":
          if (!Object.hasOwn(registry, id)) return;
          registry[id] = { ...registry[id], check: change.after };
          break;
        case "assumption_check_removed": {
          if (!Object.hasOwn(registry, id)) return;
          const withoutCheck = { ...registry[id] };
          delete withoutCheck.check;
          registry[id] = withoutCheck;
          break;
        }
        default:
          return;
      }
      s.contract.assumptions_sha256 = assumptionsSha256(registry);
      syncObligationsWithSnapshot(s);
    }
    function applyContractChange(s, change) {
      if (!s.contract) return;
      if (isAssumptionChange(change)) {
        applyAssumptionChange(s, change);
        return;
      }
      if (!s.contract.snapshot) return;
      const snap = s.contract.snapshot;
      const ensureAc = (ac) => {
        if (!snap[ac]) snap[ac] = { ac, requires: {}, ensures: {}, invariants: {}, assumes: [], verify: {} };
        snap[ac].requires ??= {};
        snap[ac].ensures ??= {};
        snap[ac].invariants ??= {};
        snap[ac].assumes ??= [];
        snap[ac].verify ??= {};
        return snap[ac];
      };
      switch (change.kind) {
        case "contract_added":
          snap[change.ac] = structuredClone(change.after);
          break;
        case "ensures_added":
        case "ensures_changed":
          ensureAc(change.ac).ensures[change.clause] = change.after;
          break;
        case "invariant_added":
        case "invariant_changed":
          ensureAc(change.ac).invariants[change.clause] = change.after;
          break;
        case "requires_added":
        case "requires_changed":
          ensureAc(change.ac).requires[change.clause] = change.after;
          break;
        case "requires_removed":
          delete ensureAc(change.ac).requires[change.clause];
          break;
        case "assumes_added": {
          const target = ensureAc(change.ac);
          if (!target.assumes.includes(change.clause)) target.assumes.push(change.clause);
          break;
        }
        case "assumes_removed": {
          const target = ensureAc(change.ac);
          target.assumes = target.assumes.filter((id) => id !== change.clause);
          break;
        }
        case "verify_review_added":
          ensureAc(change.ac).verify[change.clause] = "review";
          break;
        case "verify_review_removed":
          delete ensureAc(change.ac).verify[change.clause];
          break;
        default:
          return;
      }
      s.contract.sha256 = contractSha256(snap);
      syncObligationsWithSnapshot(s);
    }
    function syncContractDrift(s) {
      if (!s.contract || typeof s.contract !== "object" || !s.contract.spec_path) return false;
      const changes = (s.contract_changes ??= []);
      let mutated = false;
      const nextChangeId = () => {
        let max = 0;
        for (const c of changes) {
          const m = /^C-(\d+)$/.exec(c?.id ?? "");
          if (m) max = Math.max(max, Number(m[1]));
        }
        return `C-${max + 1}`;
      };
      const sameChange = (a, b) =>
        a.ac === b.ac &&
        a.clause === b.clause &&
        a.kind === b.kind &&
        isDeepStrictEqual(a.before, b.before) &&
        isDeepStrictEqual(a.after, b.after);

      let specText;
      let readProblem = null;
      try {
        specText = fs.readFileSync(s.contract.spec_path, "utf8");
      } catch (err) {
        readProblem = `spec not readable: ${s.contract.spec_path} (${err.code ?? err.message})`;
      }
      // what this reading of the spec shows; a blocked change is restored when it is not in it
      let found = [];
      if (readProblem) {
        found = [{ kind: "spec_unreadable", after: readProblem }];
        const repeat = changes.some((c) => c.status === "blocked" && c.kind === "spec_unreadable" && c.after === readProblem);
        if (!repeat) {
          for (const c of changes) {
            if (c.status === "blocked" && (c.kind === "spec_unreadable" || c.kind === "spec_parse_error")) {
              fire("contract_change", c, "restored", { found });
              mutated = true;
            }
          }
          changes.push({
            id: nextChangeId(),
            ac: null,
            clause: null,
            kind: "spec_unreadable",
            disposition: "block",
            before: null,
            after: readProblem,
            status: create("contract_change", "found_blocking", { change: found[0] }),
          });
          mutated = true;
        }
        return mutated;
      }

      const parsed = parseSpecContracts(specText, { requireObligationClause: false });
      if (parsed.problems.length) {
        const problemText = parsed.problems.join("; ");
        found = [{ kind: "spec_parse_error", after: problemText }];
        for (const c of changes) {
          if (c.status === "blocked" && c.kind === "spec_unreadable") {
            fire("contract_change", c, "restored", { found });
            mutated = true;
          }
        }
        const repeat = changes.some((c) => c.status === "blocked" && c.kind === "spec_parse_error" && c.after === problemText);
        if (!repeat) {
          for (const c of changes) {
            if (c.status === "blocked" && c.kind === "spec_parse_error") {
              fire("contract_change", c, "restored", { found });
              mutated = true;
            }
          }
          changes.push({
            id: nextChangeId(),
            ac: null,
            clause: null,
            kind: "spec_parse_error",
            disposition: "block",
            before: null,
            after: problemText,
            status: create("contract_change", "found_blocking", { change: found[0] }),
          });
          mutated = true;
        }
        return mutated;
      }

      for (const c of changes) {
        if (c.status === "blocked" && (c.kind === "spec_unreadable" || c.kind === "spec_parse_error")) {
          fire("contract_change", c, "restored", { found });
          mutated = true;
        }
      }

      const recordClassified = (classified, same) => {
        for (const d of classified) {
          const status = DISPOSITION_STATUS[d.disposition];
          const found = DISPOSITION_EVENT[status];
          if (d.disposition === "permitted") {
            const entry = { id: nextChangeId(), ...d, status: create("contract_change", event, { change: d }) };
            changes.push(entry);
            applyContractChange(s, entry);
            mutated = true;
          } else if (!changes.some((c) => c.status === status && same(c, d))) {
            changes.push({ id: nextChangeId(), ...d, status: create("contract_change", event, { change: d }) });
            mutated = true;
          }
        }
      };

      const afterSha = contractSha256(parsed.contracts);
      const hasOpenBlockedContract = changes.some((c) => c.status === "blocked" && !isAssumptionChange(c));
      if (afterSha !== s.contract.sha256 || hasOpenBlockedContract) {
        const classified = classifyContractChanges(s.contract.snapshot, parsed.contracts);
        found = classified;
        for (const c of changes) {
          if (c.status === "blocked" && !isAssumptionChange(c) && !classified.some((d) => sameChange(c, d))) {
            fire("contract_change", c, "restored", { found });
            mutated = true;
          }
        }
        recordClassified(classified, sameChange);
      }

      const registry = parseSpecAssumptions(specText);
      if (registry.problems.length) {
        const problemText = registry.problems.join("; ");
        found = [{ kind: "assumptions_parse_error", after: problemText }];
        const repeat = changes.some((c) => c.status === "blocked" && c.kind === "assumptions_parse_error" && c.after === problemText);
        if (!repeat) {
          for (const c of changes) {
            if (c.status === "blocked" && c.kind === "assumptions_parse_error") {
              fire("contract_change", c, "restored", { found });
              mutated = true;
            }
          }
          changes.push({
            id: nextChangeId(),
            assumption: null,
            kind: "assumptions_parse_error",
            disposition: "block",
            before: null,
            after: problemText,
            status: create("contract_change", "found_blocking", { change: found[0] }),
          });
          mutated = true;
        }
        return mutated;
      }
      for (const c of changes) {
        if (c.status === "blocked" && c.kind === "assumptions_parse_error") {
          fire("contract_change", c, "restored", { found });
          mutated = true;
        }
      }

      const storedAssumptionsSha = s.contract.assumptions_sha256 ?? assumptionsSha256({});
      const hasOpenBlockedAssumption = changes.some((c) => c.status === "blocked" && isAssumptionChange(c));
      if (assumptionsSha256(registry.assumptions) === storedAssumptionsSha && !hasOpenBlockedAssumption) return mutated;

      const sameAssumptionChange = (a, b) =>
        a.assumption === b.assumption && a.kind === b.kind && isDeepStrictEqual(a.before, b.before) && isDeepStrictEqual(a.after, b.after);
      const assumptionChanges = classifyAssumptionChanges(s.contract.assumptions ?? {}, registry.assumptions, s.contract.snapshot);
      found = assumptionChanges;
      for (const c of changes) {
        if (c.status === "blocked" && isAssumptionChange(c) && !assumptionChanges.some((d) => sameAssumptionChange(c, d))) {
          fire("contract_change", c, "restored", { found });
          mutated = true;
        }
      }
      recordClassified(assumptionChanges, sameAssumptionChange);
      return mutated;
    }

  Object.assign(C, {
    requireDirty, integrationHeadOrNull, routedFrom, mergedHead, changedSince, assumptionCheckRows,
    currentIntegrationHead, contractAssumptionStatuses, contractStatuses, contractBlocker, CONTRACT_CHANGE_DROPS,
    contractChangeTarget, contractChangeRefusal, openContractChanges, openContractChangeError,
    requireNoOpenContractChanges, applyContractChange, syncContractDrift,
  });
}
