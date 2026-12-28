"""Run this pipeline on the planted hour files and compare with truth.json.
Usage: python3 check_planted.py PLANTEDOUT WORKDIR"""
import calendar, io, json, os, sys, datetime as dt
import common, extract, analyze

src, work = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
ex = os.path.join(work, "ex"); os.makedirs(ex, exist_ok=True)
names = sorted(f[:-8] for f in os.listdir(os.path.join(src, "hours")))
months = sorted({n[:7] for n in names})
for m in months:
    y, mo = map(int, m.split("-"))
    common.WINDOWS[m] = (dt.date(y, mo, 1), dt.date(y, mo, calendar.monthrange(y, mo)[1]))
for n in names:
    st = extract.process("file://%s/hours/%s.json.gz" % (src, n), ex, n)
    json.dump(st, open(os.path.join(ex, n + ".done"), "w"))
stale, pop = {}, {}
for m in months:
    labels, tl, al = [], io.StringIO(), io.StringIO()
    c = analyze.window(m, ex, labels, tl, al)
    for r in map(json.loads, al.getvalue().splitlines()):
        pop[(r["repo_id"], r["number"])] = r
    for r in labels:
        pop.setdefault((r["repo_id"], r["number"]), r)
    print(m, c["population"], c["stale"], c["causes"])
truth = json.load(open(os.path.join(src, "truth.json")))
bad = 0
for t in truth:
    g = pop.get((t["repo_id"], t["number"]))
    if not t["in_population"]:
        diff = ["in population"] if g else []
    elif not g:
        diff = ["missing"]
    else:
        diff = ["%s: got %s want %s" % (f, g[f], t[f])
                for f in ("approved_sha", "merged_sha", "stale", "already_stale", "cause") if g[f] != t[f]]
    if diff:
        bad += 1
        print(t["case"], t["era"], t["scenario"], diff)
print(len(truth), "cases,", bad, "disagree")
