"""Electricity demand and generation, from the two operators that publish them openly.

Ontario: IESO's hourly reports (hours are Eastern Standard Time all year, numbered by the hour they
end). Quebec: Hydro-Québec's open data, about every 15 minutes, in Quebec time. No other province's
figures are estimated or filled in."""
import csv, datetime as dt, io, xml.etree.ElementTree as ET
from zoneinfo import ZoneInfo

from feedkit import SchemaError
from resilience import Rows, get, read

UTC, EST = dt.timezone.utc, dt.timezone(dt.timedelta(hours=-5))
IESO = "https://reports-public.ieso.ca/public"
HQ = "https://www.hydroquebec.com/data/documents-donnees/donnees-ouvertes/json/"
FUELS = {"NUCLEAR": "nuclear", "GAS": "naturalGas", "HYDRO": "hydro", "WIND": "wind", "SOLAR": "solar", "BIOFUEL": "biomass", "OTHER": "other"}
HQ_FUELS = {"hydraulique": "hydro", "eolien": "wind", "solaire": "solar", "thermique": "other", "autres": "other"}
iso = lambda when: when.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_ieso_demand(text: str) -> tuple[dt.datetime, float]:
    """(end of the newest hour, Ontario demand in MW) from the hourly demand report."""
    rows = list(csv.reader(io.StringIO(text)))
    head = next((i for i, r in enumerate(rows) if [c.strip() for c in r][:2] == ["Date", "Hour"]), None)
    if head is None:
        raise SchemaError("IESO demand report has no Date, Hour heading")
    names = [c.strip() for c in rows[head]]
    if "Ontario Demand" not in names:
        raise SchemaError("IESO demand report has no Ontario Demand column")
    column = names.index("Ontario Demand")
    good = [r for r in rows[head + 1:] if len(r) > column and r[column].strip()]
    if not good:
        raise SchemaError("IESO demand report is empty")
    last = good[-1]
    return dt.datetime.fromisoformat(last[0].strip()).replace(tzinfo=EST) + dt.timedelta(hours=int(last[1])), float(last[column])


def parse_ieso_fuels(text: str) -> tuple[dt.datetime, dict]:
    """(end of the newest hour, {fuel: MW}) from the output by fuel report."""
    root = ET.fromstring(text)
    ns = root.tag[:root.tag.index("}") + 1] if root.tag.startswith("{") else ""
    best = None
    for day in root.iter(f"{ns}DailyData"):
        date = dt.datetime.fromisoformat(day.findtext(f"{ns}Day")).replace(tzinfo=EST)
        for hourly in day.iter(f"{ns}HourlyData"):
            fuels: dict = {}
            for ft in hourly.iter(f"{ns}FuelTotal"):
                out = ft.findtext(f"{ns}EnergyValue/{ns}Output")
                if out:
                    fuel = FUELS.get(ft.findtext(f"{ns}Fuel"), "other")
                    fuels[fuel] = fuels.get(fuel, 0) + float(out)
            when = date + dt.timedelta(hours=int(hourly.findtext(f"{ns}Hour")))
            if fuels and (best is None or when > best[0]):
                best = when, fuels
    if not best:
        raise SchemaError("IESO output by fuel report has no hours")
    return best


def ontario():
    year = dt.datetime.now(EST).year
    def report(folder, name):
        try:
            return read(f"{IESO}/{folder}/{name.format(year)}")
        except Exception:  # the first hours of January still belong to last year's file
            return read(f"{IESO}/{folder}/{name.format(year - 1)}")
    when, demand = parse_ieso_demand(report("Demand", "PUB_Demand_{}.csv"))
    row = dict(id="ON", province="ON", name="Ontario", nameFr="Ontario", time=iso(when), demand=round(demand))
    notes = []
    try:
        at, fuels = parse_ieso_fuels(report("GenOutputbyFuelHourly", "PUB_GenOutputbyFuelHourly_{}.xml"))
        row.update(generation=round(sum(fuels.values())), generationTime=iso(at), fuels={k: round(v) for k, v in fuels.items()})
    except Exception as error:
        print("IESO output by fuel unavailable:", type(error).__name__)
        notes.append("generation-missing")
    return Rows([row], row["time"], notes)


def newest_hq(data: dict, key: str) -> tuple[dt.datetime, dict]:
    """(time, values) of the newest filled entry. Later quarter hours of the day are listed empty."""
    if not isinstance(data, dict) or not isinstance(data.get("details"), list):
        raise SchemaError("Hydro-Québec's reply has no details")
    full = [d for d in data["details"] if isinstance((d.get("valeurs") or {}).get(key), (int, float)) and d["valeurs"][key] > 0]
    if not full:
        raise SchemaError(f"Hydro-Québec's reply has no {key}")
    last = max(full, key=lambda d: d["date"])
    when = dt.datetime.fromisoformat(last["date"])
    return when if when.tzinfo else when.replace(tzinfo=ZoneInfo("America/Toronto")), last["valeurs"]


def quebec():
    when, values = newest_hq(get(HQ + "demande.json"), "demandeTotal")
    row = dict(id="QC", province="QC", name="Quebec", nameFr="Québec", time=iso(when), demand=round(values["demandeTotal"]))
    notes = []
    try:
        at, made = newest_hq(get(HQ + "production.json"), "total")
        fuels: dict = {}
        for name, fuel in HQ_FUELS.items():
            if made.get(name):
                fuels[fuel] = fuels.get(fuel, 0) + made[name]
        row.update(generation=round(made["total"]), generationTime=iso(at), fuels={k: round(v) for k, v in fuels.items()})
    except Exception as error:
        print("Hydro-Québec production unavailable:", type(error).__name__)
        notes.append("generation-missing")
    return Rows([row], row["time"], notes)
