"""Stream GH Archive hour files and keep compact per-hour extracts (raw files are not kept).
Usage: python3 extract.py OUTDIR   (run with 2 worker processes; resumable)
"""
import gzip, json, os, subprocess, sys, hashlib
from multiprocessing import Pool
from common import WINDOWS, hours

MERGE_PREFIX = ("Merge branch '", "Merge remote-tracking branch '")

def key(c):
    s = ((c.get("author") or {}).get("name") or "") + "\0" + (c.get("message") or "")
    return hashlib.blake2b(s.encode("utf-8", "surrogatepass"), digest_size=8).hexdigest()

def one(args):
    out, hour = args
    done = os.path.join(out, hour + ".done")
    if os.path.exists(done):
        return hour, "cached"
    url = f"https://data.gharchive.org/{hour}.json.gz"
    last = None
    for attempt in range(4):
        try:
            st = process(url, out, hour)
            with open(done, "w") as f:
                json.dump(st, f)
            return hour, "ok"
        except Exception as e:
            last = repr(e)
    return hour, "FAIL " + last

def process(url, out, hour):
    cu = subprocess.Popen(["curl", "-sSf", "--retry", "3", "-m", "900", url], stdout=subprocess.PIPE)
    gz = subprocess.Popen(["gzip", "-dc"], stdin=cu.stdout, stdout=subprocess.PIPE)
    cu.stdout.close()
    pr = gzip.open(os.path.join(out, hour + ".pr.gz"), "wt", compresslevel=3)
    pu = gzip.open(os.path.join(out, hour + ".push.gz"), "wt", compresslevel=1)
    st = dict(lines=0, bad=0, push=0, prev=0, rev=0, com=0)
    for line in gz.stdout:
        st["lines"] += 1
        is_push = b'"PushEvent"' in line
        if not is_push and b'"PullRequest' not in line:
            continue
        try:
            e = json.loads(line)
        except Exception:
            st["bad"] += 1
            continue
        t, p, ty = e.get("created_at"), e.get("payload") or {}, e.get("type")
        repo = (e.get("repo") or {}).get("id")
        if ty == "PushEvent":
            st["push"] += 1
            cs = p.get("commits")
            comp = None if cs is None else [
                [c.get("sha"), 1 if c.get("distinct") else 0, key(c), (c.get("message") or "")[:200]] for c in cs]
            pu.write(json.dumps([repo, p.get("ref"), t, p.get("before"), p.get("head"), p.get("size"), comp],
                                separators=(",", ":")) + "\n")
            continue
        P = p.get("pull_request") or {}
        head = P.get("head") or {}
        num = P.get("number") or p.get("number")
        h = [head.get("sha"), (head.get("repo") or {}).get("id"), head.get("ref")]
        if ty == "PullRequestEvent":
            st["prev"] += 1
            rec = ["P", repo, num, t, p.get("action"), h, P.get("merged"), P.get("merged_at"), e.get("id")]
        elif ty == "PullRequestReviewEvent":
            st["rev"] += 1
            r = p.get("review") or {}
            rec = ["R", repo, num, t, p.get("action"), h, r.get("state"), r.get("commit_id"),
                   r.get("submitted_at"), r.get("id"), e.get("id")]
        elif ty == "PullRequestReviewCommentEvent":
            st["com"] += 1
            c = p.get("comment") or {}
            rec = ["C", repo, num, t, c.get("pull_request_review_id"), c.get("created_at")]
        else:
            continue
        pr.write(json.dumps(rec, separators=(",", ":")) + "\n")
    pr.close(); pu.close()
    rc1, rc2 = gz.wait(), cu.wait()
    if rc1 or rc2 or st["lines"] == 0:
        raise RuntimeError(f"gzip={rc1} curl={rc2} lines={st['lines']}")
    return st

if __name__ == "__main__":
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    jobs = [(out, h) for w in WINDOWS for h in hours(w)]
    with Pool(2) as pool:
        for hour, s in pool.imap_unordered(one, jobs):
            print(hour, s, flush=True)
