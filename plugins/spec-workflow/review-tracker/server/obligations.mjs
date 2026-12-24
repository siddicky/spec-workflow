const RECEIPT_PREFIX = "receipt:";
const RECEIPT_HEAD_RULE = { ok: false, fallback: "receipt evidence counts only at the head it was taken at" };
const ORACLE_HEAD_RULE = "reference oracle evidence counts only at the head it was taken at";

const checkOk = (row) => row.acceptance_valid !== false && !row.non_run && (row.exit === 0 || row.delta_ok === true);

function mapGet(collection, key) {
  if (!collection) return undefined;
  if (collection instanceof Map) return collection.get(key);
  return Object.hasOwn(collection, key) ? collection[key] : undefined;
}

function holdReason(holds, id) {
  const raw = mapGet(holds, id);
  if (Array.isArray(raw)) {
    const parts = raw.map((x) => String(x ?? "").trim()).filter(Boolean);
    return parts.length ? parts.join("; ") : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed || null;
  }
  return null;
}

function latestRowsForCmd(merges, cmd) {
  return latestRowsWhere(merges, cmd, () => true);
}

function classifyRow(row) {
  if (row.execution_status === "infrastructure_failure") return "infrastructure";
  return checkOk(row) ? "pass" : "fail";
}

function classifyReceipt(receipt) {
  if (receipt.outcome === "verified") return "pass";
  if (receipt.outcome === "contradicted") return "fail";
  if (receipt.outcome === "blocked") {
    if (receipt.observation_class === "recognized-failure" || receipt.reason === "expected assertion output absent") {
      return "fail";
    }
    return "infrastructure";
  }
  return "fail";
}

function rowFailureReason(entry, row) {
  if (row.acceptance_reason) return `${entry}: ${row.acceptance_reason}`;
  if (row.non_run) return `${entry}: ${row.non_run}`;
  return `${entry} failed (exit ${row.exit})`;
}

function receiptFailureReason(claim, receipt) {
  const detail = receipt.reason || receipt.observation_class || "";
  return detail ? `receipt:${claim} ${receipt.outcome}: ${detail}` : `receipt:${claim} ${receipt.outcome}`;
}

function revisionRank(revision, headRank, currentHead, mergeCount) {
  if (revision && headRank.has(revision)) return headRank.get(revision);
  if (revision && currentHead && revision === currentHead) return mergeCount;
  return -1;
}

function newestRevision(items) {
  let best = null;
  for (const item of items) {
    if (!item.revision) continue;
    if (!best || item.rank > best.rank) best = item;
  }
  return best ? best.revision : null;
}

function oldestRevision(items) {
  let oldest = items[0];
  for (let i = 1; i < items.length; i++) {
    if (items[i].rank < oldest.rank) oldest = items[i];
  }
  return oldest?.revision ?? null;
}

function idNumber(id) {
  const match = /^A-(\d+)$/.exec(id);
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

function compareAssumptionIds(a, b) {
  return idNumber(a) - idNumber(b) || (a < b ? -1 : a > b ? 1 : 0);
}

function stringEntries(list) {
  return Array.isArray(list) ? list.filter((x) => typeof x === "string" && x) : [];
}

function coversPath(depSet, path) {
  return depSet.some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry));
}

/**
 * Whether passing evidence taken at `fromHead` still counts at `currentHead`.
 * Returns `{ ok: true }`, `{ ok: false, invalidated_by: [{ wave, paths }] }` when a later merge
 * changed a path covered by `depSet` (an entry ending in `/` covers every path under it), or
 * `{ ok: false, fallback: <reason> }` when the dependency rule cannot decide.
 * A merge marked `final: false` is not a wave's final merge: its `changed_paths` were not diffed
 * from the merge before it, so carry neither starts from it nor reads its paths.
 */
export function carries(fromHead, depSet, merges, currentHead) {
  const mergeList = (Array.isArray(merges) ? merges : []).filter(Boolean);
  const finals = mergeList.filter((merge) => merge.final !== false);
  const deps = stringEntries(depSet);
  const fromIndex = fromHead ? finals.findLastIndex((merge) => merge.head_sha === fromHead) : -1;
  if (fromIndex === -1) {
    const recorded = Boolean(fromHead) && mergeList.some((merge) => merge.head_sha === fromHead);
    return {
      ok: false,
      fallback: recorded
        ? `revision ${fromHead} is not a final wave-merge head`
        : `revision ${fromHead} is not a recorded merge head`,
    };
  }

  return carriesPast(finals.slice(fromIndex + 1), deps, finals.at(-1).head_sha, currentHead);
}

function carriesPast(laterFinals, deps, lastHead, currentHead) {
  const invalidatedBy = [];
  let unrecordedWave;
  for (const merge of laterFinals) {
    if (!Array.isArray(merge.changed_paths)) {
      if (unrecordedWave === undefined) unrecordedWave = merge.wave;
      continue;
    }
    const touched = [...new Set(stringEntries(merge.changed_paths).filter((path) => coversPath(deps, path)))].sort();
    if (touched.length) invalidatedBy.push({ wave: merge.wave, paths: touched });
  }
  if (invalidatedBy.length) return { ok: false, invalidated_by: invalidatedBy };
  if (!deps.length) return { ok: false, fallback: "no dependency set" };
  if (unrecordedWave !== undefined) {
    return { ok: false, fallback: `merge at wave ${unrecordedWave} recorded no changed paths` };
  }
  if (lastHead !== currentHead) return { ok: false, fallback: "current head is not the last merge head" };
  return { ok: true };
}

function carriesSinceRuling({ ruling_seq, base_head }, depSet, mergeList, currentHead) {
  const finals = mergeList.filter((merge) => merge && merge.final !== false);
  const boundary = finals.findLastIndex((merge) => (merge.seq ?? 0) < (ruling_seq ?? 0));
  const ruledHead = (boundary === -1 ? base_head : finals[boundary].head_sha) ?? null;
  if (ruledHead && ruledHead === currentHead) return { ok: true };
  return carriesPast(finals.slice(boundary + 1), stringEntries(depSet), finals.at(-1)?.head_sha ?? ruledHead, currentHead);
}

function unionInvalidations(lists) {
  const byWave = new Map();
  for (const list of lists) {
    for (const { wave, paths } of list) {
      const key = String(wave);
      if (!byWave.has(key)) byWave.set(key, { wave, paths: new Set() });
      for (const path of paths) byWave.get(key).paths.add(path);
    }
  }
  return [...byWave.values()]
    .sort((a, b) => Number(a.wave) - Number(b.wave))
    .map(({ wave, paths }) => ({ wave, paths: [...paths].sort() }));
}

function invalidationText(invalidatedBy) {
  return `invalidated by changes to ${invalidatedBy.map(({ wave, paths }) => `${paths.join(", ")} at wave ${wave}`).join(", ")}`;
}

function dependencySetOf(def) {
  return Array.isArray(def.dependency_set) ? def.dependency_set : stringEntries(def.dependencies);
}

function violatedAssumptions(def, assumptionStatus) {
  const ids = [...new Set(stringEntries(def.assumptions))];
  return ids.filter((id) => mapGet(assumptionStatus, id) === "violated").sort(compareAssumptionIds);
}

const AWAITING_ATTESTATION = { state: "pending", reason: "awaiting an accepted attestation" };
const AWAITING_LANDING = { state: "pending", reason: "awaiting the merge that lands the attested lane" };

function reviewStateFromHeads(ac, accepted, reviewHeads, head) {
  if (!accepted.has(ac)) return AWAITING_ATTESTATION;
  const revision = reviewHeads ? mapGet(reviewHeads, ac) ?? null : head;
  return reviewHeads && revision === null ? AWAITING_LANDING : { state: "satisfied", revision };
}

function reviewStatus(def, { accepted, reviewHeads, reviewStates, head, mergeList, evidence }) {
  const ac = def.acceptance_criterion;
  const base = { ...def, evidence };
  const review = reviewStates
    ? mapGet(reviewStates, ac) ?? AWAITING_ATTESTATION
    : reviewStateFromHeads(ac, accepted, reviewHeads, head);
  if (review.state === "pending") {
    return {
      ...base,
      status: "pending",
      evidence_class: null,
      revision: null,
      reason: review.reason,
      ...(review.needs_rejudge ? { needs_rejudge: true } : {}),
    };
  }
  const ruled = review.state === "operator_accepted";
  const revision = review.revision ?? null;
  const standing = {
    ...base,
    status: review.state,
    evidence_class: ruled ? null : "reviewer_judgment",
    revision,
    reason: ruled ? review.reason : null,
  };
  if (revision === head && (head || !ruled)) return standing;
  const carry = ruled && revision === null
    ? carriesSinceRuling(review, dependencySetOf(def), mergeList, head)
    : carries(revision, dependencySetOf(def), mergeList, head);
  if (carry.ok) return revision ? { ...standing, carried: true } : standing;
  const rulingText = ruled ? `${review.reason}; ` : "";
  const rejudgeText = `; route a new task for ${ac} to re-judge it`;
  if (carry.invalidated_by) {
    return {
      ...standing,
      status: "stale",
      reason: `${rulingText}${invalidationText(carry.invalidated_by)}${rejudgeText}`,
      invalidated_by: carry.invalidated_by,
    };
  }
  const judgedAt = `${ruled ? "accepted" : "judged"} at ${revision ?? "the operator's ruling"}`;
  return {
    ...standing,
    status: "stale",
    reason: `${rulingText}${judgedAt}${head ? `, current head is ${head}` : ""}${ruled ? rejudgeText : ""}`,
    head_rule: carry.fallback,
  };
}

function collectCheckerState(checker, merges, receipts, headRank, currentHead, rowsFor = latestRowsForCmd) {
  const evidence = [];
  const results = [];
  const missing = [];
  const seen = new Set();

  for (const rawEntry of checker) {
    if (typeof rawEntry !== "string" || !rawEntry || seen.has(rawEntry)) continue;
    seen.add(rawEntry);

    if (rawEntry.startsWith(RECEIPT_PREFIX)) {
      const claim = rawEntry.slice(RECEIPT_PREFIX.length);
      const receipt = mapGet(receipts, claim);
      if (!receipt) {
        missing.push(rawEntry);
        continue;
      }
      const revision = receipt.revision ?? null;
      evidence.push({ evidence_id: receipt.evidence_id, revision });
      results.push({
        entry: rawEntry,
        outcome: classifyReceipt(receipt),
        revision,
        rank: revisionRank(revision, headRank, currentHead, merges.length),
        reason: receiptFailureReason(claim, receipt),
      });
      continue;
    }

    const found = rowsFor(merges, rawEntry);
    if (!found) {
      missing.push(rawEntry);
      continue;
    }
    const revision = found.merge.head_sha ?? null;
    for (const row of found.rows) {
      evidence.push({
        wave: found.merge.wave,
        head_sha: revision,
        cmd: row.cmd,
        exit: row.exit,
      });
      results.push({
        entry: rawEntry,
        outcome: classifyRow(row),
        revision,
        rank: found.mergeIndex,
        reason: rowFailureReason(rawEntry, row),
      });
    }
  }

  return { evidence, results, missing, entryCount: seen.size };
}

function oracleRowProblem(ac, oracle, row, headSha) {
  const facts = row.oracle;
  if (!facts || typeof facts !== "object") return `reference oracle ${ac}: check row has no oracle facts`;
  if (facts.ac !== ac || facts.pass !== true || !oracle.digest || facts.oracle_digest !== oracle.digest) {
    return `reference oracle ${ac}: no row of this oracle at the frozen digest`;
  }
  if (facts.head !== headSha) return `reference oracle ${ac}: row ran at ${facts.head}, not at ${headSha}`;
  return null;
}

const oracleFactsOf = (row) => (row?.oracle && typeof row.oracle === "object" ? row.oracle : null);

function latestRowsWhere(merges, cmd, keep) {
  for (let i = merges.length - 1; i >= 0; i--) {
    const merge = merges[i];
    const rows = (merge?.rows ?? []).filter((row) => row && row.cmd === cmd && keep(row));
    if (rows.length) return { merge, mergeIndex: i, rows };
  }
  return null;
}

function latestOracleRows(merges, cmd, ac) {
  return latestRowsWhere(merges, cmd, (row) => oracleFactsOf(row)?.ac === ac)
    ?? latestRowsWhere(merges, cmd, (row) => oracleFactsOf(row) !== null);
}

function oracleEntriesOf(def, oracle, merges) {
  const ac = def.oracle;
  const owned = new Set([oracle.cmd, ...(Array.isArray(oracle.cmds) ? oracle.cmds : [])].filter(Boolean));
  for (const merge of merges) {
    for (const row of merge?.rows ?? []) {
      if (row && (row.ac === ac || oracleFactsOf(row)?.ac === ac)) owned.add(row.cmd);
    }
  }
  const checker = Array.isArray(def.checker) ? def.checker : [];
  return new Set(checker.filter((entry) => owned.has(entry)));
}

function oracleRowSelector(ac, entries) {
  return (merges, entry) => {
    if (!entries.has(entry)) return latestRowsForCmd(merges, entry);
    return latestOracleRows(merges, entry, ac) ?? latestRowsForCmd(merges, entry);
  };
}

function oracleCredit(def, oracle, entries, { results, evidence, mergeList, head, ledger }) {
  const ac = def.oracle;
  const uncredited = { ...def, evidence_class: null, revision: null, evidence };
  const select = oracleRowSelector(ac, entries);
  const judged = [...entries].map((entry) => ({ entry, found: select(mergeList, entry) }));
  const bare = judged.find(({ found }) => !found.rows.some(oracleFactsOf));
  if (bare) return { ...uncredited, status: "blocked", reason: oracleRowProblem(ac, oracle, bare.found.rows[0], null) };
  const oracleResults = results.filter((r) => entries.has(r.entry));
  if (oracleResults.some((r) => !head || r.revision !== head)) {
    const oldest = oldestRevision(oracleResults);
    return {
      ...def,
      status: "stale",
      evidence_class: "machine",
      revision: oldest,
      evidence,
      reason: head ? `last verified at ${oldest ?? "unknown"}, current head is ${head}` : `last verified at ${oldest ?? "unknown"}`,
      head_rule: ORACLE_HEAD_RULE,
    };
  }
  const primary = oracle.cmd ? latestOracleRows(mergeList, oracle.cmd, ac) : null;
  if (!primary || primary.merge.head_sha !== head) {
    return { ...uncredited, status: "pending", reason: `no tracker-run result yet (for ${oracle.cmd ?? `the check of ${ac}`})` };
  }
  for (const { found } of judged) {
    for (const row of found.rows) {
      const problem = oracleRowProblem(ac, oracle, row, found.merge.head_sha);
      if (problem) return { ...uncredited, status: "blocked", reason: problem };
    }
  }
  const rest = machineCredit(def, results.filter((r) => !entries.has(r.entry)), { evidence, mergeList, head, ledger });
  if (rest.status !== "satisfied") return rest;
  const newest = primary.rows.at(-1).oracle;
  return {
    ...def,
    status: "satisfied",
    evidence_class: "machine",
    revision: head,
    evidence,
    reason: null,
    evidence_method: "property_tested",
    cases: newest.cases,
    seed: newest.seed,
    oracle_digest: newest.oracle_digest,
  };
}

function machineCredit(def, results, { evidence, mergeList, head, ledger }) {
  if (head && results.every((r) => r.revision === head)) {
    return {
      ...def,
      status: "satisfied",
      evidence_class: "machine",
      revision: head,
      evidence,
      reason: null,
    };
  }

  const oldest = oldestRevision(results);
  const depSet = dependencySetOf(def);
  const carryByRevision = new Map();
  for (const result of results) {
    if (head && result.revision === head) continue;
    if (result.entry.startsWith(RECEIPT_PREFIX)) {
      carryByRevision.set(`${RECEIPT_PREFIX}${result.revision}`, RECEIPT_HEAD_RULE);
    } else if (!carryByRevision.has(result.revision)) {
      carryByRevision.set(result.revision, carries(result.revision, depSet, mergeList, head));
    }
  }
  const uncarried = [...carryByRevision.values()].filter((carry) => !carry.ok);
  if (!uncarried.length) {
    return {
      ...def,
      status: "satisfied",
      evidence_class: "machine",
      revision: oldest,
      evidence,
      reason: null,
      carried: true,
    };
  }
  const invalidations = uncarried.filter((carry) => carry.invalidated_by);
  if (invalidations.length) {
    const invalidatedBy = unionInvalidations(invalidations.map((carry) => carry.invalidated_by));
    return {
      ...def,
      status: "stale",
      evidence_class: "machine",
      revision: oldest,
      evidence,
      reason: invalidationText(invalidatedBy),
      invalidated_by: invalidatedBy,
    };
  }
  const legacyStale = {
    ...def,
    status: "stale",
    evidence_class: "machine",
    revision: oldest,
    evidence,
    reason: head
      ? `last verified at ${oldest ?? "unknown"}, current head is ${head}`
      : `last verified at ${oldest ?? "unknown"}`,
  };
  if (!ledger && def.dependency_set === undefined) return legacyStale;
  return { ...legacyStale, head_rule: uncarried[0].fallback };
}

/**
 * One status per obligation. `reviewStates` (`{[ac]: {state, reason, revision, needs_rejudge?, ruling_seq?, base_head?}}`,
 * state `pending`, `operator_accepted` or `satisfied`) decides `verify: review` clauses when given and changes no other
 * obligation; without it they follow `reviewAccepted` and `reviewHeads`. An `operator_accepted` state with a null
 * revision is carried from the head of the last final merge whose `seq` is below `ruling_seq`, or from `base_head`
 * when there is none.
 */
export function obligationStatuses({
  obligations = [],
  merges = [],
  currentHead = null,
  reviewAccepted = null,
  holds = null,
  receipts = null,
  reviewHeads = null,
  reviewStates = null,
  assumptionStatus = null,
  oracles = null,
} = {}) {
  const mergeList = Array.isArray(merges) ? merges : [];
  const head = currentHead ?? null;
  const accepted = reviewAccepted instanceof Set ? reviewAccepted : new Set(reviewAccepted ?? []);
  const ledgerInputsGiven =
    reviewHeads != null || assumptionStatus != null || mergeList.some((merge) => Array.isArray(merge?.changed_paths));
  const headRank = new Map();
  for (let i = 0; i < mergeList.length; i++) {
    const sha = mergeList[i]?.head_sha;
    if (sha) headRank.set(sha, i);
  }

  return (obligations ?? []).map((def) => {
    const checker = Array.isArray(def.checker) ? def.checker : [];
    const oracle = def.oracle ? mapGet(oracles, def.oracle) ?? null : null;
    const oracleEntries = oracle ? oracleEntriesOf(def, oracle, mergeList) : null;
    const rowsFor = oracleEntries ? oracleRowSelector(def.oracle, oracleEntries) : latestRowsForCmd;
    const { evidence, results, missing, entryCount } = collectCheckerState(checker, mergeList, receipts, headRank, head, rowsFor);

    const hold = holdReason(holds, def.id);
    const violated = violatedAssumptions(def, assumptionStatus);
    const violatedText = violated.map((id) => `assumption ${id} violated`).join(", ");
    if (hold || violated.length) {
      return {
        ...def,
        status: "blocked",
        evidence_class: null,
        revision: null,
        evidence,
        reason: hold ? [`pending_review: ${hold}`, violatedText].filter(Boolean).join("; ") : violatedText,
      };
    }

    if ((def.verify ?? "machine") === "review") {
      return reviewStatus(def, { accepted, reviewHeads, reviewStates, head, mergeList, evidence });
    }

    if (def.oracle && !oracle?.frozen) {
      return {
        ...def,
        status: "pending",
        evidence_class: null,
        revision: null,
        evidence,
        reason: `reference oracle ${def.oracle} not landed`,
      };
    }

    if (entryCount === 0) {
      return {
        ...def,
        status: "blocked",
        evidence_class: null,
        revision: null,
        evidence: [],
        reason: "no tracker-run check discharges this clause",
      };
    }

    const fails = results.filter((r) => r.outcome === "fail");
    if (fails.length) {
      return {
        ...def,
        status: "violated",
        evidence_class: "machine",
        revision: newestRevision(fails),
        evidence,
        reason: fails.map((r) => r.reason).join("; "),
      };
    }

    const infras = results.filter((r) => r.outcome === "infrastructure");
    if (infras.length) {
      return {
        ...def,
        status: "inconclusive",
        evidence_class: null,
        revision: newestRevision(infras),
        evidence,
        reason: infras.map((r) => r.reason).join("; "),
      };
    }

    if (missing.length) {
      return {
        ...def,
        status: "pending",
        evidence_class: null,
        revision: null,
        evidence,
        reason: `no tracker-run result yet (for ${missing.join(", ")})`,
      };
    }

    const ctx = { results, evidence, mergeList, head, ledger: ledgerInputsGiven };
    if (def.oracle) return oracleCredit(def, oracle, oracleEntries, ctx);
    return machineCredit(def, results, ctx);
  });
}

function registryIds(registry) {
  if (!registry) return [];
  return registry instanceof Map ? [...registry.keys()] : Object.keys(registry);
}

function latestAssumptionRow(merges, id, cmd) {
  for (let i = merges.length - 1; i >= 0; i--) {
    const merge = merges[i];
    const rows = Array.isArray(merge?.assumption_checks) ? merge.assumption_checks : [];
    const row = rows.findLast((r) => r && r.assumption === id && r.cmd === cmd);
    if (row) return { merge, row };
  }
  return null;
}

function assumptionResult(entry, id, mergeList, head) {
  const check = typeof entry.check === "string" && entry.check ? entry.check : null;
  if (!check) return { check: null, status: "unverified", reason: "no check", evidence: [] };
  const found = latestAssumptionRow(mergeList, id, check);
  if (!found) return { check, status: "unverified", reason: "no tracker-run result yet", evidence: [] };
  const { merge, row } = found;
  const evidence = [{ wave: merge.wave, head_sha: merge.head_sha ?? null, cmd: row.cmd, exit: row.exit }];
  const outcome = classifyRow(row);
  if (outcome === "infrastructure") {
    return {
      check,
      status: "unverified",
      reason: `infrastructure error: ${row.acceptance_reason || `exit ${row.exit}`}`,
      evidence,
    };
  }
  if (outcome === "fail") return { check, status: "violated", reason: rowFailureReason(row.cmd, row), evidence };
  if (head && merge.head_sha === head) return { check, status: "validated", reason: null, evidence };
  return { check, status: "unverified", reason: `last validated at ${merge.head_sha ?? "unknown"}`, evidence };
}

/**
 * One status per assumption id in `registry` and per `referenced` id missing from it, sorted by
 * number: `{ id, claim, check, status, reason, evidence, affects }`. A result counts only when its
 * `assumption_checks` row ran the entry's current `check` command.
 */
export function assumptionStatuses({
  registry = null,
  referenced = [],
  merges = [],
  currentHead = null,
  obligations = [],
} = {}) {
  const mergeList = Array.isArray(merges) ? merges : [];
  const head = currentHead ?? null;
  const defined = new Set(registryIds(registry));
  const ids = [...new Set([...defined, ...stringEntries(referenced)])].sort(compareAssumptionIds);
  const definitions = Array.isArray(obligations) ? obligations : [];

  return ids.map((id) => {
    const affects = definitions.filter((def) => stringEntries(def?.assumptions).includes(id)).map((def) => def.id);
    if (!defined.has(id)) {
      return {
        id,
        claim: null,
        check: null,
        status: "undefined",
        reason: "not in the assumptions registry",
        evidence: [],
        affects,
      };
    }
    const entry = mapGet(registry, id) ?? {};
    const { check, status, reason, evidence } = assumptionResult(entry, id, mergeList, head);
    return { id, claim: entry.claim ?? null, check, status, reason, evidence, affects };
  });
}
