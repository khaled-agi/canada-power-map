"""One Atom feed per province or territory, so people can follow larger outages in any feed reader
without an account, a server or this site being open.

Usage: feeds.py <folder with the new live.json> <folder with the previous feeds/entries.json>
An entry is made once, when an outage of at least MIN customers first shows up, or grows to that
size. It is updated when the utility stops listing it, which is likely restoration, not proof."""
import datetime as dt, json, sys
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

from feedkit import CATALOGUE

MIN, KEEP_DAYS, MOST = 100, 7, 60
SITE = "https://khaled-agi.github.io/canada-power-map/"
RAW = "https://raw.githubusercontent.com/khaled-agi/canada-power-map/live/feeds/"
NAMES = {"BC": "British Columbia", "AB": "Alberta", "SK": "Saskatchewan", "MB": "Manitoba", "ON": "Ontario", "QC": "Quebec", "NB": "New Brunswick",
         "NS": "Nova Scotia", "PE": "Prince Edward Island", "NL": "Newfoundland and Labrador", "YT": "Yukon", "NT": "Northwest Territories", "NU": "Nunavut"}


def about(n: int) -> str:
    return f"{round(n, -2):,}" if n >= 1000 else f"{round(n, -1):,}"


def update(live: dict, known: dict) -> dict:
    """{outage id: entry} after this reading. Entries for outages whose feed failed don't change."""
    now, out = live["updated"], {}
    limit = (dt.datetime.fromisoformat(now.replace("Z", "+00:00")) - dt.timedelta(days=KEEP_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = {r[10]["id"]: r for r in live["outages"]}
    ended = {r["id"]: r for r in live["restored"]}
    for key, e in known.items():
        if e["updated"] < limit:
            continue
        if key in ended and not e.get("over"):
            e = {**e, "over": True, "updated": now}
        out[key] = e
    for key, r in rows.items():
        more = r[10]
        if more["state"] != "active" or r[2] < MIN or key in out or more.get("sharedWith"):
            continue
        source = live["sources"][r[9]]
        out[key] = {"province": r[7], "place": r[8], "customers": r[2], "utility": source["name"], "map": source["map"], "region": bool(more.get("n")),
                    "lon": r[0], "lat": r[1], "start": r[3], "eta": r[4], "published": now, "updated": now}
    return out


def atom(code: str, entries: dict, updated: str) -> str:
    mine = sorted(((k, e) for k, e in entries.items() if e["province"] == code), key=lambda p: p[1]["updated"], reverse=True)[:MOST]
    covered = any(code in s["provinces"] and s["group"] == "power" and s.get("scope") != "planned" for s in CATALOGUE["sources"])
    note = "" if covered else " No source of current outages covers this territory yet, so an empty feed says nothing about conditions."
    parts = ['<?xml version="1.0" encoding="utf-8"?>', '<feed xmlns="http://www.w3.org/2005/Atom">', f"<title>Power outages: {escape(NAMES[code])}</title>",
             f"<subtitle>Outages of {MIN} customers or more, as listed by utilities. Not an emergency warning service.{note}</subtitle>",
             f"<id>{RAW}{code}.xml</id>", f'<link rel="self" href="{RAW}{code}.xml"/>', f'<link href="{SITE}report.html?region={code}"/>', f"<updated>{updated}</updated>",
             "<author><name>Canada Power Map</name></author>"]
    for key, e in mine:
        where = e["place"] or f"{e['lat']:.2f}, {e['lon']:.2f}"
        title = f"{'No longer listed: ' if e.get('over') else ''}about {about(e['customers'])} customers without power, {where}, {code}"
        body = [f"Reported by {e['utility']}." + (" This is a total for the region." if e["region"] else "")]
        if e["start"]: body.append(f"Began {e['start'].replace('T', ' ').replace('Z', ' UTC')}.")
        if e["eta"] and not e.get("over"): body.append(f"Utility-estimated restoration: {e['eta'].replace('T', ' ').replace('Z', ' UTC')}. Estimates change.")
        if e.get("over"): body.append("The utility stopped listing it: power is likely back, but this isn't confirmed.")
        link = f"{SITE}?show=outages&in={code.lower()}&map=30/{e['lat']:.3f}/{e['lon']:.3f}"
        parts += ["<entry>", f"<title>{escape(title[0].upper() + title[1:])}</title>", f"<id>tag:khaled-agi.github.io,2026:outage/{escape(key)}</id>", f"<link href={quoteattr(link)}/>",
                  f"<published>{e['published']}</published>", f"<updated>{e['updated']}</updated>", f"<summary>{escape(' '.join(body))}</summary>", "</entry>"]
    return "\n".join([*parts, "</feed>", ""])


def main() -> None:
    folder, before = Path(sys.argv[1]), Path(sys.argv[2]) / "feeds" / "entries.json"
    live = json.loads((folder / "live.json").read_text(encoding="utf-8"))
    entries = update(live, json.loads(before.read_text(encoding="utf-8")) if before.exists() else {})
    target = folder / "feeds"
    target.mkdir(exist_ok=True)
    (target / "entries.json").write_text(json.dumps(entries, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    for code in NAMES:
        (target / f"{code}.xml").write_text(atom(code, entries, live["updated"]), encoding="utf-8")
    print(f"feeds: {len(entries)} entries")


if __name__ == "__main__":
    main()
