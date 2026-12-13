// Live grid events (outages and planned interruptions), published every 15 minutes by the
// "Live grid events" workflow to the repository's `live` branch.

import { project } from './projection';

export interface LiveFile {
  updated: string;
  sources: { name: string; licence: string; url: string; ok: boolean; version?: string }[];
  /** [lon, lat, customers, start, estimated restoration, status, cause, province] */
  outages: [number, number, number, string, string, string, string, string][];
  /** [lon0, lat0, dlon, dlat, …] in 1/10000 degree */
  areas: number[][];
  /** [lon, lat, customers, start, end, cause, province] */
  planned: [number, number, number, string, string, string, string][];
}

export interface GridEvent {
  kind: 'outage' | 'planned';
  lon: number;
  lat: number;
  p: [number, number];
  customers: number;
  start: string;
  end: string; // estimated restoration for an outage, planned end otherwise
  status: string;
  cause: string;
  province: string;
}

export interface Live {
  updated: Date;
  sources: LiveFile['sources'];
  outages: GridEvent[];
  planned: GridEvent[];
  areas: Path2D;
  provinces: Set<string>; // provinces whose utility feed was read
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
  out.push(`${import.meta.env.BASE_URL}data/live.json`);
  return out;
}

export async function loadLive(): Promise<Live | null> {
  for (const url of urls()) {
    try {
      const response = await fetch(`${url}?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
      if (!response.ok) continue;
      return parse(await response.json());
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
  const outages = file.outages.map(([lon, lat, customers, start, end, status, cause, province]) => ({
    kind: 'outage' as const, lon, lat, p: project(lon, lat), customers, start, end, status, cause, province,
  }));
  const planned = file.planned.map(([lon, lat, customers, start, end, cause, province]) => ({
    kind: 'planned' as const, lon, lat, p: project(lon, lat), customers, start, end, status: '', cause, province,
  }));
  const provinces = new Set<string>();
  if (file.sources.some((s) => s.ok && s.name === 'Hydro-Québec')) provinces.add('QC');
  return { updated: new Date(file.updated), sources: file.sources, outages, planned, areas, provinces };
}

/** "YYYY-MM-DD HH:MM" (utility local time) → parts, without guessing a time zone. */
export function parts(stamp: string): { day: string; hour: number; minute: number } | null {
  const m = stamp.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})/);
  return m ? { day: m[1], hour: Number(m[2]), minute: Number(m[3]) } : null;
}

/** Today's date where the utility is (Eastern time for Hydro-Québec), as YYYY-MM-DD. */
export function utilityToday(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export function utilityNow(): string {
  const d = new Date();
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
