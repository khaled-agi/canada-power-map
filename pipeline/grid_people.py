"""Estimate how many people depend on each transmission line.

No utility publishes this, so it is an estimate from public data:

1. Each postal area's 2021 Census population (Statistics Canada table 98-10-0019-01) is spread
   over its addresses in 0.05 degree squares, and each square joins the nearest mapped grid point
   in its province, up to REACH_KM away.
2. Each grid point's main source is the plant with the most output there, discounted by distance
   along the lines, the same weighting the site uses to trace a place. The line leading toward
   that plant is the point's "feeder".
3. The people who depend on a feeder are everyone at that point plus everyone beyond it, whose
   own feeders lead through it.

A step toward the main source always raises the discounted output, so feeders never form a loop
and nobody is counted twice. Real grids are meshed: if one line fails, power is usually rerouted,
so this is who a line normally serves, not who would lose power without it.
"""

from __future__ import annotations

import csv
import heapq
import math
import re
from collections import defaultdict
from pathlib import Path

REACH_KM = 75  # farther from any mapped line, a community is treated as off the mapped grid
HALF_KM = 150  # the distance at which a plant counts for half; decay() in web/src/main.ts
NONE, PLANT = -2, -1  # feeder values: no known source; the main source connects right here

LETTER = {"A": "NL", "B": "NS", "C": "PE", "E": "NB", "G": "QC", "H": "QC", "J": "QC", "K": "ON",
          "L": "ON", "M": "ON", "N": "ON", "P": "ON", "R": "MB", "S": "SK", "T": "AB", "V": "BC", "Y": "YT"}


def province_of(fsa: str) -> str | None:
    if fsa[0] == "X":
        return "NU" if fsa in ("X0A", "X0B", "X0C") else "NT"
    return LETTER.get(fsa[0])


def load_population(path: Path) -> dict[str, tuple[int, int]]:
    """{FSA: (people, homes occupied by their usual residents)} from StatCan's table."""
    with open(path, encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        names = reader.fieldnames or []
        def column(text: str) -> str:
            found = [n for n in names if text.lower() in n.lower()]
            if len(found) != 1:
                raise ValueError(f"Census table: expected one column with '{text}', found {found} in {names}")
            return found[0]
        people, homes = column("Population, 2021"), column("occupied by usual residents")
        out, canada = {}, None
        for row in reader:
            geo = row["GEO"].strip()
            count = lambda name: int(float(row[name])) if re.match(r"[\d.]*\d", row[name] or "") else 0
            if geo.startswith("Canada"):
                canada = count(people)
            elif re.match(r"[A-Z]\d[A-Z]\b", geo):
                out[geo[:3]] = (count(people), count(homes))
    total = sum(p for p, _ in out.values())
    if not canada or abs(total - canada) > 0.02 * canada:
        raise ValueError(f"Census table: postal areas add up to {total:,}, Canada is {canada}")
    return out


def household_sizes(population: dict[str, tuple[int, int]]) -> dict[str, float]:
    """People per occupied home in each province, to turn utility customers into people."""
    sums = defaultdict(lambda: [0, 0])
    for fsa, (people, homes) in population.items():
        code = province_of(fsa)
        if code:
            sums[code][0] += people
            sums[code][1] += homes
    return {code: round(p / h, 2) for code, (p, h) in sorted(sums.items()) if h}


def decay(km: float) -> float:
    return 1 / (1 + (km / HALF_KM) ** 2)


def feeders(province: list[str | None], edges: list[tuple[int, int, float]],
            sources: list[tuple[int, float, float]]) -> list[int]:
    """For each node, the edge toward its main source, or PLANT or NONE.

    sources: (node, average MW, km from the plant to the node). Plants only serve their own
    province, as in the site's traces."""
    adjacent = defaultdict(list)
    for k, (a, b, km) in enumerate(edges):
        if a != b and province[a] and province[a] == province[b]:
            adjacent[a].append((b, km, k))
            adjacent[b].append((a, km, k))
    best = [0.0] * len(province)
    feeder = [NONE] * len(province)
    for start, mw, link in sources:
        if mw <= 0 or not province[start]:
            continue
        dist = {start: link}
        via = {start: PLANT}
        heap = [(link, start)]
        while heap:
            d, node = heapq.heappop(heap)
            if d > dist[node]:
                continue
            value = mw * decay(d)
            if value > best[node]:
                best[node], feeder[node] = value, via[node]
            for other, km, k in adjacent[node]:
                nd = d + km
                if nd < dist.get(other, math.inf):
                    dist[other], via[other] = nd, k
                    heapq.heappush(heap, (nd, other))
    return feeder


def totals(feeder: list[int], edges: list[tuple[int, int, float]], at_node: list[float]) -> list[float]:
    """People at each node plus everyone whose power comes through it."""
    def parent(i: int) -> int:
        if feeder[i] < 0:
            return -1
        a, b, _ = edges[feeder[i]]
        return b if a == i else a
    waiting = [0] * len(feeder)
    for i in range(len(feeder)):
        if parent(i) >= 0:
            waiting[parent(i)] += 1
    total = list(at_node)
    ready = [i for i, n in enumerate(waiting) if n == 0]
    done = 0
    while ready:
        i = ready.pop()
        done += 1
        p = parent(i)
        if p >= 0:
            total[p] += total[i]
            waiting[p] -= 1
            if waiting[p] == 0:
                ready.append(p)
    if done != len(feeder):
        raise ValueError("Feeders form a loop")
    return total


class Nearest:
    """The nearest node with a known source in one province, within REACH_KM."""

    CELL = 0.5

    def __init__(self, nodes, province, feeder) -> None:
        self.nodes = nodes
        self.buckets = defaultdict(list)
        for i, (x, y) in enumerate(nodes):
            if feeder[i] != NONE:
                self.buckets[province[i], math.floor(x / self.CELL), math.floor(y / self.CELL)].append(i)

    def __call__(self, lon: float, lat: float, code: str | None) -> int | None:
        shrink = math.cos(math.radians(lat))
        reach = REACH_KM / 111.32
        cx, cy = math.floor(lon / self.CELL), math.floor(lat / self.CELL)
        rx, ry = math.ceil(reach / max(shrink, 0.1) / self.CELL), math.ceil(reach / self.CELL)
        best, best_d = None, reach
        for dx in range(-rx, rx + 1):
            for dy in range(-ry, ry + 1):
                for i in self.buckets.get((code, cx + dx, cy + dy), ()):
                    x, y = self.nodes[i]
                    d = math.hypot((x - lon) * shrink, y - lat)
                    if d < best_d:
                        best, best_d = i, d
        return best


def estimate(nodes, province, edges, sources, population, spread, cell: float) -> tuple[list[int], list[int], dict[str, float]]:
    """(feeder per node, people per node, share of each province's people placed on the grid).

    spread: {FSA: [[ix, iy, addresses], …]} in squares of `cell` degrees."""
    feeder = feeders(province, edges, sources)
    nearest = Nearest(nodes, province, feeder)
    at_node = [0.0] * len(nodes)
    placed, everyone = defaultdict(float), defaultdict(float)
    found: dict[tuple[int, int, str], int | None] = {}
    for fsa, (people, _) in population.items():
        code = province_of(fsa)
        if not code:
            continue
        everyone[code] += people
        squares = spread.get(fsa, [])
        addresses = sum(n for _, _, n in squares)
        for ix, iy, n in squares:
            key = (ix, iy, code)
            if key not in found:
                found[key] = nearest((ix + 0.5) * cell, (iy + 0.5) * cell, code)
            if found[key] is not None:
                share = people * n / addresses
                at_node[found[key]] += share
                placed[code] += share
    people = [round(v) for v in totals(feeder, edges, at_node)]
    coverage = {code: round(placed[code] / total, 3) for code, total in sorted(everyone.items()) if total}
    return feeder, people, coverage
