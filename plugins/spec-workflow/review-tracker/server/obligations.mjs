const RECEIPT_PREFIX = "receipt:";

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
  for (let i = merges.length - 1; i >= 0; i--) {
    const merge = merges[i];
    const rows = (merge?.rows ?? []).filter((row) => row && row.cmd === cmd);
    if (rows.length) return { merge, mergeIndex: i, rows };
  }
  return null;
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

function collectCheckerState(checker, merges, receipts, headRank, currentHead) {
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

    const found = latestRowsForCmd(merges, rawEntry);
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

export function obligationStatuses({
  obligations = [],
  merges = [],
  currentHead = null,
  reviewAccepted = null,
  holds = null,
  receipts = null,
} = {}) {
  const mergeList = Array.isArray(merges) ? merges : [];
  const head = currentHead ?? null;
  const accepted = reviewAccepted instanceof Set ? reviewAccepted : new Set(reviewAccepted ?? []);
  const headRank = new Map();
  for (let i = 0; i < mergeList.length; i++) {
    const sha = mergeList[i]?.head_sha;
    if (sha) headRank.set(sha, i);
  }

  return (obligations ?? []).map((def) => {
    const checker = Array.isArray(def.checker) ? def.checker : [];
    const { evidence, results, missing, entryCount } = collectCheckerState(checker, mergeList, receipts, headRank, head);

    const hold = holdReason(holds, def.id);
    if (hold) {
      return {
        ...def,
        status: "blocked",
        evidence_class: null,
        revision: null,
        evidence,
        reason: `pending_review: ${hold}`,
      };
    }

    if ((def.verify ?? "machine") === "review") {
      if (accepted.has(def.acceptance_criterion)) {
        return {
          ...def,
          status: "satisfied",
          evidence_class: "reviewer_judgment",
          revision: head,
          evidence,
          reason: null,
        };
      }
      return {
        ...def,
        status: "pending",
        evidence_class: null,
        revision: null,
        evidence,
        reason: "awaiting an accepted attestation",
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
    return {
      ...def,
      status: "stale",
      evidence_class: "machine",
      revision: oldest,
      evidence,
      reason: head
        ? `last verified at ${oldest ?? "unknown"}, current head is ${head}`
        : `last verified at ${oldest ?? "unknown"}`,
    };
  });
}
