const TITLES = {
  machine: "Established by tracker-run checks",
  reviewer_judgment: "Supported by reviewer judgment",
  bounded_models: "Checked within bounded models",
  unverified_assumptions: "Environmental assumptions still unverified",
  outside_scope: "Outside verification scope",
  not_established: "Not established",
};

const BOUNDED_MODELS_NONE = "none (spec-guard evidence is not part of the build report)";

function bucketOf(obligation) {
  if (obligation.status !== "satisfied") return "not_established";
  if (obligation.evidence_class === "machine") return "machine";
  if (obligation.evidence_class === "reviewer_judgment") return "reviewer_judgment";
  return "not_established";
}

const withReason = (head, reason) => (reason ? `${head} — ${reason}` : head);
const affectsText = (affects) => `affects ${affects?.length ? affects.join(", ") : "none"}`;

function establishedLine(o) {
  return `- ${o.id} (revision ${o.revision ?? "none"}${o.carried ? ", carried" : ""})`;
}

function outsideScopeLine(item) {
  if (item.kind === "waived_check") return `- ${item.ac ?? "check"}: waived check \`${item.cmd}\``;
  if (item.kind === "attest_only") return `- ${item.task}: attest-only task`;
  if (item.kind === "no_test") return withReason(`- ${item.ac}: no test`, item.reason);
  return `- ${item.id}: undefined in the assumption registry; ${affectsText(item.affects)}`;
}

/**
 * Sorts every obligation into exactly one evidence class and lists the assumptions and the work outside
 * verification scope. Returns { buckets, lines }: buckets keyed machine, reviewer_judgment, bounded_models,
 * unverified_assumptions, outside_scope, not_established (in that order); lines is the `## Evidence by class`
 * markdown section.
 */
export function evidenceByClass({ obligations = [], assumptions = [], waivedChecks = [], attestOnlyTasks = [], noTestAcs = [] } = {}) {
  const buckets = { machine: [], reviewer_judgment: [], bounded_models: [], unverified_assumptions: [], outside_scope: [], not_established: [] };
  for (const o of obligations) buckets[bucketOf(o)].push(o);
  for (const a of assumptions) {
    if (a.status === "unverified") buckets.unverified_assumptions.push({ id: a.id, claim: a.claim ?? null, reason: a.reason ?? null, affects: a.affects ?? [] });
  }
  for (const c of waivedChecks) buckets.outside_scope.push({ kind: "waived_check", ac: c.ac ?? null, cmd: c.cmd });
  for (const t of attestOnlyTasks) buckets.outside_scope.push({ kind: "attest_only", task: typeof t === "string" ? t : t.id });
  for (const n of noTestAcs) buckets.outside_scope.push({ kind: "no_test", ac: n.ac, reason: n.reason ?? n.no_test?.reason ?? null });
  for (const a of assumptions) {
    if (a.status === "undefined") buckets.outside_scope.push({ kind: "undefined_assumption", id: a.id, affects: a.affects ?? [] });
  }

  const render = {
    machine: establishedLine,
    reviewer_judgment: establishedLine,
    unverified_assumptions: (a) => `- ${withReason(`${a.id}: ${a.claim ?? "(no claim)"}`, a.reason)}; ${affectsText(a.affects)}`,
    outside_scope: outsideScopeLine,
    not_established: (o) => withReason(`- ${o.id}: ${o.status}`, o.reason),
  };
  const lines = ["## Evidence by class"];
  for (const key of Object.keys(buckets)) {
    lines.push("", `### ${TITLES[key]}`, "");
    if (key === "bounded_models") lines.push(BOUNDED_MODELS_NONE);
    else if (!buckets[key].length) lines.push("none");
    else lines.push(...buckets[key].map(render[key]));
  }
  return { buckets, lines };
}

/** The assumptions.json export: { revision, assumptions: [{ id, claim, status, evidence, affects }] } in the given order. */
export function assumptionsExport({ revision, assumptions = [] }) {
  return {
    revision,
    assumptions: assumptions.map((a) => ({ id: a.id, claim: a.claim, status: a.status, evidence: a.evidence, affects: a.affects })),
  };
}
