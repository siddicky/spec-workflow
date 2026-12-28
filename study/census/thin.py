"""Tests the lost-event correction: throw away review events from a well-covered month and see whether the full figure comes back.
  python3 thin.py <month.r.zst> <month.p.zst>"""
import sys, json, label
for keep in (1.0, .9, .8, .6, .35):
    rows, meta = label.label(sys.argv[1], sys.argv[2], keep); a = label.rate(rows)
    print(json.dumps({"kept": keep, "n": len(rows), "raw": a["share"], "corrected": label.corrected(rows, keep * 1.0), "coverage": meta["review_event_coverage"], "groups": {g: label.corrected([r for r in rows if r["group"] == g], keep) for g in ("person", "agent", "bot")}}), flush=True)
