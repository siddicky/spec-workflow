// The routing settings of a run: their schema, their checks at creation and on resume, what the report says of them.
import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { effortError } from "../prompts.mjs";
import { jevAvailability } from "../jev.mjs";
import * as ROUTER from "../router.mjs";
import { refuse } from "../../machine/guards.mjs";
import { EXECUTORS, listItemText, sections } from "./base.mjs";

export function installRouting(C) {
  const { H } = C;
  // ---------- routing settings of a run (model-routing plan PD-3, PD-11, PD-12) ----------

  // a function declaration: create_impl_run's schema is built above this point
  function routingSchema() {
    return {
      auto: { type: "boolean", description: "audit flag: true when invoked under /spec-flow --auto (echoed in summary, impl_status and report.md; never bypasses unprovable, preflight_bypass_reason, operator_decision or resolve_task)" },
      visual_provider: { type: "string", enum: EXECUTORS, description: "provider for browser and visual verification tasks (default from server/models.json stages.build.visual.provider). Cannot change on resume" },
      visual_model: { type: "string", description: "model for browser and visual verification tasks (default from server/models.json stages.build.visual.model). Cannot change on resume" },
      attester_model: { type: "string", description: "companion --model for the attester (default: the companion's own). Sent as --model on every attestation of the run" },
      routing: { type: "string", enum: ROUTER.MODES, description: "effort-only routing: off (fixed settings), shadow (decide and record, run the fixed settings) or live (run the routed effort while keeping configured provider and model family fixed). Default: shadow when TypeSafe is available, else off; a light run records off. SPEC_ROUTING=off turns every decision off at the moment it is made" },
      routing_menu: { type: "object", description: "the efforts routing may pick: {claude: [{tier, effort}], codex: [...], agy?: [...], muse?: [...], grok?: [...], models?: {<modelFamily>: [{tier, effort}]}} with a tier list of exactly quick, standard and high for every vendor that can be reached. Default: server/routing-menu.json. Cannot change on resume" },
      routing_ceiling: { type: "string", enum: ROUTER.TIERS, description: "the highest tier a routed choice may reach on its own (mandatory minimums such as escalation and floors still win). Default: none. Cannot change on resume" },
      routing_policy: { type: "string", enum: Object.keys(ROUTER.ROUTING_POLICIES), description: "the routing policy (the constants that turn Jev's answers into a tier) this run decides under, kept for its whole life and its gate run. Default: routing-policy-v2 while routing is shadow (it records routed tiers, the workers run their fixed settings), routing-policy-v1 otherwise: a live run moves to v2 only when this names it. Cannot change on resume" },
    };
  }
  const modelParam = (v, name) => {
    if (v !== undefined && (typeof v !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,99}$/.test(v)))
      refuse("routing.model_invalid", `${name} must be a model id (letters, digits, . _ : / -; at most 100 characters)`);
    return v;
  };
  // The routing settings of a create_impl_run call, in two steps so a menu is only ever checked against the vendors the run uses.
  // routingBase: the mode (resolved here, so a run records it at creation) and the ceiling; the menu is not read yet.
  // routingMenu: a given menu (through validateMenu), else the default one, against the vendors of the run: its executor, its
  // attester and every executor_vendor value (`run` resolved to the executor). A fresh run passes its own executor and attester;
  // a resume passes the saved run's. A refusal names the entry; nothing is created.
  const routingBase = (params) => {
    let resolved;
    try {
      resolved = ROUTER.resolveMode({ requested: params.routing, light: params.light === true });
    } catch (err) {
      refuse("routing.settings_invalid", err.message);
    }
    const c = params.routing_ceiling;
    if (c !== undefined && c !== null && !ROUTER.TIERS.includes(c)) refuse("routing.ceiling_unknown", `routing_ceiling: ${JSON.stringify(c)} must be one of ${ROUTER.TIERS.join("|")}`);
    // an explicit shadow or live with no usable TypeSafe keeps the requested mode (each decision then records its own fallback) and
    // stores why the requests will not be answered
    let reason = resolved.mode_reason;
    if (reason === null && resolved.mode !== "off") {
      const av = jevAvailability();
      if (!av.available) reason = av.reason;
    }
    const requested = params.routing_policy;
    if (requested !== undefined && !ROUTER.policyFor(requested)) refuse("routing.policy_unknown", `routing_policy: ${JSON.stringify(requested)} must be one of ${Object.keys(ROUTER.ROUTING_POLICIES).join("|")}`);
    return { mode: resolved.mode, mode_reason: reason, menu: null, ceiling: c ?? null, policy_version: ROUTER.policyVersionFor({ mode: resolved.mode, requested }) };
  };
  const routingMenu = (given, vendors, executor, ceiling, modelBindings = []) => {
    const reqVendors = [...new Set([executor, ...vendors].filter((x) => ["claude", "codex", "agy"].includes(x)))];
    const v = ROUTER.validateMenu(given !== undefined ? given : ROUTER.defaultMenu(), {
      effortError,
      ceiling,
      vendors: reqVendors,
      modelBindings,
    });
    if (!v.ok) refuse("routing.menu_invalid", v.error);
    return v.menu;
  };
  // PD-11: the "Never acceptable" lines of the "## Stakes" section of the approved spec beside the plan (<slug>.md for
  // <slug>.plan.md), else of the plan's own "## Stakes" section; [] when neither has them. Each line is trimmed.
  const stakesSection = (text) => {
    return sections(text).stakes ?? null;
  };
  const neverAcceptable = (section) => {
    const head = section.findIndex((l) => listItemText(l) !== null && /^Never acceptable\s*:/i.test(listItemText(l)));
    if (head < 0) return [];
    const indent = section[head].match(/^\s*/)[0].length;
    const out = [];
    const inline = listItemText(section[head]).replace(/^Never acceptable\s*:/i, "").trim();
    if (inline) out.push(inline);
    for (const l of section.slice(head + 1)) {
      if (!l.trim()) continue;
      if (l.match(/^\s*/)[0].length <= indent) break;
      out.push(l.trim());
    }
    return out;
  };
  const routingStakesLines = (planPath, planText) => {
    const spec = planPath.replace(/\.plan\.md$/i, ".md");
    let section = null;
    if (spec !== planPath) {
      try {
        section = stakesSection(fs.readFileSync(spec, "utf8")) ?? [];
      } catch {}
    }
    return neverAcceptable(section ?? stakesSection(planText) ?? []);
  };
  // what a new run stores (PD-3 routing, auto flag, visual verification defaults, the attester's model, the Stakes lines of PD-11)
  const routingFields = (cfg) => ({
    ...(cfg.auto !== undefined ? { auto: cfg.auto } : {}),
    visual_provider: cfg.visualProvider,
    visual_model: cfg.visualModel ?? null,
    attester_model: cfg.attesterModel ?? null,
    routing: { cap_executor_effort: true, mode: cfg.routingIn.mode, mode_reason: cfg.routingIn.mode_reason, menu: cfg.routingIn.menu, ceiling: cfg.routingIn.ceiling, policy_version: cfg.routingIn.policy_version ?? ROUTER.ROUTING_POLICY.version, decisions: [] },
    stakes_lines: routingStakesLines(cfg.planPath, cfg.planText),
  });
  // a resume keeps the saved routing and visual settings: a different menu, ceiling, policy, or visual target is refused
  const routingResumeCheck = (s, params, cfg) => {
    if (params.visual_provider !== undefined && cfg.visualProvider !== (s.visual_provider ?? null))
      refuse("resume.visual_provider_changed", "visual_provider cannot change on resume; start a new run to change visual verification settings");
    if (params.visual_model !== undefined && (cfg.visualModel ?? null) !== (s.visual_model ?? null))
      refuse("resume.visual_model_changed", "visual_model cannot change on resume; start a new run to change visual verification settings");
    if (params.routing_menu !== undefined) {
      let given = null;
      try {
        if (ROUTER.isLegacyMenu(s.routing?.menu)) {
          const lv = ROUTER.validateLegacyMenu(params.routing_menu, { effortError, vendors: [s.attester], executor: s.executor });
          if (lv.ok) given = lv.menu;
        } else {
          given = routingMenu(params.routing_menu, [s.attester, s.visual_provider].filter(Boolean), s.executor);
        }
      } catch {}
      if (!isDeepStrictEqual(given, s.routing?.menu))
        refuse("resume.routing_menu_changed", "routing_menu cannot change on resume; the run keeps its saved routing settings (start a new run to change the menu)");
    }
    if (params.routing_ceiling !== undefined && cfg.routingIn.ceiling !== (s.routing?.ceiling ?? null))
      refuse("resume.routing_ceiling_changed", "routing_ceiling cannot change on resume; the run keeps its saved routing settings (start a new run to change the ceiling)");
    if (params.routing_policy !== undefined && params.routing_policy !== (s.routing?.policy_version ?? ROUTER.ROUTING_POLICY.version))
      refuse("resume.routing_policy_changed", "routing_policy cannot change on resume; the run keeps the policy it was created under (start a new run to change it)");
  };
  // what status and the create result show: the mode the kill switch leaves in force (PD-12), the saved menu and ceiling
  const routingView = (s) => ({ ...ROUTER.effectiveMode(s.routing), menu: s.routing?.menu ?? null, ceiling: s.routing?.ceiling ?? null });
  // The decisions of a build for the report and status: its executor and attester decisions and, from the gate run, its gate ones.
  const routingDecisionsOf = (s) => {
    const own = Array.isArray(s.routing?.decisions) ? s.routing.decisions : [];
    let gate = [];
    if (s.gate_run_id) {
      try {
        const g = H.loadRun(s.gate_run_id);
        gate = Array.isArray(g.routing?.decisions) ? g.routing.decisions.filter((d) => d?.point === "gate") : [];
      } catch { /* an unreadable gate run adds no gate decisions */ }
    }
    return [...own.filter((d) => d?.point === "executor" || d?.point === "attester"), ...gate];
  };
  const routingSummaryOf = (s) => ROUTER.summarizeByPoint(routingDecisionsOf(s));
  // the `## Routing` section of the report: one row per decision point, then the vendor picks
  const routingReportLines = (s) => {
    const rows = routingSummaryOf(s);
    const pairs = (o) => { const e = Object.entries(o).sort(([x], [y]) => x.localeCompare(y)); return e.length ? e.map(([k, n]) => `${k} ${n}`).join(", ") : "0"; };
    const num = (v) => (v === null || v === undefined ? "-" : String(v));
    const out = ["", "## Routing", "",
      "| point | decisions | fixed arm | rules-only quick/standard/high/fixed | routed quick/standard/high | fallbacks | fixed | escalations | floors | requests | latency median ms | latency max ms |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|"];
    for (const point of ROUTER.SUMMARY_POINTS) {
      const r = rows[point];
      out.push(`| ${point} | ${r.decisions} | ${r.fixed_arm} | ${r.rules_only.quick}/${r.rules_only.standard}/${r.rules_only.high}/${r.rules_only.fixed} | ${r.routed.quick}/${r.routed.standard}/${r.routed.high} | ${pairs(r.fallbacks)} | ${r.fixed} | ${r.escalations} | ${r.floors} | ${r.requests} | ${num(r.latency_median_ms)} | ${num(r.latency_max_ms)} |`);
    }
    out.push("", `Vendor picks: ${ROUTER.vendorPicks(routingDecisionsOf(s))}`);
    return out;
  };

  Object.assign(C, {
    routingSchema, modelParam, routingBase, routingMenu, routingFields, routingResumeCheck, routingView,
    routingSummaryOf, routingReportLines,
  });
}
