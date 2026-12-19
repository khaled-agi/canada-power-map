// Who depends on each transmission line, and how many people an outage reaches.
// The counts are estimated by pipeline/grid_people.py from census population and the mapped
// lines: every grid point has one feeder, the line toward its main source.

import { EARTH_KM, type Edge, type Grid } from './grid';
import type { GridEvent } from './live';

export interface PeopleFile {
  year: number;
  /** Farther than this from a mapped line, a place is treated as off the mapped grid. */
  reachKm: number;
  codes: string[];
  /** Per node: index into codes, or -1. */
  province: number[];
  /** Per node: the edge toward its main source, -1 at that source, -2 unknown. */
  feeder: number[];
  /** Per node: the people served through it, so also through its feeder. */
  count: number[];
  /** People per occupied home, by province. */
  household: Record<string, number>;
  coverage: Record<string, number>;
}

/** The line feeding a place, and everything that depends on it. */
export interface Supply {
  node: number;
  /** Null when the place's main source connects at its own grid point. */
  edge: Edge | null;
  /** How far the place is from the grid point, km. */
  km: number;
  people: number;
  /** Lines beyond this one that are fed through it. */
  beyond: Edge[];
}

export class People {
  private homes = new WeakMap<GridEvent, number>();

  constructor(private grid: Grid, private file: PeopleFile) {}

  /** The grid point serving a place: the nearest in its province with a known source. */
  private home([px, py]: [number, number], province: string): { node: number; km: number } | null {
    const { nodes } = this.grid;
    const code = this.file.codes.indexOf(province);
    let node = -1, best = this.file.reachKm / EARTH_KM;
    for (let i = 0; i < this.file.feeder.length; i++) {
      if (this.file.feeder[i] === -2 || this.file.province[i] !== code) continue;
      const d = Math.hypot(nodes[2 * i] - px, nodes[2 * i + 1] - py);
      if (d < best) { best = d; node = i; }
    }
    return node < 0 ? null : { node, km: best * EARTH_KM };
  }

  private next(node: number): number {
    const k = this.file.feeder[node];
    if (k < 0) return -1;
    const e = this.grid.edges[k];
    return e.a === node ? e.b : e.a;
  }

  supply(p: [number, number], province: string): Supply | null {
    const home = this.home(p, province);
    if (!home || !this.file.count[home.node]) return null;
    const { node, km } = home;
    const k = this.file.feeder[node];
    const children = new Map<number, number[]>();
    for (let i = 0; i < this.file.feeder.length; i++) {
      const up = this.next(i);
      if (up >= 0) { const list = children.get(up); if (list) list.push(i); else children.set(up, [i]); }
    }
    const beyond: Edge[] = [];
    const stack = [...(children.get(node) ?? [])];
    while (stack.length) {
      const i = stack.pop()!;
      if (this.file.count[i]) beyond.push(this.grid.edges[this.file.feeder[i]]);
      stack.push(...(children.get(i) ?? []));
    }
    return { node, edge: k >= 0 ? this.grid.edges[k] : null, km, people: this.file.count[node], beyond };
  }

  /** Whether an outage is among the places that depend on a supply line. */
  reaches(supply: Supply, e: GridEvent): boolean {
    let node = this.homes.get(e);
    if (node === undefined) this.homes.set(e, (node = this.home(e.p, e.province)?.node ?? -1));
    for (; node >= 0; node = this.next(node)) if (node === supply.node) return true;
    return false;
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
