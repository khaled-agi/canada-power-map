// Live grid events (outages and planned interruptions), published about every 15 minutes by the
// "Live grid events" workflow to the repository's `live` branch.

import { clock } from './clock';
import { SOURCES, statusOf, worst, type Health, type Status } from './freshness';
import { project } from './projection';

export interface LiveSource {
  id: string;
  name: string;
  province: string;
  map: string;
  licence: string;
  ok: boolean;
  outages: number;
  planned: number;
  scope?: 'planned' | 'outages_and_planned';
  health: Health;
  /** From a recorded moment, not the latest reading. */
  recorded?: boolean;
}

/** What the pipeline knows about a row beyond the utility's own fields (pipeline/live.py). */
interface More {
  id?: string; state?: string; why?: string; first?: string; last?: string; late?: 1; unknown?: 1; atMost?: 1; n?: number;
  sharedWith?: string; history?: [string, number | null][];
}
export interface LiveFile {
  updated: string;
  sources: (Omit<LiveSource, 'id' | 'health'> & Partial<Pick<LiveSource, 'id' | 'health'>>)[];
  /** [lon, lat, customers, start, estimated restoration, status, cause, province, place, source, more] */
  outages: [number, number, number, string, string, string, string, string, string, number, More?][];
  /** [lon0, lat0, dlon, dlat, …] in 1/10000 degree */
  areas: number[][];
  /** [lon, lat, customers, start, end, cause, province, place, source, more] */
  planned: [number, number, number, string, string, string, string, string, number, More?][];
  restored?: { id: string; basis: string; endedAt: string; province: string }[];
  totals?: { active: { outages: number; customers: number } };
  /** One total an hour for two days, then one every six hours for two weeks. */
  trend?: { at: string; outages: number; customers: number; of: string }[];
  /** Which utilities this file's total covers, as a mark: totals compare only when it matches. */
  covers?: string;
}

/** Why an outage can't be vouched for now. Empty for an active one. */
export type Why = '' | 'source' | 'missing' | 'expired' | 'zero' | 'frozen';

export interface GridEvent {
  id: string;
  kind: 'outage' | 'planned';
  lon: number;
  lat: number;
  p: [number, number];
  customers: number; // customer connections; 0 when the utility doesn't say (see unknown)
  unknown: boolean; // the utility gives no number
  atMost: boolean; // the number is a published ceiling, such as "fewer than 20"
  start: string; // UTC, "YYYY-MM-DDTHH:MMZ", or empty
  end: string; // estimated restoration for an outage, planned end otherwise
  status: string;
  cause: string;
  province: string;
  place: string; // the utility's own name for where it is, or empty
  utility: string;
  source: number;
  why: Why;
  first: string; // when this site first saw it
  last: string; // when its utility last listed it
  count: number; // how many outages this stands for: more than 1 for a utility's regional total
  shared: boolean; // another utility reports the same outage: counted there
  history: [string, number | null][];
}

export interface Live {
  updated: Date;
  sources: LiveSource[];
  /** Outages their utility lists now and we have no reason to doubt. Totals use only these. */
  outages: GridEvent[];
  unconfirmed: GridEvent[];
  planned: GridEvent[];
  restored: { id: string; basis: string; endedAt: string; province: string }[];
  areas: Path2D;
  total: { outages: number; customers: number } | null;
  trend: { at: string; outages: number; customers: number; of: string }[];
  covers: string;
  /** Set when this is a recorded moment from the archive. */
  recorded?: Date;
}

export const covers = (s: LiveSource) => s.scope !== 'planned' && !s.name.includes('planned notices only');
export const sourceStatus = (s: LiveSource, now = clock()): Status => s.recorded ? (s.ok ? 'historical' : 'unavailable') : statusOf(SOURCES[s.id] ?? { kind: 'observation', read: [30, 90] }, s.health, now);

/** How current outage information is for a province, or for Canada. "none" when no utility
 *  there is connected at all, which is different from one that can't be read. */
export function provinceStatus(live: Live, code?: string): Status {
  const list = live.sources.filter((s) => covers(s) && (!code || s.province === code)).map((s) => sourceStatus(s));
  if (!list.length) return 'none';
  if (list.includes('historical')) return 'historical';
  const usable = list.filter((s) => s === 'live' || s === 'delayed');
  // One utility out of many failing makes the picture partial, not stale: the lists say which.
  return usable.length ? worst(usable) : worst(list);
}
/** Whether a utility's outages can be relied on for the moment shown. */
export const readable = (s: Status) => s === 'live' || s === 'delayed' || s === 'historical';
export const covered = (live: Live, code: string) => readable(provinceStatus(live, code));

/** Outages and customers, keeping apart exact numbers, ceilings and numbers not given. */
export interface Tally { outages: number; customers: number; atMost: number; unknown: number }
export function tally(events: GridEvent[]): Tally {
  const t = { outages: 0, customers: 0, atMost: 0, unknown: 0 };
  for (const e of events) {
    if (e.shared) continue;
    t.outages += e.count;
    if (e.unknown) t.unknown++;
    else { t.customers += e.customers; if (e.atMost) t.atMost++; }
  }
  return t;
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

export async function fetchLive(): Promise<LiveFile | null> {
  for (const url of urls()) {
    try {
      const response = await fetch(`${url}?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
      if (!response.ok) continue;
      const file = (await response.json()) as LiveFile;
      if (!file.sources?.[0] || !('province' in file.sources[0]) || !Number.isFinite(Date.parse(file.updated))) continue; // an older file
      return file;
    } catch {
      // try the next place
    }
  }
  return null;
}
export const loadLive = async (): Promise<Live | null> => { const file = await fetchLive(); return file && parse(file); };

/** Sources with their identifier and health, filled in for files made before those existed. */
export function liveSources(file: LiveFile): LiveSource[] {
  const known = Object.values(SOURCES);
  return file.sources.map((s) => ({
    ...s,
    id: s.id ?? known.find((k) => k.label.en === s.name)?.id ?? s.name,
    health: s.health ?? (s.ok ? { retrieved: file.updated } : { error: { kind: 'error', message: '' } }),
  }));
}

/** An estimate this long past with no update can't be relied on (as in pipeline/reconcile.py). */
const EXPIRED_MS = 24 * 3600000;

export function parse(file: LiveFile, now = Date.now()): Live {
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
  const sources = liveSources(file);
  const common = (source: number, m: More | undefined, customers: number) => ({
    source, utility: sources[source]?.name ?? '', customers, id: m?.id ?? '',
    unknown: m ? Boolean(m.unknown) : !customers, atMost: Boolean(m?.atMost), first: m?.first ?? '', last: m?.last ?? file.updated,
    count: m?.n ?? 1, shared: Boolean(m?.sharedWith), history: m?.history ?? [],
  });
  const all: GridEvent[] = file.outages.map(([lon, lat, customers, start, end, status, cause, province, place, source, more]) => {
    let why = (more?.why ?? '') as Why;
    const due = instant(end)?.getTime();
    // The page can be open, or the file late, long after the pipeline judged this.
    if (!why && due && now - due > EXPIRED_MS) why = 'expired';
    return { kind: 'outage' as const, lon, lat, p: project(lon, lat), start, end, status, cause, province, place, why, ...common(source, more, customers) };
  });
  const planned: GridEvent[] = file.planned.map(([lon, lat, customers, start, end, cause, province, place, source, more]) => ({
    kind: 'planned' as const, lon, lat, p: project(lon, lat), start, end, status: '', cause, province, place, why: (more?.why ?? '') as Why, ...common(source, more, customers),
  }));
  return { updated: new Date(file.updated), sources, outages: all.filter((e) => !e.why), unconfirmed: all.filter((e) => e.why), planned, restored: file.restored ?? [], areas,
    total: file.totals?.active ?? null, trend: file.trend ?? [], covers: file.covers ?? '' };
}

/** Each province's clock, for showing a utility's times the way its customers read them. */
export const PROVINCE_ZONE: Record<string, string> = {
  BC: 'America/Vancouver', AB: 'America/Edmonton', SK: 'America/Regina', MB: 'America/Winnipeg',
  ON: 'America/Toronto', QC: 'America/Toronto', NB: 'America/Moncton', NS: 'America/Halifax',
  PE: 'America/Halifax', NL: 'America/St_Johns', YT: 'America/Whitehorse', NT: 'America/Yellowknife', NU: 'America/Iqaluit',
};
/** Provinces that keep one time all year, in hours from UTC. BC, Alberta, Manitoba and the
 *  Northwest Territories stopped changing their clocks in 2026, which browsers and phones with
 *  older time zone rules don't know: they would show every winter time an hour early. */
const ALL_YEAR: Record<string, number> = { BC: -7, YT: -7, AB: -6, SK: -6, NT: -6, MB: -5 };
const SINCE = Date.UTC(2026, 2, 9);

/** The time to format, and the zone to format it in, for a province's local time. */
export function provinceTime(at: Date, province: string): { at: Date; timeZone: string } {
  const hours = ALL_YEAR[province];
  if (hours !== undefined && at.getTime() >= SINCE) return { at: new Date(at.getTime() + hours * 3600000), timeZone: 'UTC' };
  return { at, timeZone: PROVINCE_ZONE[province] ?? 'America/Toronto' };
}

/** "YYYY-MM-DDTHH:MMZ" → a Date, or null. */
export function instant(stamp: string): Date | null {
  if (!stamp) return null;
  const d = new Date(/T\d\d:\d\dZ$/.test(stamp) ? stamp.replace('Z', ':00Z') : stamp);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A stamp this many days from now, comparable with the file's stamps. */
export function stampIn(days: number): string {
  return new Date(clock() + days * 86400000).toISOString().slice(0, 16) + 'Z';
}
