"""Compute a centroid for every Canadian forward sortation area (FSA, the first three characters
of a postal code) by averaging the addresses in Overture Maps' address layer.

Addresses cluster where people live, so the mean of a FSA's addresses lands near its population
centre rather than its geometric centre, which suits a "click anywhere, find the nearest FSA" map.
The most common city among its addresses names the FSA.
Writes pipeline/.cache/raw/fsa_centroids.json: {"FSA": [lon, lat, addresses, city], …}
and, so a click anywhere can be named, the FSA and city most addresses have in each CELL-degree
square: "cells": {"ix,iy": [FSA, city, addresses]} with ix = floor(lon / CELL), iy = floor(lat / CELL).
"spread" lists where each FSA's addresses are, for placing its population: {FSA: [[ix, iy, addresses], …]}.
"""

from __future__ import annotations

import json
import math
import re
import sys
from collections import Counter, defaultdict

import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.fs as pafs

from build_map import CACHE
from fetch_overture import BUCKET, latest_release

SMALL = {"de", "du", "des", "la", "le", "les", "sur", "en", "aux", "à", "of", "on", "the"}


def title(name: str) -> str:
    """MONTRÉAL → Montréal, SAINT-JEAN-SUR-RICHELIEU → Saint-Jean-sur-Richelieu."""
    words = re.split(r"([ \-])", name.strip().lower())
    out = []
    for i, w in enumerate(words):
        out.append(w if (w in SMALL and i) else w[:1].upper() + w[1:])
    return "".join(out)


CELL = 0.05  # degrees: about 4 km east–west and 5.5 km north–south in southern Canada

FSA = re.compile(r"^[ABCEGHJ-NPRSTVXY]\d[A-Z]")


def main() -> None:
    release = latest_release()
    fs = pafs.S3FileSystem(anonymous=True, region="us-west-2")
    dataset = ds.dataset(f"{BUCKET}/{release}/theme=addresses/type=address", filesystem=fs, format="parquet")
    flt = (pc.field("country") == "CA") & (pc.field("bbox", "xmax") < -52) & (pc.field("bbox", "ymin") > 41.5)
    sums: dict[str, list[float]] = {}
    cities: dict[str, Counter] = defaultdict(Counter)
    cells: dict[tuple[int, int], Counter] = defaultdict(Counter)
    seen = 0
    for batch in dataset.to_batches(columns=["postcode", "bbox", "address_levels"], filter=flt, batch_size=500_000):
        post = batch.column("postcode").to_pylist()
        box = batch.column("bbox").to_pylist()
        levels = batch.column("address_levels").to_pylist()
        for p, b, lv in zip(post, box, levels):
            if not p:
                continue
            m = FSA.match(p.upper().replace(" ", ""))
            if not m:
                continue
            s = sums.setdefault(m.group(0), [0.0, 0.0, 0])
            s[0] += b["xmin"]; s[1] += b["ymin"]; s[2] += 1
            city = lv[-1]["value"] if lv and len(lv) > 1 and lv[-1]["value"] else ""
            if city:
                cities[m.group(0)][city] += 1
            cells[(math.floor(b["xmin"] / CELL), math.floor(b["ymin"] / CELL))][(m.group(0), city)] += 1
        seen += batch.num_rows
    out = {
        k: [round(s[0] / s[2], 4), round(s[1] / s[2], 4), s[2],
            title(cities[k].most_common(1)[0][0]) if cities[k] else ""]
        for k, s in sorted(sums.items())
    }
    by_cell = {}
    spread: dict[str, list[list[int]]] = defaultdict(list)
    for (ix, iy), counter in cells.items():
        (fsa, city), n = counter.most_common(1)[0]
        by_cell[f"{ix},{iy}"] = [fsa, title(city) if city else "", sum(counter.values())]
        here: Counter = Counter()
        for (code, _), count in counter.items():
            here[code] += count
        for code, count in here.items():
            spread[code].append([ix, iy, count])
    (CACHE / "raw" / "fsa_centroids.json").write_text(json.dumps({"release": release, "cell": CELL, "fsa": out, "cells": by_cell, "spread": spread}))
    print(f"{len(by_cell)} cells", file=sys.stderr)
    print(f"wrote {len(out)} FSAs from {seen:,} addresses", file=sys.stderr)


if __name__ == "__main__":
    main()
