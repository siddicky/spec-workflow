"""Tests the lost-event correction: throw away approvals at random from labelled merges and see whether the full figure comes back.
  python3 thin.py <month.r.zst> <month.p.zst> [share kept ...]
Loss here is independent by construction. Loss in the archive comes in bursts, so this checks the arithmetic, not that assumption."""
import sys, json, label, numpy as np
DRAWS = 20
rows, meta = label.label(sys.argv[1], sys.argv[2]); g = np.random.default_rng(20261228)
print(json.dumps({"kept": 1, "n": len(rows), "raw": round(float(np.mean([r["stale"] for r in rows])), 5), "coverage": meta["review_event_coverage"]}))
for keep in (float(k) for k in sys.argv[3:] or (.9, .8, .6, .35)):
    out = []
    for _ in range(DRAWS):
        seen = [{"flags": [f for f in r["flags"] if g.random() < keep]} for r in rows]; seen = [r for r in seen if r["flags"]]
        out.append((len(seen), np.mean([r["flags"][0] for r in seen]), label.corrected(seen, keep)))
    m, sd = np.mean(out, 0), np.std(out, 0, ddof=1)
    print(json.dumps({"kept": keep, "draws": DRAWS, "n": round(m[0]), "raw": round(m[1], 5), "corrected": round(m[2], 5), "sd_of_one_draw": round(sd[2], 5)}), flush=True)
