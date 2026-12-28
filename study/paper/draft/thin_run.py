"""Loss-correction self-test on one month: discard review events at random, relabel, correct. Writes data/thin.json.
   python3 thin_run.py <census dir> <YYYY-MM>"""
import json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(here, "../../census")); sys.dont_write_bytecode = True
import label
d, m = sys.argv[1:3]
out = {"month": m, "runs": []}
for keep in (1.0, 0.9, 0.8, 0.6):
    rows, meta = label.label(f"{d}/{m}.r.zst", f"{d}/{m}.p.zst", keep)
    out["runs"].append({"kept": keep, "n": len(rows), "raw": label.rate(rows)["share"], "corrected": label.corrected(rows, keep)})
    json.dump(out, open(os.path.join(here, "data/thin.json"), "w"), indent=1)
    print(out["runs"][-1], flush=True)
