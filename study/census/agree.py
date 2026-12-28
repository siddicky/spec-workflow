"""Compares this pipeline (version 1 labels) with the blind second labeller, and with the planted repositories.
  python3 agree.py blind <2021-03.r> <2021-03.p> <2025-09.r> <2025-09.p>     python3 agree.py planted <workdir>"""
import collections, glob, json, os, subprocess, sys, label
here = os.path.dirname(os.path.abspath(__file__))
def compare(rows, truth):
    got = {(int(r["repo"]), int(r["num"])): r for r in rows}; c = collections.Counter(); causes = collections.Counter(); bad = []
    for t in truth:
        r = got.get((t["repo_id"], t["number"]))
        if not r: c["absent"] += 1; bad.append(["absent", t]); continue
        c["compared"] += 1
        same = [r["sha"] == t["approved_sha"], r["head_sha"] == t["merged_sha"], bool(r["stale"]) == t["stale"], bool(r["already_stale"]) == bool(t["already_stale"])]
        for k, ok in zip(("approved_sha", "merged_sha", "stale", "already_stale"), same): c[k] += ok
        if t["stale"]: c["stale_cases"] += 1; c["cause"] += r["cause"] == t["cause"]; causes[f"{t['cause']} -> {r['cause']}"] += 1
        if not all(same): bad.append([[r["sha"], r["head_sha"], r["stale"], r["already_stale"]], t])
    return {"counts": dict(c), "causes_second_to_first": dict(causes), "disagreements": bad[:20]}
if sys.argv[1] == "blind":
    L = [json.loads(l) for l in open(f"{here}/blind/labels.jsonl")]; name = sys.argv[4]
    w, span = {"2021": ("2021-03-01_07", ("2021-03-01", "2021-03-08")), "2025": ("2025-09-08_13", ("2025-09-08", "2025-09-14"))}[name]
    truth = [t for t in L if t["window"].startswith(w[:10])]
    rows, meta = label.label(sys.argv[2], sys.argv[3], window=span, version=1)
    out = {"window": name, "population": len(rows), "stale": sum(r["stale"] for r in rows), **compare(rows, truth)}
else:
    d = sys.argv[2]; binary = f"{here}/extract/target/release/census-extract"; truth = json.load(open(f"{d}/truth.json")); truth = truth if isinstance(truth, list) else truth["cases"]
    months = collections.defaultdict(list)
    for f in sorted(glob.glob(f"{d}/hours/*.json.gz")): months[os.path.basename(f)[:7]].append(f)
    rows = []
    for m, files in months.items():
        for k in "rp": open(f"{d}/{m}.{k}.zst", "wb").close()
        for f in files:
            subprocess.run([binary, "file", f, f"{d}/one"], check=True, stdout=subprocess.DEVNULL)
            for k in "rp": open(f"{d}/{m}.{k}.zst", "ab").write(open(f"{d}/one.{k}.zst", "rb").read())
        rows += [(m, r) for r in label.label(f"{d}/{m}.r.zst", f"{d}/{m}.p.zst", version=1)[0]]
    eras = {"2021-03", "2025-09", "2026-03"}; inside = [t for t in truth if t["in_population"]]; got = {(int(r["repo"]), int(r["num"])) for m, r in rows if m in eras}
    out = {"cases": len(truth), "in_population": len(inside), "wrongly_included": [t for t in truth if not t["in_population"] and (t["repo_id"], t["number"]) in got], **compare([r for m, r in rows if m in eras], inside)}
json.dump(out, open(f"{here}/agreement-{sys.argv[1]}{'-' + sys.argv[4] if len(sys.argv) > 4 else ''}.json", "w"), indent=1); print(json.dumps(out)[:2500])
