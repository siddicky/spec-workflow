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
for d in sys.argv[1:]:
    for f in sorted(glob.glob(f"{d}/20??-??.json")):
        m = load(f)
        if not m: continue
        m["source"] = "mirror" if os.path.basename(os.path.normpath(d)) == "mirror" else "gharchive"
        json.dump(m, open(f"data/census/{m['month']}.json", "w"), indent=1)
months = {m["month"]: m for m in (load(f) for f in sorted(glob.glob("data/census/20??-??.json")))}
PLANNED = "2020-10 2021-03 2021-09 2022-03 2022-09 2023-03 2023-09 2024-03 2024-09 2025-03 2025-06 2025-09 2025-11 2026-02 2026-06 2026-10 2026-11".split()
LEAD = "2025-09"

macros, raw = {}, {}
def mac(name, value):
    assert re.fullmatch(r"[A-Za-z]+", name), name
    assert name not in macros, name
    macros[name] = value
def num(n): return f"{n:,}".replace(",", "{,}")
def pct(x, d=1): return f"{100*x:.{d}f}"
MONTHNAMES = "January February March April May June July August September October November December".split()
def mname(m): y, mo = m.split("-"); return f"{MONTHNAMES[int(mo)-1]} {y}"

L = months[LEAD]
mac("LeadMonth", mname(LEAD))
mac("Merged", num(L["merged"]))
mac("Approved", num(L["merged_with_approval"]))
mac("ApprovedPct", pct(L["merged_with_approval"] / L["merged"]))
mac("Repos", num(L["all"]["repositories"]))
mac("Stale", num(L["all"]["stale"]))
mac("StalePct", pct(L["all"]["share"]))
mac("StaleLo", pct(L["all"]["ci95"][0])); mac("StaleHi", pct(L["all"]["ci95"][1]))
mac("StaleCorr", pct(L["share_corrected_for_lost_events"]))
mac("RepoMeanPct", pct(L["all"]["mean_of_repository_shares"]))
mac("LargestRepoPct", pct(L["all"]["largest_repository_share_of_rows"]))
mac("Coverage", pct(L["review_event_coverage"]))
mac("LostPct", pct(1 - L["review_event_coverage"]))
mac("CoverageN", num(L["coverage_n"]))
mac("Fragile", num(L["fragile"]))
mac("MissingHours", str(L["missing_hours"]))
mac("CommitUnknown", num(L["commit_unknown"]))
S = L["all"]["stale"]
for key, short in (("untraced", "Untraced"), ("base_merge", "BaseMerge"), ("rebase_same_commits", "Rebase"), ("new_commits", "NewCommits")):
    mac(f"Cause{short}", num(L["causes"][key])); mac(f"Cause{short}Pct", pct(L["causes"][key] / S))
traced = S - L["causes"]["untraced"]
mac("Traced", num(traced))
for key, short in (("base_merge", "BaseMerge"), ("rebase_same_commits", "Rebase"), ("new_commits", "NewCommits")):
    mac(f"Traced{short}Pct", pct(L["causes"][key] / traced))
mac("AlreadyStale", num(L["already_stale_when_given"])); mac("AlreadyStalePct", pct(L["already_stale_when_given"] / S))
mac("EarlierMatch", num(L["some_earlier_approval_matches"])); mac("EarlierMatchPct", pct(L["some_earlier_approval_matches"] / S))
for g, short in (("person", "Person"), ("agent", "Agent"), ("bot", "Bot")):
    r = L["groups"][g]
    mac(f"{short}N", num(r["merged_approved"])); mac(f"{short}Repos", num(r["repositories"]))
    mac(f"{short}Pct", pct(r["share"])); mac(f"{short}Lo", pct(r["ci95"][0])); mac(f"{short}Hi", pct(r["ci95"][1]))
    mac(f"{short}Corr", pct(L["corrected_by_group"][g]))
ag = L["agents"]
big = sorted((a for a in ag if ag[a]["merged_approved"] >= 100), key=lambda a: -ag[a]["merged_approved"])
rows = []
for a in big:
    r = ag[a]
    rows.append(f"\\quad {a} & {num(r['merged_approved'])} & {num(r['repositories'])} & {pct(r['share'])} [{pct(r['ci95'][0])}, {pct(r['ci95'][1])}] & {pct(r['largest_repository_share_of_rows'])} \\\\")
mac("AgentRows", "\n".join(rows))
mac("AgentSmallN", num(sum(ag[a]["merged_approved"] for a in ag if a not in big)))
mac("AgentMin", "100")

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

# ---- thinning self-test ------------------------------------------------------
thin = load("data/thin.json")
tr = {r["kept"]: r for r in thin["runs"]} if thin else {}
for k, short in ((1.0, "Full"), (0.9, "Ninety"), (0.8, "Eighty"), (0.6, "Sixty")):
    r = tr.get(k)
    mac(f"Thin{short}Raw", pct(r["raw"], 2) if r else "\\pendinline{thinning run}")
    mac(f"Thin{short}Corr", pct(r["corrected"], 2) if r else "\\pendinline{thinning run}")

rem = [100*(tr[k]["raw"]-tr[k]["corrected"])/(tr[k]["raw"]-tr[1.0]["raw"]) for k in (0.9, 0.8, 0.6) if k in tr and 1.0 in tr]
mac("ThinRemovedLo", f"{min(rem):.0f}" if rem else "\\pendinline{thinning run}")
mac("ThinRemovedHi", f"{max(rem):.0f}" if rem else "\\pendinline{thinning run}")

# ---- validation files that other steps will write ----------------------------
# data/planted.json {"cases":N,"disagree_first":N,"disagree_second":N}
# data/agreement.json {"sampled":N,"agree":N,"kappa":x}
p = load("data/planted.json")
mac("PlantedResult", f"Of {p['cases']} planted cases, the main pipeline disagreed with the truth on {p['disagree_first']} and the second on {p['disagree_second']}." if p else "\\pending{planted-repository results for both pipelines}")
a = load("data/agreement.json")
mac("AgreementResult", f"On {num(a['sampled'])} sampled pull requests the two pipelines agreed on {pct(a['agree']/a['sampled'])}\\% (Cohen's $\\kappa$ = {a['kappa']:.3f})." if a else "\\pending{agreement between the two labelling pipelines on the sample}")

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
    mac("RcUpper", pct(upper(len(bad), len(acc))))
    af = {c["file"] for c in acc}
    mac("RcAcceptFiles", str(len(af))); mac("RcUpperFile", pct(upper(len({c['file'] for c in bad}), len(af))))
    mac("RcSkipped", pct(saved / total)); mac("RcNet", pct(1 - spent / total))
    mac("RcOverMedian", f"{statistics.median([o['traced_ms']/o['plain_ms'] for o in over]):.2f}")
    mac("RcOverTotal", f"{sum(o['traced_ms'] for o in over)/sum(o['plain_ms'] for o in over):.2f}")
    mac("RcComplete", "complete" if len({r['file'] for r in tr_}) >= len(plan["files"]) else "partial")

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
pw = load("data/power.json")
mac("PowerSims", num(pw["sims"])); mac("PowerPlanned", f"{pw['planned']['power']:.2f}")
mac("PowerRows", "\n".join(f"{r['rho']} & {r['repeats']} & {r['a05']} & {r['a0125']} \\\\" for r in pw["needed"] if r["repeats"] in (1, 3, 5)))

with open("numbers.tex", "w") as f:
    f.write("% Generated by gen.py. Do not edit.\n")
    for k, v in macros.items(): f.write(f"\\newcommand{{\\{k}}}{{{v}}}\n" if "\n" not in v else f"\\newcommand{{\\{k}}}{{%\n{v}\n}}\n")

# ---- figures -----------------------------------------------------------------
idx = {m: i for i, m in enumerate(PLANNED)}
pts = lambda key: "\n".join(
    f"({idx[m]},{100*months[m]['all']['share']:.2f}) +- (0,{100*(months[m]['all']['ci95'][1]-months[m]['all']['share']):.2f}) -= (0,{100*(months[m]['all']['share']-months[m]['all']['ci95'][0]):.2f})" for m in done)
raw_pts = " ".join(f"({idx[m]},{100*months[m]['all']['share']:.2f}) += (0,{100*(months[m]['all']['ci95'][1]-months[m]['all']['share']):.2f}) -= (0,{100*(months[m]['all']['share']-months[m]['all']['ci95'][0]):.2f})" for m in done)
corr_pts = " ".join(f"({idx[m]},{100*months[m]['share_corrected_for_lost_events']:.2f})" for m in done)
top = max(25, math.ceil(max(100*months[m]["all"]["ci95"][1] for m in done)/5)*5)
missing = " ".join(f"(axis cs:{idx[m]},1.5) node[rotate=90,anchor=west,font=\\tiny,gray]{{pending}}" for m in todo)
missing = "\n".join(f"\\node[rotate=90,anchor=west,font=\\tiny,text=gray] at (axis cs:{idx[m]},0.8) {{pending}};" for m in todo)
open("fig_prevalence.tex", "w").write(rf"""% generated by gen.py
\begin{{tikzpicture}}
\begin{{axis}}[width=\columnwidth,height=4.6cm,ymin=0,ymax={top},xmin=-0.7,xmax={len(PLANNED)-0.3},
 xtick={{{",".join(str(i) for i in range(len(PLANNED)))}}},xticklabels={{{",".join(PLANNED)}}},
 x tick label style={{rotate=90,font=\tiny}},y tick label style={{font=\scriptsize}},ylabel={{share of approved merges (\%)}},ylabel style={{font=\scriptsize}},
 legend style={{font=\tiny,at={{(0.02,0.98)}},anchor=north west}},ymajorgrids]
\addplot+[only marks,mark=*,mark size=1.6pt,blue!70!black,error bars/.cd,y dir=both,y explicit]
 coordinates {{{raw_pts}}};
\addlegendentry{{observed, 95\% interval}}
\addplot+[only marks,mark=diamond,mark size=2pt,orange!90!black] coordinates {{{corr_pts}}};
\addlegendentry{{corrected for lost reviews}}
{missing}
\end{{axis}}
\end{{tikzpicture}}
""")
cats = [("base_merge", "base merge", "blue!75!black"), ("rebase_same_commits", "same commits rebased", "cyan!60"),
        ("new_commits", "new commits", "orange!85!black"), ("untraced", "untraced", "gray!45")]
groups = [("person", "people"), ("agent", "agents"), ("bot", "other bots")]
plots = []
for key, label, col in cats:
    coords = " ".join(f"({100*L['causes_by_group'][g][key]/sum(L['causes_by_group'][g].values()):.1f},{name})" for g, name in groups)
    plots.append(f"\\addplot+[xbar stacked,fill={col},draw={col},mark=none] coordinates {{{coords}}};\n\\addlegendentry{{{label}}}")
open("fig_causes.tex", "w").write(r"""% generated by gen.py
\begin{tikzpicture}
\begin{axis}[xbar stacked,width=0.92\columnwidth,height=3.9cm,xmin=0,xmax=100,bar width=9pt,symbolic y coords={other bots,agents,people},ytick=data,
 y tick label style={font=\scriptsize},x tick label style={font=\scriptsize},xlabel={share of the group's stale merges (\%)},xlabel style={font=\scriptsize},
 legend style={font=\tiny,at={(0.5,1.04)},anchor=south},legend columns=2,enlarge y limits=0.25]
""" + "\n".join(plots) + "\n\\end{axis}\n\\end{tikzpicture}\n")
print(f"{len(macros)} macros; census months: {done}; pending months: {len(todo)}")
