// The Spec pipeline panel. Everything it shows comes from the worker (board.get, run.get, board.changed); the one
// thing it asks the worker to do is action.run, on a button press.
(() => {
  const view = document.getElementById("view");
  const where = document.getElementById("where");
  const STAGE_NAMES = { trace: "Trace", spec: "Spec", plan: "Plan", review: "Review", build: "Build" };
  const SEV_ORDER = ["CRITICAL", "MAJOR", "MINOR", "NOTE"];

  let state = { board: null, reason: null, focus: null };
  let detail = null; // {slug, scope, tab}
  const notes = new Map(); // row key -> {text, err}
  const arming = new Map(); // row key -> timeout id while a paid Go waits for its confirm

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "class") el.className = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
    return el;
  }
  const pill = (text, cls) => (text ? h("span", { class: `pill ${cls ?? text}` }, text) : null);
  const keyOf = (r) => `${r.scope}:${r.slug}`;
  const errText = (e) => (e && e.code ? `${e.code}: ${e.message}` : String(e?.message ?? e));

  function render() {
    const f = state.focus;
    where.textContent = state.board ? state.board.root : f?.name ? `${f.name}` : "spec-workflow";
    where.title = state.board ? `${state.board.workspace ? "Workspace" : "Repo"}: ${state.board.root}` : "";
    view.replaceChildren(detail ? renderDetailShell() : renderBoard());
    if (detail) void loadDetail();
  }

  // Pipeline view
  function renderBoard() {
    if (!state.board) return h("div", { class: "empty" }, state.reason ?? "Loading…");
    const rows = state.board.rows;
    if (!rows.length) return h("div", { class: "empty" }, "No specs under .claude/specs/ in this project yet. Ask Claude for /spec-workflow:spec-flow with an idea to start one.");
    const showScope = rows.some((r) => r.scope === "workspace") && rows.some((r) => r.scope === "repo");
    return h("div", null, rows.map((r) => renderRow(r, showScope)));
  }

  function renderRow(r, showScope) {
    const k = keyOf(r);
    const note = notes.get(k);
    const armed = arming.has(k);
    const go = r.go
      ? h(
          "button",
          {
            class: armed ? "confirm" : "primary",
            title: r.paid ? "The next stage makes paid model-lane calls" : "Send the next command to Claude",
            onclick: () => onGo(r),
          },
          armed ? "Confirm: paid lanes" : r.paid ? "Go (paid)" : "Go",
        )
      : null;
    return h(
      "section",
      { class: "row" },
      h(
        "div",
        { class: "row-head" },
        h("span", { class: "slug", role: "button", tabindex: "0", onclick: () => openDetail(r), onkeydown: (e) => e.key === "Enter" && openDetail(r) }, r.slug),
        showScope || r.multi_repo ? h("span", { class: "tag" }, r.multi_repo ? "multi-repo" : r.scope) : null,
      ),
      h(
        "div",
        { class: "stages" },
        Object.entries(r.stages).map(([s, v]) => h("div", { class: `stage ${v}`, title: `${STAGE_NAMES[s]}: ${v}` }, STAGE_NAMES[s])),
      ),
      h("div", { class: "label" }, r.label),
      r.residue.length ? h("ul", { class: "residue" }, r.residue.map((x) => h("li", null, x.text))) : null,
      r.next || go ? h("div", { class: "next" }, h("code", { title: r.next ?? "" }, r.next ?? ""), go) : null,
      note ? h("div", { class: `note${note.err ? " err" : ""}` }, note.text) : null,
    );
  }

  async function onGo(r) {
    const k = keyOf(r);
    if (r.paid && !arming.has(k)) {
      arming.set(
        k,
        setTimeout(() => {
          arming.delete(k);
          render();
        }, 6000),
      );
      notes.set(k, { text: "Paid stage: spec-flow will still show its brief and ask before it launches lanes. Press again to send." });
      render();
      return;
    }
    clearTimeout(arming.get(k));
    arming.delete(k);
    notes.set(k, { text: "Sending…" });
    render();
    try {
      const res = await orca.plugin.request("action.run", { slug: r.slug, scope: r.scope, confirmed: r.paid ? true : undefined });
      notes.set(k, { text: `${res.via === "terminal" ? "Sent to the Claude terminal" : "Started a Claude agent with"}: ${res.command}` });
    } catch (e) {
      notes.set(k, { text: errText(e), err: true });
    }
    render();
  }

  // Detail view: one slug's review run, build and known issues
  function openDetail(r) {
    const tab = r.build ? "build" : r.review ? "review" : "issues";
    detail = { slug: r.slug, scope: r.scope, tab };
    render();
  }

  function renderDetailShell() {
    const r = state.board?.rows.find((x) => x.slug === detail.slug && x.scope === detail.scope);
    const tabs = [
      ["review", "Review run", r?.review],
      ["build", "Build", r?.build],
      ["issues", `Known issues${r?.known_issues?.length ? ` (${r.known_issues.length})` : ""}`, true],
    ];
    return h(
      "div",
      null,
      h(
        "div",
        { class: "crumbs" },
        h("button", { class: "ghost", onclick: () => ((detail = null), render()) }, "← Pipeline"),
        h("strong", null, detail.slug),
        r ? h("span", { class: "tag" }, r.label) : null,
      ),
      h(
        "div",
        { class: "tabs", role: "tablist" },
        tabs.map(([id, label, has]) =>
          h("button", { role: "tab", "aria-selected": detail.tab === id ? "true" : "false", disabled: !has, onclick: () => ((detail.tab = id), render()) }, label),
        ),
      ),
      h("div", { id: "detail" }, h("div", { class: "empty" }, "Loading…")),
    );
  }

  let detailSeq = 0;
  async function loadDetail() {
    const seq = ++detailSeq;
    const box = document.getElementById("detail");
    try {
      const run = await orca.plugin.request("run.get", { slug: detail.slug, scope: detail.scope, kind: detail.tab });
      if (seq !== detailSeq || !detail) return;
      box.replaceChildren(
        !run ? h("div", { class: "empty" }, "Nothing recorded yet.") : run.kind === "review" ? renderReview(run) : run.kind === "build" ? renderBuild(run) : renderIssues(run),
      );
    } catch (e) {
      if (seq === detailSeq) box.replaceChildren(h("div", { class: "note err" }, errText(e)));
    }
  }

  function renderReview(v) {
    const bySev = new Map();
    for (const f of v.findings) {
      const s = SEV_ORDER.includes(f.severity) ? f.severity : "OTHER";
      if (!bySev.has(s)) bySev.set(s, []);
      bySev.get(s).push(f);
    }
    return h(
      "div",
      null,
      h(
        "dl",
        { class: "kv" },
        h("dt", null, "Run"),
        h("dd", { class: "mono" }, v.run_id),
        h("dt", null, "Status"),
        h("dd", null, v.status, v.mode ? ` · ${v.mode}` : ""),
        h("dt", null, "Cycle"),
        h("dd", null, `${v.cycle ?? "?"} of ${v.cycle_cap ?? "?"}`),
        h("dt", null, "Gate"),
        h("dd", null, v.gate ? [pill(v.gate.gate), ` cycle ${v.gate.cycle}`] : "not evaluated yet"),
      ),
      v.gate?.reasons?.length ? [h("h3", null, "Gate reasons"), h("ul", { class: "reasons" }, v.gate.reasons.map((x) => h("li", null, x)))] : null,
      v.gate?.warnings?.length
        ? h("details", null, h("summary", null, `${v.gate.warnings.length} gate warning${v.gate.warnings.length === 1 ? "" : "s"}`), h("ul", { class: "reasons" }, v.gate.warnings.map((x) => h("li", null, x))))
        : null,
      h("h3", null, "Lanes"),
      h(
        "table",
        null,
        h("tr", null, h("th", null, "Lane"), h("th", null, "Role"), h("th", null, "Status"), h("th", null, "Verdict")),
        v.lanes.map((l) => h("tr", null, h("td", { class: "mono" }, l.id), h("td", null, l.role ?? ""), h("td", null, pill(l.status)), h("td", null, l.verdict ?? ""))),
      ),
      h("h3", null, `Findings (${v.findings.length})`),
      [...SEV_ORDER, "OTHER"]
        .filter((s) => bySev.has(s))
        .map((s) => {
          const list = bySev.get(s);
          const counts = {};
          for (const f of list) counts[f.disposition ?? "open"] = (counts[f.disposition ?? "open"] ?? 0) + 1;
          return h(
            "details",
            { open: s === "CRITICAL" || s === "MAJOR" },
            h("summary", null, `${s} · ${list.length} (${Object.entries(counts).map(([d, n]) => `${n} ${d}`).join(", ")})`),
            h(
              "table",
              null,
              list.map((f) =>
                h(
                  "tr",
                  null,
                  h("td", { class: "mono" }, f.id),
                  h("td", null, f.edge ? pill("[EDGE]", "edge") : null, " ", f.description.slice(0, 220)),
                  h("td", null, pill(f.disposition ?? "open", f.disposition), " ", f.stance ? pill(f.stance) : null),
                ),
              ),
            ),
          );
        }),
      v.close_reason ? [h("h3", null, "Closed"), h("div", { class: "note" }, v.close_reason)] : null,
    );
  }

  function renderBuild(b) {
    const lanesByWave = new Map();
    for (const l of b.lanes) {
      if (!lanesByWave.has(l.wave)) lanesByWave.set(l.wave, []);
      lanesByWave.get(l.wave).push(l);
    }
    const taskTitle = new Map(b.tasks.map((t) => [t.id, t.title]));
    const counts = {};
    for (const t of b.tasks) counts[t.status ?? "?"] = (counts[t.status ?? "?"] ?? 0) + 1;
    return h(
      "div",
      null,
      h(
        "dl",
        { class: "kv" },
        h("dt", null, "Run"),
        h("dd", { class: "mono" }, b.run_id),
        h("dt", null, "Status"),
        h("dd", null, b.status, b.outcome ? [" · ", pill(b.outcome)] : ""),
        h("dt", null, "Wave"),
        h("dd", null, `${b.wave}${b.wave_cap ? ` of ${b.wave_cap}` : ""}`),
        b.integration_branch ? [h("dt", null, "Branch"), h("dd", { class: "mono" }, b.integration_branch)] : null,
        b.repos ? [h("dt", null, "Repos"), h("dd", null, b.repos.join(", "))] : null,
        h("dt", null, "Tasks"),
        h("dd", null, Object.entries(counts).map(([s, n]) => `${n} ${s}`).join(", ") || "none"),
      ),
      h("h3", null, "Waves"),
      [...b.waves].reverse().map((w) =>
        h(
          "div",
          { class: "wave" },
          h(
            "div",
            { class: "wave-head" },
            h("strong", null, `Wave ${w.n}`),
            w.gate ? pill(`gate ${w.gate.status}`, w.gate.status) : pill("gate pending", ""),
            w.merge ? pill(w.merge.all_checks_passed === false ? "checks fail" : w.merge.all_checks_passed ? "checks pass" : "merged", w.merge.all_checks_passed === false ? "fail" : "pass") : null,
            w.merge?.conflicts ? pill(`${w.merge.conflicts} conflict${w.merge.conflicts === 1 ? "" : "s"}`, "fail") : null,
          ),
          h(
            "table",
            null,
            (lanesByWave.get(w.n) ?? []).map((l) =>
              h(
                "tr",
                null,
                h("td", { class: "mono" }, l.id),
                h("td", null, h("span", { class: "mono" }, l.task_id ?? ""), " ", taskTitle.get(l.task_id) ?? ""),
                h("td", null, pill(l.status), " ", pill(l.phase), l.iter ? ` it ${l.iter}` : ""),
              ),
            ),
          ),
          w.merge?.checks?.length
            ? h(
                "details",
                null,
                h("summary", null, `${w.merge.checks.length} merge check${w.merge.checks.length === 1 ? "" : "s"}`),
                h(
                  "table",
                  null,
                  w.merge.checks.map((c) =>
                    h("tr", null, h("td", null, pill(`exit ${c.exit ?? "?"}`, c.exit === 0 ? "pass" : "fail"), c.preexisting ? " pre-existing" : ""), h("td", { class: "mono" }, c.cmd)),
                  ),
                ),
              )
            : null,
          w.gate?.reasons?.length ? h("ul", { class: "reasons" }, w.gate.reasons.map((x) => h("li", null, x))) : null,
        ),
      ),
      b.close_reason ? [h("h3", null, "Closed"), h("div", { class: "note" }, b.close_reason)] : null,
    );
  }

  function renderIssues(k) {
    if (!k.issues.length) return h("div", { class: "empty" }, "No known issues file for this spec.");
    return h(
      "div",
      null,
      h("div", { class: "note mono" }, k.path),
      h(
        "table",
        null,
        h("tr", null, h("th", null, "KI"), h("th", null, "Trigger"), h("th", null, "Signal"), h("th", null, "Status")),
        k.issues.map((i) =>
          h("tr", null, h("td", { class: "mono" }, i.id), h("td", null, i.trigger), h("td", null, i.signal), h("td", null, pill(i.status, i.kind === "hit" ? "hit" : i.kind === "fixed" ? "done" : ""))),
        ),
      ),
    );
  }

  // Wiring
  function apply(payload) {
    state = { board: payload?.board ?? null, reason: payload?.reason ?? null, focus: payload?.focus ?? null };
    if (detail && !state.board?.rows.some((r) => r.slug === detail.slug && r.scope === detail.scope)) detail = null;
    render();
  }

  async function load() {
    try {
      apply(await orca.plugin.request("board.get"));
    } catch (e) {
      apply({ board: null, reason: errText(e) });
    }
  }

  document.getElementById("refresh").addEventListener("click", load);
  orca.plugin.on("board.changed", apply);
  void load();
})();
