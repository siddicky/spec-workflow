#!/usr/bin/env python3
"""Builds numbers.tex and the data figures from result JSON files. No number in the paper is typed by hand.

    python3 gen.py [census-dir ...]     # dirs holding YYYY-MM.json from label.py

Census month files found in the given directories are copied into data/census/ (aggregates only, no repository
names), so the paper still builds after the working directories are gone. Re-run after new results arrive.
"""
import glob, json, os, re, shutil, statistics, sys, math
HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
STUDY = os.path.join(HERE, "../..")

def load(p, default=None):
    try:
        with open(p) as f: return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError): return default

# ---- census -----------------------------------------------------------------
# Months whose results are final and discussed in the text. Add a month here when the text is updated for it.
REPORTED = ["2021-03", "2025-09"]
CAUSES = ("untraced", "pushed_before_approval", "base_merge", "rebase_same_commits", "new_commits")
def extras(d, month):
    """Aggregates that label.py does not put in the month file, read from its per-pull-request table when it is there."""
    p = f"{d}/{month}.prs.parquet"
    if not os.path.exists(p): return None
    import duckdb
    db = duckdb.connect(); db.execute("set threads=2")
    q = lambda where: db.execute(f"select count(*) from '{p}' where {where}").fetchone()[0]
    return {"stale": q("stale=1"),
            "untraced_no_push": q("cause='untraced' and coalesce(pushes_after,0)=0"),
            "agent_on_prefixed_branch": q("\"group\"='agent' and regexp_matches(head_ref,'^(copilot|codex|cursor|claude|devin|jules)/')")}
for d in sys.argv[1:]:
    for f in sorted(glob.glob(f"{d}/20??-??.json")):
        m = load(f)
        if not m: continue
        if m["month"] not in REPORTED: print(f"not reported (add to REPORTED): {m['month']}"); continue
        m["source"] = "mirror" if os.path.basename(os.path.normpath(d)) == "mirror" else "gharchive"
        x = extras(d, m["month"]) or (load(f"data/census/{m['month']}.json") or {}).get("extras")
        assert x and x["stale"] == m["all"]["stale"], f"no matching per-pull-request aggregates for {m['month']}"
        m["extras"] = x
        json.dump(m, open(f"data/census/{m['month']}.json", "w"), indent=1)
months = {m["month"]: m for m in (load(f) for f in sorted(glob.glob("data/census/20??-??.json")))}
for m in months.values():
    assert sum(m["causes"][c] for c in CAUSES) == m["all"]["stale"] and set(m["causes"]) == set(CAUSES), m["month"]
PLANNED = "2020-10 2021-03 2021-09 2022-03 2022-09 2023-03 2023-09 2024-03 2024-09 2025-03 2025-06 2025-09 2025-11 2026-02 2026-06 2026-10 2026-11".split()
EARLY, LEAD = "2021-03", "2025-09"

macros, raw = {}, {}
def mac(name, value):
    assert re.fullmatch(r"[A-Za-z]+", name), name
    assert name not in macros, name
    macros[name] = value
def num(n): return f"{n:,}".replace(",", "{,}")
def pct(x, d=1): return f"{100*x:.{d}f}"
MONTHNAMES = "January February March April May June July August September October November December".split()
def mname(m): y, mo = m.split("-"); return f"{MONTHNAMES[int(mo)-1]} {y}"

CAUSE_KEYS = (("untraced", "Untraced", "Untraced"), ("pushed_before_approval", "Pushed", "Pushed before approval"), ("base_merge", "BaseMerge", "Base merge"),
              ("rebase_same_commits", "Rebase", "Same commits rebased"), ("new_commits", "NewCommits", "New commits"))
GROUP_KEYS = (("person", "Person", "People"), ("agent", "Agent", "Declared agents"), ("bot", "Bot", "Other bots"))
def month_macros(L, pre):
    mac(f"{pre}Month", mname(L["month"]))
    mac(f"{pre}Merged", num(L["merged"]))
    mac(f"{pre}Approved", num(L["merged_with_approval"]))
    mac(f"{pre}ApprovedPct", pct(L["merged_with_approval"] / L["merged"]))
    mac(f"{pre}Repos", num(L["all"]["repositories"]))
    mac(f"{pre}Stale", num(L["all"]["stale"]))
    mac(f"{pre}StalePct", pct(L["all"]["share"]))
    mac(f"{pre}StaleLo", pct(L["all"]["ci95"][0])); mac(f"{pre}StaleHi", pct(L["all"]["ci95"][1]))
    mac(f"{pre}StaleCorr", pct(L["share_corrected_for_lost_events"]))
    mac(f"{pre}RepoMeanPct", pct(L["all"]["mean_of_repository_shares"]))
    mac(f"{pre}LargestRepoPct", pct(L["all"]["largest_repository_share_of_rows"]))
    mac(f"{pre}Coverage", pct(L["review_event_coverage"]))
    mac(f"{pre}CoverageN", num(L["coverage_n"]))
    S = L["all"]["stale"]
    for key, short, _ in CAUSE_KEYS:
        mac(f"{pre}Cause{short}", num(L["causes"][key])); mac(f"{pre}Cause{short}Pct", pct(L["causes"][key] / S))
    u = L["causes"]["untraced"]
    mac(f"{pre}NoPush", num(L["extras"]["untraced_no_push"])); mac(f"{pre}NoPushPct", pct(L["extras"]["untraced_no_push"] / u))
    traced = sum(L["causes"][k] for k in ("base_merge", "rebase_same_commits", "new_commits"))
    mac(f"{pre}Traced", num(traced))
    for key, short, _ in CAUSE_KEYS[2:]: mac(f"{pre}Traced{short}Pct", pct(L["causes"][key] / traced))
    mac(f"{pre}AlreadyStale", num(L["already_stale_when_given"])); mac(f"{pre}AlreadyStalePct", pct(L["already_stale_when_given"] / S))
    mac(f"{pre}EarlierMatch", num(L["some_earlier_approval_matches"])); mac(f"{pre}EarlierMatchPct", pct(L["some_earlier_approval_matches"] / S))
    mac(f"{pre}AgentN", num(L["groups"]["agent"]["merged_approved"]))
    for g, short, _ in GROUP_KEYS:
        if g != "agent" or L["groups"][g]["merged_approved"] >= 100:
            r = L["groups"][g]
            mac(f"{pre}{short}Pct", pct(r["share"])); mac(f"{pre}{short}Lo", pct(r["ci95"][0])); mac(f"{pre}{short}Hi", pct(r["ci95"][1]))
            mac(f"{pre}{short}Corr", pct(L["corrected_by_group"][g]))
L, E = months[LEAD], months[EARLY]
month_macros(L, "Lead"); month_macros(E, "Early")
(ey, em), (ly, lm) = (map(int, m.split("-")) for m in (EARLY, LEAD))
mac("MonthGap", f"{((ly - ey) * 12 + lm - em) / 12:g}")
mac("EarlyAgentPrefixed", num(E["extras"]["agent_on_prefixed_branch"]))

ag = L["agents"]
big = sorted((a for a in ag if ag[a]["merged_approved"] >= 100), key=lambda a: -ag[a]["merged_approved"])
row = lambda name, r, top: f"{name} & {num(r['merged_approved'])} & {num(r['repositories'])} & {pct(r['share'])} [{pct(r['ci95'][0])}, {pct(r['ci95'][1])}] & {top} \\\\"
rows = []
for M in (E, L):
    rows.append(f"\\multicolumn{{5}}{{l}}{{\\emph{{{mname(M['month'])}}}}} \\\\")
    for g, _, name in GROUP_KEYS:
        r = M["groups"][g]
        if r["merged_approved"] >= 100: rows.append(row(name, r, ""))
        else: rows.append(f"{name} & {num(r['merged_approved'])} & {num(r['repositories'])} & not reported & \\\\")
    if M is L: rows += [row(f"\\quad {a}", ag[a], pct(ag[a]["largest_repository_share_of_rows"])) for a in big]
mac("GroupRows", "\n".join(rows))
mac("AgentSmallN", num(sum(ag[a]["merged_approved"] for a in ag if a not in big)))
mac("AgentMin", "100")

cr = [f"{name} & {num(E['causes'][k])} & {pct(E['causes'][k]/E['all']['stale'])} & {num(L['causes'][k])} & {pct(L['causes'][k]/L['all']['stale'])} \\\\" for k, _, name in CAUSE_KEYS]
cr.append(f"\\midrule\nTotal stale & {num(E['all']['stale'])} & {pct(1)} & {num(L['all']['stale'])} & {pct(1)} \\\\")
mac("CauseRows", "\n".join(cr))

done = [m for m in PLANNED if m in months]
mac("MonthsDone", str(len(done))); mac("MonthsPlanned", str(len(PLANNED)))
mac("MonthsDoneList", ", ".join(mname(m) for m in done))
todo = [m for m in PLANNED if m not in months]
mac("MonthsTodo", str(len(todo)))
mac("MonthsTodoList", ", ".join(todo) if todo else "none")
mr = []
for m in done:
    r = months[m]
    mr.append(f"{m} & {'mirror' if r['source']=='mirror' else 'GH Archive'} & {num(r['merged_with_approval'])} & {num(r['all']['repositories'])} & {pct(r['all']['share'])} [{pct(r['all']['ci95'][0])}, {pct(r['all']['ci95'][1])}] & {pct(r['share_corrected_for_lost_events'])} & {pct(r['review_event_coverage'])} \\\\")
mac("MonthRows", "\n".join(mr))

# ---- test of the lost-event correction (census/thin.py) ----------------------
def lines(p): return [json.loads(x) for x in open(p) if x.strip()]
tf = f"{STUDY}/census/thin-2025-09-01_05.jsonl"
thin = lines(tf); full = thin[0]
assert full["kept"] == 1
ty, tm, t1, t2 = re.search(r"thin-(\d{4})-(\d\d)-(\d\d)_(\d\d)", tf).groups()
mac("ThinWindow", f"{int(t1)} to {int(t2)} {mname(ty + '-' + tm)}")
mac("ThinN", num(full["n"])); mac("ThinFull", pct(full["raw"], 2)); mac("ThinDraws", str(thin[1]["draws"]))
mac("ThinRows", "\n".join(f"{pct(r['kept'], 0)} & {num(r['n'])} & {pct(r['raw'], 2)} & {pct(r['corrected'], 2)} & {pct(r['sd_of_one_draw'], 2)} \\\\" for r in thin[1:]))
for r, short in zip(thin[1:], ("Ninety", "Eighty", "Sixty", "ThirtyFive")):
    assert pct(r["kept"], 0) == {"Ninety": "90", "Eighty": "80", "Sixty": "60", "ThirtyFive": "35"}[short]
    mac(f"Thin{short}Raw", pct(r["raw"], 2)); mac(f"Thin{short}Corr", pct(r["corrected"], 2)); mac(f"Thin{short}Sd", pct(r["sd_of_one_draw"], 1))

# ---- agreement with the blind labeller and the planted repositories ---------
def kappa(table):
    """Cohen's kappa from {(first labeller, second labeller): count}."""
    n = sum(table.values()); labels = {x for k in table for x in k}
    po = sum(v for (a, b), v in table.items() if a == b) / n
    pe = sum(sum(v for (a, b), v in table.items() if a == x) * sum(v for (a, b), v in table.items() if b == x) for x in labels) / n**2
    return (po - pe) / (1 - pe)
def agreement(*files):
    flag, cause = {}, {}
    for d in files:
        c = d["counts"]; n, pos = c["compared"], c["stale_cases"]
        # agree.py lists disagreements; the flag table follows from that list, so it has to be complete.
        assert c["stale"] == n or len(d["disagreements"]) < 20
        fp = sum(1 for got, t in d["disagreements"] if isinstance(got, list) and got[2] and not t["stale"])
        fn = sum(1 for got, t in d["disagreements"] if isinstance(got, list) and not got[2] and t["stale"])
        assert n - c["stale"] == fp + fn
        for k, v in (((1, 1), pos - fn), ((0, 1), fn), ((1, 0), fp), ((0, 0), n - pos - fp)): flag[k] = flag.get(k, 0) + v
        for key, v in d["causes_second_to_first"].items():
            second, first = key.split(" -> "); cause[(first, second)] = cause.get((first, second), 0) + v
    tot = lambda k: sum(d["counts"][k] for d in files)
    return {"n": tot("compared"), "commit": tot("approved_sha"), "merged": tot("merged_sha"), "flag": tot("stale"), "kflag": kappa(flag),
            "stale": tot("stale_cases"), "cause": tot("cause"), "kcause": kappa(cause), "table": cause}
b21, b25, pl = (load(f"{STUDY}/census/agreement-{n}.json") for n in ("blind-2021", "blind-2025", "planted"))
B, P = agreement(b21, b25), agreement(pl)
ar = []
for name, a in (("Blind, March 2021", agreement(b21)), ("Blind, September 2025", agreement(b25)), ("Blind, both", B), ("Planted", P)):
    ar.append(f"{name} & {a['flag']}/{a['n']} & {a['kflag']:.3f} & {a['cause']}/{a['stale']} & {a['kcause']:.3f} \\\\")
mac("AgreementRows", "\n".join(ar))
for a, short in ((B, "Blind"), (P, "Planted")):
    mac(f"{short}N", num(a["n"])); mac(f"{short}Commit", num(a["commit"])); mac(f"{short}Merged", num(a["merged"])); mac(f"{short}Flag", num(a["flag"]))
    mac(f"{short}Kappa", f"{a['kflag']:.3f}"); mac(f"{short}Stale", num(a["stale"])); mac(f"{short}Cause", num(a["cause"]))
    mac(f"{short}CausePct", pct(a["cause"] / a["stale"])); mac(f"{short}CauseKappa", f"{a['kcause']:.3f}")
    mac(f"{short}CauseDiff", str(a["stale"] - a["cause"])); mac(f"{short}BaseDiff", str(a["table"].get(("new_commits", "base_merge"), 0)))
mac("BlindStalePct", f"{100 * B['stale'] / B['n']:.0f}")
mac("PlantedTotal", str(pl["cases"])); mac("PlantedOut", str(pl["cases"] - pl["in_population"])); mac("PlantedWrong", str(len(pl["wrongly_included"])))
mac("BlindWindows", "1 to 7 March 2021 and 8 to 13 September 2025")  # the spans in census/agree.py

# ---- receipts (partial while the evaluation runs) ----------------------------
def jl(p):
    out = []
    try:
        for line in open(p):
            try: out.append(json.loads(line))
            except json.JSONDecodeError: pass
    except FileNotFoundError: pass
    return out
rdir = f"{STUDY}/receipts/results"
runs, checks, plan = jl(f"{rdir}/runs.jsonl"), jl(f"{rdir}/checks.jsonl"), load(f"{rdir}/plan.json")
def upper(k, n, alpha=0.05):
    if n == 0 or k >= n: return 1.0
    lo, hi = 0.0, 1.0
    for _ in range(100):
        q = (lo + hi) / 2
        cdf = sum(math.comb(n, i) * q**i * (1 - q)**(n - i) for i in range(k + 1))
        lo, hi = (q, hi) if cdf > alpha else (lo, q)
    return hi
if runs and checks:
    plain = [r for r in runs if r.get("traced") is False]; tr_ = [r for r in runs if r.get("traced") is True]
    med = lambda rs: {f: statistics.median([r["ms"] for r in rs if r["file"] == f]) for f in {r["file"] for r in rs}}
    dur, tdur = med(plain), med(tr_)
    ch = [c for c in checks if c["status"] == "checked" and c["file"] in dur]
    acc = [c for c in ch if c["valid"]]; bad = [c for c in acc if not c["match"]]
    total = sum(dur[c["file"]] for c in ch); saved = sum(dur[c["file"]] for c in acc)
    spent = sum(tdur[c["file"]] for c in ch if not c["valid"]) + sum(c["checkMs"] for c in ch)
    over = [r for r in runs if r.get("overheadPair")]
    mac("RcChecks", num(len(ch))); mac("RcPairs", str(len({c["pair"] for c in ch})))
    mac("RcFiles", str(len({r["file"] for r in tr_}))); mac("RcFilesPlanned", str(len(plan["files"])))
    mac("RcAccepted", num(len(acc))); mac("RcFalse", str(len(bad)))
    # As in receipts/eval/analyze.mjs: a mismatch looks flaky when repeating either commit does not give a stable difference.
    mac("RcFlaky", str(sum(1 for c in bad if c.get("repeat") and (c["repeat"]["aMatchesReceipt"] < 3 or c["repeat"]["dMatchesReceipt"] > 0))))
    mac("RcUpper", pct(upper(len(bad), len(acc))))
    af = {c["file"] for c in acc}
    mac("RcAcceptFiles", str(len(af))); mac("RcUpperFile", pct(upper(len({c['file'] for c in bad}), len(af))))
    mac("RcSkipped", pct(saved / total)); mac("RcNet", pct(1 - spent / total))
    mac("RcOverMedian", f"{statistics.median([o['traced_ms']/o['plain_ms'] for o in over]):.2f}")
    mac("RcOverTotal", f"{sum(o['traced_ms'] for o in over)/sum(o['plain_ms'] for o in over):.2f}")
    mac("RcComplete", "complete" if len({r['file'] for r in tr_}) >= len(plan["files"]) else "partial")
    assert macros["RcComplete"] == "partial" and spent > total, "the receipts appendix says partial and negative; rewrite it"

# ---- integration build -------------------------------------------------------
ig = load(f"{STUDY}/integration/summary.json")
mac("BuildModelCalls", str(ig["model_calls"]))
mac("BuildHonest", ig["honest"]["aigov_verdict"])
mac("BuildEvents", str(len(ig["honest"]["events"])))
mac("BuildChain", "valid" if ig["honest"]["ledger_verify"]["ok"] else "invalid")
mac("BuildStaleRefused", "refused" if not ig["stale"]["aigov_allowed"] else "accepted")
mac("BuildStaleTracker", "refused" if not ig["stale"]["specflow_allowed"] else "accepted")
mac("BuildStaleTests", "failed" if ig["stale"]["tests_on_attempted_commit_exit"] else "passed")

# ---- literature, design, power ----------------------------------------------
e = load("data/external.json")["manji2026who"]
for k, v in e.items(): mac("Manji" + k[0].upper() + k[1:], str(v))
ds = load("data/design.json")
for k, v in ds.items():
    if k != "comment": mac("D" + k[0].upper() + k[1:], str(v) if k == "censusSeed" else num(v))
assert ds["plantedCases"] == pl["cases"] and ds["blindSample"] == B["n"]
mac("TasksTodo", num(ds["scenarios"] - ds["pilotScenarios"]))
pw = load("data/power.json")
mac("PowerSims", num(pw["sims"])); mac("PowerPlanned", f"{pw['planned']['power']:.2f}")
mac("PowerRows", "\n".join(f"{r['rho']} & {r['repeats']} & {r['a05']} & {r['a0125']} \\\\" for r in pw["needed"] if r["repeats"] in (1, 3, 5)))

with open("numbers.tex", "w") as f:
    f.write("% Generated by gen.py. Do not edit.\n")
    for k, v in macros.items(): f.write(f"\\newcommand{{\\{k}}}{{{v}}}\n" if "\n" not in v else f"\\newcommand{{\\{k}}}{{%\n{v}\n}}\n")

# ---- figure: causes by group, both months ------------------------------------
cats = [("base_merge", "base merge", "blue!75!black"), ("rebase_same_commits", "same commits rebased", "cyan!60"),
        ("new_commits", "new commits", "orange!85!black"), ("pushed_before_approval", "pushed before approval", "violet!70"), ("untraced", "untraced", "gray!45")]
bars = [(E, "person", "2021 people"), (E, "bot", "2021 other bots"), (L, "person", "2025 people"), (L, "agent", "2025 agents"), (L, "bot", "2025 other bots")]
plots = []
for key, label, col in cats:
    coords = " ".join(f"({100*M['causes_by_group'][g][key]/sum(M['causes_by_group'][g].values()):.1f},{name})" for M, g, name in bars)
    plots.append(f"\\addplot+[xbar stacked,fill={col},draw={col},mark=none] coordinates {{{coords}}};\n\\addlegendentry{{{label}}}")
open("fig_causes.tex", "w").write(r"""% generated by gen.py
\begin{tikzpicture}
\begin{axis}[xbar stacked,width=0.9\columnwidth,height=4.6cm,xmin=0,xmax=100,bar width=8pt,symbolic y coords={2025 other bots,2025 agents,2025 people,2021 other bots,2021 people},ytick=data,
 y tick label style={font=\scriptsize},x tick label style={font=\scriptsize},xlabel={share of the group's stale merges (\%)},xlabel style={font=\scriptsize},
 legend style={font=\tiny,at={(0.4,1.04)},anchor=south},legend columns=2,legend cell align=left,enlarge y limits=0.15]
""" + "\n".join(plots) + "\n\\end{axis}\n\\end{tikzpicture}\n")
print(f"{len(macros)} macros; census months: {done}; pending months: {len(todo)}")
