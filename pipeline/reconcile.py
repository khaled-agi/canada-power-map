"""Follow each outage from one snapshot to the next, and say how sure we are of it.

Utilities publish only what is out now, mostly without a stable number, and move or resize
markers as crews restore parts of an outage. This module gives every outage an identifier that
survives that, and one of these states:

  active       the utility's feed lists it now
  unconfirmed  we can't vouch for it now. `why` says which:
                 source   the feed can't be read, so this is the last known record
                 missing  gone from one good read; the next one decides
                 expired  still listed, but its restoration estimate passed over a day ago
                 zero     still listed with no customers left and its estimate passed
                 frozen   the whole feed hasn't changed for two days
  restored     `basis` says how we know:
                 utility   the utility itself marks it restored
                 delisted  absent from two good reads in a row: likely restored, not confirmed
Planned work is kept apart as `planned`.

An outage is never called restored because its estimate has passed or its feed has failed.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

from feedkit import SOURCES, iso, parse_time

EXPIRED_HOURS = 24      # an estimate this long past, with no update, can't be relied on
FROZEN_HOURS = 48       # a feed listing exactly the same outages this long isn't updating
ABSENT_READS = 2        # good reads in a row without an outage before it counts as gone
ABSENT_MINUTES = 20     # and at least this long since it was first missing
REOPEN_HOURS = 6        # an outage back within this time keeps its identifier
KEEP_LOST_HOURS = 48    # after this long without its feed, a last known outage is dropped
KEEP_ENDED_HOURS = 24   # how long finished outages stay in the state, for the archive
SHOW_RESTORED_HOURS = 6  # and on the site
MAX_HISTORY = 40


def km(a: dict, b: dict) -> float:
    r = math.pi / 180
    x = (b["lon"] - a["lon"]) * r * math.cos((a["lat"] + b["lat"]) / 2 * r)
    return 6371 * math.hypot(x, (b["lat"] - a["lat"]) * r)


def minutes_apart(a: str, b: str) -> float | None:
    x, y = parse_time(a), parse_time(b)
    return abs((x - y).total_seconds()) / 60 if x and y else None


def hours_since(stamp: str, now: dt.datetime) -> float:
    when = parse_time(stamp)
    return (now - when).total_seconds() / 3600 if when else 0.0


def signature(rows: list[dict]) -> str:
    keys = ("lon", "lat", "customers", "start", "eta", "status", "cause")
    text = json.dumps(sorted([str(r.get(k)) for k in keys] for r in rows))
    return hashlib.sha1(text.encode()).hexdigest()[:16]


def without_repeats(rows: list[dict]) -> tuple[list[dict], int]:
    """Drop records the feed gives twice: same number and place, or identical in every field."""
    seen, out = set(), []
    for r in rows:
        key = (r["native"], r["lon"], r["lat"]) if r.get("native") else \
            tuple(str(r.get(k)) for k in ("lon", "lat", "start", "eta", "customers", "cause", "place"))
        if key not in seen:
            seen.add(key)
            out.append(r)
    return out, len(rows) - len(out)


def match(old: list[dict], new: list[dict]) -> dict[int, dict]:
    """Which known outage each new record continues: {index in new: old record}."""
    found: dict[int, dict] = {}
    used: set[str] = set()
    numbers = defaultdict(list)
    for o in old:
        if o.get("native"):
            numbers[o["native"]].append(o)
    for i, r in enumerate(new):
        if r.get("native") and numbers.get(r["native"]):
            best = min((o for o in numbers[r["native"]] if o["id"] not in used), key=lambda o: km(o, r), default=None)
            if best:
                found[i] = best
                used.add(best["id"])
    pairs = []
    for i, r in enumerate(new):
        if i in found:
            continue
        for o in old:
            if o["id"] in used or abs(o["lat"] - r["lat"]) > 0.06:
                continue
            if r.get("native") and o.get("native"):
                continue  # both numbered, and the numbers differ
            d = km(o, r)
            gap = minutes_apart(o.get("start", ""), r.get("start", ""))
            if gap is None:  # at least one start time isn't given: only the same spot will do
                limit = 0.5
            elif gap <= 1:  # same start: the marker may have moved as parts were restored
                limit = 5.0
            elif gap <= 90 and parse_time(r["start"]) <= parse_time(o["last"]):  # start time corrected
                limit = 0.15  # one that began after we last saw the old outage is a new outage
            else:
                continue
            if d <= limit:
                pairs.append((d, abs((o.get("customers") or 0) - (r.get("customers") or 0)), o["id"], i, o))
    for _, _, key, i, o in sorted(pairs, key=lambda p: p[:4]):
        if i not in found and key not in used:
            found[i] = o
            used.add(key)
    return found


def new_id(utility: str, r: dict, now: dt.datetime, taken) -> str:
    seed = [utility, r.get("native") or [r["lon"], r["lat"], r.get("start", "")]]
    n = 0
    while True:
        key = f"{utility}:{hashlib.sha1(json.dumps([*seed, iso(now), n]).encode()).hexdigest()[:10]}"
        if key not in taken:
            return key
        n += 1


def judge(r: dict, now: dt.datetime, frozen: bool) -> tuple[str, str]:
    """The state of an outage its feed lists now."""
    eta = parse_time(r.get("eta"))
    late = (now - eta).total_seconds() / 3600 if eta else None
    if frozen:
        return "unconfirmed", "frozen"
    if late is not None and late > EXPIRED_HOURS:
        return "unconfirmed", "expired"
    if r.get("customers") == 0 and late is not None and late > 0:
        return "unconfirmed", "zero"
    return "active", ""


def mark_shared(live: list[dict]) -> int:
    """Flag an outage two utilities both report, so it is counted once. Only when place, start
    and a known customer count all agree: anything less could be two real outages."""
    for r in live:
        r.pop("sharedWith", None)
    known = sorted((r for r in live if r.get("start") and r.get("customers") and not r.get("masked")),
                   key=lambda r: (r["lat"], r["id"]))
    n = 0
    for i, a in enumerate(known):
        for b in known[i + 1:]:
            if b["lat"] - a["lat"] > 0.004:
                break
            if a["utility"] == b["utility"] or a["customers"] != b["customers"] or "sharedWith" in a or "sharedWith" in b:
                continue
            gap = minutes_apart(a["start"], b["start"])
            if km(a, b) <= 0.3 and gap is not None and gap <= 5:
                first, second = sorted((a, b), key=lambda r: (r["first"], r["id"]))
                second["sharedWith"] = first["id"]
                n += 1
    return n


def reconcile(state: dict, feeds: list[dict], now: dt.datetime) -> dict:
    """The next state. Each feed is {id, ok, complete, outages: [record]}; records have lon, lat,
    customers (None if not given), masked, start, eta, status, cause, province, place, native."""
    at = iso(now)
    old = {k: dict(v) for k, v in state.get("incidents", {}).items()}
    ended = [e for e in state.get("ended", []) if hours_since(e["endedAt"], now) <= KEEP_ENDED_HOURS]
    feeds_state = {k: dict(v) for k, v in state.get("feeds", {}).items()}
    out: dict[str, dict] = {}
    changes = {}
    for feed in feeds:
        uid = feed["id"]
        mine = [o for o in old.values() if o["utility"] == uid]
        info = feeds_state.setdefault(uid, {})
        tally = changes[uid] = {"new": 0, "gone": 0, "missing": 0, "repeats": 0, "reopened": 0}
        if not feed["ok"]:
            for o in mine:
                if hours_since(o["last"], now) > KEEP_LOST_HOURS:
                    ended.append({**o, "state": "unconfirmed", "basis": "lost", "endedAt": at})
                else:
                    out[o["id"]] = {**o, "state": "unconfirmed", "why": "source"}
            continue
        rows, tally["repeats"] = without_repeats(feed["outages"])
        sign = signature(rows) if rows else ""
        if sign != info.get("signature"):
            info.update(signature=sign, since=at)
        frozen = bool(sign) and hours_since(info.get("since", at), now) >= FROZEN_HOURS
        # The same list for days is fine from a source whose own clock keeps moving.
        if frozen and feed.get("asOf") and parse_time(feed["asOf"]) and hours_since(feed["asOf"], now) <= 6:
            frozen = False
        info["frozen"] = frozen
        if rows:
            info["lastNonEmpty"] = at
        info.setdefault("firstRead", at)
        recent = [e for e in ended if e["utility"] == uid and e.get("basis") == "delisted"
                  and hours_since(e["endedAt"], now) <= REOPEN_HOURS]
        links = match(mine + recent, rows)
        for i, r in enumerate(rows):
            before = links.get(i)
            if r.get("restored"):
                if before and before["id"] in old:
                    ended.append({**before, **clean(r), "state": "restored", "basis": "utility", "endedAt": at})
                    old.pop(before["id"])
                    tally["gone"] += 1
                continue
            if before is None:
                key = new_id(uid, r, now, {**old, **out})
                rec = {"id": key, "utility": uid, "first": at, "history": [[at, r.get("customers")]]}
                tally["new"] += 1
            else:
                rec = {k: v for k, v in before.items() if k not in ("missingSince", "misses", "endedAt", "basis", "why", "sharedWith")}
                if before in recent:
                    ended.remove(before)
                    tally["reopened"] += 1
                if rec["history"][-1][1] != r.get("customers"):
                    rec["history"] = (rec["history"][:1] + rec["history"][1:][-(MAX_HISTORY - 2):]) + [[at, r.get("customers")]]
            if before is None or before.get("eta", "") != r.get("eta", ""):
                rec["etaSince"] = at
            rec.update(clean(r), last=at)
            rec["state"], why = judge(r, now, frozen)
            rec["why"] = why
            out[rec["id"]] = rec
        kept = {links[i]["id"] for i in links}
        for o in mine:
            if o["id"] in kept or o["id"] not in old:
                continue
            if not feed.get("complete", True):  # part of the feed was missed: absence proves nothing
                out[o["id"]] = {**o, "state": "unconfirmed", "why": "source"}
                continue
            misses, since = o.get("misses", 0) + 1, o.get("missingSince", at)
            if misses >= ABSENT_READS and hours_since(since, now) * 60 >= ABSENT_MINUTES:
                ended.append({**o, "state": "restored", "basis": "delisted", "missingSince": since, "endedAt": at})
                tally["gone"] += 1
            else:
                out[o["id"]] = {**o, "state": "unconfirmed", "why": "missing", "misses": misses, "missingSince": since}
                tally["missing"] += 1
    ended = [e if "peak" in e else summary(e) for e in ended]
    shared = mark_shared([r for r in out.values() if r["state"] == "active"])
    return {"schema": 1, "updated": at, "feeds": feeds_state, "incidents": out, "ended": ended,
            "changes": changes, "shared": shared}


def summary(e: dict) -> dict:
    """A finished outage, without its full history. peak is the most customers it ever had."""
    keep = ("id", "utility", "province", "lon", "lat", "customers", "start", "cause", "place", "native", "first", "last",
            "missingSince", "endedAt", "state", "basis")
    counts = [c for _, c in e["history"] if c is not None]
    return {**{k: e[k] for k in keep if e.get(k) not in (None, "")}, "history": e["history"][-1:], "peak": max(counts, default=None)}


def clean(r: dict) -> dict:
    return {k: r.get(k) for k in ("lon", "lat", "customers", "masked", "start", "eta", "status", "cause",
                                  "province", "place", "native", "count")}


def tally(rows: list[dict]) -> dict:
    """Outages and customers, keeping apart what is exact, what is only a ceiling, and what the
    utility doesn't say. `customers` is a ceiling when `atMost` is above zero."""
    counted = [r for r in rows if not r.get("sharedWith")]
    known = [r for r in counted if r.get("customers") is not None]
    return {"outages": sum(r.get("count") or 1 for r in counted), "customers": sum(r["customers"] for r in known),
            "atMost": sum(1 for r in known if r.get("masked")), "unknown": len(counted) - len(known)}


def totals(state: dict) -> dict:
    """National and provincial totals. Only `active` outages count as out now."""
    result = {}
    rows = list(state["incidents"].values())
    for name in ("active", "unconfirmed"):
        chosen = [r for r in rows if r["state"] == name]
        provinces = defaultdict(list)
        for r in chosen:
            provinces[r["province"]].append(r)
        result[name] = {**tally(chosen), "provinces": {p: tally(v) for p, v in sorted(provinces.items())}}
    return result


# --- Replaying the archive ----------------------------------------------------------------

def replay(folder: Path, names: dict[str, str]) -> dict:
    """Rebuild the state from archived snapshots, oldest first. names maps a utility's name in
    the archive to its identifier. Used once, when there is no state to carry on from."""
    state: dict = {}
    everything = []
    for path in sorted(folder.rglob("*.json")):
        shot = json.loads(path.read_text(encoding="utf-8"))
        now = parse_time(shot["time"])
        state = reconcile(state, feeds_from(shot, names, now), now)
        known = {(e["id"], e["endedAt"]) for e in everything}
        everything += [e for e in state["ended"] if (e["id"], e["endedAt"]) not in known]
    if state:
        state["everEnded"] = everything
    return state


def feeds_from(shot: dict, names: dict[str, str], now: dt.datetime) -> list[dict]:
    rows = defaultdict(list)
    for r in shot["rows"]:
        start = parse_time(r["start"])
        if start and start > now + dt.timedelta(minutes=10):
            start = None  # archived before the time zone fix: an outage can't start in the future
        if r["source"] not in names:
            continue
        rows[r["source"]].append({
            "lon": r["lon"], "lat": r["lat"], "customers": r["customers"] or None,
            "masked": bool(r["customers"]) and r["customers"] == SOURCES[names[r["source"]]].get("floor"),
            "start": r["start"] if start else "", "eta": r["eta"], "status": r.get("status", ""), "cause": r["cause"],
            "province": r["province"], "place": "", "native": r.get("native", "")})
    return [{"id": names[s["name"]], "ok": s["ok"], "complete": True, "outages": rows[s["name"]]}
            for s in shot["sources"] if s["name"] in names and s.get("scope") != "planned"]


if __name__ == "__main__":  # python3 reconcile.py <snapshots folder> <state file to write>
    from feedkit import CATALOGUE
    built = replay(Path(sys.argv[1]), {s["label"]["en"]: s["id"] for s in CATALOGUE["sources"] if s["group"] == "power"})
    built.pop("everEnded", None)
    Path(sys.argv[2]).write_text(json.dumps(built, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"rebuilt state: {len(built.get('incidents', {}))} open outages, {len(built.get('ended', []))} recently ended")
