"""Collect live grid events across Canada: current outages and planned interruptions.

Hydro-Québec publishes its outages as open data (CC BY-NC 4.0). Every other utility here is
read the way its own public outage map reads it, with plain requests: these feeds are public
but undocumented, and the data belongs to each utility. A utility whose feed fails is marked
"ok": false and the rest carry on.

Usage: live.py [output file] [folder with the previous live.json and state.json]
With a previous folder, outages are followed from one run to the next (see reconcile.py) and
state.json is written beside the output. Without one, every outage is seen for the first time.

Writes web/public/data/live.json (or the first argument):
  updated    ISO time this file was made
  sources    [{id, name, province, map, licence, ok, outages, planned, health}]
             health keeps the time we read the utility apart from the time of its data
  outages    [lon, lat, customers, start, estimated restoration, status, cause, province, place, source, more]
  areas      outage areas: [[lon0, lat0, dlon1, dlat1, …] in 1/10000 degree, …]
  planned    [lon, lat, customers, start, end, cause, province, place, source, more], not yet over
  restored   [{id, utility, lon, lat, …}] outages that ended in the last few hours, and how we know
  trend      one total an hour for two days, then every six hours for two weeks, with a mark for which utilities it covers
  totals     customers and outages by state and province, computed once here
Times are UTC, "YYYY-MM-DDTHH:MMZ", empty when unknown. customers is 0 when not given, and
`more` says so: {id, state, why, first, last, late, unknown, atMost, n, history, sharedWith}; n is how many outages a region total stands for.
status is new, assigned, enRoute or working (or empty); cause is equipment, weather, accident,
vegetation, animal, maintenance, other or unknown. place is the utility's own name for where it
is, when it gives one. source indexes sources.
"""

from __future__ import annotations

import gzip
import hashlib
import io
import json
import math
import re
import sys
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import reconcile
from feedkit import CATALOGUE, SOURCES, FeedError, SchemaError, curl, describe, inside, newest, parse_time, record

ROOT = Path(__file__).resolve().parent.parent
UTC = timezone.utc
NOW = datetime.now(UTC)
ZONES = {
    "BC": "America/Vancouver", "AB": "America/Edmonton", "SK": "America/Regina", "MB": "America/Winnipeg",
    "ON": "America/Toronto", "QC": "America/Toronto", "NB": "America/Moncton", "NS": "America/Halifax",
    "PE": "America/Halifax", "NL": "America/St_Johns", "YT": "America/Whitehorse", "NT": "America/Yellowknife", "NU": "America/Iqaluit",
}


class Feed:
    """One utility's events, gathered by its collector."""

    def __init__(self, uid: str):
        source = SOURCES[uid]
        self.id, self.name, self.province, self.map = uid, source["label"]["en"], source["provinces"][0], source["page"]
        self.licence = source["licence"]["en"]
        self.floor = source.get("floor")  # the number a utility publishes for "fewer than"
        self.scope = source.get("scope", "outages_and_planned")
        self.outages: list[dict] = []
        self.planned: list[dict] = []
        self.areas: list[list[int]] = []
        self.notes: list[str] = []
        self.times: list[str] = []  # any time the utility gives for its data as a whole
        self.rejected = 0
        self.complete = True  # False when part of the feed couldn't be read
        self.planned_ok = True
        self.published: dict | None = None  # the utility's own totals, to check ours against

    def note(self, text: str) -> None:
        if text not in self.notes:
            self.notes.append(text)

    def size(self, customers) -> tuple[int | None, bool]:
        """(customers, whether that is only a ceiling). None when the utility doesn't say."""
        masked = False
        if isinstance(customers, dict):  # Kubra: {"val": 4, "masked": true}
            masked, customers = bool(customers.get("masked")), customers.get("val")
        if customers is None or customers == "":
            return None, False
        try:
            n = int(float(customers))
        except (TypeError, ValueError):
            return None, False
        if not 0 <= n <= 5_000_000:
            return None, False
        return n, masked or (self.floor is not None and n == self.floor)

    def place_at(self, lon, lat) -> tuple[float, float] | None:
        try:
            lon, lat = round(float(lon), 4), round(float(lat), 4)
        except (TypeError, ValueError):
            self.rejected += 1
            return None
        if not inside(lon, lat, self.province):
            self.rejected += 1
            return None
        return lon, lat

    def outage(self, lon, lat, customers, start="", eta="", status="", cause="unknown", place="", native="", restored=False, count=None):
        at = self.place_at(lon, lat)
        if not at:
            return
        n, masked = self.size(customers)
        begun, due = parse_time(start), parse_time(eta)
        if begun and begun > NOW + timedelta(minutes=10):
            self.note("future-start")  # an outage under way can't start later: don't show the time
            start, begun = "", None
        if begun and due and due < begun:
            self.note("estimate-before-start")
            eta = ""
        self.outages.append({"lon": at[0], "lat": at[1], "customers": n, "masked": masked, "start": start, "eta": eta,
                             "status": status, "cause": cause, "province": self.province, "place": tidy(place),
                             "native": str(native or ""), "restored": bool(restored), "count": count})

    def plan(self, lon, lat, customers, start="", end="", cause="maintenance", place="", native=""):
        at = self.place_at(lon, lat)
        if not at:
            return
        if end and end < stamp(NOW):
            return  # already over
        if not end and start and start > stamp(NOW + timedelta(days=14)):
            return
        n, masked = self.size(customers)
        self.planned.append({"lon": at[0], "lat": at[1], "customers": n, "masked": masked, "start": start, "eta": end,
                             "cause": cause, "province": self.province, "place": tidy(place), "native": str(native or "")})

    def area(self, ring) -> None:
        """A polygon ring of (lon, lat) pairs → deltas in 1/10000 degree."""
        out, last = [], None
        for lon, lat in ring:
            p = (round(lon * 10000), round(lat * 10000))
            if last is None:
                out += list(p)
            elif p != last:
                out += [p[0] - last[0], p[1] - last[1]]
            last = p
        if len(out) >= 6:
            self.areas.append(out)


# --- Fetching and parsing helpers ---------------------------------------------------------

def get(url: str, *args: str) -> bytes:
    body = curl(url, *args)
    return gzip.decompress(body) if body[:2] == b"\x1f\x8b" else body


def get_json(url: str, *args: str):
    return json.loads(get(url, *args))


def listed(data, *path) -> list:
    """The list at a path in a reply. A reply without it is an error, never "no outages"."""
    for key in path:
        if not isinstance(data, dict) or key not in data:
            raise SchemaError(f"reply has no {key!r}" + (f" ({str(data.get('error'))[:80]})" if isinstance(data, dict) and data.get("error") else ""))
        data = data[key]
    if not isinstance(data, list):
        raise SchemaError(f"{'.'.join(map(str, path)) or 'reply'} is not a list")
    return data


def arcgis(layer: str) -> list[dict]:
    """Every feature of a layer. ArcGIS reports errors with HTTP 200 and cuts long lists short."""
    out: list[dict] = []
    while True:
        query = "query?where=1%3D1&outFields=*&returnGeometry=true&outSR=4326&f=geojson" + (f"&resultOffset={len(out)}" if out else "")
        data = get_json(f"{layer}/{query}")
        page = listed(data, "features")
        out += page
        more = data.get("exceededTransferLimit") or (data.get("properties") or {}).get("exceededTransferLimit")
        if not more:
            return out
        if not page or len(out) > 100_000:
            raise FeedError("incomplete", "the layer was cut short")


ID_FIELD = re.compile(r"^(utility)?(outage|incident|case|event|inc)_?(id|num|number|no|nbr)$", re.I)


def native_id(p: dict, *preferred: str) -> str:
    """The utility's own number for an outage, when it gives one. Row numbers (OBJECTID and the
    like) are left out: they change each time the layer is rebuilt."""
    for key in preferred:
        if p.get(key) not in (None, "", 0):
            return str(p[key])
    return next((str(v) for k, v in p.items() if ID_FIELD.match(str(k)) and v not in (None, "", 0)), "")


def is_planned(text) -> bool:
    """"Planned work" but not "Unplanned outage" or "non-planned"."""
    return bool(re.search(r"(?<!un)(?<!un-)(?<!non-)(?<!non )(?<!not )\bplanned|\bscheduled", str(text or ""), re.I)) and \
        not re.search(r"\bun-?planned|\bun-?scheduled|\bnon-?planned|\bnot planned", str(text or ""), re.I)


def tidy(place) -> str:
    """A utility's own name for the place, title-cased if it shouts, else empty."""
    text = re.sub(r"\s+", " ", str(place or "")).strip(" ,")
    if text.isupper():
        text = re.sub(r"\bMc(\w)", lambda m: "Mc" + m.group(1).upper(), text.title()).replace("'S ", "'s ")
        text = re.sub(r"'S$", "'s", text)
    return text


def stamp(when: datetime | None) -> str:
    return when.astimezone(UTC).strftime("%Y-%m-%dT%H:%MZ") if when else ""


def from_ms(ms, wall: str | None = None) -> str:
    """Epoch milliseconds → UTC stamp. wall names a province whose utility stores its local
    clock time as if it were UTC."""
    if not isinstance(ms, (int, float)) or not ms:
        return ""
    when = datetime.fromtimestamp(ms / 1000, UTC)
    return stamp(when.replace(tzinfo=ZoneInfo(ZONES[wall])) if wall else when)


def from_iso(text, province: str | None = None, naive: str = "local") -> str:
    """ISO text → UTC stamp. Without an offset it's the utility's local time, or UTC for the
    utilities known to publish UTC without saying so (naive="utc")."""
    if not text:
        return ""
    try:
        when = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return ""
    if when.tzinfo is None:
        when = when.replace(tzinfo=UTC if naive == "utc" else ZoneInfo(ZONES[province or "ON"]))
    return stamp(when)


def from_local(text: str, fmt: str, province: str) -> str:
    try:
        return stamp(datetime.strptime(text.strip(), fmt).replace(tzinfo=ZoneInfo(ZONES[province])))
    except (ValueError, AttributeError):
        return ""


def cause_of(text) -> str:
    t = re.sub(r"\b(un|non)-?(planned|scheduled)\b", " ", str(text or "").lower())
    rules = [
        ("maintenance", ("planned", "maintenance", "upgrade", "scheduled", "improvement", "construction",
                         "high load", "system work")),
        ("unknown", ("investigat", "unknown", "pending", "undetermined", "to be determined", "not yet")),
        ("weather", ("weather", "wind", "storm", "snow", "ice", "lightning", "rain", "freezing")),
        ("vegetation", ("tree", "vegetation", "branch", "limb")),
        ("animal", ("animal", "bird", "squirrel", "raccoon", "wildlife")),
        ("accident", ("vehicle", "accident", "damage", "car ", "third party", "contact", "dig", "fire", "vandal")),
        ("equipment", ("equipment", "failure", "wire", "transformer", "cable", "fuse", "circuit", "pole",
                       "insulator", "switch", "breaker", "conductor", "fault", "loss of supply", "overload")),
    ]
    for key, words in rules:
        if any(w in t for w in words):
            return key
    return "other" if t.strip() else "unknown"


def is_restored(text) -> bool:
    """The utility itself says power is back."""
    return bool(re.match(r"\s*(power |service )?(fully )?(restored|resolved|completed?)\b", str(text or ""), re.I))


def status_of(text) -> str:
    t = str(text or "").lower()
    if any(w in t for w in ("on site", "onsite", "on-site", "working", "at work", "repair", "restoring")):
        return "working"
    if any(w in t for w in ("en route", "enroute", "on their way", "on the way", "dispatched")):
        return "enRoute"
    if "assigned" in t and "not" not in t and "no crew" not in t:
        return "assigned"
    if any(w in t for w in ("no crew", "not yet", "new", "investigat", "unassigned", "pending")):
        return "new"
    return ""


def centre(geometry: dict) -> tuple[float, float] | tuple[None, None]:
    """A representative point: the mean of a geometry's coordinates."""
    xs, ys = [], []

    def walk(c):
        if c and isinstance(c[0], (int, float)):
            xs.append(c[0]); ys.append(c[1])
        else:
            for x in c or []:
                walk(x)
    walk((geometry or {}).get("coordinates"))
    return (sum(xs) / len(xs), sum(ys) / len(ys)) if xs else (None, None)


def rings(geometry: dict) -> list:
    g = geometry or {}
    if g.get("type") == "Polygon":
        return g["coordinates"][:1]
    if g.get("type") == "MultiPolygon":
        return [p[0] for p in g["coordinates"]]
    return []


def count(text) -> int | None:
    """A number in some text, or None when there isn't one: "not given" isn't zero."""
    return number(text) if re.search(r"\d", str(text if text is not None else "")) else None


def number(text) -> int:
    m = re.search(r"\d[\d,]*", str(text or ""))
    return int(m.group().replace(",", "")) if m else 0


# --- Québec: Hydro-Québec open data -------------------------------------------------------

HQ = "https://pannes.hydroquebec.com/pannes/donnees/v3_0/"
HQ_CAUSES = {
    **{c: "equipment" for c in (11, 12, 13, 14, 15, 58, 70, 72, 73, 74, 79)},
    **{c: "weather" for c in (21, 22, 24, 25, 26)},
    **{c: "accident" for c in (31, 32, 33, 34, 41, 42, 43, 44, 54, 55, 56, 57)},
    51: "vegetation", 52: "animal", 53: "animal",
}
HQ_STATUS = {"A": "assigned", "L": "working", "R": "enRoute", "N": "new"}


def hq_version_time(version) -> str:
    """Info-pannes names each release by its time, YYYYMMDDHHMMSS in Quebec time."""
    text = re.sub(r"\D", "", str(version))
    return from_local(text[:12], "%Y%m%d%H%M", "QC") if len(text) in (12, 14) else ""


@contextmanager
def planned_part(f: Feed):
    """Planned work is read separately: if it fails, the outages already read still count."""
    try:
        yield
    except Exception as error:
        f.planned_ok = False
        f.note("planned-missing")
        print(f"{f.name}, planned work failed: {describe(error)}", file=sys.stderr)


def hydro_quebec(f: Feed) -> None:
    def local(s: str) -> str:
        return from_local(s[:16], "%Y-%m-%d %H:%M", "QC") if s else ""

    def point(text: str):
        return json.loads(text)

    version = json.loads(get(HQ + "bisversion.json"))
    f.times.append(hq_version_time(version))
    for row in listed(get_json(f"{HQ}bismarkers{version}.json"), "pannes"):
        lon, lat = point(row[4])
        code = row[7] if len(row) > 7 else ""
        try:
            why = HQ_CAUSES.get(int(code), "other")
        except ValueError:
            why = "other" if code else "unknown"
        f.outage(lon, lat, row[0], local(row[1]), local(row[2]), HQ_STATUS.get(row[5], ""), why)
    try:
        kmz = zipfile.ZipFile(io.BytesIO(get(f"{HQ}bispoly{version}.kmz")))
        kml = kmz.read(kmz.namelist()[0]).decode()
        for coords in re.findall(r"<coordinates>(.*?)</coordinates>", kml, re.S):
            f.area([tuple(map(float, t.split(",")[:2])) for t in coords.split()])
    except (FeedError, zipfile.BadZipFile, KeyError, ValueError):
        f.note("areas-missing")
    with planned_part(f):
        aip = json.loads(get(HQ + "aipversion.json"))
        for row in listed(get_json(f"{HQ}aipmarkers{aip}.json")):
            # The latest of planned, actual, postponed or shifted times wins.
            windows = [(row[i], row[i + 1]) for i in (8, 6, 4, 2) if row[i]]
            if windows:
                lon, lat = point(row[15])
                f.plan(lon, lat, row[0], local(windows[0][0]), local(windows[0][1]))


# --- British Columbia ---------------------------------------------------------------------

def bc_hydro(f: Feed) -> None:
    for o in listed(get_json("https://www.bchydro.com/power-outages/app/outages-map-data.json")):
        f.times.append(from_ms(o.get("lastUpdated")))
        start, end = from_ms(o.get("dateOff")), from_ms(o.get("crewEtr") or o.get("dateOn"))
        if is_planned(o.get("cause")):
            f.plan(o["longitude"], o["latitude"], o.get("numCustomersOut"), start, end, place=o.get("municipality"), native=o.get("id"))
        else:
            f.outage(o["longitude"], o["latitude"], o.get("numCustomersOut"), start, end,
                     status_of(o.get("crewStatusDescription") or o.get("crewStatus")), cause_of(o.get("cause")),
                     o.get("municipality"), native=o.get("id"))
        poly = o.get("polygon") or []
        f.area(list(zip(poly[0::2], poly[1::2])))


def oms(host: str):
    """OMS outage maps (FortisBC and some Ontario utilities): one XML list of cases."""
    def collect(f: Feed) -> None:
        xml = get(f"{host}/Outages/Home/UpdatePushpin", "-X", "POST", "-d", "",
                  "-H", "X-Requested-With: XMLHttpRequest").decode()
        if not xml.strip() or re.search(r"<html|<!doctype", xml[:500], re.I):
            raise SchemaError("the outage list came back as a web page or empty")
        cases = re.findall(r"<OMSCASES>(.*?)</OMSCASES>", xml, re.S)
        if not cases:
            # An empty list is one empty element. Anything else is not "no outages".
            print(f"  {f.name}: empty list, reply was {' '.join(xml.split())[:160]!r}", file=sys.stderr)
            if not re.fullmatch(r"\s*(<\?xml[^>]*\?>)?\s*(<(\w+)[^>]*/>|<(\w+)[^>]*>\s*</\4>)\s*", xml):
                raise SchemaError("the outage list has neither outages nor the shape of an empty list")
        else:
            print(f"  {f.name}: {len(cases)} cases in {re.sub(r'<OMSCASES>.*', '', ' '.join(xml.split()))[:160]!r}, fields {', '.join(re.findall(r'<(\w+)>', cases[0]))}", file=sys.stderr)
        for case in cases:
            v = dict(re.findall(r"<(\w+)>(.*?)</\1>", case, re.S))
            start = from_local(v.get("OUTTIME", ""), "%Y-%m-%d %I:%M %p", f.province)
            end = from_local(v.get("RESTORETIM", ""), "%Y-%m-%d %I:%M %p", f.province)
            lon, lat = v.get("AVGLONG"), v.get("AVGLAT")
            if v.get("PLANNED") == "1":
                f.plan(lon, lat, count(v.get("CURCUST")), start, end, native=native_id(v))
            else:
                f.outage(lon, lat, count(v.get("CURCUST")), start, end, "", cause_of(v.get("DESC_CAUSE")), native=native_id(v),
                         restored=any(is_restored(v.get(k)) for k in ("CASESTAT", "WORKSTAT", "TYPE")))
    return collect


# --- Alberta ------------------------------------------------------------------------------

def enmax(f: Feed) -> None:
    for o in listed(get_json("https://powerservices.enmax.com/api/outage?type=Current")):
        start = from_iso(o.get("outageStart"), "AB")
        end = from_iso(o.get("estimatedRestoration"), "AB")
        if str(o.get("outageType", "")).lower() == "planned":
            f.plan(o.get("longitude"), o.get("latitude"), o.get("customersAffected"), start, end, native=native_id(o))
        else:
            f.outage(o.get("longitude"), o.get("latitude"), o.get("customersAffected"), start, end,
                     status_of(o.get("status")), cause_of(o.get("outageCause")), native=native_id(o), restored=is_restored(o.get("status")))


def fortis_alberta(f: Feed) -> None:
    box = "north=61&south=48&east=-109&west=-121"
    base = "https://fortisalberta.azure-api.net/outages"

    def window(p: dict) -> dict:
        return (p.get("Schedule") or [{}])[0]

    def planned(p: dict, lon, lat) -> None:
        # Schedules are in local time; OutageStart and EstimatedRestore are UTC without saying so.
        w = window(p)
        f.plan(lon, lat, p.get("CustomersAffected"),
               from_iso(w.get("Start"), "AB") or from_iso(p.get("OutageStart"), "AB", "utc"),
               from_iso(w.get("End"), "AB") or from_iso(p.get("EstimatedRestore"), "AB", "utc"), native=native_id(p))

    for feature in listed(get_json(f"{base}/markers?{box}"), "features"):
        p = feature["properties"]
        lon, lat = feature["geometry"]["coordinates"][:2]
        if p.get("IsPlanned"):
            planned(p, lon, lat)
        else:
            f.outage(lon, lat, p.get("CustomersAffected"), from_iso(p.get("OutageStart"), "AB", "utc"),
                     from_iso(p.get("EstimatedRestore"), "AB", "utc"), status_of(p.get("Status")), cause_of(p.get("Reason")),
                     native=native_id(p), restored=is_restored(p.get("Status")))
    for feature in listed(get_json(f"{base}/areas?{box}"), "features"):
        for ring in rings(feature.get("geometry")):
            f.area(ring)
    with planned_part(f):
        for feature in listed(get_json(f"{base}/planned/markers?{box}"), "features"):
            planned(feature["properties"], *feature["geometry"]["coordinates"][:2])


def epcor(f: Feed) -> None:
    layer = "https://services6.arcgis.com/Ji2rusuWXDFSqNsP/ArcGIS/rest/services/ocps_prod_av/FeatureServer/0"
    for feature in arcgis(layer):
        p = feature["properties"]
        lon, lat = centre(feature.get("geometry"))
        f.outage(lon, lat, count(p.get("affcusts")), from_iso(p.get("faulted"), "AB"),
                 from_iso(p.get("estresto"), "AB"), "", cause_of(p.get("cause")),
                 str(p.get("nbhoods") or "").split(",")[0], native=native_id(p))
        for ring in rings(feature.get("geometry")):
            f.area(ring)


# --- Saskatchewan and Manitoba ------------------------------------------------------------

MONTH_DAY_TIME = r"(\w{3} \d{1,2}) at (\d{1,2}:\d{2} [AP]M)"


def sask_when(day: str, time: str) -> str:
    """'Dec 16', '10:00 AM' → UTC, picking the year that puts it nearest now."""
    local = datetime.now(ZoneInfo(ZONES["SK"]))
    best = None
    for year in (local.year - 1, local.year, local.year + 1):
        try:
            when = datetime.strptime(f"{day} {year} {time}", "%b %d %Y %I:%M %p").replace(tzinfo=ZoneInfo(ZONES["SK"]))
        except ValueError:
            return ""
        if best is None or abs(when - local) < abs(best - local):
            best = when
    return stamp(best)


def saskpower(f: Feed) -> None:
    # Outages are reported by service region; place each at its region's middle.
    kml = get("https://www.saskpower.com/api/sitecore/Content/GetOutageKmlFile").decode()
    middles = {}
    for name, body in re.findall(r"<Placemark>.*?<name>(.*?)</name>(.*?)</Placemark>", kml, re.S):
        pts = [tuple(map(float, t.split(",")[:2])) for c in re.findall(r"<coordinates>(.*?)</coordinates>", body, re.S)
               for t in c.split()]
        if pts:
            middles[name.strip().lower()] = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
    for o in listed(get_json("https://www.saskpower.com/api/sitecore/Content/GetOutageJsonFile"), "Outages"):
        lon, lat = middles.get(str(o.get("Region", "")).strip().lower(), (None, None))
        alerts = o.get("Alerts") or []
        text = alerts[0].get("Message", "") if alerts else ""
        everything = " ".join(a.get("Message", "") for a in alerts)
        said = re.search(r"customers affected: (\d[\d,]*)", everything, re.I)
        customers = number(said.group(1)) if said else None
        windows = re.findall(MONTH_DAY_TIME + r" until " + MONTH_DAY_TIME, text) or \
            re.findall(MONTH_DAY_TIME + r" until " + MONTH_DAY_TIME, everything)
        reason = re.search(r"reason: ([^.]+)", everything, re.I)
        if str(o.get("Planned", "")).lower() == "planned":
            if windows:
                d0, t0, d1, t1 = windows[-1]  # the newest alert's last window: a rescheduled time wins
                f.plan(lon, lat, customers, sask_when(d0, t0), sask_when(d1, t1), place=o.get("Region"))
        else:
            created = alerts[-1].get("CreateDate", "") if alerts else ""
            m = re.match(r"(\w{3} \d{1,2}) (\d{1,2}:\d{2})", created)
            start = ""
            if m:
                start = sask_when(m.group(1), datetime.strptime(m.group(2), "%H:%M").strftime("%I:%M %p"))
            f.outage(lon, lat, customers, start, "", "", cause_of(reason.group(1) if reason else text), o.get("Region"))


def manitoba_hydro(f: Feed) -> None:
    page = "https://account.hydro.mb.ca/Portal/OuterOutage.aspx"
    jar = ROOT / "pipeline" / ".cache" / "mb.cookies"
    jar.parent.mkdir(parents=True, exist_ok=True)
    html = get(page, "-c", str(jar)).decode()
    token = re.search(r'id="hdnCSRFToken"[^>]*value="([^"]+)"', html).group(1)
    seen = set()
    for planned in (0, 1):
        body = json.dumps({"Zipcode": "", "IsPlannedOutage": planned, "timeOffsetMinutes": 0})
        raw = get(f"{page}/loadLatLongOuterOutage", "-b", str(jar), "-X", "POST", "-d", body,
                  "-H", "Content-Type: application/json; charset=utf-8", "-H", "Accept: application/json",
                  "-H", f"csrftoken: {token}", "-H", "isajax: 1", "-H", "X-Requested-With: XMLHttpRequest")
        data = json.loads(json.loads(raw)["d"])
        if not isinstance(data, dict):
            raise SchemaError("Manitoba Hydro's reply isn't the usual set of tables")
        if "Table1" not in data:
            f.note("planned-missing" if planned else "current-list-missing")
        for o in data.get("Table1") or []:
            key = o.get("UtilityOutageId") or o.get("Outageid")
            if key in seen:
                continue
            seen.add(key)
            # The request asks for a zero offset, so the times come back in UTC: read as local
            # time, every planned job would start between 3 and 9 pm.
            start = from_iso(o.get("OutagedateDB"), "MB", "utc")
            end = from_iso(o.get("RestorationdateDB"), "MB", "utc")
            lon, lat = o.get("OutageLongitude"), o.get("OutageLatitude")
            if planned or is_planned(o.get("Title")):
                f.plan(lon, lat, o.get("CustomerAffected"), start, end, place=o.get("CityName"), native=key)
            else:
                f.outage(lon, lat, o.get("CustomerAffected"), start, end, status_of(o.get("STATUS")),
                         cause_of(o.get("OutageReportInfo") or o.get("Title")), o.get("CityName"),
                         native=key, restored=is_restored(o.get("STATUS")))
    jar.unlink(missing_ok=True)


# --- Kubra storm centres (Hydro One, Toronto Hydro, Hydro Ottawa, Nova Scotia Power) ------

def decode_point(encoded: str) -> tuple[float, float]:
    """The first point of a Google encoded polyline → (lon, lat)."""
    values, shift, result = [], 0, 0
    for ch in encoded:
        b = ord(ch) - 63
        result |= (b & 0x1F) << shift
        shift += 5
        if b < 0x20:
            values.append(~(result >> 1) if result & 1 else result >> 1)
            shift = result = 0
            if len(values) == 2:
                break
    return values[1] / 1e5, values[0] / 1e5


def quadkeys(box: tuple[float, float, float, float], zoom: int) -> list[str]:
    """Quadkeys of the map tiles covering (west, south, east, north) at a zoom."""
    def tile(lon, lat):
        n = 2 ** zoom
        r = math.radians(max(-85, min(85, lat)))
        return (min(n - 1, int((lon + 180) / 360 * n)),
                min(n - 1, int((1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n)))
    (x0, y0), (x1, y1) = tile(box[0], box[3]), tile(box[2], box[1])
    out = []
    for x in range(x0, x1 + 1):
        for y in range(y0, y1 + 1):
            out.append("".join(str(((x >> i) & 1) + 2 * ((y >> i) & 1)) for i in range(zoom - 1, -1, -1)))
    return out


CRAWL_SECONDS = 120


def crawl(f: Feed, start: list[str], tile_url, max_zoom: int = 12, budget: int = 600) -> list[dict]:
    """Fetch tiles, opening clusters a zoom level at a time until each outage stands alone.

    A tile that doesn't exist (403 or 404) is an empty part of the map. Any other failure is
    not: if more than a few tiles fail, or none could be read at all because of failures, the
    feed is reported as failed rather than empty. If the tile budget or time runs out, clusters
    whose tiles weren't opened are kept as they are and the feed is marked incomplete."""
    deadline = time.monotonic() + CRAWL_SECONDS

    def fetch(qk: str):
        try:
            return qk, json.loads(get(tile_url(qk))), "read"
        except FeedError as error:
            return qk, None, "none" if error.status in (403, 404) else "failed"
        except ValueError:
            return qk, None, "odd"
    items, clusters, queue, spent, fetched = {}, {}, list(dict.fromkeys(start)), 0, set()
    outcome = {"read": 0, "none": 0, "failed": 0, "odd": 0}
    with ThreadPoolExecutor(8) as pool:
        while queue:
            room = max(0, budget - spent) if time.monotonic() < deadline else 0
            batch, queue = queue[:room], queue[room:]
            if not batch:
                f.complete = False
                f.note("cut-short")
                break
            spent += len(batch)
            fetched.update(batch)
            following = []
            for qk, tile, how in pool.map(fetch, batch):
                outcome[how] += 1
                for item in (tile or {}).get("file_data", []):
                    if (item.get("desc") or {}).get("cluster") and len(qk) < max_zoom:
                        following += [qk + d for d in "0123"]
                        clusters.setdefault(qk, []).append(item)
                    else:
                        items.setdefault(tile_key(item), item)
            queue = list(dict.fromkeys(following + queue))
    if outcome["failed"] > max(2, 0.1 * (outcome["read"] + outcome["failed"])):
        raise FeedError("incomplete", f"{outcome['failed']} of {spent} map tiles could not be read")
    if outcome["failed"]:
        f.complete = False
        f.note("cut-short")
    if outcome["odd"] and not outcome["read"]:
        raise SchemaError("map tiles are not in the usual format")
    for qk, found in clusters.items():  # out of budget: clusters never opened stand for their outages
        if not any(qk + d in fetched for d in "0123"):
            for item in found:
                items.setdefault(tile_key(item), item)
    return list(items.values())


def tile_key(item: dict):
    """The same outage appears on tiles at several zooms: its number, else its exact point."""
    d = item.get("desc") or {}
    return d.get("inc_id") or ((item.get("geom") or {}).get("p") or [item.get("id")])[0]


def published_totals(data) -> dict | None:
    """A storm centre's own totals, wherever its summary file keeps them."""
    found: dict = {}

    def walk(v):
        if isinstance(v, dict):
            for k, x in v.items():
                n = x.get("val") if isinstance(x, dict) else x
                if k == "total_cust_a" and isinstance(n, (int, float)) and "customers" not in found:
                    found["customers"] = int(n)
                elif k == "total_outages" and isinstance(n, (int, float)) and "outages" not in found:
                    found["outages"] = int(n)
                elif k == "total_cust_s" and isinstance(n, (int, float)) and "served" not in found:
                    found["served"] = int(n)
                elif k == "date_generated" and isinstance(x, str) and "generated" not in found:
                    found["generated"] = x
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)
    walk(data)
    return found if "customers" in found or "outages" in found else None


def check_against(f: Feed, url: str) -> None:
    """Compare what was gathered with the utility's own totals. Failing to get the totals never
    fails the feed; totals that show outages we didn't find do."""
    try:
        f.published = published_totals(get_json(url))
    except (FeedError, ValueError):
        f.published = None
    if not f.published:
        f.note("no-cross-check")
        return
    if f.published.get("generated"):
        f.times.append(from_iso(f.published["generated"], f.province, "utc"))
    ours = sum(r["customers"] or 0 for r in f.outages)
    theirs = f.published.get("customers") or 0
    if theirs > 0 and not f.outages:
        raise FeedError("incomplete", f"the utility reports {theirs} customers out but none were found on its map")
    if ours < theirs * 0.7 and theirs - ours > 50:
        f.complete = False
        f.note("below-published-total")


def kubra_events(f: Feed, items: list[dict], planned: bool) -> None:
    for item in items:
        d = item.get("desc") or {}
        p = ((item.get("geom") or {}).get("p") or [None])[0]
        if not p:
            continue
        lon, lat = decode_point(p)
        customers = d.get("cust_a")
        en = lambda v: (v or {}).get("EN-US") if isinstance(v, dict) else v  # noqa: E731
        start = from_iso(d.get("start_time") or d.get("start_etr") or d.get("planned_start"), f.province)
        end = from_iso(d.get("etr") or d.get("end"), f.province)
        if planned:
            f.plan(lon, lat, customers, start, end, native=d.get("inc_id"))
        else:
            f.outage(lon, lat, customers, start, end, status_of(en(d.get("crew_status"))), cause_of(en(d.get("cause"))),
                     native=d.get("inc_id"))


# Where each province's customers are: a utility's map may allow a much wider view.
PROVINCE_BOX = {"ON": (-95.2, 41.6, -74.3, 56.9), "NS": (-66.6, 43.3, -59.6, 47.1)}


def kubra(stormcenter: str, view: str):
    base = f"https://kubra.io/stormcenter/api/v1/stormcenters/{stormcenter}/views/{view}/"

    def collect(f: Feed) -> None:
        state = get_json(base + "currentState?preview=false")
        cfg = get_json(f"{base}configuration/{state['stormcenterDeploymentId']}?preview=false")
        layers = []

        def walk(v):
            if isinstance(v, dict):
                if v.get("type") == "CLUSTER_LAYER_V2" and v.get("id"):
                    layers.append((v["id"], str(v.get("layerName", ""))))
                for x in v.values():
                    walk(x)
            elif isinstance(v, list):
                for x in v:
                    walk(x)
        walk(cfg)
        m = cfg["config"]["map"]
        a, b, c, d = m["allowedBBox"]  # lat, lon, lat, lon
        box = (min(b, d), min(a, c), max(b, d), max(a, c))
        limit = PROVINCE_BOX.get(f.province)
        if limit:
            box = (max(box[0], limit[0]), max(box[1], limit[1]), min(box[2], limit[2]), min(box[3], limit[3]))
        zoom = max(5, min(8, int(m.get("minZoom") or 6)))
        def gather(planned: bool) -> None:
            layer = next((i for i, n in layers if is_planned(n) == planned), None)
            template = state["data"].get("planned_outage_data" if planned else "cluster_interval_generation_data")
            if not layer or not template:
                if not planned:
                    raise SchemaError("the outage layer isn't in the map's settings")
                return

            def url(qk, t=template, layer=layer):
                return f"https://kubra.io/{t.replace('{qkh}', qk[-3:][::-1])}/public/{layer}/{qk}.json"
            kubra_events(f, crawl(f, quadkeys(box, zoom), url), planned)
        gather(False)
        totals = state["data"].get("interval_generation_data")
        if totals:
            check_against(f, f"https://kubra.io/{totals}/public/summary-1/data.json")
        with planned_part(f):
            gather(True)
    return collect


def ns_power(f: Feed) -> None:
    host = "https://outagemap.nspower.ca/resources/data/external/interval_generation_data"
    folder = get_json(f"{host}/metadata.json")["directory"]
    items = crawl(f, quadkeys((-66.6, 43.3, -59.6, 47.1), 7), lambda qk: f"{host}/{folder}/outages/{qk}.json")
    kubra_events(f, items, planned=False)
    check_against(f, f"{host}/{folder}/data.json")


# --- Ontario, Atlantic: ArcGIS feature services -------------------------------------------

def alectra(f: Feed) -> None:
    layer = "https://services8.arcgis.com/BiisLrqUuQvkdMCP/arcgis/rest/services/DEV_Outage_Layers/FeatureServer"
    for feature in arcgis(f"{layer}/1"):
        p = feature["properties"]
        if p.get("ShowOnMap") == 0:
            continue
        lon, lat = feature["geometry"]["coordinates"][:2]
        f.outage(lon, lat, p.get("CURCUST"), from_ms(p.get("OutageTime")), from_ms(p.get("EstRestoreTime")),
                 "", cause_of(p.get("OutageCausePublic")), native=native_id(p))
    for feature in arcgis(f"{layer}/2"):
        for ring in rings(feature.get("geometry")):
            f.area(ring)


def nb_power(f: Feed) -> None:
    from nb_regions import collect
    collect(f, get)


def maritime_electric(f: Feed) -> None:
    layer = "https://services.arcgis.com/IUHS0rm95L1JaTkq/arcgis/rest/services/PublicOutageRT_PROD/FeatureServer/2"
    seen = set()
    for feature in arcgis(layer):
        p = feature["properties"]
        if p.get("outage_id") in seen:
            continue
        seen.add(p.get("outage_id"))
        lon, lat = centre(feature.get("geometry"))
        # The layer keeps Island clock time as if it were UTC: read plainly, every estimate had
        # passed about four hours before it was published.
        eta = from_ms(p.get("calc_job_est_completion_date") or p.get("job_est_completion_date"), wall="PE")
        if is_planned(p.get("outage_type")):
            f.plan(lon, lat, p.get("customers_out"), "", eta, native=p.get("outage_id"))
        else:
            f.outage(lon, lat, p.get("customers_out"), "", eta, status_of(p.get("public_crew_status_desc")),
                     cause_of(p.get("public_job_cause_desc") or p.get("probable_cause")), native=p.get("outage_id"))


def community(areas) -> str:
    """'Twillingate,Twillingate (Bayview - Kettle Cove)' → 'Twillingate'; street lists → ''."""
    first = str(areas or "").split(",")[0]
    return "" if re.search(r"\bSt\b|\bAve\b|\bRd\b|-", first) else re.sub(r"\s*\(.*", "", first)


def newfoundland_power(f: Feed) -> None:
    layer = "https://services1.arcgis.com/X4jBywOcHsB7HKqU/arcgis/rest/services/Public_Outage_Map_Prod/FeatureServer"
    for feature in arcgis(f"{layer}/0"):
        p = feature["properties"]
        lon, lat = feature["geometry"]["coordinates"][:2]
        f.outage(lon, lat, p.get("CUSTOMER_COUNT"), from_ms(p.get("TIME_OUTAGE")), from_ms(p.get("TIME_RESTORED_EST")),
                 status_of(p.get("CREW_STATUS")), cause_of(p.get("CAUSE")), community(p.get("POLYGONS_AFFECTED")), native=native_id(p))
    with planned_part(f):
        for feature in arcgis(f"{layer}/1"):
            p = feature["properties"]
            lon, lat = feature["geometry"]["coordinates"][:2]
            f.plan(lon, lat, p.get("CUSTOMER_COUNT"), from_ms(p.get("TIME_BEGIN")), from_ms(p.get("TIME_END")),
                   place=community(p.get("POLYGONS_AFFECTED")), native=native_id(p))


def nl_hydro(f: Feed) -> None:
    for kind in ("C", "P"):
        for o in listed(get_json(f"https://my.nlhydro.com/outage/json/GetOutageSummery_{kind}.json")):
            text = o.get("OutageReportInfo") or ""
            # The count is often only in the text: "239 customers are affected".
            said = re.search(r"(\d[\d,]*) customers", text) or re.search(r"Addresses Affected: (\d+)", o.get("Area") or "")
            customers = o.get("CustomerAffected") or (number(said.group(1)) if said else None)
            start = from_iso(o.get("OutagedateDB"), "NL")
            end = from_iso(o.get("RestorationdateDB"), "NL")
            lon, lat = o.get("OutageLongitude"), o.get("OutageLatitude")
            if kind == "P":
                f.plan(lon, lat, customers, start, end, native=native_id(o))
            else:
                f.outage(lon, lat, customers, start, end, status_of(o.get("STATUS")), cause_of(o.get("Title")),
                         native=native_id(o), restored=is_restored(o.get("STATUS")))


# --- All together -------------------------------------------------------------------------

def yukon_plans(f: Feed) -> None:
    from northern_notices import collect
    collect(f, get, stamp, NOW)


COLLECTORS = {
    "hydro-quebec": hydro_quebec, "bc-hydro": bc_hydro, "fortisbc": oms("https://outages.fortisbc.com"), "enmax": enmax,
    "fortisalberta": fortis_alberta, "epcor": epcor, "saskpower": saskpower, "manitoba-hydro": manitoba_hydro,
    "hydro-one": kubra("b8d8094c-3809-49e5-bf8b-1ddd27f6e12d", "5c2283d7-eff9-4f7e-966b-3afd90d8a6b9"),
    "toronto-hydro": kubra("c3ecf8d4-47fb-4846-9070-70cb83d5368d", "b7626c3d-feea-40d6-ae65-944aa67ffeea"),
    "hydro-ottawa": kubra("75aa35eb-53c1-42e0-b705-d8abcf71334a", "671ab4e4-6e66-453f-9179-040b44c3f155"),
    "grandbridge": oms("https://outages.grandbridgeenergy.com"), "enova": oms("https://oms.enovapower.com"),
    "oakville-hydro": oms("https://www.oakvilleoutages.ca"),
    "milton-hydro": oms("https://outages.miltonhydro.com"), "innpower": oms("https://outage.innpower.ca"),
    "saskatoon": oms("https://outages.saskatoon.ca"),
    "alectra": alectra, "nb-power": nb_power, "ns-power": ns_power, "maritime-electric": maritime_electric,
    "newfoundland-power": newfoundland_power, "nl-hydro": nl_hydro, "yukon-energy": yukon_plans,
}


def run(uid: str, collect) -> tuple[Feed, dict | None]:
    """Read one utility: (what was gathered, None) or (nothing, why it failed)."""
    feed = Feed(uid)
    try:
        collect(feed)
        kept = len(feed.outages) + len(feed.planned)
        if feed.rejected and feed.rejected >= max(3, kept):
            raise SchemaError(f"{feed.rejected} of {feed.rejected + kept} records had no usable place in {feed.province}")
        if feed.rejected:
            feed.note("records-dropped")
        return feed, None
    except Exception as error:  # one utility's feed failing must not stop the rest
        reason = describe(error)
        print(f"{feed.name} failed: {reason}", file=sys.stderr)
        return Feed(uid), reason


def planned_id(uid: str, r: dict) -> str:
    seed = r["native"] or [r["lon"], r["lat"], r["start"]]
    return f"{uid}:p{hashlib.sha1(json.dumps([uid, seed, r['start']]).encode()).hexdigest()[:9]}"


def outage_row(r: dict, index: int) -> list:
    more = {"id": r["id"], "state": r["state"], "first": r["first"], "last": r["last"]}
    if r.get("why"):
        more["why"] = r["why"]
    due = parse_time(r["eta"])
    if due and due < NOW:
        more["late"] = 1
    if r["customers"] is None:
        more["unknown"] = 1
    if r.get("masked"):
        more["atMost"] = 1
    if r.get("count"):
        more["n"] = r["count"]  # a region total: this many outages, not one
    if r.get("sharedWith"):
        more["sharedWith"] = r["sharedWith"]
    if len(r["history"]) > 1:
        more["history"] = r["history"]
    return [r["lon"], r["lat"], r["customers"] or 0, r["start"], r["eta"], r["status"] or "", r["cause"] or "unknown",
            r["province"], r["place"] or "", index, more]


def planned_row(r: dict, index: int) -> list:
    more = {"id": r["id"], "state": "planned"}
    if r["customers"] is None:
        more["unknown"] = 1
    if r.get("masked"):
        more["atMost"] = 1
    if r.get("why"):
        more["why"] = r["why"]
    return [r["lon"], r["lat"], r["customers"] or 0, r["start"], r["eta"], r["cause"], r["province"], r["place"] or "", index, more]


def build(results: list[tuple[Feed, dict | None]], state: dict, now: datetime) -> tuple[dict, dict]:
    """(live.json, the next state) from what each utility returned and what was known before."""
    before = state.get("health", {})
    following = reconcile.reconcile(state, [{"id": f.id, "ok": error is None, "complete": f.complete, "outages": f.outages, "asOf": max(f.times, default="")}
                                            for f, error in results if f.scope != "planned"], now)
    out: dict = {"schema": 2, "updated": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "sources": [], "outages": [], "areas": [], "planned": []}
    health, planned_state = {}, {}
    open_now = sorted(following["incidents"].values(), key=lambda r: r["id"])
    for i, (feed, error) in enumerate(results):
        info = following["feeds"].get(feed.id, {})
        old = before.get(feed.id, {})
        planned = {planned_id(feed.id, r): r for r in feed.planned}
        if error or not feed.planned_ok:  # keep work already announced that isn't over
            for key, r in state.get("planned", {}).get(feed.id, {}).items():
                if not r["eta"] or r["eta"] >= stamp(now):
                    planned.setdefault(key, {**r, "why": "source"})
        planned_state[feed.id] = planned
        notes = list(feed.notes)
        frozen = info.get("frozen") and error is None
        reads = [h for h in old.get("history", []) if h["ok"]]
        if feed.scope != "planned" and error is None and not feed.outages and len(reads) >= 20 and not info.get("lastNonEmpty"):
            notes.append("never-listed")  # a feed that has never shown an outage may not be showing any
        h = record(feed.id, old, now, rows=None if error else len(feed.outages) + len(feed.planned),
                   observed=newest(feed.times, now), error=error, notes=notes, frozen_since=info.get("since", "") if frozen else "")
        if frozen:
            h["frozen"] = True
        if info.get("lastNonEmpty"):
            h["lastNonEmpty"] = info["lastNonEmpty"]
        if feed.published:
            h["published"] = {k: v for k, v in feed.published.items() if k in ("customers", "outages", "served")}
        health[feed.id] = h
        rows = [r for r in open_now if r["utility"] == feed.id]
        out["sources"].append({"id": feed.id, "name": feed.name, "province": feed.province, "map": feed.map,
                               "licence": feed.licence, "ok": error is None, "scope": feed.scope,
                               "outages": sum(1 for r in rows if r["state"] == "active"), "planned": len(planned), "health": h})
        out["outages"] += [outage_row(r, i) for r in rows]
        out["planned"] += [planned_row({**r, "id": key}, i) for key, r in planned.items()]
        if error is None and not frozen:
            out["areas"] += feed.areas
    out["planned"].sort(key=lambda r: r[3] or "9")
    out["restored"] = [{k: e.get(k) for k in ("id", "utility", "lon", "lat", "customers", "start", "first", "last", "endedAt", "basis", "province", "place")}
                       for e in following["ended"] if e["state"] == "restored" and reconcile.hours_since(e["endedAt"], now) <= reconcile.SHOW_RESTORED_HOURS]
    out["totals"] = reconcile.totals(following)
    # One point an hour for two days, then one every six hours for two weeks, so the site can say
    # how things changed. Each carries the set
    # of utilities it covers: two totals compare only when that set is the same.
    readable = sorted(s["id"] for s in out["sources"] if s["ok"] and s["scope"] != "planned" and not s["health"].get("frozen"))
    trend, slots = [], set()
    for p in state.get("trend", []):
        age, slot = reconcile.hours_since(p["at"], now), p["at"][:11] + str(int(p["at"][11:13]) // 6)
        if age <= 48 or (age <= 15 * 24 and slot not in slots):
            trend.append(p)
        slots.add(slot)
    if not trend or reconcile.hours_since(trend[-1]["at"], now) >= 0.8:
        active = out["totals"]["active"]
        trend.append({"at": out["updated"], "outages": active["outages"], "customers": active["customers"],
                      "of": hashlib.sha1("|".join(readable).encode()).hexdigest()[:8]})
    out["trend"], out["covers"] = trend, hashlib.sha1("|".join(readable).encode()).hexdigest()[:8]
    following.update(health=health, planned=planned_state, trend=trend)
    return out, following


def main() -> None:
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "web" / "public" / "data" / "live.json"
    previous = Path(sys.argv[2]) / "state.json" if len(sys.argv) > 2 else None
    state = json.loads(previous.read_text(encoding="utf-8")) if previous and previous.exists() else {}
    with ThreadPoolExecutor(6) as pool:
        results = list(pool.map(lambda pair: run(*pair), COLLECTORS.items()))
    out, following = build(results, state, NOW)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    if len(sys.argv) > 2:
        target.with_name("state.json").write_text(json.dumps(following, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    for s in out["sources"]:
        h = s["health"]
        print(f"  {s['name']:34} {s['province']}  {'ok    ' if s['ok'] else 'FAILED'}  {s['outages']:4} active  {s['planned']:4} planned"
              f"  data {h['observed'] or 'undated'}  {' '.join(h.get('notes', []))}", file=sys.stderr)
    now, unsure = out["totals"]["active"], out["totals"]["unconfirmed"]
    print(f"wrote {target.name}: {now['outages']} active outages ({now['customers']:,} customers, {now['atMost']} counts are ceilings, "
          f"{now['unknown']} not given), {unsure['outages']} unconfirmed, {len(out['areas'])} areas, {len(out['planned'])} planned, "
          f"{target.stat().st_size // 1024} KB", file=sys.stderr)
    if all(error for _, error in results):  # still published: it carries the last known outages and says so
        print("::error::Every utility feed failed", file=sys.stderr)


if __name__ == "__main__":
    main()
