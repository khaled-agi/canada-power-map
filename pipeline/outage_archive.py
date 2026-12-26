"""Keep an hourly history of outages on the outage-history branch.

Usage: outage_archive.py <archive folder> <folder with live.json and state.json> [resilience.json]
Outages are followed by reconcile.py while they are collected; this only stores the result.
No outage is counted as over because its feed failed or its estimate passed, and "over" means it
left the utility's list, which is likely restoration but not confirmed by the utility."""
import datetime as dt, json, statistics, sys
from pathlib import Path

import reconcile
from feedkit import CATALOGUE, SOURCES, parse_time, status_of
from outage_analytics import disruption, restoration

UTC = dt.timezone.utc
MAX_AGE = 5400          # seconds; an older snapshot is never archived as a new observation
MIN_GAP = 50 * 60       # seconds between archived snapshots: the site keeps an hourly history
NAMES = {s["label"]["en"]: s["id"] for s in CATALOGUE["sources"] if s["group"] == "power"}


def closed_record(e: dict) -> dict | None:
    """How long an ended outage lasted, as bounds: between when it was last listed and when it
    was first found gone. None when the utility gave no start time, or it wasn't seen to end."""
    if e.get("basis") not in ("delisted", "utility") or not e.get("start"):
        return None
    start, last, gone = parse_time(e["start"]), parse_time(e["last"]), parse_time(e.get("missingSince") or e["endedAt"])
    low, high = (last - start).total_seconds() / 3600, (gone - start).total_seconds() / 3600
    if not 0 <= low <= high <= 24 * 365:
        return None
    return {"id": e["id"], "source": SOURCES[e["utility"]]["label"]["en"], "province": e["province"], "cause": e.get("cause", ""),
            "start": e["start"], "firstSeen": e["first"], "lastSeen": e["last"], "lowerHours": round(low, 2),
            "upperHours": round(high, 2), "inferredEnd": e["endedAt"], "basis": e["basis"], "peak": e.get("peak")}


def by_province(rows: list) -> dict:
    """{province: [outages, customers]} of one snapshot, for the provincial history charts."""
    out: dict = {}
    for r in rows:
        if r.get("source") == "NB Power" and not r.get("n"):
            continue  # its old feed had stopped changing: those were never current
        p = out.setdefault(r["province"], [0, 0])
        p[0] += r.get("n") or 1
        p[1] += r["customers"] or 0
    return dict(sorted(out.items()))


def rebuilt(root: Path) -> list:
    """Ended outages worked out again from every archived snapshot. The first version followed
    outages by exact position, so a marker that moved looked like one ending and another starting."""
    ended = reconcile.replay(root / "snapshots", NAMES).get("everEnded", [])
    return [c for c in map(closed_record, ended) if c]


def main():
    root, live = Path(sys.argv[1]), Path(sys.argv[2])
    root.mkdir(parents=True, exist_ok=True)
    d = json.loads((live / "live.json").read_text(encoding="utf-8"))
    state = json.loads((live / "state.json").read_text(encoding="utf-8"))
    when, now = parse_time(d["updated"]), dt.datetime.now(UTC)
    age = (now - when).total_seconds()
    path = root / "tracking.json"
    prev = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    if prev.get("updated") == d["updated"]:
        print("this snapshot is already archived")
        return
    if not -600 <= age < MAX_AGE:
        raise ValueError(f"power snapshot is {age / 3600:.1f} h old")
    series = prev.get("series", [])
    closed = prev["closed"] if prev.get("method") == 2 else rebuilt(root)
    known = {(c["id"], c["inferredEnd"]) for c in closed[-5000:]}
    closed += [c for c in map(closed_record, state["ended"]) if c and (c["id"], c["inferredEnd"]) not in known]
    closed = closed[-20000:]
    last = parse_time(series[-1]["time"]) if series else None
    if prev.get("method") == 2 and last and (when - last).total_seconds() < MIN_GAP:
        print("archived less than an hour ago")
        return
    good = sorted(s["name"] for s in d["sources"] if s["scope"] != "planned"
                  and status_of(SOURCES[s["id"]], s["health"], now) in ("live", "delayed") and s["ok"])
    current = []
    for r in d["outages"]:
        more, source = r[10], d["sources"][r[9]]
        if more["state"] != "active":
            continue
        current.append({"id": more["id"], "lon": r[0], "lat": r[1], "customers": r[2], "province": r[7], "source": source["name"],
                        "start": r[3], "eta": r[4], "status": r[5], "cause": r[6], **({"place": r[8]} if r[8] else {}), **({"atMost": 1} if more.get("atMost") else {}),
                        **({"unknown": 1} if more.get("unknown") else {}), **({"n": more["n"]} if more.get("n") else {})})
    total = d["totals"]["active"]
    signals = {"electricity": {"value": total["customers"], "scope": "|".join(good)}}
    if len(sys.argv) > 3 and Path(sys.argv[3]).exists():
        layers = json.loads(Path(sys.argv[3]).read_text(encoding="utf-8")).get("layers", {})
        for key, label, scope in [("warnings", "weather", "ECCC alerts in effect"), ("roads", "roads", "DriveBC only"),
                                  ("telecom", "internet", "IODA CA alert records"), ("municipal", "municipalWater", "Kitchener only")]:
            layer = layers.get(key) or {}
            if status_of(SOURCES[key], layer.get("health"), now) in ("live", "delayed"):
                signals[label] = {"value": len(layer["rows"]), "scope": scope}
    file = when.strftime("%Y/%m/%d/%H%M") + ".json"
    series = (series + [{"signals": signals, "time": d["updated"], "count": total["outages"], "customers": total["customers"],
                         "atMost": total["atMost"], "unknown": total["unknown"], "coverage": good, "file": file, "provinces": by_province(current)}])[-24 * 90:]
    for s in series:  # snapshots from before provinces were kept in the index
        if "provinces" not in s and (root / "snapshots" / s["file"]).exists():
            s["provinces"] = by_province(json.loads((root / "snapshots" / s["file"]).read_text(encoding="utf-8"))["rows"])
    target = root / "snapshots" / file
    target.parent.mkdir(parents=True, exist_ok=True)
    slim = [{k: s[k] for k in ("id", "name", "province", "ok", "scope", "outages", "planned")} for s in d["sources"]]
    target.write_text(json.dumps({"time": d["updated"], "rows": current, "sources": slim}, separators=(",", ":")), encoding="utf-8")
    stats = {}
    for p in sorted({x["province"] for x in closed}):
        a = sorted(x["upperHours"] for x in closed if x["province"] == p)
        stats[p] = {"n": len(a), "medianUpperHours": round(statistics.median(a), 2),
                    "p90UpperHours": round(a[max(0, int(.9 * len(a) + .999) - 1)], 2), "meanUpperHours": round(statistics.mean(a), 2)}
    active = {r["id"]: {"start": r["start"], "lastSeen": r["last"], "province": r["province"]}
              for r in state["incidents"].values() if r.get("start") and r["state"] == "active"}
    prior = [x["customers"] for x in series[:-1] if x["coverage"] == good][-168:]
    baseline = statistics.median(prior) if len(prior) >= 24 else None
    public = {"updated": d["updated"], "series": series, "stats": stats, "restoration": restoration(closed, active, when),
              "disruption": disruption(series),
              "anomaly": {"baseline": baseline, "n": len(prior), "ratio": round(total["customers"] / baseline, 2) if baseline else None},
              "method": "An outage is over when it is absent from two good reads of its utility's list in a row; that is likely "
                        "restoration, not confirmed. Durations are upper bounds. Comparisons need the same utilities to be covered."}
    (root / "index.json").write_text(json.dumps(public, separators=(",", ":")), encoding="utf-8")
    path.write_text(json.dumps({"method": 2, "closed": closed, "series": series, "updated": d["updated"]}, separators=(",", ":")), encoding="utf-8")
    print(f"archived {file}: {len(current)} outages, {len(closed)} ended outages on record")


if __name__ == "__main__":
    main()
