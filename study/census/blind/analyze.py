"""Label the two windows from the extracts. Usage: python3 analyze.py EXDIR OUTDIR
Writes counts.json, labels.jsonl (sample), timelines.jsonl (sample), all_stale.jsonl."""
import gzip, json, os, random, re, sys, collections
from common import WINDOWS, hours, bounds

SEED = 20261228
MERGE_PREFIX = ("Merge branch '", "Merge remote-tracking branch '")
EMAIL = re.compile(r"[\w.+-]+@[\w.-]+")

def rd(path):
    with gzip.open(path, "rt") as f:
        for line in f:
            yield json.loads(line)

def clean(m):
    return EMAIL.sub("<email>", "\n".join(l for l in m.split("\n") if "-by:" not in l.lower())).strip()

def cause_of(pushes, a_t, m_t):
    """pushes: time-sorted [t, before, head, size, commits] for the head branch."""
    info = {}
    inter = [p for p in pushes if a_t < p[0] <= m_t]
    if not inter:
        return "untraced", {"why": "no_push"}
    if any(p[4] is None for p in inter):
        return "untraced", {"why": "no_commit_list"}
    info["pushes"] = len(inter)
    info["truncated"] = any((p[3] or 0) > len(p[4]) for p in inter)
    seen, new = set(), []
    for p in pushes:
        if p[0] > m_t:
            break
        if p[0] > a_t:
            for c in p[4]:
                if c[1]:
                    new.append((c, c[2] in seen))
        for c in p[4] or []:
            seen.add(c[2])
    info["new"] = len(new)
    if all(c[3].startswith(MERGE_PREFIX) for c, _ in new):
        return "base_merge", info
    if all(s for c, s in new if not c[3].startswith(MERGE_PREFIX)):
        return "rebase_same_commits", info
    return "new_commits", info

def window(w, ex, out_labels, out_tl, out_stale):
    lo, hi = bounds(w)
    merges, approvals, missing = {}, collections.defaultdict(list), []
    pev, rev = collections.defaultdict(list), collections.defaultdict(list)
    review_ids, comments = set(), []
    stats = collections.Counter()
    for h in hours(w):
        if not os.path.exists(os.path.join(ex, h + ".done")):
            missing.append(h); continue
        stats.update(json.load(open(os.path.join(ex, h + ".done"))))
        for r in rd(os.path.join(ex, h + ".pr.gz")):
            k = (r[1], r[2])
            if r[0] == "C":
                comments.append((r[4], r[5])); continue
            if r[1] is None or r[2] is None:
                stats["no_key"] += 1; continue
            if r[0] == "P":
                _, _, _, t, act, head, merged, merged_at, eid = r
                pev[k].append((t, act, head, merged, merged_at))
                if act == "closed" and merged is None:
                    stats["closed_without_merged_field"] += 1
                if (act == "closed" and merged is True) or act == "merged":
                    mt = merged_at or t
                    if k not in merges or (mt, t) < (merges[k][0], merges[k][1]):
                        merges[k] = (mt, t, head, act)
            else:
                _, _, _, t, act, head, state, cid, sub, rid, eid = r
                rev[k].append((t, act, head, state, cid, sub, rid))
                review_ids.add(rid)
                stats["review_action_%s" % act] += 1
                if (state or "").lower() == "approved" and sub:
                    approvals[k].append((sub, rid, t, cid, head, act))
    pop = {}
    for k, (mt, t, head, act) in merges.items():
        if not (lo <= mt < hi):
            stats["merge_outside_window"] += 1; continue
        stats["merged_prs"] += 1
        ap = [a for a in approvals.get(k, ()) if lo <= a[0] <= mt]
        if not ap:
            if any(a[0] > mt for a in approvals.get(k, ())):
                stats["only_approval_after_merge"] += 1
            continue
        best = max(ap, key=lambda a: (a[0], a[1]))
        same = sorted((a for a in ap if a[1] == best[1]), key=lambda a: a[2])
        sub, rid, et, cid, rhead, ract = same[0]
        if ract == "updated":
            stats["last_approval_only_seen_as_updated"] += 1
        if not cid or not head[0]:
            stats["excluded_missing_sha"] += 1; continue
        stale = cid != head[0]
        pop[k] = dict(repo_id=k[0], number=k[1], window=w, approved_sha=cid, merged_sha=head[0],
                      stale=stale, already_stale=bool(stale and rhead[0] and rhead[0] != cid),
                      cause=None, _a=sub, _m=mt, _head=head, _rid=rid,
                      _dism=any(r[3] == "dismissed" and r[6] == rid for r in rev[k]),
                      _cr=any((r[3] or "").lower() == "changes_requested" and r[5] and sub < r[5] <= mt for r in rev[k]))
    keys = sorted(pop)
    S = [k for k in keys if pop[k]["stale"]]
    N = [k for k in keys if not pop[k]["stale"]]
    rng = random.Random(SEED)
    sample = sorted(rng.sample(S, min(125, len(S)))) + sorted(rng.sample(N, min(125, len(N))))
    want = {(pop[k]["_head"][1], "refs/heads/%s" % pop[k]["_head"][2]) for k in set(S) | set(sample)
            if pop[k]["_head"][1] and pop[k]["_head"][2]}
    pushes = collections.defaultdict(set)
    raw = collections.defaultdict(dict)
    for h in hours(w):
        if h in missing:
            continue
        for r in rd(os.path.join(ex, h + ".push.gz")):
            b = (r[0], r[1])
            if b in want:
                raw[b][(r[2], r[3], r[4])] = r[2:]
    for b, d in raw.items():
        pushes[b] = sorted(d.values(), key=lambda p: p[0])
    causes, diag = collections.Counter(), collections.Counter()
    for k in S:
        v = pop[k]
        b = (v["_head"][1], "refs/heads/%s" % v["_head"][2])
        ps = pushes.get(b, [])
        v["cause"], info = cause_of(ps, v["_a"], v["_m"])
        v["_info"] = info
        causes[v["cause"]] += 1
        inter = [p for p in ps if v["_a"] < p[0] <= v["_m"]]
        if v["cause"] == "untraced":
            diag["untraced_" + info["why"]] += 1
        else:
            if info["new"] == 0:
                diag["vacuous_no_new_commit_labelled_base_merge"] += 1
                if info["truncated"]: diag["vacuous_of_which_list_truncated"] += 1
            if info["truncated"]: diag["commit_list_truncated"] += 1
        if inter and not any(p[2] == v["merged_sha"] for p in inter):
            diag["pushes_seen_but_none_ends_at_merged_sha"] += 1
        if not inter:
            if any(p[2] == v["merged_sha"] and p[0] <= v["_a"] for p in ps):
                diag["no_push_and_merged_sha_pushed_before_approval"] += 1
        if v["_dism"]: diag["last_approval_later_dismissed"] += 1
        if v["_cr"]: diag["changes_requested_after_last_approval"] += 1
        if v["already_stale"]: diag["already_stale"] += 1
        out_stale.write(json.dumps({x: y for x, y in v.items() if not x.startswith("_")}) + "\n")
    for k in sample:
        v = pop[k]
        out_labels.append({x: y for x, y in v.items() if not x.startswith("_")})
        tl = []
        for t, act, head, merged, merged_at in pev[k]:
            tl.append(dict(time=t, type="pr", action=act, head=head[0], merged=merged, merged_at=merged_at))
        for t, act, head, state, cid, sub, rid in rev[k]:
            tl.append(dict(time=t, type="review", action=act, state=state, commit_id=cid,
                           submitted_at=sub, review_id=rid, head=head[0]))
        b = (v["_head"][1], "refs/heads/%s" % v["_head"][2])
        for t, before, head, size, cs in pushes.get(b, []):
            tl.append(dict(time=t, type="push", before=before, head=head, size=size,
                           commits=None if cs is None else [
                               dict(sha=c[0], distinct=bool(c[1]), author_message_hash=c[2], message=clean(c[3]))
                               for c in cs]))
        tl.sort(key=lambda e: e["time"])
        out_tl.write(json.dumps(dict(repo_id=k[0], number=k[1], window=w, head_repo_id=v["_head"][1],
                                     last_approval_at=v["_a"], merged_at=v["_m"], events=tl)) + "\n")
    com = [c for c in comments if c[1] and lo <= c[1] < hi]
    weights = {"stale": len(S) / max(1, min(125, len(S))), "not_stale": len(N) / max(1, min(125, len(N)))}
    return dict(window=w, hours_missing=missing, events=dict(stats),
                population=len(pop), stale=len(S), not_stale=len(N),
                stale_share=len(S) / len(pop) if pop else None,
                already_stale=sum(pop[k]["already_stale"] for k in S),
                causes=dict(causes), diagnostics=dict(diag), sample_weights=weights,
                review_comment_coverage=dict(comments=len(com), parent_review_seen=sum(c[0] in review_ids for c in com),
                                             share=sum(c[0] in review_ids for c in com) / len(com) if com else None))

if __name__ == "__main__":
    ex, out = sys.argv[1], sys.argv[2]
    labels, counts = [], {}
    with open(os.path.join(out, "timelines.jsonl"), "w") as tl, open(os.path.join(out, "all_stale.jsonl"), "w") as st:
        for w in (sys.argv[3:] or WINDOWS):
            counts[w] = window(w, ex, labels, tl, st)
            print(json.dumps(counts[w], indent=1))
    with open(os.path.join(out, "labels.jsonl"), "w") as f:
        for l in labels:
            f.write(json.dumps(l) + "\n")
    json.dump(dict(seed=SEED, windows=counts), open(os.path.join(out, "counts.json"), "w"), indent=1)
