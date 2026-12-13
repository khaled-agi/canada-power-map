// The detailed base map (provinces at 1:10m, lakes, rivers, neighbours, cities) and the place
// lookup that names any clicked point with its postal area (FSA) and city.

import { decodeRing } from './data';
import { project } from './projection';

export interface BaseFile {
  provinces: Record<string, number[][]>;
  /** [rank, rings]: lower rank = more important. */
  lakes: [number, number[][]][];
  rivers: [number, number[]][];
  neighbours: number[][];
  /** [name, lon, lat (1/1000 degree), rank, population] */
  cities: [string, number, number, number, number][];
}

export interface PlacesFile {
  cell: number;
  x0: number;
  fsas: string[];
  cities: string[];
  /** [iy, [dx, fsa index, city index, …]] */
  rows: [number, number[]][];
}

export interface City {
  name: string;
  p: [number, number];
  rank: number;
  pop: number;
}

export class Base {
  provinces = new Map<string, Path2D>();
  country = new Path2D();
  /** Lakes and rivers grouped by rank, so each zoom draws the ranks it shows. */
  lakes: Path2D[] = [];
  rivers: Path2D[] = [];
  neighbours = new Path2D();
  cities: City[];

  constructor(file: BaseFile) {
    for (const [code, rings] of Object.entries(file.provinces)) {
      const path = new Path2D();
      for (const ring of rings) addRing(path, ring, true);
      this.provinces.set(code, path);
      this.country.addPath(path);
    }
    for (const [rank, rings] of file.lakes) {
      const path = (this.lakes[rank] ??= new Path2D());
      for (const ring of rings) addRing(path, ring, true);
    }
    for (const [rank, line] of file.rivers) addRing((this.rivers[rank] ??= new Path2D()), line, false);
    for (const ring of file.neighbours) addRing(this.neighbours, ring, true);
    this.cities = file.cities.map(([name, lon, lat, rank, pop]) => ({ name, p: project(lon / 1000, lat / 1000), rank, pop }));
  }
}

function addRing(path: Path2D, ring: number[], close: boolean) {
  let first = true;
  for (const [lon, lat] of decodeRing(ring)) {
    const [x, y] = project(lon, lat);
    if (first) path.moveTo(x, y);
    else path.lineTo(x, y);
    first = false;
  }
  if (close) path.closePath();
}

export class Places {
  private cell: number;
  private cells = new Map<number, [number, number]>();

  constructor(private file: PlacesFile) {
    this.cell = file.cell;
    for (const [iy, flat] of file.rows) {
      let ix = file.x0;
      for (let i = 0; i < flat.length; i += 3) {
        ix += flat[i];
        this.cells.set(key(ix, iy), [flat[i + 1], flat[i + 2]]);
      }
    }
  }

  /** The postal area and city at a point: from its own square, or the nearest square with
   *  addresses within `reach` squares. `km` is how far that square is. */
  at(lon: number, lat: number, reach = 8): { fsa: string; city: string; km: number } | null {
    const fx = lon / this.cell, fy = lat / this.cell;
    const cx = Math.floor(fx), cy = Math.floor(fy);
    const shrink = Math.cos((lat * Math.PI) / 180);
    let best: [number, number] | null = null, bestD = Infinity;
    for (let r = 0; r <= reach; r++) {
      // Search ring by ring; once a hit is found, one more ring can still hold a nearer square.
      if (best && r * Math.min(1, shrink) > Math.sqrt(bestD) + 1) break;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const hit = this.cells.get(key(cx + dx, cy + dy));
          if (!hit) continue;
          const d = ((cx + dx + 0.5 - fx) * shrink) ** 2 + (cy + dy + 0.5 - fy) ** 2;
          if (d < bestD) { bestD = d; best = hit; }
        }
      }
    }
    if (!best) return null;
    return { fsa: this.file.fsas[best[0]], city: this.file.cities[best[1]], km: Math.sqrt(bestD) * this.cell * 111 };
  }

  /** Whether a point lies in a postal area: its own square, or one next to it, belongs to it. */
  holds(code: string, lon: number, lat: number): boolean {
    const index = this.file.fsas.indexOf(code);
    const cx = Math.floor(lon / this.cell), cy = Math.floor(lat / this.cell);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (this.cells.get(key(cx + dx, cy + dy))?.[0] === index) return true;
    return false;
  }

  /** Where a postal area is, from the squares it holds: the square nearest their middle (so it
   *  lands where people live) and the city most of them name. For areas with no address centre. */
  centre(code: string): { lon: number; lat: number; city: string } | null {
    const index = this.file.fsas.indexOf(code);
    if (index < 0) return null;
    const mine: [number, number, number][] = [];
    for (const [k, [fsa, city]] of this.cells) if (fsa === index) { const ix = Math.floor(k / 4096); mine.push([ix, k - ix * 4096, city]); }
    if (!mine.length) return null;
    const mx = mine.reduce((a, c) => a + c[0], 0) / mine.length, my = mine.reduce((a, c) => a + c[1], 0) / mine.length;
    let best = mine[0], bestD = Infinity;
    const votes = new Map<number, number>();
    for (const c of mine) {
      const d = (c[0] - mx) ** 2 + (c[1] - my) ** 2;
      if (d < bestD) { bestD = d; best = c; }
      votes.set(c[2], (votes.get(c[2]) ?? 0) + 1);
    }
    const city = [...votes].sort((a, b) => b[1] - a[1])[0][0];
    return { lon: (best[0] + 0.5) * this.cell, lat: (best[1] + 0.5) * this.cell, city: this.file.cities[city] };
  }
}

const key = (ix: number, iy: number) => ix * 4096 + iy;
