"""Measures GH Archive's loss against the fuller mirror over the same hours.
  python3 overlap.py <gharchive.r> <gharchive.p> <mirror.r> <mirror.p> <from> <to> <out.json>
The mirror is the reference, not the truth: events missing from both stay unseen."""
import json, sys, duckdb, label
g, gm = label.label(sys.argv[1], sys.argv[2], window=sys.argv[5:7]); m, mm = label.label(sys.argv[3], sys.argv[4], window=sys.argv[5:7])
key = lambda r: (r["repo"], r["num"]); G, M = {key(r): r for r in g}, {key(r): r for r in m}; both = G.keys() & M.keys()
def ids(f, kind): return f"(select distinct {kind} from {label.table(f, label.R)} where ts>='{sys.argv[5]}' and ts<'{sys.argv[6]}'"
db = duckdb.connect(); db.execute("set threads=2; set memory_limit='4GB'")
cover = {}
for name, col, cond in (("approvals", "x1", "kind='R' and act<>'updated' and lower(x2)='approved'"), ("merges", "repo||'/'||num", "kind='E' and ((act='closed' and x1='1') or act='merged')")):
    a, b, c = db.execute(f"with a as {ids(sys.argv[1], col + ' k')} and {cond}), b as {ids(sys.argv[3], col + ' k')} and {cond}) select (select count(*) from a),(select count(*) from b),(select count(*) from a semi join b using(k))").fetchone()
    cover[name] = {"gharchive": a, "mirror": b, "both": c, "gharchive_share_of_mirror": round(c / b, 4), "mirror_share_of_gharchive": round(c / a, 4) if a else None}
rate = lambda rows: {k: label.rate(rows)[k] for k in ("merged_approved", "repositories", "stale", "share", "ci95")}
t = [(G[k]["stale"], M[k]["stale"]) for k in both]
out = {"window": sys.argv[5:7], "events": cover, "comment_method_coverage": {"gharchive": gm["review_event_coverage"], "mirror": mm["review_event_coverage"]},
       "gharchive": {**rate(g), "corrected": label.corrected(g, gm["review_event_coverage"]), "corrected_with_measured_coverage": label.corrected(g, cover["approvals"]["gharchive_share_of_mirror"])},
       "mirror": {**rate(m), "corrected": label.corrected(m, mm["review_event_coverage"])},
       "same_merges": {"n": len(t), "stale_in_both": t.count((1, 1)), "stale_only_in_gharchive": t.count((1, 0)), "stale_only_in_mirror": t.count((0, 1)), "fresh_in_both": t.count((0, 0)),
                       "mirror_share_on_these": round(sum(x[1] for x in t) / len(t), 5) if t else None}}
json.dump(out, open(sys.argv[7], "w"), indent=1); print(json.dumps(out, indent=1))
