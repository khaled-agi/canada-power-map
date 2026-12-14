"""US states and Greenland, for the faint context around Canada on the map.

Natural Earth 1:50m (public domain). Static geography, so the output is small and committed:
web/src/assets/neighbours.json, a list of rings in the same delta-encoded 1/1000-degree format
as the other base files. Run again only to change the detail or the extent.
"""
import json
from pathlib import Path

from build_map import NE_URL, ROOT, area, encode, fetch, simplify

NE_COUNTRIES = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/"
    "geojson/ne_50m_admin_0_countries.geojson"
)
OUT = ROOT / "web" / "src" / "assets" / "neighbours.json"
TOL = 0.04      # degrees: context only, never zoomed in on closely
MIN_AREA = 0.05  # square degrees: drop tiny islands


def polygons(geometry: dict) -> list:
    return geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]


def rings_of(features, keep) -> list[list[int]]:
    out = []
    for f in features:
        if not keep(f["properties"]):
            continue
        for poly in polygons(f["geometry"]):
            ring = poly[0]  # outer ring; lakes inside neighbours aren't needed for context
            lon = sum(p[0] for p in ring) / len(ring)
            lat = sum(p[1] for p in ring) / len(ring)
            if lat < 24 or lon < -170:  # Hawaii, Puerto Rico and far Aleutians are off the map
                continue
            if area(ring) < MIN_AREA:
                continue
            simple = simplify(ring, TOL)
            if len(simple) >= 4:
                out.append(encode(simple))
    return out


def main() -> None:
    states = json.loads(fetch(NE_URL, "ne_admin1_50m.geojson").read_text())["features"]
    countries = json.loads(fetch(NE_COUNTRIES, "ne_admin0_50m.geojson").read_text())["features"]
    rings = rings_of(states, lambda p: p.get("adm0_a3") == "USA")
    rings += rings_of(countries, lambda p: p.get("ADM0_A3") == "GRL")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(rings, separators=(",", ":")))
    print(f"wrote {OUT.relative_to(ROOT)}: {len(rings)} rings, {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
