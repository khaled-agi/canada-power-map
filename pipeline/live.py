"""Collect live grid events: current outages and upcoming planned interruptions.

Source: Hydro-Québec's open outage API (pannes.hydroquebec.com, documented on
donnees.hydroquebec.com as "Pannes en cours et interruptions planifiées"; CC BY-NC 4.0,
updated every 15 minutes). Other utilities can be added as further collectors.

Writes web/public/data/live.json (or the path given as the first argument):
  updated    ISO time this file was made
  sources    per source: {name, licence, url, ok, version}
  outages    [lon, lat, customers, start, estimated restoration, status, cause, province]
  areas      outage areas: [[lon0, lat0, dlon1, dlat1, …] in 1/10000 degree, …]
  planned    [lon, lat, customers, start, end, cause, province], ending in the future
Times are local (America/Toronto for Québec) as "YYYY-MM-DD HH:MM", empty when unknown.
"""

from __future__ import annotations

import io
import json
import re
import subprocess
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
HQ = "https://pannes.hydroquebec.com/pannes/donnees/v3_0/"

# Hydro-Québec cause codes → a short cause key the site translates.
CAUSES = {
    **{c: "equipment" for c in (11, 12, 13, 14, 15, 58, 70, 72, 73, 74, 79)},
    **{c: "weather" for c in (21, 22, 24, 25, 26)},
    **{c: "accident" for c in (31, 32, 33, 34, 41, 42, 43, 44, 54, 55, 56, 57)},
    51: "vegetation", 52: "animal", 53: "animal",
}
STATUS = {"A": "assigned", "L": "working", "R": "enRoute", "N": "new"}


def get(url: str) -> bytes:
    return subprocess.run(["curl", "-fsS", "--retry", "3", "--max-time", "60", url],
                          check=True, capture_output=True).stdout


def cause(code: str) -> str:
    try:
        return CAUSES.get(int(code), "other")
    except ValueError:
        return "other" if code else ""


def minute(stamp: str) -> str:
    return stamp[:16] if stamp else ""


def point(text: str) -> tuple[float, float]:
    lon, lat = json.loads(text)
    return round(lon, 4), round(lat, 4)


def hydro_quebec(out: dict) -> None:
    source = {"name": "Hydro-Québec", "licence": "CC BY-NC 4.0",
              "url": "https://donnees.hydroquebec.com/explore/dataset/pannes-interruptions/", "ok": False}
    out["sources"].append(source)
    version = json.loads(get(HQ + "bisversion.json"))
    source["version"] = version
    markers = json.loads(get(f"{HQ}bismarkers{version}.json"))
    for row in markers.get("pannes", []):
        customers, start, eta, kind, where, status = row[0], row[1], row[2], row[3], row[4], row[5]
        lon, lat = point(where)
        out["outages"].append([lon, lat, int(customers), minute(start), minute(eta),
                               STATUS.get(status, ""), cause(row[7] if len(row) > 7 else ""), "QC"])

    # Outage areas (approximate polygons), from the KMZ.
    try:
        kmz = zipfile.ZipFile(io.BytesIO(get(f"{HQ}bispoly{version}.kmz")))
        kml = kmz.read(kmz.namelist()[0]).decode()
        for coords in re.findall(r"<coordinates>(.*?)</coordinates>", kml, re.S):
            ring, last = [], None
            for triple in coords.split():
                lon, lat = (round(float(v) * 10000) for v in triple.split(",")[:2])
                if last is None:
                    ring += [lon, lat]
                elif (lon, lat) != last:
                    ring += [lon - last[0], lat - last[1]]
                last = (lon, lat)
            if len(ring) >= 6:
                out["areas"].append(ring)
    except (subprocess.CalledProcessError, zipfile.BadZipFile, KeyError):
        pass

    # Planned interruptions: the latest of planned, actual, postponed or shifted times wins.
    aip = json.loads(get(HQ + "aipversion.json"))
    now = datetime.now(ZoneInfo("America/Toronto")).strftime("%Y-%m-%d %H:%M")
    for row in json.loads(get(f"{HQ}aipmarkers{aip}.json")):
        windows = [(row[i], row[i + 1]) for i in (8, 6, 4, 2) if row[i]]
        if not windows:
            continue
        start, end = windows[0]
        if minute(end) < now:
            continue
        lon, lat = point(row[15])
        out["planned"].append([lon, lat, int(row[0]), minute(start), minute(end), "maintenance", "QC"])
    source["ok"] = True


def main() -> None:
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "web" / "public" / "data" / "live.json"
    out: dict = {"updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                 "sources": [], "outages": [], "areas": [], "planned": []}
    for collect in (hydro_quebec,):
        try:
            collect(out)
        except (subprocess.CalledProcessError, ValueError, KeyError, IndexError) as error:
            print(f"{collect.__name__} failed: {error}", file=sys.stderr)
    out["planned"].sort(key=lambda r: r[3])
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    print(f"wrote {target.name}: {len(out['outages'])} outages "
          f"({sum(o[2] for o in out['outages']):,} customers), {len(out['areas'])} areas, "
          f"{len(out['planned'])} planned", file=sys.stderr)


if __name__ == "__main__":
    main()
