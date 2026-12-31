import MarkdownIt from "markdown-it";

// List parsing is off: markdown-it would otherwise count an indented heading after a list as part of the list.
const MD = new MarkdownIt({ html: true }).disable("list");
const SETTLED_TASK = new Set(["done", "skipped"]);
const SETTLED_CLAUSE = new Set(["satisfied", "operator_accepted"]);
const CHECK_LISTS = ["verification", "merge_checks", "local_checks", "activated_verification"];
const OWNER_MARK = /\[owner:[^\]]*\]/i;
const OVER = /^[\s*_`~]*(?:fixed|dropped)\b/i;
const PULL_REQUEST = "Pull request";

const NOT_CONVERGED_DECISION = "Decision: none recorded. This build did not converge: no pull request without the operator's decision.";
const NOT_CONVERGED_WHY = "no decision recorded: this build did not converge, so a pull request needs the operator's decision";

const oneLine = (value) => String(value ?? "").replace(/\s*[\r\n]\s*/g, " ").trim();
const passed = (row) => row.acceptance_valid !== false && !row.non_run && (row.exit === 0 || row.delta_ok === true);
const checkItem = (kind, row, outcome) => {
  const id = row.ac ?? row.claim ?? row.cmd;
  return { kind, id, text: oneLine(`check ${id === row.cmd ? "" : `${id} `}\`${row.cmd}\` ${outcome}`) };
};

function mergeItems(merge) {
  const deferred = [...(merge.deferred_merge_checks ?? []), ...(merge.deferred_verification ?? [])];
  const failed = merge.all_checks_passed ? [] : CHECK_LISTS.flatMap((list) => merge[list] ?? []).filter((row) => !passed(row) && !row.preexisting && !row.late_deferred);
  return [
    ...failed.map((row) => checkItem("check", row, `failed (exit ${row.exit})`)),
    ...(merge.conflicts ?? []).map((c) => ({ kind: "conflict", id: c.lane ?? c.branch, text: oneLine(`merge conflict of ${c.lane ?? c.branch} in ${(c.files ?? []).join(", ") || "unnamed files"}`) })),
    ...(merge.errors ?? []).map((e) => ({ kind: "error", id: e.lane ?? e.branch, text: oneLine(`merge error of ${e.lane ?? e.branch}: ${String(e.error ?? "").slice(0, 300)}`) })),
    ...deferred.map((row) => checkItem("deferred", row, "was deferred by the latest merge")),
  ];
}

/**
 * What keeps a build from having converged, as items `{kind, id, text}`. `gate` lists the open CRITICAL and MAJOR
 * findings of the linked gate run; they are used only while the latest merged wave has no recorded verdict.
 */
export function notConverged({ tasks = [], waves = [], obligations = [], gate = [] }) {
  const items = tasks.filter((t) => !SETTLED_TASK.has(t.status)).map((t) => ({ kind: "task", id: t.id, text: oneLine(`task ${t.id} [${t.status}] ${t.title}`) }));
  const recordOf = (wave) => (wave.merge ? wave : wave.verification_attempts?.at(-1));
  const wave = waves.findLast((w) => recordOf(w)?.merge);
  if (!wave) items.push({ kind: "no_merge", id: "merge", text: "no wave was merged" });
  else {
    const { merge, gate: verdict } = recordOf(wave);
    items.push(...mergeItems(merge));
    if (verdict) {
      items.push(...(verdict.unresolved ?? []).map((line) => ({ kind: "finding", id: line.match(/^F-\d+/)?.[0] ?? line, text: oneLine(`finding ${line}`) })));
    } else {
      items.push({ kind: "no_verdict", id: `wave-${wave.n}`, text: `wave ${wave.n} has no gate verdict` });
      items.push(...gate.map((f) => ({ kind: "finding", id: f.id, text: oneLine(`finding ${f.id}: ${f.text}`) })));
    }
  }
  items.push(...obligations.filter((o) => !SETTLED_CLAUSE.has(o.status)).map((o) => ({ kind: "clause", id: o.id, text: `clause ${o.id}: ${o.status}` })));
  return items;
}

/**
 * The open owner questions, `{id}` each: rows of a known-issues file that carry an owner mark and are neither fixed nor
 * dropped, and each issue of `holds` that no row's From cell names (`unfiled: true`).
 */
export function ownerQuestions(text, holds = []) {
  const rows = String(text ?? "").split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("|"))
    .map((line) => ({ line, cells: line.replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim()) }))
    .filter(({ cells }) => cells.length > 2 && /^[A-Za-z]+-\d+$/.test(cells[0]));
  const marked = rows.filter(({ line, cells }) => OWNER_MARK.test(line) && !OVER.test(cells.at(-1))).map(({ cells }) => cells[0]);
  const named = new Set(rows.flatMap(({ cells }) => cells[1].match(/[A-Za-z]+-\d+/g) ?? []));
  const unfiled = holds.map((hold) => hold.id).filter((id) => !named.has(id));
  return [...[...new Set(marked)].map((id) => ({ id })), ...unfiled.map((id) => ({ id, unfiled: true }))];
}

/** The latest answer of each known issue over a build's decisions, oldest first. */
export function latestAnswers(decisions = []) {
  return new Map(decisions.flatMap((d) => d.answers ?? []).map((a) => [a.known_issue_id, a]));
}

/** The lines of the report's `## Pull request` section. */
export function pullRequestSection(run, questions) {
  const decision = run.ship_decisions?.at(-1);
  const lines = [`## ${PULL_REQUEST}`, ""];
  if (decision) {
    const answers = [...latestAnswers(run.ship_decisions).values()];
    lines.push(oneLine(`Decision: ${decision.decision}, by ${decision.by}. Reason: ${decision.reason}`));
    if (answers.length) lines.push("", ...answers.map((a) => oneLine(`- ${a.known_issue_id}: ${a.ships ? "ships" : "does not ship"}. ${a.by}: ${a.words}`)));
  } else if (run.outcome !== "complete") lines.push(NOT_CONVERGED_DECISION);
  else if (questions.length) lines.push(`Decision: none recorded. The owner has to answer first: ${questions.map((q) => q.id).join(", ")}.`);
  else lines.push("No decision is needed.");
  return lines;
}

/** The `## Did not converge` section, or no lines for a completed build. */
export function didNotConvergeSection(run, items) {
  if (run.outcome === "complete") return [];
  return ["## Did not converge", "", ...(items.length ? items.map((item) => `- ${item.text}`) : ["- no open item was found"])];
}

/** The fields `close_impl_run` adds for a build with `ship_decision`. */
export function shipCloseFields(run, items, questions) {
  const ids = questions.map((q) => q.id);
  const converged = run.outcome === "complete";
  const why = !converged ? NOT_CONVERGED_WHY : ids.length ? `the owner has to answer first: ${ids.join(", ")}` : "no decision is needed";
  return {
    ...(converged ? {} : { not_converged: items }),
    owner_questions: ids,
    pull_request: { decision_needed: !converged || ids.length > 0, why },
  };
}

/** Replaces the section `## <title>` by `lines`, or appends them when the report has none. Every other byte stays. */
export function replaceSection(report, title, lines) {
  const rows = report.split(/(?<=\n|\r(?!\n))/);
  const tokens = MD.parse(report, {});
  const headings = tokens.flatMap((token, i) => (token.type === "heading_open" && token.level === 0 && (token.tag === "h1" || token.tag === "h2")
    ? [{ tag: token.tag, line: token.map[0], text: tokens[i + 1].content }]
    : []));
  const at = headings.findIndex((heading) => heading.tag === "h2" && heading.text === title);
  if (at === -1) return `${report}${report.endsWith("\n") ? "" : "\n"}\n${lines.join("\n")}\n`;
  const next = headings[at + 1];
  const rest = next ? `\n${rows.slice(next.line).join("")}` : "";
  return `${rows.slice(0, headings[at].line).join("")}${lines.join("\n")}\n${rest}`;
}
