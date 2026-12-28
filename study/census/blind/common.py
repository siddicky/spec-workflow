import datetime as dt
WINDOWS = {
    "2021-03-01_07": (dt.date(2021, 3, 1), dt.date(2021, 3, 7)),
    "2025-09-08_13": (dt.date(2025, 9, 8), dt.date(2025, 9, 13)),
}
def hours(w):
    a, b = WINDOWS[w]
    d = a
    while d <= b:
        for h in range(24):
            yield f"{d.isoformat()}-{h}"
        d += dt.timedelta(days=1)
def bounds(w):
    a, b = WINDOWS[w]
    return a.isoformat() + "T00:00:00Z", (b + dt.timedelta(days=1)).isoformat() + "T00:00:00Z"
