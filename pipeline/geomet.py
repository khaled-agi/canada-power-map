"""Which forecast maps Environment Canada's GeoMet offers right now, and for which hours.

The images themselves go straight from GeoMet to the visitor's browser; only the names, hours and
model run are kept here, so the site never asks for a map that isn't there. Several names are listed
for each field, coarser and wider first: the 10 km regional model covers every territory."""
import datetime as dt, re, xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlencode

from feedkit import SchemaError
from resilience import Rows, read

GEOMET = "https://geo.weather.gc.ca/geomet?"
FIELDS = {
    "temp": ["RDPS-WEonG_10km_AirTemp", "RDPS_10km_AirTemp_2m", "HRDPS-WEonG_2.5km_AirTemp", "HRDPS.CONTINENTAL_TT", "GDPS.ETA_TT"],
    "wind": ["RDPS-WEonG_10km_WindSpeed", "RDPS_10km_WindSpeed_10m", "HRDPS-WEonG_2.5km_WindSpeed", "HRDPS.CONTINENTAL_UU", "GDPS.ETA_UU"],
    "gust": ["RDPS-WEonG_10km_WindGust", "HRDPS-WEonG_2.5km_WindGust", "GDPS-WEonG_15km_WindGust", "HRDPS.CONTINENTAL_WGX"],
    "precip": ["RDPS_10km_PrecipRate", "RDPS-WEonG_10km_PrecipRate", "HRDPS.CONTINENTAL_RT", "HRDPS-WEonG_2.5km_Precip-Prob"],
    "snow": ["RDPS_10km_Snow-Accum", "HRDPS.CONTINENTAL_SN", "GDPS.ETA_SN"],
    "freezing": ["RDPS-WEonG_10km_FreezingPrecip-Prob", "HRDPS-WEonG_2.5km_FreezingPrecip-Prob", "GDPS-WEonG_15km_FreezingRain-Prob"],
    "type": ["RDPS-WEonG_10km_DominantPrecipType", "HRDPS-WEonG_2.5km_DominantPrecipType", "GDPS-WEonG_15km_DominantPrecipType"],
}
UTC = dt.timezone.utc
iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%SZ")


def moment(text: str) -> dt.datetime:
    return dt.datetime.fromisoformat(text.strip().replace("Z", "+00:00")).astimezone(UTC)


def step_minutes(text: str) -> int:
    m = re.fullmatch(r"P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?)?", text.strip())
    if not m:
        raise SchemaError(f"unknown time step {text}")
    return int(m[1] or 0) * 1440 + int(m[2] or 0) * 60 + int(m[3] or 0)


def parse(xml: str, layer: str, now: dt.datetime) -> dict | None:
    """{start, end, step, run, title} of a layer from its capabilities, or None when it isn't there
    or has no hour left to show."""
    root = ET.fromstring(xml)
    for node in root.iter():
        if not node.tag.endswith("}Layer") and node.tag != "Layer":
            continue
        kids = {k.tag.rsplit("}", 1)[-1]: k for k in node if not k.tag.endswith("Layer")}
        if "Name" not in kids or (kids["Name"].text or "").strip() != layer:
            continue
        dims = {k.get("name", "").lower(): k for k in node if k.tag.endswith("Dimension")}
        if "time" not in dims:
            return None
        parts = (dims["time"].text or "").strip().split(",")[-1].split("/")
        if len(parts) != 3:
            return None
        start, end, step = moment(parts[0]), moment(parts[1]), step_minutes(parts[2])
        run = dims.get("reference_time")
        runs = (run.get("default") or (run.text or "").strip().split(",")[-1].split("/")[1 if "/" in (run.text or "") else 0]) if run is not None else ""
        if end <= now or step <= 0:
            return None
        return {"start": iso(start), "end": iso(end), "step": step, "run": iso(moment(runs)) if runs else "", "title": (kids["Title"].text or "").strip() if "Title" in kids else layer}
    return None


def pick(field: str, now: dt.datetime) -> dict | None:
    for layer in FIELDS[field]:
        try:
            found = parse(read(GEOMET + urlencode({"service": "WMS", "version": "1.3.0", "request": "GetCapabilities", "layer": layer})), layer, now)
        except Exception as error:
            print(f"  GeoMet {field}: {layer}: {type(error).__name__}")
            continue
        print(f"  GeoMet {field}: {layer}: {'%s to %s every %s min, run %s' % (found['start'], found['end'], found['step'], found['run'] or 'not given') if found else 'not offered'}")
        if found:
            return {"id": field, "layer": layer, **found}
    return None


def forecast_maps():
    now = dt.datetime.now(UTC)
    with ThreadPoolExecutor(3) as pool:
        rows = [r for r in pool.map(lambda f: pick(f, now), FIELDS) if r]
    if not rows:
        raise SchemaError("GeoMet offered none of the forecast layers")
    runs = [r["run"] for r in rows if r["run"]]
    return Rows(rows, max(runs) if runs else "", [] if len(rows) == len(FIELDS) else ["layers-missing"])
