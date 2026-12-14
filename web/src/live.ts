// Live grid events (outages and planned interruptions), published every 15 minutes by the
// "Live grid events" workflow to the repository's `live` branch.

import { project } from './projection';

export interface LiveSource {
  name: string;
  province: string;
  map: string;
  licence: string;
  ok: boolean;
  outages: number;
  planned: number;
  scope?: "planned" | "outages_and_planned";
}

export interface LiveFile {
  updated: string;
  sources: LiveSource[];
  /** [lon, lat, customers, start, estimated restoration, status, cause, province, place, source] */
  outages: [number, number, number, string, string, string, string, string, string, number][];
  /** [lon0, lat0, dlon, dlat, …] in 1/10000 degree */
  areas: number[][];
  /** [lon, lat, customers, start, end, cause, province, place, source] */
  planned: [number, number, number, string, string, string, string, string, number][];
}

export interface GridEvent {
  kind: 'outage' | 'planned';
  lon: number;
  lat: number;
  p: [number, number];
  customers: number; // 0 when the utility doesn't say
  start: string; // UTC, "YYYY-MM-DDTHH:MMZ", or empty
  end: string; // estimated restoration for an outage, planned end otherwise
  status: string;
  cause: string;
  province: string;
  place: string; // the utility's own name for where it is, or empty
  utility: string;
}

export interface Live {
  updated: Date;
  sources: LiveSource[];
  outages: GridEvent[];
  planned: GridEvent[];
  areas: Path2D;
  provinces: Set<string>; // provinces with at least one utility feed read
}

/** Where the live file is: the `live` branch of the repository serving this site, or the
 *  snapshot built with the site (local runs, or if the branch can't be read). */
function urls(): string[] {
  const out: string[] = [];
  const { hostname, pathname } = location;
  if (hostname.endsWith('.github.io')) {
    const owner = hostname.split('.')[0];
    const repo = pathname.split('/')[1] || `${owner}.github.io`;
    out.push(`https://raw.githubusercontent.com/${owner}/${repo}/live/live.json`);
  }
  // Preview builds (VITE_DATA_BASE set) run off github.io: read this repository's live branch.
  if (import.meta.env.VITE_DATA_BASE && !out.length) out.push('https://raw.githubusercontent.com/khaled-agi/canada-power-map/live/live.json');
  out.push(`${import.meta.env.BASE_URL}data/live.json`);
  return out;
}

export async function loadLive(): Promise<Live | null> {
  for (const url of urls()) {
    try {
      const response = await fetch(`${url}?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
      if (!response.ok) continue;
      const file = (await response.json()) as LiveFile;
      if (!file.sources?.[0] || !('province' in file.sources[0])) continue; // an older file
      return parse(file);
    } catch {
      // try the next place
    }
  }
  return null;
}

function parse(file: LiveFile): Live {
  const areas = new Path2D();
  for (const ring of file.areas) {
    let x = 0, y = 0;
    for (let i = 0; i + 1 < ring.length; i += 2) {
      x += ring[i];
      y += ring[i + 1];
      const [px, py] = project(x / 10000, y / 10000);
      if (i === 0) areas.moveTo(px, py);
      else areas.lineTo(px, py);
    }
    areas.closePath();
  }
  const utility = (i: number) => file.sources[i]?.name ?? '';
  const outages = file.outages.map(([lon, lat, customers, start, end, status, cause, province, place, source]) => ({
    kind: 'outage' as const, lon, lat, p: project(lon, lat), customers, start, end, status, cause, province, place, utility: utility(source),
  }));
  const planned = file.planned.map(([lon, lat, customers, start, end, cause, province, place, source]) => ({
    kind: 'planned' as const, lon, lat, p: project(lon, lat), customers, start, end, status: '', cause, province, place, utility: utility(source),
  }));
  const provinces = new Set(file.sources.filter((s) => s.ok && s.scope !== "planned" && !s.name.includes("planned notices only")).map((s) => s.province));
  return { updated: new Date(file.updated), sources: file.sources, outages, planned, areas, provinces };
}

/** Each province's clock, for showing a utility's times the way its customers read them. */
export const PROVINCE_ZONE: Record<string, string> = {
  BC: 'America/Vancouver', AB: 'America/Edmonton', SK: 'America/Regina', MB: 'America/Winnipeg',
  ON: 'America/Toronto', QC: 'America/Toronto', NB: 'America/Moncton', NS: 'America/Halifax',
  PE: 'America/Halifax', NL: 'America/St_Johns', YT: 'America/Whitehorse', NT: 'America/Yellowknife', NU: 'America/Iqaluit',
};

/** "YYYY-MM-DDTHH:MMZ" → a Date, or null. */
export function instant(stamp: string): Date | null {
  if (!stamp) return null;
  const d = new Date(stamp.replace('Z', ':00Z'));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A stamp this many days from now, comparable with the file's stamps. */
export function stampIn(days: number): string {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 16) + 'Z';
}
