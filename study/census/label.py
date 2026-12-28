"""Labels one month of reduced GH Archive records by DEFINITION.md.

  python3 label.py <dir> <YYYY-MM>            writes <dir>/<month>.prs.parquet and <dir>/<month>.json
  python3 label.py <dir> <name> --hours a.r.zst a.p.zst   the same for one pair of files (planted tests)
"""
import json, os, sys, duckdb, numpy as np
from collections import defaultdict

AGENT_LOGIN = {"copilot": "copilot", "devin-ai-integration[bot]": "devin", "google-labs-jules[bot]": "jules", "openai-codex[bot]": "codex", "cursor[bot]": "cursor", "claude[bot]": "claude"}
AGENT_REF = ("copilot", "codex", "cursor", "claude", "devin", "jules")
CAUSES = ("untraced", "pushed_before_approval", "base_merge", "rebase_same_commits", "new_commits")
R = "kind id ts repo name num prid act actor head_sha head_ref head_repo base_ref base_sha author author_type created x1 x2 x3 x4 x5 x6 x7".split()
P = "ts repo ref before head size distinct_size listed distinct base_merges merged ids actor".split()

def table(files, names):
    cols = "{" + ",".join(f"'{n}':'VARCHAR'" for n in names) + "}"
    return f"read_csv({files!r},delim='\t',header=false,quote='',escape='',comment='',all_varchar=true,compression='zstd',columns={cols},null_padding=false)"

def interval(n, s, seed=20261228, reps=2000):
    """95% percentile bootstrap over repositories. n, s: pull requests and stale ones in each repository."""
    if len(n) < 2: return None
    g, out = np.random.default_rng(seed), []
    for _ in range(reps):
        w = np.bincount(g.integers(0, len(n), len(n)), minlength=len(n))
        d = (w * n).sum()
        if d: out.append((w * s).sum() / d)
    return [round(float(x), 5) for x in np.percentile(out, [2.5, 97.5])]

def rate(rows):
    per = defaultdict(lambda: [0, 0])
    for r in sorted(rows, key=lambda r: (r["repo"], int(r["num"]))): per[r["repo"]][0] += 1; per[r["repo"]][1] += r["stale"]
    n = np.array([v[0] for v in per.values()], float); s = np.array([v[1] for v in per.values()], float)
    k = int(s.sum())
    return {"merged_approved": len(rows), "repositories": len(per), "stale": k, "share": round(k / len(rows), 5) if rows else None, "ci95": interval(n, s) if rows else None,
            "mean_of_repository_shares": round(float((s / n).mean()), 5) if rows else None,
            "largest_repository_share_of_rows": round(float(n.max() / n.sum()), 5) if rows else None}

def group(author, atype, ref, marker):
    a, ref = (author or "").lower(), ref or ""
    if a in AGENT_LOGIN: return "agent", AGENT_LOGIN[a]
    for p in AGENT_REF:
        if ref.startswith(p + "/"): return "agent", p
    if marker: return "agent", marker
    if atype == "Bot" or a.endswith("[bot]"): return "bot", a
    return "person", ""

def label(rfile, pfile, window=None, version=2):
    db = duckdb.connect(); db.execute(f"set threads=2; set memory_limit='5GB'; set max_temp_directory_size='15GB'; set preserve_insertion_order=false; set temp_directory='{os.environ.get("TMPDIR", "/tmp")}/census-duck'")
    db.execute(f"create view r0 as select * from {table(rfile, R)}")
    span = f"and ts >= '{window[0]}' and ts < '{window[1]}'" if window else ""
    merged_row = "(kind='E' and ((act='closed' and x1='1') or act='merged'))"; approval = "(kind='R' and act<>'updated' and lower(x2)='approved')"
    # One pass that keeps only what is used: whole rows for merges and approvals, the opener, and review ids for coverage.
    # A record that appears twice is removed below, where each table takes one row per pull request or review.
    full = [c for c in R if c not in ("kind", "ts", "id", "repo", "num", "act", "actor", "x1")]
    db.execute(f"""create table r as select kind,ts,id,repo,num,act,actor,x1,{",".join(f"case when {merged_row} or {approval} then {c} end {c}" for c in full)}
        from r0 where ({merged_row} or {approval} or (kind='E' and act='opened')) {span}""")
    db.execute(f"create table ids as select distinct kind,x1 from r0 where kind in ('R','C') and x1 is not null {span}")
    db.execute("""create table m as select repo,num,name,head_sha,head_ref,head_repo,base_ref,author,author_type,created,x5 marker,x6 stats,x7 repo_info,actor,
        coalesce(x2,ts) merged_at, ts from r where kind='E' and ((act='closed' and x1='1') or act='merged') qualify row_number() over (partition by repo,num order by ts,id)=1""")
    db.execute("""create table a as select repo,num,x1::ubigint rid,x3 sha,x4 reviewer,x5 reviewer_type,x6 appr_at,head_sha tip,head_ref,head_repo from r where kind='R' and act<>'updated' and lower(x2)='approved'
        qualify row_number() over (partition by repo,num,x1 order by x6,x3,head_sha,id)=1""")  # a review can appear as two events
    # The author is absent from trimmed payloads; the opener is the author.
    db.execute("create table o as select repo,num,min_by(actor,ts||id) opener from r where kind='E' and act='opened' group by 1,2")
    rows = db.execute("""with la as (select m.repo,m.num,a.* exclude(repo,num,head_ref,head_repo), count(*) over (partition by m.repo,m.num) approvals, max((a.sha=m.head_sha)::int) over (partition by m.repo,m.num) any_fresh, lead(a.sha) over (partition by m.repo,m.num order by a.appr_at desc,a.rid desc,a.sha desc,a.tip desc) prev_sha,
          list((a.sha<>m.head_sha)::int) over (partition by m.repo,m.num order by a.appr_at desc,a.rid desc,a.sha desc,a.tip desc rows between unbounded preceding and unbounded following) flags
          from m join a using(repo,num) where a.appr_at<=m.merged_at qualify row_number() over (partition by m.repo,m.num order by a.appr_at desc,a.rid desc,a.sha desc,a.tip desc)=1)
        select m.*, la.rid,la.sha,la.reviewer,la.reviewer_type,la.appr_at,la.tip,la.approvals,la.any_fresh,la.prev_sha,la.flags, coalesce(m.author,o.opener) who from la join m using(repo,num) left join o using(repo,num)""")
    names = [d[0] for d in rows.description]; rows = [dict(zip(names, x)) for x in rows.fetchall()]
    known = [x for x in rows if x["sha"] and x["head_sha"]]
    want = {(x["head_repo"], x["head_ref"]) for x in known if x["sha"] != x["head_sha"]}
    pushes = defaultdict(list)
    db.execute(f"create view p as select * from {table(pfile, P)}")
    db.register("want", __import__("pyarrow").table({"hr": [w[0] for w in want], "ref": [w[1] for w in want]})) if want else None
    if want:
        for ts, repo, ref, before, head, listed, distinct, bm, ids in db.execute("select distinct p.ts,p.repo,substr(p.ref,12),before,head,listed,p.\"distinct\"::int,base_merges::int,ids from p join want on p.repo=want.hr and p.ref='refs/heads/'||want.ref order by p.ts,p.head,p.before").fetchall():
            pushes[(repo, ref)].append((ts, before, head, listed, distinct, bm, set((ids or "").split(",")) - {""}))
    for x in known:
        x["stale"] = int(x["sha"] != x["head_sha"]); x["already_stale"] = int(bool(x["stale"] and x["tip"] and x["tip"] != x["sha"]))
        x["group"], x["agent"] = group(x["who"], x["author_type"], x["head_ref"], x["marker"])
        # Fresh only because of its last approval: had the archive lost that one event, this merge would look stale.
        x["fragile"] = int(not x["stale"] and x["prev_sha"] is not None and x["prev_sha"] != x["head_sha"])
        # Stale now, but an earlier approval matches the merged commit: losing the last one would make it look fresh.
        x["fragile_stale"] = int(bool(x["stale"]) and x["prev_sha"] == x["head_sha"])
        x["cause"] = None
        if x["stale"]:
            seen = pushes[(x["head_repo"], x["head_ref"])]
            after = [p for p in seen if x["appr_at"] < p[0] <= x["merged_at"]]
            earlier = set().union(*[p[6] for p in seen if p[0] <= x["appr_at"]]) if seen else set()
            new = set().union(*[p[6] for p in after]) if after else set()
            if window: after = [p for p in after if p[0] >= window[0]]
            if version > 1 and not after and x["already_stale"]: x["cause"] = "pushed_before_approval"
            elif not after or any(p[3] in (None, "") for p in after): x["cause"] = "untraced"
            elif version > 1 and sum(p[4] for p in after) == 0: x["cause"] = "untraced"
            elif sum(p[4] for p in after) > 0 and sum(p[4] for p in after) == sum(p[5] for p in after): x["cause"] = "base_merge"
            elif new and new <= earlier: x["cause"] = "rebase_same_commits"
            else: x["cause"] = "new_commits"
            x["pushes_after"] = len(after)
    cov = db.execute("""select count(*), count(*) filter(x1 in (select x1 from ids where kind='R')) from (select x1 from ids where kind='C')""").fetchone()
    merged = db.execute("select count(*) from m").fetchone()[0]
    return known, {"merged": merged, "merged_with_approval": len(rows), "commit_unknown": len(rows) - len(known), "review_event_coverage": round(cov[1] / cov[0], 4) if cov[0] else None, "coverage_n": cov[0]}

def corrected(rows, c):
    """Share stale had no review event been lost, if each is lost independently with probability 1-c.

    With a merge's visible approvals ranked from the last, the weights w1 = 1/c, w(j+1) = -w(j)(1-c)/c make the weighted sum of
    any property over the ranks an unbiased estimate of that property of the true last approval, whether or not it was seen
    (a merge none of whose approvals was seen counts through the others). Numerator: stale. Denominator: one.
    """
    if not rows or not c: return None
    q, s, n = (1 - c) / c, 0.0, 0.0
    for r in rows:
        w = 1.0
        for f in r["flags"]: s += w * f; n += w; w *= -q
    return round(s / n, 5) if n > 0 else None

def summary(rows, meta):
    out = dict(meta); out["all"] = rate(rows)
    out["fragile"] = sum(r["fragile"] for r in rows)
    out["share_corrected_for_lost_events"] = corrected(rows, meta["review_event_coverage"])
    out["corrected_by_group"] = {g: corrected([r for r in rows if r["group"] == g], meta["review_event_coverage"]) for g in ("person", "agent", "bot")}
    out["groups"] = {g: rate([r for r in rows if r["group"] == g]) for g in ("person", "agent", "bot")}
    out["agents"] = {a: rate([r for r in rows if r["group"] == "agent" and r["agent"] == a]) for a in sorted({r["agent"] for r in rows if r["group"] == "agent"})}
    stale = [r for r in rows if r["stale"]]
    out["causes"] = {c: sum(r["cause"] == c for r in stale) for c in CAUSES}
    out["causes_by_group"] = {g: {c: sum(r["cause"] == c and r["group"] == g for r in stale) for c in CAUSES} for g in ("person", "agent", "bot")}
    out["already_stale_when_given"] = sum(r["already_stale"] for r in stale)
    out["some_earlier_approval_matches"] = sum(r["any_fresh"] or 0 for r in stale)
    return out

if __name__ == "__main__":
    d, m = sys.argv[1:3]
    rf, pf = (sys.argv[4], sys.argv[5]) if len(sys.argv) > 3 else (f"{d}/{m}.r.zst", f"{d}/{m}.p.zst")
    rows, meta = label(rf, pf)
    out = {"month": m, **summary(rows, meta)}
    try: out["missing_hours"] = len([l for l in open(f"{d}/{m}.missing") if l.strip()])
    except FileNotFoundError: out["missing_hours"] = None
    json.dump(out, open(f"{d}/{m}.json", "w"), indent=1)
    import pyarrow as pa, pyarrow.parquet as pq
    keep = "repo num name sha head_sha head_ref head_repo appr_at merged_at group agent stale already_stale cause pushes_after approvals any_fresh fragile stats repo_info".split()
    if rows: pq.write_table(pa.Table.from_pylist([{k: r.get(k) for k in keep} for r in rows], schema=None), f"{d}/{m}.prs.parquet", compression="zstd")
    print(json.dumps({k: out[k] for k in ("month", "share_corrected_for_lost_events", "fragile", "merged", "merged_with_approval", "all", "causes", "review_event_coverage", "missing_hours")}))
