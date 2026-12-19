// The transmission grid: decoding, nearest-point lookups, shortest paths along the lines,
// and polyline helpers for drawing part of a line (pulses, routes being drawn in).
// All geometry is in projected units (unit sphere, see projection.ts); 1 unit ≈ 6371 km.

import type { Fuel } from './fuels';
import type { PeopleFile } from './people';
import { project } from './projection';

export const EARTH_KM = 6371;

export interface GridFile {
  notice: string;
  fuels: string[];
  nodes: number[];
  edges: number[];
  /** Per plant row: [node, link km] or null. */
  plants: ([number, number] | null)[];
  /** FSA → [lon, lat, province, city], lon and lat in 1/1000 degree. */
  fsa: Record<string, [number, number, string, string]>;
  /** Who depends on each line; missing from older files. */
  people?: PeopleFile;
}

export interface Edge {
  a: number;
  b: number;
  kv: number;
  fuel: Fuel | null;
  /** Projected points from node a to node b, flat [x, y, …]. */
  xy: Float64Array;
  /** Distance along the line at each point. */
  along: Float64Array;
  box: [number, number, number, number];
  phase: number;
}

export interface Fsa {
  code: string;
  /** The FSA's centre, or for a clicked place the exact point clicked. */
  p: [number, number];
  province: string;
  city: string;
  /** Set for a clicked place: how far (km) the nearest addresses are from it. */
  away?: number;
}

export interface Polyline {
  xy: Float64Array;
  along: Float64Array;
}

export class Grid {
  nodes: Float64Array;
  edges: Edge[] = [];
  /** For each node, the edges touching it. */
  adjacent: number[][];
  links: ([number, number] | null)[];
  fsas: Fsa[];
  /** Which connected piece of the grid each node belongs to. */
  component: Int32Array;

  constructor(file: GridFile) {
    const count = file.nodes.length / 2;
    this.nodes = new Float64Array(file.nodes.length);
    const lonlat = new Float64Array(file.nodes.length);
    let x = 0, y = 0;
    for (let i = 0; i < count; i++) {
      x += file.nodes[2 * i];
      y += file.nodes[2 * i + 1];
      lonlat[2 * i] = x;
      lonlat[2 * i + 1] = y;
      const [px, py] = project(x / 1000, y / 1000);
      this.nodes[2 * i] = px;
      this.nodes[2 * i + 1] = py;
    }
    this.adjacent = Array.from({ length: count }, () => []);
    const e = file.edges;
    let seed = 7;
    for (let i = 0; i < e.length; ) {
      const [a, b, kv, fuel, n] = [e[i], e[i + 1], e[i + 2], e[i + 3], e[i + 4]];
      i += 5;
      const xy = new Float64Array(2 * (n + 2));
      xy[0] = this.nodes[2 * a];
      xy[1] = this.nodes[2 * a + 1];
      let lx = lonlat[2 * a], ly = lonlat[2 * a + 1];
      for (let k = 0; k < n; k++) {
        lx += e[i + 2 * k];
        ly += e[i + 2 * k + 1];
        const [px, py] = project(lx / 1000, ly / 1000);
        xy[2 * (k + 1)] = px;
        xy[2 * (k + 1) + 1] = py;
      }
      i += 2 * n;
      xy[2 * (n + 1)] = this.nodes[2 * b];
      xy[2 * (n + 1) + 1] = this.nodes[2 * b + 1];
      const { along, box } = measure(xy);
      seed = (seed * 16807) % 2147483647;
      this.adjacent[a].push(this.edges.length);
      this.adjacent[b].push(this.edges.length);
      this.edges.push({ a, b, kv, fuel: fuel >= 0 ? (file.fuels[fuel] as Fuel) : null, xy, along, box, phase: seed / 2147483647 });
    }
    this.component = new Int32Array(count).fill(-1);
    for (let start = 0, id = 0; start < count; start++) {
      if (this.component[start] >= 0) continue;
      const stack = [start];
      this.component[start] = id;
      while (stack.length) {
        const node = stack.pop()!;
        for (const k of this.adjacent[node]) {
          const other = this.edges[k].a === node ? this.edges[k].b : this.edges[k].a;
          if (this.component[other] < 0) { this.component[other] = id; stack.push(other); }
        }
      }
      id++;
    }
    this.links = file.plants;
    this.fsas = Object.entries(file.fsa).map(([code, [lon, lat, province, city]]) => ({
      code, p: project(lon / 1000, lat / 1000), province, city,
    }));
  }

  /** The nearest node, optionally only on one connected piece of the grid. */
  nearestNode([px, py]: [number, number], component = -1): number {
    let best = -1, bestD = Infinity;
    for (let i = 0; i < this.nodes.length / 2; i++) {
      if (component >= 0 && this.component[i] !== component) continue;
      const d = (this.nodes[2 * i] - px) ** 2 + (this.nodes[2 * i + 1] - py) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  nearestFsa([px, py]: [number, number], province?: string | null): Fsa | null {
    let best: Fsa | null = null, bestD = Infinity;
    for (const f of this.fsas) {
      if (province && f.province !== province) continue;
      const d = (f.p[0] - px) ** 2 + (f.p[1] - py) ** 2;
      if (d < bestD) { bestD = d; best = f; }
    }
    return best;
  }

  /** Shortest distances (km) along the lines from one node, up to maxKm. */
  paths(start: number, maxKm: number): { km: Float64Array; via: Int32Array } {
    const n = this.nodes.length / 2;
    const km = new Float64Array(n).fill(Infinity);
    const via = new Int32Array(n).fill(-1);
    const heap = new MinHeap();
    km[start] = 0;
    heap.push(0, start);
    while (heap.size) {
      const [d, node] = heap.pop();
      if (d > km[node] || d > maxKm) continue;
      for (const k of this.adjacent[node]) {
        const edge = this.edges[k];
        const other = edge.a === node ? edge.b : edge.a;
        const nd = d + edge.along[edge.along.length - 1] * EARTH_KM;
        if (nd < km[other]) {
          km[other] = nd;
          via[other] = k;
          heap.push(nd, other);
        }
      }
    }
    return { km, via };
  }

  /** The route from `from` back to the search's start, as projected points in travel order. */
  route(from: number, via: Int32Array): number[] {
    const out: number[] = [this.nodes[2 * from], this.nodes[2 * from + 1]];
    let node = from;
    for (let guard = 0; via[node] >= 0 && guard < 100000; guard++) {
      const edge = this.edges[via[node]];
      const forward = edge.a === node;
      const m = edge.xy.length / 2;
      for (let k = 1; k < m; k++) {
        const j = forward ? k : m - 1 - k;
        out.push(edge.xy[2 * j], edge.xy[2 * j + 1]);
      }
      node = forward ? edge.b : edge.a;
    }
    return out;
  }
}

export function measure(xy: Float64Array | number[]): { along: Float64Array; box: [number, number, number, number] } {
  const m = xy.length / 2;
  const along = new Float64Array(m);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let k = 0; k < m; k++) {
    const x = xy[2 * k], y = xy[2 * k + 1];
    if (k) along[k] = along[k - 1] + Math.hypot(x - xy[2 * k - 2], y - xy[2 * k - 1]);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { along, box: [x0, y0, x1, y1] };
}

export function polyline(points: number[]): Polyline {
  const xy = Float64Array.from(points);
  return { xy, along: measure(xy).along };
}

/** Point at distance s along a polyline. */
export function pointAt({ xy, along }: Polyline, s: number): [number, number] {
  const m = along.length;
  if (s <= 0) return [xy[0], xy[1]];
  if (s >= along[m - 1]) return [xy[2 * m - 2], xy[2 * m - 1]];
  let lo = 0, hi = m - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (along[mid] <= s) lo = mid; else hi = mid;
  }
  const t = (s - along[lo]) / (along[hi] - along[lo] || 1);
  return [xy[2 * lo] + (xy[2 * hi] - xy[2 * lo]) * t, xy[2 * lo + 1] + (xy[2 * hi + 1] - xy[2 * lo + 1]) * t];
}

/** Add the stretch of a polyline between distances s0 and s1 to a path; returns its two ends. */
export function addStretch(path: Path2D | CanvasRenderingContext2D, line: Polyline, s0: number, s1: number): [[number, number], [number, number]] {
  const { xy, along } = line;
  const start = pointAt(line, s0);
  const end = pointAt(line, s1);
  path.moveTo(start[0], start[1]);
  for (let k = 0; k < along.length; k++) {
    if (along[k] <= s0) continue;
    if (along[k] >= s1) break;
    path.lineTo(xy[2 * k], xy[2 * k + 1]);
  }
  path.lineTo(end[0], end[1]);
  return [start, end];
}

/** Distance from a point to a polyline, both already in the same units. */
export function distanceTo(xy: Float64Array, px: number, py: number): number {
  let best = Infinity;
  for (let k = 0; k + 3 < xy.length; k += 2) {
    const [ax, ay, bx, by] = [xy[k], xy[k + 1], xy[k + 2], xy[k + 3]];
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + dx * t - px, ay + dy * t - py));
  }
  return best;
}

class MinHeap {
  private keys: number[] = [];
  private values: number[] = [];
  get size() { return this.keys.length; }
  push(key: number, value: number) {
    const { keys, values } = this;
    let i = keys.length;
    keys.push(key); values.push(value);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      keys[i] = keys[p]; values[i] = values[p];
      i = p;
    }
    keys[i] = key; values[i] = value;
  }
  pop(): [number, number] {
    const { keys, values } = this;
    const top: [number, number] = [keys[0], values[0]];
    const lastK = keys.pop()!, lastV = values.pop()!;
    if (keys.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        let mk = lastK;
        if (l < keys.length && keys[l] < mk) { m = l; mk = keys[l]; }
        if (r < keys.length && keys[r] < mk) { m = r; }
        if (m === i) break;
        keys[i] = keys[m]; values[i] = values[m];
        i = m;
      }
      keys[i] = lastK; values[i] = lastV;
    }
    return top;
  }
}
