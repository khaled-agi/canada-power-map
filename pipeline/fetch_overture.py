"""Fetch Canada's power lines (and nearby US lines, for interties) from Overture Maps'
infrastructure layer, which is derived from OpenStreetMap (ODbL).

Reads only the row groups whose bounding boxes overlap Canada, straight from Overture's public
S3 bucket. Writes pipeline/.cache/raw/overture_power_lines.json:
[{"id", "class", "voltage", "name", "coords": [[lon, lat], …]}, …]
"""

from __future__ import annotations

import json
import struct
import sys
import urllib.request
import re

import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.fs as pafs

from build_map import CACHE

BUCKET = "overturemaps-us-west-2"
BBOX = (-141.1, 41.6, -52.5, 70.5)  # Canada south of the Arctic islands, plus border strip


def latest_release() -> str:
    url = f"https://{BUCKET}.s3.us-west-2.amazonaws.com/?list-type=2&prefix=release/&delimiter=/"
    text = urllib.request.urlopen(url).read().decode()
    return sorted(re.findall(r"<Prefix>(release/[^<]+)/</Prefix>", text))[-1]


def linestrings(wkb: bytes):
    """Yield coordinate lists from a WKB LineString or MultiLineString (2D)."""
    def read(offset):
        order = "<" if wkb[offset] == 1 else ">"
        kind = struct.unpack_from(order + "I", wkb, offset + 1)[0] % 1000
        offset += 5
        if kind == 2:
            n = struct.unpack_from(order + "I", wkb, offset)[0]
            offset += 4
            pts = struct.unpack_from(order + "d" * (2 * n), wkb, offset)
            yield [[round(pts[i], 5), round(pts[i + 1], 5)] for i in range(0, 2 * n, 2)]
        elif kind == 5:
            n = struct.unpack_from(order + "I", wkb, offset)[0]
            offset += 4
            for _ in range(n):
                sub = list(read(offset))
                yield from sub
                order2 = "<" if wkb[offset] == 1 else ">"
                m = struct.unpack_from(order2 + "I", wkb, offset + 5)[0]
                offset += 9 + 16 * m
    yield from read(0)


def main() -> None:
    release = latest_release()
    print("release", release, file=sys.stderr)
    fs = pafs.S3FileSystem(anonymous=True, region="us-west-2")
    dataset = ds.dataset(f"{BUCKET}/{release}/theme=base/type=infrastructure", filesystem=fs, format="parquet")
    xmin, ymin, xmax, ymax = BBOX
    flt = (
        (pc.field("bbox", "xmin") < xmax) & (pc.field("bbox", "xmax") > xmin)
        & (pc.field("bbox", "ymin") < ymax) & (pc.field("bbox", "ymax") > ymin)
        & (pc.field("subtype") == "power")
        & pc.field("class").isin(["power_line", "minor_line", "cable"])
    )
    table = dataset.to_table(columns=["id", "class", "names", "source_tags", "geometry"], filter=flt)
    print("rows", table.num_rows, file=sys.stderr)
    out = []
    for row in table.to_pylist():
        tags = dict(row["source_tags"] or [])
        voltage = tags.get("voltage")
        for coords in linestrings(row["geometry"]):
            out.append({
                "id": row["id"], "class": row["class"], "voltage": voltage,
                "name": (row["names"] or {}).get("primary"), "operator": tags.get("operator"),
                "coords": coords,
            })
    path = CACHE / "raw" / "overture_power_lines.json"
    path.write_text(json.dumps({"release": release, "lines": out}))
    print(f"wrote {len(out)} lines to {path}", file=sys.stderr)


if __name__ == "__main__":
    main()
