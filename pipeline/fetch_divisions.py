"""Fetch Canada's provinces and territories, clipped to the coastline, from Overture Maps'
divisions theme (boundaries from OpenStreetMap, ODbL).

Writes pipeline/.cache/raw/overture_provinces.wkb.json: {"release", "provinces": {code: wkb hex}}.
"""

from __future__ import annotations

import json
import sys

import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.fs as pafs

from build_map import CACHE
from fetch_overture import BUCKET, latest_release


def main() -> None:
    release = latest_release()
    print("release", release, file=sys.stderr)
    fs = pafs.S3FileSystem(anonymous=True, region="us-west-2")
    dataset = ds.dataset(f"{BUCKET}/{release}/theme=divisions/type=division_area", filesystem=fs, format="parquet")
    flt = (pc.field("country") == "CA") & (pc.field("subtype") == "region") & (pc.field("class") == "land")
    table = dataset.to_table(columns=["region", "names", "geometry"], filter=flt)
    print("rows", table.num_rows, file=sys.stderr)
    out = {}
    for row in table.to_pylist():
        code = (row["region"] or "").removeprefix("CA-")
        if len(code) == 2:
            out[code] = row["geometry"].hex()
            print(code, (row["names"] or {}).get("primary"), len(row["geometry"]) // 16, "points", file=sys.stderr)
    path = CACHE / "raw" / "overture_provinces.wkb.json"
    path.write_text(json.dumps({"release": release, "provinces": out}))
    print(f"wrote {len(out)} provinces to {path}", file=sys.stderr)


if __name__ == "__main__":
    main()
