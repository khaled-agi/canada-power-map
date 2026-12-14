"""Collect live grid events across Canada: current outages and planned interruptions.

Hydro-Québec publishes its outages as open data (CC BY-NC 4.0). Every other utility here is
read the way its own public outage map reads it, with plain requests: these feeds are public
but undocumented, and the data belongs to each utility. A utility whose feed fails is marked
"ok": false and the rest carry on.

Writes web/public/data/live.json (or the path given as the first argument):
  updated    ISO time this file was made
  sources    [{name, province, map, licence, ok, outages, planned}]
  outages    [lon, lat, customers, start, estimated restoration, status, cause, province, place, source]
  areas      outage areas: [[lon0, lat0, dlon1, dlat1, …] in 1/10000 degree, …]
  planned    [lon, lat, customers, start, end, cause, province, place, source], not yet over
Times are UTC, "YYYY-MM-DDTHH:MMZ", empty when unknown. customers is 0 when not given.
status is new, assigned, enRoute or working (or empty); cause is equipment, weather, accident,
vegetation, animal, maintenance, other or unknown. place is the utility's own name for where it
is, when it gives one. source indexes sources.
"""

from __future__ import annotations

import gzip
import io
import json
import math
import re
import subprocess
import sys
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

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

    def __init__(self, name: str, province: str, map_url: str, licence: str = ""):
        self.name, self.province, self.map, self.licence = name, province, map_url, licence
        self.outages: list[list] = []
        self.planned: list[list] = []
        self.areas: list[list[int]] = []

    def outage(self, lon, lat, customers, start="", eta="", status="", cause="unknown", place=""):
        if lon is None or lat is None:
            return
        self.outages.append([round(float(lon), 4), round(float(lat), 4), max(0, int(customers or 0)),
                             start, eta, status, cause, self.province, tidy(place)])

    def plan(self, lon, lat, customers, start="", end="", cause="maintenance", place=""):
        if lon is None or lat is None:
            return
        if end and end < stamp(NOW):
            return  # already over
        if not end and start and start > stamp(NOW + timedelta(days=14)):
            return
        self.planned.append([round(float(lon), 4), round(float(lat), 4), max(0, int(customers or 0)),
                             start, end, cause, self.province, tidy(place)])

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
    body = subprocess.run(["curl", "-fsS", "--retry", "2", "--max-time", "45", *args, url],
                          check=True, capture_output=True).stdout
    return gzip.decompress(body) if body[:2] == b"\x1f\x8b" else body


def get_json(url: str, *args: str):
    return json.loads(get(url, *args))


def arcgis(layer: str) -> list[dict]:
    query = "query?where=1%3D1&outFields=*&returnGeometry=true&outSR=4326&f=geojson"
    return get_json(f"{layer}/{query}").get("features", [])


def tidy(place) -> str:
    """A utility's own name for the place, title-cased if it shouts, else empty."""
    text = re.sub(r"\s+", " ", str(place or "")).strip(" ,")
    if text.isupper():
        text = re.sub(r"\bMc(\w)", lambda m: "Mc" + m.group(1).upper(), text.title()).replace("'S ", "'s ")
        text = re.sub(r"'S$", "'s", text)
    return text


def stamp(when: datetime | None) -> str:
    return when.astimezone(UTC).strftime("%Y-%m-%dT%H:%MZ") if when else ""


def from_ms(ms) -> str:
    return stamp(datetime.fromtimestamp(ms / 1000, UTC)) if ms else ""


def from_iso(text, province: str | None = None) -> str:
    """ISO text → UTC stamp. Without an offset it's the utility's local time."""
    if not text:
        return ""
    try:
        when = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return ""
    if when.tzinfo is None:
        when = when.replace(tzinfo=ZoneInfo(ZONES[province or "ON"]))
    return stamp(when)


def from_local(text: str, fmt: str, province: str) -> str:
    try:
        return stamp(datetime.strptime(text.strip(), fmt).replace(tzinfo=ZoneInfo(ZONES[province])))
    except (ValueError, AttributeError):
        return ""


def cause_of(text) -> str:
    t = str(text or "").lower()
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


def hydro_quebec(f: Feed) -> None:
    def local(s: str) -> str:
        return from_local(s[:16], "%Y-%m-%d %H:%M", "QC") if s else ""

    def point(text: str):
        return json.loads(text)

    version = json.loads(get(HQ + "bisversion.json"))
    for row in get_json(f"{HQ}bismarkers{version}.json").get("pannes", []):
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
    except (subprocess.CalledProcessError, zipfile.BadZipFile, KeyError):
        pass
    aip = json.loads(get(HQ + "aipversion.json"))
    for row in get_json(f"{HQ}aipmarkers{aip}.json"):
        # The latest of planned, actual, postponed or shifted times wins.
        windows = [(row[i], row[i + 1]) for i in (8, 6, 4, 2) if row[i]]
        if windows:
            lon, lat = point(row[15])
            f.plan(lon, lat, row[0], local(windows[0][0]), local(windows[0][1]))


# --- British Columbia ---------------------------------------------------------------------

def bc_hydro(f: Feed) -> None:
    for o in get_json("https://www.bchydro.com/power-outages/app/outages-map-data.json"):
        start, end = from_ms(o.get("dateOff")), from_ms(o.get("crewEtr") or o.get("dateOn"))
        if "planned" in str(o.get("cause", "")).lower():
            f.plan(o["longitude"], o["latitude"], o.get("numCustomersOut"), start, end, place=o.get("municipality"))
        else:
            f.outage(o["longitude"], o["latitude"], o.get("numCustomersOut"), start, end,
                     status_of(o.get("crewStatusDescription") or o.get("crewStatus")), cause_of(o.get("cause")),
                     o.get("municipality"))
        poly = o.get("polygon") or []
        f.area(list(zip(poly[0::2], poly[1::2])))


def oms(host: str):
    """OMS outage maps (FortisBC, Saskatoon): one XML list of cases."""
    def collect(f: Feed) -> None:
        xml = get(f"{host}/Outages/Home/UpdatePushpin", "-X", "POST", "-d", "",
                  "-H", "X-Requested-With: XMLHttpRequest").decode()
        for case in re.findall(r"<OMSCASES>(.*?)</OMSCASES>", xml, re.S):
            v = dict(re.findall(r"<(\w+)>(.*?)</\1>", case, re.S))
            start = from_local(v.get("OUTTIME", ""), "%Y-%m-%d %I:%M %p", f.province)
            end = from_local(v.get("RESTORETIM", ""), "%Y-%m-%d %I:%M %p", f.province)
            lon, lat = v.get("AVGLONG"), v.get("AVGLAT")
            if v.get("PLANNED") == "1":
                f.plan(lon, lat, number(v.get("CURCUST")), start, end)
            else:
                f.outage(lon, lat, number(v.get("CURCUST")), start, end, "", cause_of(v.get("DESC_CAUSE")))
    return collect


# --- Alberta ------------------------------------------------------------------------------

def enmax(f: Feed) -> None:
    for o in get_json("https://powerservices.enmax.com/api/outage?type=Current"):
        start = from_iso(o.get("outageStart"), "AB")
        end = from_iso(o.get("estimatedRestoration"), "AB")
        if str(o.get("outageType", "")).lower() == "planned":
            f.plan(o.get("longitude"), o.get("latitude"), o.get("customersAffected"), start, end)
        else:
            f.outage(o.get("longitude"), o.get("latitude"), o.get("customersAffected"), start, end,
                     status_of(o.get("status")), cause_of(o.get("outageCause")))


def fortis_alberta(f: Feed) -> None:
    box = "north=61&south=48&east=-109&west=-121"
    for planned in (False, True):
        base = "https://fortisalberta.azure-api.net/outages" + ("/planned" if planned else "")
        for feature in get_json(f"{base}/markers?{box}").get("features", []):
            p = feature["properties"]
            lon, lat = feature["geometry"]["coordinates"][:2]
            window = (p.get("Schedule") or [{}])[0]
            if planned or p.get("IsPlanned"):
                f.plan(lon, lat, p.get("CustomersAffected"), from_iso(window.get("Start") or p.get("OutageStart"), "AB"),
                       from_iso(window.get("End") or p.get("EstimatedRestore"), "AB"))
            else:
                f.outage(lon, lat, p.get("CustomersAffected"), from_iso(p.get("OutageStart"), "AB"),
                         from_iso(p.get("EstimatedRestore"), "AB"), status_of(p.get("Status")), cause_of(p.get("Reason")))
        if not planned:
            for feature in get_json(f"{base}/areas?{box}").get("features", []):
                for ring in rings(feature.get("geometry")):
                    f.area(ring)


def epcor(f: Feed) -> None:
    layer = "https://services6.arcgis.com/Ji2rusuWXDFSqNsP/ArcGIS/rest/services/ocps_prod_av/FeatureServer/0"
    for feature in arcgis(layer):
        p = feature["properties"]
        lon, lat = centre(feature.get("geometry"))
        f.outage(lon, lat, number(p.get("affcusts")), from_iso(p.get("faulted"), "AB"),
                 from_iso(p.get("estresto"), "AB"), "", cause_of(p.get("cause")),
                 str(p.get("nbhoods") or "").split(",")[0])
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
    for o in get_json("https://www.saskpower.com/api/sitecore/Content/GetOutageJsonFile").get("Outages", []):
        lon, lat = middles.get(str(o.get("Region", "")).strip().lower(), (None, None))
        alerts = o.get("Alerts") or []
        text = alerts[0].get("Message", "") if alerts else ""
        everything = " ".join(a.get("Message", "") for a in alerts)
        said = re.search(r"customers affected: (\d[\d,]*)", everything, re.I)
        customers = number(said.group(1)) if said else 0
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
        for o in data.get("Table1", []):
            key = o.get("UtilityOutageId") or o.get("Outageid")
            if key in seen:
                continue
            seen.add(key)
            start = from_iso(o.get("OutagedateDB"), "MB")
            end = from_iso(o.get("RestorationdateDB"), "MB")
            lon, lat = o.get("OutageLongitude"), o.get("OutageLatitude")
            if "planned" in str(o.get("Title", "")).lower():
                f.plan(lon, lat, o.get("CustomerAffected"), start, end, place=o.get("CityName"))
            else:
                f.outage(lon, lat, o.get("CustomerAffected"), start, end, status_of(o.get("STATUS")),
                         cause_of(o.get("OutageReportInfo") or o.get("Title")), o.get("CityName"))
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


def crawl(start: list[str], tile_url, max_zoom: int = 12, budget: int = 600) -> list[dict]:
    """Fetch tiles, opening clusters a zoom level at a time until each outage stands alone.
    If the tile budget runs out, clusters whose tiles weren't opened are kept as they are."""
    def fetch(qk: str):
        try:
            return qk, json.loads(get(tile_url(qk)))
        except (subprocess.CalledProcessError, ValueError):
            return qk, None  # no tile there
    items, clusters, queue, spent, fetched = {}, {}, list(dict.fromkeys(start)), 0, set()
    with ThreadPoolExecutor(8) as pool:
        while queue:
            batch, queue = queue[: max(0, budget - spent)], queue[max(0, budget - spent):]
            if not batch:
                break
            spent += len(batch)
            fetched.update(batch)
            following = []
            for qk, tile in pool.map(fetch, batch):
                for item in (tile or {}).get("file_data", []):
                    if item.get("desc", {}).get("cluster") and len(qk) < max_zoom:
                        following += [qk + d for d in "0123"]
                        clusters.setdefault(qk, []).append(item)
                    else:
                        key = ((item.get("geom") or {}).get("p") or [item.get("id")])[0]
                        items.setdefault(key, item)
            queue = list(dict.fromkeys(following + queue))
    for qk, found in clusters.items():  # out of budget: clusters never opened stand for their outages
        if not any(qk + d in fetched for d in "0123"):
            for item in found:
                key = ((item.get("geom") or {}).get("p") or [item.get("id")])[0]
                items.setdefault(key, item)
    return list(items.values())


def kubra_events(f: Feed, items: list[dict], planned: bool) -> None:
    for item in items:
        d = item.get("desc") or {}
        p = ((item.get("geom") or {}).get("p") or [None])[0]
        if not p:
            continue
        lon, lat = decode_point(p)
        customers = (d.get("cust_a") or {}).get("val") or 0
        en = lambda v: (v or {}).get("EN-US") if isinstance(v, dict) else v  # noqa: E731
        start = from_iso(d.get("start_time") or d.get("start_etr") or d.get("planned_start"))
        end = from_iso(d.get("etr") or d.get("end"))
        if planned:
            f.plan(lon, lat, customers, start, end)
        else:
            f.outage(lon, lat, customers, start, end, status_of(en(d.get("crew_status"))), cause_of(en(d.get("cause"))))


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
        for planned in (False, True):
            layer = next((i for i, n in layers if bool(re.search("planned", n, re.I)) == planned), None)
            template = state["data"].get("planned_outage_data" if planned else "cluster_interval_generation_data")
            if not layer or not template:
                continue
            def url(qk, t=template, layer=layer):
                return f"https://kubra.io/{t.replace('{qkh}', qk[-3:][::-1])}/public/{layer}/{qk}.json"
            kubra_events(f, crawl(quadkeys(box, zoom), url), planned)
    return collect


def ns_power(f: Feed) -> None:
    host = "https://outagemap.nspower.ca/resources/data/external/interval_generation_data"
    folder = get_json(f"{host}/metadata.json")["directory"]
    items = crawl(quadkeys((-66.6, 43.3, -59.6, 47.1), 7), lambda qk: f"{host}/{folder}/outages/{qk}.json")
    kubra_events(f, items, planned=False)


# --- Ontario, Atlantic: ArcGIS feature services -------------------------------------------

def alectra(f: Feed) -> None:
    layer = "https://services8.arcgis.com/BiisLrqUuQvkdMCP/arcgis/rest/services/DEV_Outage_Layers/FeatureServer"
    for feature in arcgis(f"{layer}/1"):
        p = feature["properties"]
        if p.get("ShowOnMap") == 0:
            continue
        lon, lat = feature["geometry"]["coordinates"][:2]
        f.outage(lon, lat, p.get("CURCUST"), from_ms(p.get("OutageTime")), from_ms(p.get("EstRestoreTime")),
                 "", cause_of(p.get("OutageCausePublic")))
    for feature in arcgis(f"{layer}/2"):
        for ring in rings(feature.get("geometry")):
            f.area(ring)


def nb_power(f: Feed) -> None:
    layer = "https://services1.arcgis.com/nXhKU3TMjpIZsCx0/arcgis/rest/services/PublicOutageFC_Prod/FeatureServer"
    # One point per transformer without power: group them by incident.
    incidents: dict[str, list] = {}
    for feature in arcgis(f"{layer}/7"):
        p = feature["properties"]
        lon, lat = feature["geometry"]["coordinates"][:2]
        incidents.setdefault(p.get("Incident_ID"), []).append((lon, lat, p.get("CustEff") or 0, p.get("DateTimeStamp")))
    for rows in incidents.values():
        weight = sum(r[2] for r in rows) or len(rows)
        lon = sum(r[0] * (r[2] or 1) for r in rows) / sum(r[2] or 1 for r in rows)
        lat = sum(r[1] * (r[2] or 1) for r in rows) / sum(r[2] or 1 for r in rows)
        # Its time stamp is the record's, not when the power went out, so it's left out.
        f.outage(lon, lat, weight if any(r[2] for r in rows) else 0)
    for feature in arcgis(f"{layer}/8"):
        for ring in rings(feature.get("geometry")):
            f.area(ring)


def maritime_electric(f: Feed) -> None:
    layer = "https://services.arcgis.com/IUHS0rm95L1JaTkq/arcgis/rest/services/PublicOutageRT_PROD/FeatureServer/2"
    seen = set()
    for feature in arcgis(layer):
        p = feature["properties"]
        if p.get("outage_id") in seen:
            continue
        seen.add(p.get("outage_id"))
        lon, lat = centre(feature.get("geometry"))
        eta = from_ms(p.get("calc_job_est_completion_date") or p.get("job_est_completion_date"))
        if "planned" in str(p.get("outage_type", "")).lower():
            f.plan(lon, lat, p.get("customers_out"), "", eta)
        else:
            f.outage(lon, lat, p.get("customers_out"), "", eta, status_of(p.get("public_crew_status_desc")),
                     cause_of(p.get("public_job_cause_desc") or p.get("probable_cause")))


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
                 status_of(p.get("CREW_STATUS")), cause_of(p.get("CAUSE")), community(p.get("POLYGONS_AFFECTED")))
    for feature in arcgis(f"{layer}/1"):
        p = feature["properties"]
        lon, lat = feature["geometry"]["coordinates"][:2]
        f.plan(lon, lat, p.get("CUSTOMER_COUNT"), from_ms(p.get("TIME_BEGIN")), from_ms(p.get("TIME_END")),
               place=community(p.get("POLYGONS_AFFECTED")))


def nl_hydro(f: Feed) -> None:
    for kind in ("C", "P"):
        for o in get_json(f"https://my.nlhydro.com/outage/json/GetOutageSummery_{kind}.json"):
            text = o.get("OutageReportInfo") or ""
            # The count is often only in the text: "239 customers are affected".
            said = re.search(r"(\d[\d,]*) customers", text) or re.search(r"Addresses Affected: (\d+)", o.get("Area") or "")
            customers = o.get("CustomerAffected") or (number(said.group(1)) if said else 0)
            start = from_iso(o.get("OutagedateDB"), "NL")
            end = from_iso(o.get("RestorationdateDB"), "NL")
            lon, lat = o.get("OutageLongitude"), o.get("OutageLatitude")
            if kind == "P":
                f.plan(lon, lat, customers, start, end)
            else:
                f.outage(lon, lat, customers, start, end, status_of(o.get("STATUS")), cause_of(o.get("Title")))


# --- All together -------------------------------------------------------------------------

PUBLIC = "public outage map"
def yukon_plans(f: Feed) -> None:
    from northern_notices import collect
    collect(f, get, stamp, NOW)


UTILITIES = [
    (Feed("Hydro-Québec", "QC", "https://www.hydroquebec.com/pannes/", "CC BY-NC 4.0"), hydro_quebec),
    (Feed("BC Hydro", "BC", "https://www.bchydro.com/power-outages/app/outage-map.html", PUBLIC), bc_hydro),
    (Feed("FortisBC", "BC", "https://outages.fortisbc.com/Outages/Home/OutageMap", PUBLIC), oms("https://outages.fortisbc.com")),
    (Feed("ENMAX", "AB", "https://powerservices.enmax.com/", PUBLIC), enmax),
    (Feed("FortisAlberta", "AB", "https://service.fortisalberta.com/", PUBLIC), fortis_alberta),
    (Feed("EPCOR", "AB", "https://outages.epcor.com/", PUBLIC), epcor),
    (Feed("SaskPower", "SK", "https://www.saskpower.com/outages/power-outages/outage-updates", PUBLIC), saskpower),
    (Feed("Manitoba Hydro", "MB", "https://www.hydro.mb.ca/outages/outage-map/", PUBLIC), manitoba_hydro),
    (Feed("Hydro One", "ON", "https://stormcentre.hydroone.com/", PUBLIC),
     kubra("b8d8094c-3809-49e5-bf8b-1ddd27f6e12d", "5c2283d7-eff9-4f7e-966b-3afd90d8a6b9")),
    (Feed("Toronto Hydro", "ON", "https://outagemap.torontohydro.com/", PUBLIC),
     kubra("c3ecf8d4-47fb-4846-9070-70cb83d5368d", "b7626c3d-feea-40d6-ae65-944aa67ffeea")),
    (Feed("Hydro Ottawa", "ON", "https://outages.hydroottawa.com/", PUBLIC),
     kubra("75aa35eb-53c1-42e0-b705-d8abcf71334a", "671ab4e4-6e66-453f-9179-040b44c3f155")),
    (Feed("Alectra", "ON", "https://alectrautilities.com/outages", PUBLIC), alectra),
    (Feed("NB Power", "NB", "https://www.nbpower.com/Open/Outages.aspx", PUBLIC), nb_power),
    (Feed("Nova Scotia Power", "NS", "https://outagemap.nspower.ca/", PUBLIC), ns_power),
    (Feed("Maritime Electric", "PE", "https://www.maritimeelectric.com/outages/outage-map/outage-map/", PUBLIC), maritime_electric),
    (Feed("Newfoundland Power", "NL", "https://www.newfoundlandpower.com/en/Outages/Outage-Map", PUBLIC), newfoundland_power),
    (Feed("NL Hydro", "NL", "https://my.nlhydro.com/outage/", PUBLIC), nl_hydro),
    (Feed("Yukon Energy (planned notices only)", "YT", "https://yukonenergy.ca/customer-service/power-outages/", PUBLIC), yukon_plans),
]


def run(pair) -> tuple[Feed, bool]:
    feed, collect = pair
    try:
        collect(feed)
        return feed, True
    except Exception as error:  # one utility's feed failing must not stop the rest
        print(f"{feed.name} failed: {type(error).__name__}: {error}"[:300], file=sys.stderr)
        return feed, False


def main() -> None:
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "web" / "public" / "data" / "live.json"
    out: dict = {"updated": NOW.strftime("%Y-%m-%dT%H:%M:%SZ"), "sources": [], "outages": [], "areas": [], "planned": []}
    with ThreadPoolExecutor(6) as pool:
        results = list(pool.map(run, UTILITIES))
    for i, (feed, ok) in enumerate(results):
        if not ok:
            feed.outages, feed.planned, feed.areas = [], [], []
        out["sources"].append({"name": feed.name, "province": feed.province, "map": feed.map, "licence": feed.licence,
                               "ok": ok, "scope": "planned" if feed.name == "Yukon Energy (planned notices only)" else "outages_and_planned",
                               "outages": len(feed.outages), "planned": len(feed.planned)})
        out["outages"] += [row + [i] for row in feed.outages]
        out["planned"] += [row + [i] for row in feed.planned]
        out["areas"] += feed.areas
    out["planned"].sort(key=lambda r: r[3] or "9")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    for s in out["sources"]:
        print(f"  {s['name']:20} {s['province']}  {'ok ' if s['ok'] else 'FAILED'}  {s['outages']:4} outages  {s['planned']:4} planned",
              file=sys.stderr)
    print(f"wrote {target.name}: {len(out['outages'])} outages "
          f"({sum(o[2] for o in out['outages']):,} customers), {len(out['areas'])} areas, "
          f"{len(out['planned'])} planned, {target.stat().st_size // 1024} KB", file=sys.stderr)


if __name__ == "__main__":
    main()
