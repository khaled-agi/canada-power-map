"""Build web/public/data/map.json, the manifest the site loads first.

For now it holds the province and territory outlines. Later steps add the hashed names of the
region, grid, line, heat and town files, as in docs/headwatts-analysis.md.

Outlines come from Natural Earth (public domain) until the pipeline switches to the StatCan
boundary files. Standard library only: run with `python3 pipeline/build_map.py`.
"""

from __future__ import annotations

import hashlib
import json
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "pipeline" / ".cache"
OUT = ROOT / "web" / "public" / "data"

NE_URL = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/"
    "geojson/ne_50m_admin_1_states_provinces.geojson"
)

SCALE = 1000  # coordinates stored as integers in 1/1000 degree
MIN_AREA = 0.02  # square degrees; smaller islands are dropped from the national outline
TOLERANCE = 0.02  # degrees, for Douglas–Peucker simplification

# Grid operator (balancing authority) per province, used to group the heat maps.
OPERATORS = {
    "AB": "AESO", "BC": "BCHA", "MB": "MHEB", "NB": "NBSO", "NL": "NLH", "NS": "NSPI",
    "NT": "NT", "NU": "NU", "ON": "IESO", "PE": "MECL", "QC": "HQT", "SK": "SPC", "YT": "YT",
}


def fetch(url: str, name: str) -> Path:
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / name
    if not path.exists():
        print(f"downloading {url}")
        urllib.request.urlretrieve(url, path)
    return path


def area(ring: list[list[float]]) -> float:
    return abs(sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(ring, ring[1:]))) / 2


def simplify(points: list[list[float]], tol: float) -> list[list[float]]:
    """Douglas–Peucker, iterative so long coastlines don't hit the recursion limit."""
    if len(points) < 3:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = points[a], points[b]
        dx, dy = bx - ax, by - ay
        norm = (dx * dx + dy * dy) ** 0.5
        best, index = 0.0, -1
        for i in range(a + 1, b):
            px, py = points[i]
            if norm:
                d = abs(dy * (px - ax) - dx * (py - ay)) / norm
            else:  # closed ring: the ends coincide, so measure from that point
                d = ((px - ax) ** 2 + (py - ay) ** 2) ** 0.5
            if d > best:
                best, index = d, i
        if best > tol:
            keep[index] = True
            stack += [(a, index), (index, b)]
    return [p for p, k in zip(points, keep) if k]


def encode(ring: list[list[float]]) -> list[int]:
    """[x0, y0, dx1, dy1, …] in 1/1000 degree, dropping points that round to the same spot."""
    out: list[int] = []
    px = py = None
    for x, y in ring:
        ix, iy = round(x * SCALE), round(y * SCALE)
        if (ix, iy) == (px, py):
            continue
        if px is None:
            out += [ix, iy]
        else:
            out += [ix - px, iy - py]
        px, py = ix, iy
    return out


def provinces() -> list[dict]:
    data = json.loads(fetch(NE_URL, "ne_admin1_50m.geojson").read_text())
    import provinces_geo
    fine = provinces_geo.outlines(0.025, 0.02) if provinces_geo.available() else None
    result = []
    for feature in data["features"]:
        p = feature["properties"]
        if p.get("adm0_a3") != "CAN":
            continue
        geom = feature["geometry"]
        polygons = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
        rings = []
        for polygon in polygons:
            for ring in polygon:
                if area(ring) < MIN_AREA:
                    continue
                encoded = encode(simplify(ring, TOLERANCE))
                if len(encoded) >= 8:
                    rings.append(encoded)
        if fine:
            # OpenStreetMap's boundaries and coastline (via Overture), simplified together so
            # neighbouring provinces share one border.
            polygons = [fine[p["postal"]]]
            rings = [e for e in (encode(r) for r in fine[p["postal"]]) if len(e) >= 8]
        lons = [x for poly in polygons for ring in poly for x, _ in ring]
        lats = [y for poly in polygons for ring in poly for _, y in ring]
        result.append({
            "code": p["postal"],
            "name": p["name"],
            "nameFr": p.get("name_fr") or p["name"],
            "operator": OPERATORS[p["postal"]],
            "box": [round(min(lons), 2), round(min(lats), 2), round(max(lons), 2), round(max(lats), 2)],
            "rings": rings,
        })
    result.sort(key=lambda r: r["name"])
    return result


def write_hashed(folder: str, stem: str, payload: object) -> str:
    """Write data/<folder>/<stem>.<hash>.json and return '<stem>.<hash>'."""
    text = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    digest = hashlib.sha256(text.encode()).hexdigest()[:8]
    target = OUT / folder
    target.mkdir(parents=True, exist_ok=True)
    for old in target.glob(f"{stem}.*.json"):
        old.unlink()
    (target / f"{stem}.{digest}.json").write_text(text, encoding="utf-8")
    return f"{stem}.{digest}"


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    manifest = {
        "notice": "Province outlines from OpenStreetMap via Overture Maps (ODbL), or Natural Earth.",
        "provinces": provinces(),
        # Filled in by later pipeline steps (see docs/canada-data-plan.md):
        "files": {},  # province code → region file
        "grids": {},  # province code → interconnection graph
        "heat": {},  # plants, places, facilities, regions
        "months": [],
    }
    text = json.dumps(manifest, separators=(",", ":"), ensure_ascii=False)
    (OUT / "map.json").write_text(text, encoding="utf-8")
    points = sum(len(r) // 2 for p in manifest["provinces"] for r in p["rings"])
    print(f"wrote map.json: {len(manifest['provinces'])} provinces, {points} points, {len(text) // 1024} KB")


if __name__ == "__main__":
    main()
