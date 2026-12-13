"""Build the detailed base map shown once the map zooms in, and the place lookup for clicks.

From Natural Earth (public domain):
  provinces  1:10m outlines of each province, much finer than map.json's national outline
  lakes      lakes in and around Canada, with Natural Earth's rank (lower = more important)
  rivers     river centrelines, with rank
  neighbours the United States and Greenland, drawn faintly for context
  cities     Canadian populated places, with rank and population
From Overture Maps' addresses (fetch_fsa.py):
  places     for each 0.05° square with addresses, the FSA and city most of them share

Output: data/base/base.<hash>.json and data/base/places.<hash>.json, listed in map.json.
Rings and lines are [x0, y0, dx1, dy1, …] in 1/1000 degree, like map.json.
"""

from __future__ import annotations

import json
import sys

from build_map import CACHE, OUT, SCALE, area, encode, fetch, simplify, write_hashed

NE_BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
BOX = (-142.0, 41.0, -51.0, 84.0)
DETAIL_TOL = 0.004  # degrees, about 400 m
CONTEXT_TOL = 0.03


def load(name: str) -> list[dict]:
    (CACHE / "ne").mkdir(parents=True, exist_ok=True)
    return json.loads(fetch(f"{NE_BASE}{name}.geojson", f"ne/{name}.geojson").read_text())["features"]


def polygons(geometry: dict) -> list:
    if geometry is None:
        return []
    return geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]


def lines(geometry: dict) -> list:
    if geometry is None:
        return []
    return geometry["coordinates"] if geometry["type"] == "MultiLineString" else [geometry["coordinates"]]


def rank(p: dict) -> int:
    value = p.get("scalerank")
    return 10 if value is None else int(value)


def in_box(ring: list) -> bool:
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return max(xs) > BOX[0] and min(xs) < BOX[2] and max(ys) > BOX[1] and min(ys) < BOX[3]


def rings_of(geometry: dict, tol: float, min_area: float) -> list[list[int]]:
    out = []
    for polygon in polygons(geometry):
        for k, ring in enumerate(polygon):
            if not in_box(ring) or abs(area(ring)) < min_area:
                continue
            simple = simplify(ring, tol)
            if len(simple) >= 4:
                out.append(encode(simple))
    return out


import shapely  # noqa: E402
import shapely.geometry  # noqa: E402

import provinces_geo  # noqa: E402


def main() -> None:
    provinces = {}
    for f in load("ne_10m_admin_1_states_provinces"):
        p = f["properties"]
        if p.get("adm0_a3") == "CAN":
            provinces[p["postal"]] = rings_of(f["geometry"], DETAIL_TOL, 0.0004)
    if provinces_geo.available():
        # OpenStreetMap's boundaries and coastline (via Overture): finer, with shared borders.
        for code, rings in provinces_geo.outlines(0.003, 0.0004).items():
            provinces[code] = [e for e in (encode(r) for r in rings) if len(e) >= 8]

    # Canada only: lakes and rivers are cut at the border (the provinces include their lakes).
    canada = provinces_geo.canada() if provinces_geo.available() else None

    def clip(geometry: dict) -> dict | None:
        shape = shapely.geometry.shape(geometry)
        if not shape.intersects(canada):
            return None
        if canada.contains(shape):
            return geometry
        part = shape.intersection(canada)
        # Keep only parts of the original kind (a clip can leave stray points or lines).
        dim = shapely.get_dimensions(shape)
        keep = [g for g in getattr(part, "geoms", [part]) if not g.is_empty and shapely.get_dimensions(g) == dim]
        if not keep:
            return None
        merged = shapely.MultiPolygon(keep) if dim == 2 else shapely.MultiLineString(keep)
        return shapely.geometry.mapping(merged)

    lakes = []
    seen = set()
    for name in ("ne_10m_lakes", "ne_10m_lakes_north_america"):
        for f in load(name):
            p = f["properties"]
            geometry = clip(f["geometry"]) if canada is not None else f["geometry"]
            if geometry is None:
                continue
            rings = rings_of(geometry, DETAIL_TOL, 0.003)
            key = (p.get("name"), len(rings))
            if not rings or key in seen:
                continue
            seen.add(key)
            lakes.append([rank(p), rings])

    rivers = []
    for f in load("ne_10m_rivers_lake_centerlines"):
        p = f["properties"]
        geometry = clip(f["geometry"]) if canada is not None else f["geometry"]
        if geometry is None:
            continue
        for line in lines(geometry):
            if len(line) < 2 or not in_box(line):
                continue
            simple = simplify(line, DETAIL_TOL * 1.5)
            if len(simple) >= 2:
                rivers.append([rank(p), encode(simple)])

    neighbours: list = []  # the map shows Canada alone

    cities = []
    for f in load("ne_10m_populated_places_simple"):
        p = f["properties"]
        if p.get("adm0_a3") != "CAN":
            continue
        lon, lat = f["geometry"]["coordinates"]
        cities.append([p["name"], round(lon * SCALE), round(lat * SCALE), rank(p), int(p.get("pop_max") or 0)])
    cities.sort(key=lambda c: (c[3], -c[4]))

    base = write_hashed("base", "base", {
        "notice": "Natural Earth (public domain).",
        "provinces": provinces, "lakes": lakes, "rivers": rivers, "neighbours": neighbours, "cities": cities,
    })

    # Place lookup: rows of 0.05° squares, each [dx, fsa index, city index], dx from the last
    # square in the row (or from x0 for the first).
    raw = json.loads((CACHE / "raw" / "fsa_centroids.json").read_text())
    cell = raw["cell"]
    rows: dict[int, list] = {}
    fsas: list[str] = []
    fsa_index: dict[str, int] = {}
    names: list[str] = []
    name_index: dict[str, int] = {}
    for key, (fsa, city, count) in raw["cells"].items():
        if count < 3:
            continue
        ix, iy = map(int, key.split(","))
        if fsa not in fsa_index:
            fsa_index[fsa] = len(fsas)
            fsas.append(fsa)
        if city not in name_index:
            name_index[city] = len(names)
            names.append(city)
        rows.setdefault(iy, []).append((ix, fsa_index[fsa], name_index[city]))
    x0 = min(ix for row in rows.values() for ix, _, _ in row)
    encoded = []
    for iy in sorted(rows):
        row = sorted(rows[iy])
        flat, last = [], x0
        for ix, f, c in row:
            flat += [ix - last, f, c]
            last = ix
        encoded.append([iy, flat])
    places = write_hashed("base", "places", {
        "notice": "Most common FSA and city among Overture Maps addresses in each square.",
        "cell": cell, "x0": x0, "fsas": fsas, "cities": names, "rows": encoded,
    })

    manifest = json.loads((OUT / "map.json").read_text())
    manifest["base"] = base
    manifest["places"] = places
    (OUT / "map.json").write_text(json.dumps(manifest, separators=(",", ":")))
    for stem in (base, places):
        kb = (OUT / "base" / f"{stem}.json").stat().st_size / 1024
        print(f"wrote base/{stem}.json ({kb:,.0f} KB)", file=sys.stderr)
    print(f"{sum(len(r) for r in provinces.values())} province rings, {len(lakes)} lakes, {len(rivers)} rivers, "
          f"{len(cities)} cities, {sum(len(r) for _, r in encoded) // 3} place squares", file=sys.stderr)


if __name__ == "__main__":
    main()
