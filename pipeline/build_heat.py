"""Build the national Plants and Prices map data: web/public/data/heat/*.json.

Sources (downloaded into pipeline/.cache/raw/ by `python3 pipeline/download.py`):

- Plants: WRI Global Power Plant Database (CC BY 4.0), Canadian rows (mostly from NRCan).
- Monthly generation by province and type: Statistics Canada table 25-10-0015-01.
- Ontario hourly output by fuel: IESO GenOutputbyFuelHourly (2025 and 2026).
- Ontario wholesale prices: IESO day-ahead Ontario zonal price (daily files) and the
  2025 real-time market price (January–April 2025, before the market renewal).
- Retail prices: Hydro-Québec, Comparison of Electricity Prices in Major North American Cities
  (rates in effect April 1, 2025; 1,000 kWh a month; before taxes).

What is reported and what is estimated is recorded in the output's `notes`.
"""

from __future__ import annotations

import calendar
import csv
import json
import math
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

from build_map import CACHE, write_hashed, fetch, NE_URL
from remote_energy import NORTH, inventory

RAW = CACHE / "raw"

FUELS = ["solar", "wind", "biomass", "hydro", "nuclear", "naturalGas", "coal", "other"]
MONTHS: list[str] = []  # the latest 12 months StatCan publishes, set in main()


def latest_months() -> list[str]:
    path = RAW / "statcan_15" / "25100015.csv"
    months = {r["REF_DATE"] for r in csv.DictReader(open(path, encoding="utf-8-sig"))
              if r["GEO"] == "Canada" and r["VALUE"]}
    return sorted(months)[-12:]

PROVINCES = {
    "Alberta": "AB", "British Columbia": "BC", "Manitoba": "MB", "New Brunswick": "NB",
    "Newfoundland and Labrador": "NL", "Northwest Territories": "NT", "Nova Scotia": "NS",
    "Nunavut": "NU", "Ontario": "ON", "Prince Edward Island": "PE", "Quebec": "QC",
    "Saskatchewan": "SK", "Yukon": "YT",
}

# Typical local hour offset from UTC in winter, for daylight curves only.
LAT_LON = {  # population-weighted-ish centre of each grid, for the solar curve
    "AB": (52.0, -114.0), "BC": (49.5, -122.5), "MB": (50.0, -97.5), "NB": (46.0, -66.0),
    "NL": (48.0, -55.0), "NT": (61.5, -115.0), "NS": (45.0, -63.5), "NU": (63.5, -69.0),
    "ON": (44.0, -79.5), "PE": (46.3, -63.2), "QC": (46.5, -72.5), "SK": (51.0, -105.5),
    "YT": (61.0, -135.0),
}

GPPD_FUEL = {
    "Solar": "solar", "Wind": "wind", "Biomass": "biomass", "Hydro": "hydro",
    "Wave and Tidal": "hydro", "Nuclear": "nuclear", "Gas": "naturalGas", "Coal": "coal",
    "Oil": "other", "Other": "other",
}

# Alberta's coal units were converted to gas by 2024; GPPD (2019) still lists them as coal.
COAL_CONVERTED = {"AB"}

# Relative output per MW, only used to split StatCan's single "non-renewable combustible" total
# among coal, gas and oil within a province.
FOSSIL_WEIGHT = {"coal": 0.6, "naturalGas": 0.35, "other": 0.04}

RETAIL_CITIES = [  # (city, province, lon, lat, ¢/kWh) from Hydro-Québec's 2025 comparison
    ("St. John's", "NL", -52.71, 47.56, 15.59), ("Charlottetown", "PE", -63.13, 46.24, 19.69),
    ("Halifax", "NS", -63.57, 44.65, 20.48), ("Moncton", "NB", -64.78, 46.09, 16.61),
    ("Montréal", "QC", -73.57, 45.50, 8.29), ("Ottawa", "ON", -75.70, 45.42, 14.35),
    ("Toronto", "ON", -79.38, 43.65, 15.57), ("Winnipeg", "MB", -97.14, 49.90, 10.53),
    ("Regina", "SK", -104.62, 50.45, 17.89), ("Calgary", "AB", -114.07, 51.05, 22.90),
    ("Edmonton", "AB", -113.49, 53.55, 22.00), ("Vancouver", "BC", -123.12, 49.28, 12.60),
]


# --- Geometry ----------------------------------------------------------------------------

def province_polygons() -> dict[str, list[list[list[float]]]]:
    data = json.loads(fetch(NE_URL, "ne_admin1_50m.geojson").read_text())
    out: dict[str, list] = {}
    for f in data["features"]:
        p = f["properties"]
        if p.get("adm0_a3") != "CAN":
            continue
        g = f["geometry"]
        out[p["postal"]] = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
    return out


def inside(x: float, y: float, ring: list[list[float]]) -> bool:
    hit = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            hit = not hit
        j = i
    return hit


def locate(lon: float, lat: float, polys: dict) -> str | None:
    for code, polygons in polys.items():
        for polygon in polygons:
            if inside(lon, lat, polygon[0]) and not any(inside(lon, lat, h) for h in polygon[1:]):
                return code
    # Plants on the coast can fall just outside a simplified outline: take the nearest province.
    best, code_best = 1e9, None
    for code, polygons in polys.items():
        for polygon in polygons:
            for x, y in polygon[0][::5]:
                d = (x - lon) ** 2 + (y - lat) ** 2
                if d < best:
                    best, code_best = d, code
    return code_best if best < 1.0 else None


# --- StatCan monthly generation ----------------------------------------------------------

def statcan_generation() -> dict[str, dict[str, list[float]]]:
    """{province: {fuel or 'fossil': [12 monthly MWh]}} for MONTHS."""
    types = {
        "Hydraulic turbine": "hydro", "Tidal power turbine": "hydro",
        "Nuclear steam turbine": "nuclear", "Wind power turbine": "wind", "Solar": "solar",
        "Total electricity production from biomass": "biomass",
        "Total electricity production from non-renewable combustible fuels": "fossil",
        "Other types of electricity generation": "other",
    }
    out: dict[str, dict[str, list[float]]] = defaultdict(lambda: defaultdict(lambda: [0.0] * 12))
    path = RAW / "statcan_15" / "25100015.csv"
    for r in csv.DictReader(open(path, encoding="utf-8-sig")):
        if r["Class of electricity producer"] != "Total all classes of electricity producer":
            continue
        code = PROVINCES.get(r["GEO"])
        kind = types.get(r["Type of electricity generation"])
        if not code or not kind or r["REF_DATE"] not in MONTHS or not r["VALUE"]:
            continue
        out[code][kind][MONTHS.index(r["REF_DATE"])] += float(r["VALUE"])
    return out


# --- IESO hourly shapes ------------------------------------------------------------------

IESO_FUEL = {"NUCLEAR": "nuclear", "GAS": "naturalGas", "HYDRO": "hydro", "WIND": "wind",
             "SOLAR": "solar", "BIOFUEL": "biomass", "OTHER": "other"}


def ieso_hourly() -> dict[str, list[list[float]]]:
    """{fuel: [12 months][24 hours] average MW} for Ontario over MONTHS."""
    ns = "{http://www.ieso.ca/schema}"
    sums = defaultdict(lambda: [[0.0] * 24 for _ in range(12)])
    counts = [[0] * 24 for _ in range(12)]
    for path in sorted(RAW.glob("ieso_fuel_*.xml")):
        root = ET.parse(path).getroot()
        for day in root.iter(f"{ns}DailyData"):
            date = day.find(f"{ns}Day").text
            month = date[:7]
            if month not in MONTHS:
                continue
            m = MONTHS.index(month)
            for hourly in day.iter(f"{ns}HourlyData"):
                h = int(hourly.find(f"{ns}Hour").text) - 1
                counts[m][h] += 1
                for ft in hourly.iter(f"{ns}FuelTotal"):
                    fuel = IESO_FUEL.get(ft.find(f"{ns}Fuel").text)
                    if fuel is None:
                        continue
                    out = ft.find(f"{ns}EnergyValue/{ns}Output")
                    if out is not None and out.text:
                        sums[fuel][m][h] += float(out.text)
    return {f: [[s / max(counts[m][h], 1) for h, s in enumerate(row)] for m, row in enumerate(v)]
            for f, v in sums.items()}


def daylight(lat: float, month_index: int) -> list[float]:
    """Relative clear-sky solar output by local hour for the middle of a month."""
    year_month = MONTHS[month_index]
    doy = (int(year_month[5:]) - 1) * 30.4 + 15
    decl = 23.44 * math.sin(math.radians(360 / 365 * (doy - 81)))
    out = []
    for h in range(24):
        hour_angle = (h + 0.5 - 12.5) * 15  # solar noon near 12:30 local standard time
        sin_alt = (math.sin(math.radians(lat)) * math.sin(math.radians(decl))
                   + math.cos(math.radians(lat)) * math.cos(math.radians(decl)) * math.cos(math.radians(hour_angle)))
        out.append(max(sin_alt, 0.0))
    total = sum(out) or 1
    return [v / total for v in out]


# --- Prices ------------------------------------------------------------------------------

def ieso_prices() -> list[list[float | None]]:
    """[12 calendar months][24 hours] average Ontario wholesale price, $/MWh; None where IESO
    publishes no hourly file. Uses the day-ahead zonal price (May 2025 onward) and, for months it
    doesn't cover, the 2025 real-time market price (January to April 2025)."""
    sums = [[0.0] * 24 for _ in range(12)]
    counts = [[0] * 24 for _ in range(12)]
    ns = "{http://www.ieso.ca/schema}"
    for path in sorted((RAW / "ieso_da").glob("PUB_DAHourlyOntarioZonalPrice_*.xml")):
        root = ET.parse(path).getroot()
        m = int(root.find(f"{ns}DocBody/{ns}DeliveryDate").text[5:7]) - 1
        for comp in root.iter(f"{ns}HourlyPriceComponents"):
            h = int(comp.find(f"{ns}PricingHour").text) - 1
            sums[m][h] += float(comp.find(f"{ns}ZonalPrice").text)
            counts[m][h] += 1
    covered = {m for m in range(12) if any(counts[m])}
    rt = RAW / "ieso_rtprice_2025.csv"
    if rt.exists():
        rows = list(csv.reader(open(rt)))
        regions, kinds = rows[3], rows[4]
        col = next(i for i, (r, k) in enumerate(zip(regions, kinds)) if r == "Ontario" and k == "ENGY")
        for r in rows[5:]:
            if len(r) <= col or not r[col]:
                continue
            m = int(r[0][5:7]) - 1
            if m in covered:
                continue
            h = int(r[1]) - 1
            sums[m][h] += float(r[col])
            counts[m][h] += 1
    return [[round(sums[m][h] / counts[m][h], 1) if counts[m][h] else None for h in range(24)]
            for m in range(12)]


# --- Build -------------------------------------------------------------------------------

def main() -> None:
    MONTHS[:] = latest_months()
    polys = province_polygons()
    generation = statcan_generation()
    ontario = ieso_hourly()

    plants = []
    for r in csv.DictReader(open(RAW / "gppd.csv")):
        if r["country"] != "CAN":
            continue
        lon, lat, mw = float(r["longitude"]), float(r["latitude"]), float(r["capacity_mw"])
        code = locate(lon, lat, polys)
        if not code:
            continue
        fuel = GPPD_FUEL[r["primary_fuel"]]
        if fuel == "coal" and code in COAL_CONVERTED:
            fuel = "naturalGas"
        plants.append({"name": r["name"], "code": code, "fuel": fuel, "lon": lon, "lat": lat, "mw": mw,
                       "owner": r["owner"]})

    # Monthly MWh per province and fuel: StatCan, with the combustible total split by capacity.
    capacity = defaultdict(float)
    for p in plants:
        capacity[p["code"], p["fuel"]] += p["mw"]
    monthly: dict[str, dict[str, list[float]]] = {}
    for code, kinds in generation.items():
        fuels = {f: kinds.get(f, [0.0] * 12) for f in FUELS if f in kinds and f != "other"}
        weights = {f: capacity[code, f] * FOSSIL_WEIGHT[f] for f in FOSSIL_WEIGHT}
        total_w = sum(weights.values())
        fossil = kinds.get("fossil", [0.0] * 12)
        for f, w in weights.items():
            share = w / total_w if total_w else (1.0 if f == "other" else 0.0)
            fuels[f] = [a + b * share for a, b in zip(fuels.get(f, [0.0] * 12), fossil)]
        fuels["other"] = [a + b for a, b in zip(fuels.get("other", [0.0] * 12), kinds.get("other", [0.0] * 12))]
        monthly[code] = fuels

    # Hourly profiles [12][24] of average MW per province and fuel.
    days = [calendar.monthrange(int(ym[:4]), int(ym[5:]))[1] for ym in MONTHS]
    profiles: dict[str, dict[str, list[list[float]]]] = {}
    for code, fuels in monthly.items():
        profiles[code] = {}
        lat = LAT_LON[code][0]
        for fuel, mwh in fuels.items():
            rows = []
            for m in range(12):
                avg_mw = mwh[m] / (days[m] * 24)
                if code == "ON" and fuel in ontario:
                    rows.append([round(v, 1) for v in ontario[fuel][m]])  # reported hourly
                elif fuel == "solar":
                    rows.append([round(avg_mw * 24 * s, 1) for s in daylight(lat, m)])
                else:
                    rows.append([round(avg_mw, 1)] * 24)
            if any(any(row) for row in rows):
                by_calendar = [None] * 12
                for m, row in enumerate(rows):
                    by_calendar[int(MONTHS[m][5:]) - 1] = row
                profiles[code][fuel] = by_calendar

    # Each plant's share of its province's output for its fuel.
    shown = [p for p in plants if p["mw"] >= 10 or (p["code"] in NORTH and p["mw"] > 0)]
    plant_rows = []
    for p in sorted(shown, key=lambda p: -p["mw"]):
        same = capacity[p["code"], p["fuel"]]
        share = p["mw"] / same if same else 0
        if p["fuel"] not in profiles.get(p["code"], {}):
            share = 0
        plant_rows.append([p["name"], p["code"], FUELS.index(p["fuel"]), round(p["lon"], 3), round(p["lat"], 3),
                           round(p["mw"], 3), round(share, 5), p["owner"]])

    plants_name = write_hashed("heat", "plants", {
        "fuels": FUELS,
        "months": sorted(MONTHS, key=lambda ym: ym[5:]),  # source month for January … December
        "columns": ["name", "province", "fuel", "lon", "lat", "mw", "share", "owner"],
        "rows": plant_rows,
        "remote": inventory(RAW / "remote_energy.json"),
        "profiles": profiles,
        "notes": {
            "reported": "Ontario hourly output by fuel (IESO). Monthly generation by province and type (Statistics Canada 25-10-0015-01).",
            "estimated": "Outside Ontario, each fuel's hour-by-hour shape is estimated: solar follows the sun, other fuels are spread evenly. Coal, gas and oil split StatCan's combustible-fuel total by plant capacity. Each plant's output is its share of its province's capacity for that fuel.",
            "plants": "WRI Global Power Plant Database (data mostly from Natural Resources Canada, capacities as of 2017). Plants of 10 MW or more, and all known positive-capacity plants in the territories, are retained. NRCan RCED community records are separate; capacity is not actual generation.",
        },
    })

    prices_name = write_hashed("heat", "prices", {
        "wholesale": {"ON": ieso_prices()},
        "retail": [[c, code, lon, lat, cents] for c, code, lon, lat, cents in RETAIL_CITIES],
        "notes": {
            "wholesale": "Ontario: IESO day-ahead Ontario zonal price (September to December 2026) and real-time market price (January to April 2025); IESO publishes no hourly file for May to August. Alberta's pool price is not yet included. Other provinces have regulated utilities with no hourly market price.",
            "retail": "Hydro-Québec, Comparison of Electricity Prices in Major North American Cities, rates in effect April 1, 2025, for 1,000 kWh a month, before taxes.",
        },
    })

    manifest_path = Path(__file__).resolve().parent.parent / "web" / "public" / "data" / "map.json"
    manifest = json.loads(manifest_path.read_text())
    manifest["heat"] = {"plants": plants_name, "prices": prices_name}
    manifest["months"] = MONTHS
    manifest_path.write_text(json.dumps(manifest, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")

    print(f"plants: {len(plant_rows)} shown of {len(plants)}; provinces with data: {sorted(profiles)}")
    print(f"wrote {plants_name}, {prices_name}")


if __name__ == "__main__":
    main()
