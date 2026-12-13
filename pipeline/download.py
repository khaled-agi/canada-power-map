"""Download the raw sources into pipeline/.cache/raw/. Safe to re-run: existing files are kept,
except the IESO files for the current year, which change daily."""

from __future__ import annotations

import re
import subprocess
import zipfile
from datetime import date

from build_map import CACHE

RAW = CACHE / "raw"
IESO = "https://reports-public.ieso.ca/public"


def get(url: str, name: str, refresh: bool = False) -> None:
    path = RAW / name
    if path.exists() and not refresh:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    print(f"downloading {url}")
    subprocess.run(["curl", "-fsSL", "--retry", "3", "-o", str(path), url], check=True)


def main() -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    get("https://raw.githubusercontent.com/wri/global-power-plant-database/master/"
        "output_database/global_power_plant_database.csv", "gppd.csv")

    get("https://www150.statcan.gc.ca/n1/tbl/csv/25100015-eng.zip", "statcan_25100015.zip", refresh=True)
    with zipfile.ZipFile(RAW / "statcan_25100015.zip") as z:
        z.extractall(RAW / "statcan_15")

    this_year = date.today().year
    for year in (this_year - 1, this_year):
        get(f"{IESO}/GenOutputbyFuelHourly/PUB_GenOutputbyFuelHourly_{year}.xml",
            f"ieso_fuel_{year}.xml", refresh=year == this_year)

    get(f"{IESO}/RealtimeMktPriceYear/PUB_RealtimeMktPriceYear_2025.csv", "ieso_rtprice_2025.csv")

    # Day-ahead Ontario zonal prices: one file per day; IESO keeps about the last three months.
    listing = subprocess.run(["curl", "-fsSL", f"{IESO}/DAHourlyOntarioZonalPrice/"],
                             check=True, capture_output=True, text=True).stdout
    for name in sorted(set(re.findall(r"PUB_DAHourlyOntarioZonalPrice_\d{8}\.xml", listing))):
        get(f"{IESO}/DAHourlyOntarioZonalPrice/{name}", f"ieso_da/{name}")


if __name__ == "__main__":
    main()
