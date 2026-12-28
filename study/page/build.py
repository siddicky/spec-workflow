"""Fills template.html from the census results and notes.json.   python3 build.py <census dir> <mirror dir>"""
import glob, json, os, sys
here = os.path.dirname(os.path.abspath(__file__)); months = {}
for d in sys.argv[1:]:
    for f in sorted(glob.glob(f"{d}/20??-??.json")): m = json.load(open(f)); m["source"] = os.path.basename(os.path.normpath(d)); months[m["month"]] = m
keep = ("month", "all", "groups", "causes", "share_corrected_for_lost_events", "review_event_coverage", "source")
notes = json.load(open(f"{here}/notes.json")); rows = [{k: m[k] for k in keep} for _, m in sorted(months.items())]
data = {**notes, "months": rows, "lead": next(m for m in rows if m["month"] == notes["lead_month"])}
out = open(f"{here}/template.html").read().replace("/*DATA*/null", json.dumps(data).replace("</", "<\\/"))
open(f"{here}/index.html", "w").write(out); print(len(out), [m["month"] for m in rows])
