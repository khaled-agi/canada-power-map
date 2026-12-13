"""Canada's provinces and territories from Overture Maps (OpenStreetMap boundaries, clipped to
the coastline), simplified together so neighbouring provinces keep one shared border."""

from __future__ import annotations

import json
from functools import cache

import shapely

from build_map import CACHE

SOURCE = CACHE / "raw" / "overture_provinces.wkb.json"


def available() -> bool:
    return SOURCE.exists()


@cache
def _raw() -> dict:
    data = json.loads(SOURCE.read_text())["provinces"]
    return {code: shapely.from_wkb(bytes.fromhex(h)) for code, h in data.items()}


def outlines(tolerance: float, min_area: float) -> dict[str, list[list[list[float]]]]:
    """{code: [ring, …]} in lon/lat, exteriors and holes, dropping parts smaller than min_area
    (square degrees). Borders between provinces are simplified once, for both sides."""
    raw = _raw()
    codes = list(raw)
    simple = shapely.coverage_simplify([raw[c] for c in codes], tolerance)
    out = {}
    for code, geom in zip(codes, simple):
        parts = getattr(geom, "geoms", [geom])
        rings = []
        for poly in parts:
            if poly.is_empty or poly.area < min_area:
                continue
            rings.append([list(p) for p in poly.exterior.coords])
            rings += [[list(p) for p in hole.coords] for hole in poly.interiors if shapely.Polygon(hole).area >= min_area]
        out[code] = rings
    return out


@cache
def canada():
    """All of Canada, land and inland water, a little simplified, for clipping other layers."""
    shape = shapely.union_all([g.simplify(0.005) for g in _raw().values()]).buffer(0.01).simplify(0.005)
    shapely.prepare(shape)
    return shape
