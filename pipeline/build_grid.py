"""Build the transmission grid, the postal (FSA) points and the plant links the map routes along.

Inputs (from fetch_overture.py and fetch_fsa.py, both reading Overture Maps, derived from
OpenStreetMap):
  .cache/raw/overture_power_lines.json   power lines with their voltage tags
  .cache/raw/fsa_centroids.json          the mean position of each FSA's addresses
and the plants file build_heat.py writes.

Output: data/grid/grid.<hash>.json, listed in map.json under "grid":
  nodes     flat [lon, lat, lon, lat, …] in 1/1000 degree, delta-encoded
  edges     flat [a, b, kV, fuel, n, dx1, dy1, … dxn, dyn], the n inner points delta-encoded from a;
            a is the end nearer the plant that colours the line, so power pulses run from a to b
  plants    per plant row: [node, link km] or null when no line is within reach
  fsa       {FSA: [lon, lat, province, city]} in 1/1000 degree
  people    who depends on each line, estimated (see grid_people.py):
            chain     per node: the edges that bring it more than half its power, nearest first;
                      empty when no single line does, null when no plant reaches it
            people    per node: the people whose nearest grid point it is
            province  per node: index into `codes`, or -1
            household people per occupied home, coverage share of people placed, reachKm,
            cell      degrees: places join the grid by square, from the middle of the square

Lines are split wherever another line ends on one of their towers, and line ends within
SUBSTATION_KM of each other are joined, because separate OpenStreetMap lines meet in a
substation without sharing a point. Each line is coloured by the fuel of the plant that reaches
it first, with big plants reaching further; the landing map draws that colour.
"""

from __future__ import annotations

import heapq
import json
import math
import sys
from collections import defaultdict

from build_map import CACHE, OUT, SCALE, simplify, write_hashed
from build_heat import FUELS, locate, province_polygons, inside
import grid_people

RAW = CACHE / "raw"
MIN_KV = 60  # below this a line is distribution, not transmission
TOLERANCE = 0.003  # degrees, about 300 m: enough detail for a city-scale zoom
SUBSTATION_KM = 1.5
LINK_KM = 300  # every plant joins the grid; far ones by one straight leg
MIN_COMPONENT_KM = 25  # isolated stubs shorter than this are dropped
KM_PER_DEG = 111.32


def kv(tag: str | None) -> int:
    if not tag:
        return 0
    best = 0
    for part in tag.replace(",", ";").split(";"):
        try:
            best = max(best, int(float(part.strip())))
        except ValueError:
            pass
    return best // 1000 if best >= 1000 else best


def km(a: tuple[float, float], b: tuple[float, float]) -> float:
    dx = (a[0] - b[0]) * math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot(dx, a[1] - b[1]) * KM_PER_DEG


def length(points: list) -> float:
    return sum(km(points[i], points[i + 1]) for i in range(len(points) - 1))


class Locator:
    """Strict point-in-province test (no nearest-province fallback) with bounding boxes."""

    def __init__(self) -> None:
        self.parts = []
        for code, polygons in province_polygons().items():
            for polygon in polygons:
                xs = [p[0] for p in polygon[0]]
                ys = [p[1] for p in polygon[0]]
                self.parts.append((min(xs), min(ys), max(xs), max(ys), code, polygon))

    def __call__(self, lon: float, lat: float) -> str | None:
        for x0, y0, x1, y1, code, polygon in self.parts:
            if x0 <= lon <= x1 and y0 <= lat <= y1 and inside(lon, lat, polygon[0]) \
                    and not any(inside(lon, lat, h) for h in polygon[1:]):
                return code
        return None


def load_lines(where: Locator) -> list[tuple[int, list[tuple[float, float]]]]:
    raw = json.loads((RAW / "overture_power_lines.json").read_text())["lines"]
    keep = []
    for line in raw:
        if line["class"] not in ("power_line", "cable"):
            continue
        volts = kv(line["voltage"])
        pts = [tuple(p) for p in line["coords"]]
        if len(pts) < 2:
            continue
        if volts and volts < MIN_KV:
            continue
        if not volts and length(pts) < 5:
            continue  # untagged short spans are usually distribution or station wiring
        probes = (pts[0], pts[len(pts) // 2], pts[-1])
        if not any(where(*p) for p in probes):
            continue
        keep.append((volts, pts))
    return keep


def split_at_junctions(lines):
    """Split lines where another line's end sits on one of their inner points."""
    ends = set()
    for _, pts in lines:
        ends.add(pts[0])
        ends.add(pts[-1])
    out = []
    for volts, pts in lines:
        start = 0
        for i in range(1, len(pts) - 1):
            if pts[i] in ends:
                out.append((volts, pts[start:i + 1]))
                start = i
        out.append((volts, pts[start:]))
    return out


def cluster_ends(lines):
    """Give every line end a node id, joining ends within SUBSTATION_KM."""
    points = sorted({p for _, pts in lines for p in (pts[0], pts[-1])})
    parent = list(range(len(points)))
    index = {p: i for i, p in enumerate(points)}

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    cell = SUBSTATION_KM / KM_PER_DEG
    grid = defaultdict(list)
    for i, (x, y) in enumerate(points):
        grid[(int(x / cell / 2), int(y / cell))].append(i)  # x cells twice as wide: lon shrinks
    for (cx, cy), members in grid.items():
        near = [j for dx in (-1, 0, 1) for dy in (-1, 0, 1) for j in grid.get((cx + dx, cy + dy), ())]
        for i in members:
            for j in near:
                if j > i and km(points[i], points[j]) <= SUBSTATION_KM:
                    parent[find(i)] = find(j)
    groups = defaultdict(list)
    for i in range(len(points)):
        groups[find(i)].append(i)
    node_of = {}
    nodes = []
    for members in groups.values():
        x = sum(points[i][0] for i in members) / len(members)
        y = sum(points[i][1] for i in members) / len(members)
        for i in members:
            node_of[points[i]] = len(nodes)
        nodes.append((x, y))
    return nodes, node_of


def components(n: int, edges) -> list[int]:
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for e in edges:
        parent[find(e["a"])] = find(e["b"])
    return [find(i) for i in range(n)]


def people_on_lines(nodes, edges, plants, links) -> dict:
    """Estimate who depends on each line; grid_people.py explains how."""
    polygons = province_polygons()
    province = [locate(x, y, polygons) for x, y in nodes]
    sources = []
    for row, link in zip(plants["rows"], links):
        months = plants["profiles"].get(row[1], {}).get(plants["fuels"][row[2]])
        if link is None or not months:
            continue
        hours = [v for month in months if month for v in month]
        sources.append((link[0], row[6] * sum(hours) / len(hours), link[1], row[1]))
    population = grid_people.load_population(RAW / "statcan_19" / "98100019.csv")
    places = json.loads((RAW / "fsa_centroids.json").read_text())
    lines = [(e["a"], e["b"], e["km"]) for e in edges]
    chain, at_node, coverage = grid_people.estimate(
        nodes, province, lines, sources, population, places["spread"], places["cell"])
    print(f"people placed on the grid, by province: {coverage}", file=sys.stderr)
    # For checking the build log: the busiest lines, and a few well-known postal areas.
    on_line = defaultdict(int)
    for c, n in zip(chain, at_node):
        for k in c or ():
            on_line[k] += n
    for k, n in sorted(on_line.items(), key=lambda kv: -kv[1])[:8]:
        x, y = nodes[lines[k][0]]
        print(f"  busiest line: {n:,} people near {y:.2f}, {x:.2f} ({province[lines[k][0]]})", file=sys.stderr)
    nearest = grid_people.Nearest(nodes, province, chain)
    for code in ("M5V", "K7L", "P3E", "K1A", "H2X", "G1R", "J9X", "V6B", "V2C", "T2P", "T9H", "S4P", "R3C", "E1C", "B3H", "C1A", "A1C", "Y1A", "X1A"):
        if code not in places["fsa"]:
            continue
        lon, lat, _, city = places["fsa"][code]
        # By square, as population is placed and as the site looks places up.
        cell = places["cell"]
        lon, lat = (math.floor(lon / cell) + 0.5) * cell, (math.floor(lat / cell) + 0.5) * cell
        node = nearest(lon, lat, grid_people.province_of(code))
        if node is not None:
            kind = "line" if chain[node] else "connection"
            print(f"  {code} {city}: {grid_people.dependents(node, chain, at_node, lines):,} on its {kind}", file=sys.stderr)
    codes = sorted({p for p in province if p})
    return {
        "year": 2021,
        "reachKm": grid_people.REACH_KM,
        "cell": places["cell"],
        "codes": codes,
        "province": [codes.index(p) if p else -1 for p in province],
        "chain": chain,
        "people": at_node,
        "household": grid_people.household_sizes(population),
        "coverage": coverage,
    }


def main() -> None:
    where = Locator()
    lines = load_lines(where)
    print(f"{len(lines)} transmission lines in Canada", file=sys.stderr)
    lines = split_at_junctions(lines)
    nodes, node_of = cluster_ends(lines)

    edges = []
    for volts, pts in lines:
        a, b = node_of[pts[0]], node_of[pts[-1]]
        if a == b:
            continue
        shape = simplify([list(p) for p in pts], TOLERANCE)
        edges.append({"a": a, "b": b, "kv": volts, "km": length(pts), "inner": shape[1:-1]})

    # Drop small islands of line that touch nothing else.
    comp = components(len(nodes), edges)
    size = defaultdict(float)
    for e in edges:
        size[comp[e["a"]]] += e["km"]
    edges = [e for e in edges if size[comp[e["a"]]] >= MIN_COMPONENT_KM]
    used = sorted({e["a"] for e in edges} | {e["b"] for e in edges})
    renumber = {old: new for new, old in enumerate(used)}
    nodes = [nodes[i] for i in used]
    for e in edges:
        e["a"], e["b"] = renumber[e["a"]], renumber[e["b"]]
    print(f"{len(nodes)} nodes, {len(edges)} edges, {sum(e['km'] for e in edges):,.0f} km", file=sys.stderr)

    # Link plants to their nearest node.
    manifest = json.loads((OUT / "map.json").read_text())
    plants = json.loads((OUT / "heat" / f"{manifest['heat']['plants']}.json").read_text())
    cell = 0.5
    buckets = defaultdict(list)
    for i, (x, y) in enumerate(nodes):
        buckets[(int(x / cell), int(y / cell))].append(i)
    links = []
    for row in plants["rows"]:
        lon, lat = row[3], row[4]
        cx, cy = int(lon / cell), int(lat / cell)
        best, best_km = None, LINK_KM
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for i in buckets.get((cx + dx, cy + dy), ()):
                    d = km((lon, lat), nodes[i])
                    if d < best_km:
                        best, best_km = i, d
        links.append(None if best is None else [best, round(best_km, 1)])
    print(f"{sum(l is not None for l in links)} of {len(links)} plants linked", file=sys.stderr)

    # Colour every line by the plant that reaches it first. Reach scales with size, so a large
    # dam colours a long stretch of line and a small wind farm only the lines next to it.
    adj = defaultdict(list)
    for k, e in enumerate(edges):
        adj[e["a"]].append((e["b"], e["km"], k))
        adj[e["b"]].append((e["a"], e["km"], k))
    best = [math.inf] * len(nodes)
    fuel_at = [-1] * len(nodes)
    heap = []
    for row, link in zip(plants["rows"], links):
        if link is None or row[5] < 50:
            continue
        reach = (row[5] / 100) ** 0.4
        cost = link[1] / reach
        if cost < best[link[0]]:
            best[link[0]] = cost
            fuel_at[link[0]] = row[2]
            heapq.heappush(heap, (cost, link[0], reach))
    while heap:
        cost, node, reach = heapq.heappop(heap)
        if cost > best[node]:
            continue
        for other, dist, _ in adj[node]:
            c = cost + dist / reach
            if c < best[other]:
                best[other] = c
                fuel_at[other] = fuel_at[node]
                heapq.heappush(heap, (c, other, reach))

    # Encode.
    node_flat, px, py = [], 0, 0
    for x, y in nodes:
        ix, iy = round(x * SCALE), round(y * SCALE)
        node_flat += [ix - px, iy - py]
        px, py = ix, iy
    edge_flat = []
    for e in edges:
        a, b = e["a"], e["b"]
        if best[b] < best[a]:
            a, b = b, a
            e["inner"] = e["inner"][::-1]
        fuel = fuel_at[a]
        edge_flat += [a, b, e["kv"], fuel, len(e["inner"])]
        px, py = round(nodes[a][0] * SCALE), round(nodes[a][1] * SCALE)
        for x, y in e["inner"]:
            ix, iy = round(x * SCALE), round(y * SCALE)
            edge_flat += [ix - px, iy - py]
            px, py = ix, iy

    fsa_raw = json.loads((RAW / "fsa_centroids.json").read_text())["fsa"]
    fsa = {}
    for code, (lon, lat, count, city) in fsa_raw.items():
        if count < 20:
            continue  # stray or mistyped postcodes
        prov = where(lon, lat)
        if prov is None:
            continue
        fsa[code] = [round(lon * SCALE), round(lat * SCALE), prov, city]
    print(f"{len(fsa)} FSAs", file=sys.stderr)

    people = people_on_lines(nodes, edges, plants, links)
    stem = write_hashed("grid", "grid", {
        "notice": "Power lines from Overture Maps (derived from OpenStreetMap, ODbL). "
                  "FSA points are the mean of Overture address points in each FSA.",
        "fuels": FUELS,
        "nodes": node_flat,
        "edges": edge_flat,
        "plants": links,
        "fsa": fsa,
        "people": people,
    })
    manifest["grid"] = stem
    (OUT / "map.json").write_text(json.dumps(manifest, separators=(",", ":")))
    size_kb = (OUT / "grid" / f"{stem}.json").stat().st_size / 1024
    print(f"wrote grid/{stem}.json ({size_kb:,.0f} KB)", file=sys.stderr)


if __name__ == "__main__":
    main()
