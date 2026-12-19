// Who depends on each transmission line, and how many people an outage reaches.
// The counts are estimated by pipeline/grid_people.py from census population and the mapped
// lines: a place depends on a line when more than half its power arrives through it.

import { EARTH_KM, type Edge, type Grid } from './grid';
import type { GridEvent } from './live';
import { project, unproject } from './projection';

export interface PeopleFile {
  year: number;
  /** Farther than this from a mapped line, a place is treated as off the mapped grid. */
  reachKm: number;
  /** Population joins the grid by squares of this many degrees, from each square's middle. */
  cell: number;
  codes: string[];
  /** Per node: index into codes, or -1. */
  province: number[];
  /** Per node: the edges that bring it more than half its power, nearest first. Empty when no
   *  single line does, null when no plant in its province reaches it. */
  chain: (number[] | null)[];
  /** Per node: the people whose nearest grid point it is. */
  people: number[];
  /** People per occupied home, by province. */
  household: Record<string, number>;
  coverage: Record<string, number>;
}

/** The line feeding a place, and everything that depends on it. */
export interface Supply {
  node: number;
  /** Null when no single line brings the place most of its power. */
  edge: Edge | null;
  /** How far the place is from the grid point, km. */
  km: number;
  people: number;
  /** Lines beyond this one that are fed through it. */
  beyond: Edge[];
  /** The grid points that depend on the line, or on this grid point if there is no one line. */
  nodes: Set<number>;
}

export class People {
  private homes = new WeakMap<GridEvent, number>();

  constructor(private grid: Grid, private file: PeopleFile) {}

  /** The grid point serving a place: the nearest in its province with a known source. Looked up
   *  from the middle of the place's square, so it's the point its neighbours were counted at. */
  private home(p: [number, number], province: string): { node: number; km: number } | null {
    const { nodes } = this.grid;
    const { cell } = this.file;
    const middle = (v: number) => (Math.floor(v / cell) + 0.5) * cell;
    const [lon, lat] = unproject(p[0], p[1]);
    const [px, py] = project(middle(lon), middle(lat));
    const code = this.file.codes.indexOf(province);
    let node = -1, best = this.file.reachKm / EARTH_KM;
    for (let i = 0; i < this.file.chain.length; i++) {
      if (!this.file.chain[i] || this.file.province[i] !== code) continue;
      const d = Math.hypot(nodes[2 * i] - px, nodes[2 * i + 1] - py);
      if (d < best) { best = d; node = i; }
    }
    return node < 0 ? null : { node, km: Math.hypot(nodes[2 * node] - p[0], nodes[2 * node + 1] - p[1]) * EARTH_KM };
  }

  supply(p: [number, number], province: string): Supply | null {
    const home = this.home(p, province);
    if (!home) return null;
    const { chain, people: at } = this.file;
    const feeder = chain[home.node]![0] ?? -1;
    const nodes = new Set<number>(), beyond = new Set<number>();
    let people = 0;
    chain.forEach((path, i) => {
      // Follow the point's chain until it reaches the line, or this grid point.
      let node = i, step = 0;
      if (!path) return;
      if (feeder >= 0) step = path.indexOf(feeder);
      else {
        while (node !== home.node && step < path.length) {
          const e = this.grid.edges[path[step++]];
          node = e.a === node ? e.b : e.a;
        }
        if (node !== home.node) return;
      }
      if (step < 0) return;
      nodes.add(i);
      people += at[i];
      if (at[i]) for (const k of path.slice(0, step)) beyond.add(k);
    });
    return { ...home, edge: feeder >= 0 ? this.grid.edges[feeder] : null, people, nodes, beyond: [...beyond].map((k) => this.grid.edges[k]) };
  }

  /** Whether an outage is among the places that depend on a supply line. */
  reaches(supply: Supply, e: GridEvent): boolean {
    let node = this.homes.get(e);
    if (node === undefined) this.homes.set(e, (node = this.home(e.p, e.province)?.node ?? -1));
    return supply.nodes.has(node);
  }

  /** Utility customers as people, using the province's people per home. Null if unknown. */
  persons(events: GridEvent[]): number | null {
    let total = 0;
    for (const e of events) {
      if (!e.customers) continue;
      const size = this.file.household[e.province];
      if (!size) return null;
      total += e.customers * size;
    }
    return total || null;
  }

  /** The share of a province's people the pipeline could place on a mapped line. */
  coverage(province: string): number { return this.file.coverage[province] ?? 0; }

  perHome(province: string): number | null { return this.file.household[province] ?? null; }
}
