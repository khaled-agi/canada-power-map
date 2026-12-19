"""Estimate how many people depend on each transmission line.

No utility publishes this, so it is an estimate from public data:

1. Each postal area's 2021 Census population (Statistics Canada table 98-10-0019-01) is spread
   over its addresses in 0.05 degree squares, and each square joins the nearest mapped grid point
   in its province, up to REACH_KM away.
2. Each grid point draws on every plant in its province, weighted by output and by distance along
   the lines, the same weighting the site uses to trace a place. Each plant's share arrives along
   the shortest route, so a point's power is split over several lines where the grid is meshed.
3. A point depends on a line when more than half of its power arrives through it. Those lines form
   one unbroken path from the point, its "chain". The people who depend on a line are everyone
   whose chain includes it.

At the end of a single line that is everyone beyond it. On a busy corridor with other ways around,
it is few people, however much power the line carries. Real grids reroute when a line fails, so
this is who a line normally serves, not who would lose power without it.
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


def chains(province: list[str | None], edges: list[tuple[int, int, float]],
           sources: list[tuple[int, float, float, str]]) -> list[list[int] | None]:
    """For each node, the edges that bring it more than half its power, nearest first.

    Empty when no single line does; None when no plant in its province reaches it.
    sources: (node, average MW, km from the plant to the node, the plant's province)."""
    adjacent = [[] for _ in province]
    for k, (a, b, km) in enumerate(edges):
        if a != b:
            adjacent[a].append((b, km, k))
            adjacent[b].append((a, km, k))
    plants = defaultdict(lambda: defaultdict(list))
    for node, mw, link, code in sources:
        if mw > 0:
            plants[code][node].append((mw, link))
    return [chain(i, adjacent, plants[code]) if code in plants else None for i, code in enumerate(province)]


def chain(start: int, adjacent: list, plants: dict[int, list[tuple[float, float]]]) -> list[int] | None:
    dist, via, order, done = {start: 0.0}, {}, [], set()
    heap = [(0.0, start)]
    left = len(plants)
    while heap and left:
        d, node = heapq.heappop(heap)
        if node in done:
            continue
        done.add(node)
        order.append(node)
        left -= node in plants
        for other, km, k in adjacent[node]:
            if d + km < dist.get(other, math.inf):
                dist[other], via[other] = d + km, (node, k)
                heapq.heappush(heap, (d + km, other))
    # Add up, from the far ends back to the start, the power arriving through each node.
    power = {n: sum(mw * decay(dist[n] + link) for mw, link in plants.get(n, ())) for n in order}
    main: dict[int, int] = {}
    for node in reversed(order):
        if node != start:
            parent = via[node][0]
            power[parent] += power[node]
            if parent not in main or power[node] > power[main[parent]]:
                main[parent] = node
    if not power[start]:
        return None
    out, node = [], start
    while node in main and power[main[node]] > power[start] / 2:
        node = main[node]
        out.append(via[node][1])
    return out


class Nearest:
    """The nearest node with a known source in one province, within REACH_KM."""

    CELL = 0.5

    def __init__(self, nodes, province, chain) -> None:
        self.nodes = nodes
        self.buckets = defaultdict(list)
        for i, (x, y) in enumerate(nodes):
            if chain[i] is not None:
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


def estimate(nodes, province, edges, sources, population, spread, cell: float):
    """(chain per node, people at each node, share of each province's people placed on the grid).

    spread: {FSA: [[ix, iy, addresses], …]} in squares of `cell` degrees."""
    chain_of = chains(province, edges, sources)
    nearest = Nearest(nodes, province, chain_of)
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
    coverage = {code: round(placed[code] / total, 3) for code, total in sorted(everyone.items()) if total}
    return chain_of, [round(v) for v in at_node], coverage


def path_nodes(start: int, chain: list[int], edges) -> list[int]:
    """The nodes a chain passes, from its start."""
    out = [start]
    for k in chain:
        a, b = edges[k][0], edges[k][1]
        out.append(b if a == out[-1] else a)
    return out


def dependents(node: int, chain_of, at_node, edges) -> int:
    """People who depend on the line feeding a node, or on the node itself when no single line
    feeds it. The site does the same in web/src/people.ts."""
    first = chain_of[node][0] if chain_of[node] else None
    total = 0
    for i, chain in enumerate(chain_of):
        if chain is None or not at_node[i]:
            continue
        if (first in chain) if first is not None else (node in path_nodes(i, chain, edges)):
            total += at_node[i]
    return total
