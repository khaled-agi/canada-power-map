// Regional incidents: outages close together that began around the same time, shown as one entry.
// This is our grouping, not the utilities'. Every outage keeps its own record inside.
import { EARTH_KM } from './grid';
import type { GridEvent } from './live';

export interface Region {
  /** Identifier of its largest outage, so an open group stays open when the data is refreshed. */
  id: string;
  members: GridEvent[];
  province: string;
  /** How many outages: a region total from a utility stands for several. */
  outages: number;
  customers: number;
  atMost: boolean;
  unknown: number;
  /** Earliest known start, latest start, in milliseconds; null when no utility gives one. */
  first: number | null;
  last: number | null;
  cause: string;
  utilities: string[];
}

export const NEAR_KM = 15, NEAR_HOURS = 3, WIDEST_KM = 50;
const km = (a: GridEvent, b: GridEvent) => Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]) * EARTH_KM;
const time = (text: string) => { const t = Date.parse(text); return Number.isFinite(t) ? t : null; };

/** Whether two outages may belong together. Without both start times, only close neighbours do. */
function related(a: GridEvent, b: GridEvent): boolean {
  if (a.province !== b.province || a.count > 1 || b.count > 1) return false;
  const d = km(a, b), s = time(a.start), t = time(b.start);
  if (s === null || t === null) return d <= 3;
  return d <= NEAR_KM && Math.abs(s - t) <= NEAR_HOURS * 3600000;
}

/** Groups built outward from the largest outage, so each has a clear centre and none can string
 *  together across a province. */
export function regions(events: GridEvent[]): Region[] {
  const left = [...events].sort((a, b) => b.customers - a.customers || a.id.localeCompare(b.id)), used = new Set<GridEvent>(), out: Region[] = [];
  for (const seed of left) {
    if (used.has(seed)) continue;
    used.add(seed);
    const members = [seed];
    for (let i = 0; i < members.length; i++) for (const e of left) {
      if (!used.has(e) && related(members[i], e) && km(seed, e) <= WIDEST_KM / 2) { used.add(e); members.push(e); }
    }
    out.push(summary(members.sort((a, b) => b.customers - a.customers)));
  }
  return out;
}

function summary(members: GridEvent[]): Region {
  const counted = members.filter((e) => !e.shared), starts = members.map((e) => time(e.start)).filter((t): t is number => t !== null);
  const causes = new Set(members.map((e) => e.cause).filter((c) => c && c !== 'unknown'));
  return {
    id: members[0].id, members, province: members[0].province, outages: counted.reduce((s, e) => s + e.count, 0),
    customers: counted.reduce((s, e) => s + (e.unknown ? 0 : e.customers), 0), atMost: counted.some((e) => e.atMost), unknown: counted.filter((e) => e.unknown).length,
    first: starts.length ? Math.min(...starts) : null, last: starts.length ? Math.max(...starts) : null,
    cause: causes.size === 1 ? [...causes][0] : '', utilities: [...new Set(members.map((e) => e.utility))],
  };
}

export type Sort = 'largest' | 'newest' | 'longest' | 'planned';
export const SORTS: Sort[] = ['largest', 'newest', 'longest', 'planned'];
export function order(list: Region[], sort: Sort): Region[] {
  const by: Record<Sort, (a: Region, b: Region) => number> = {
    largest: (a, b) => b.customers - a.customers,
    newest: (a, b) => (b.last ?? -Infinity) - (a.last ?? -Infinity) || b.customers - a.customers,
    longest: (a, b) => (a.first ?? Infinity) - (b.first ?? Infinity) || b.customers - a.customers,
    planned: () => 0,
  };
  return [...list].sort(by[sort]);
}

/** What the outage list and map are narrowed to. Empty fields don't narrow. */
export interface Filter { province: string; utility: string; cause: string; duration: '' | 'short' | 'day' | 'long'; min: number }
export const NO_FILTER: Filter = { province: '', utility: '', cause: '', duration: '', min: 0 };
export const filtering = (f: Filter) => [f.utility, f.cause, f.duration, f.min].filter(Boolean).length;
export function passes(e: GridEvent, f: Filter, now: number): boolean {
  if (f.province && e.province !== f.province) return false;
  if (f.utility && e.utility !== f.utility) return false;
  if (f.min && (e.unknown || e.customers < f.min)) return false;
  if (e.kind === 'planned') return true;
  if (f.cause && (e.cause || 'unknown') !== f.cause) return false;
  if (f.duration) {
    const start = time(e.start);
    if (start === null) return false; // can't be shown to match
    const h = (now - start) / 3600000;
    if (f.duration === 'short' ? h >= 4 : f.duration === 'day' ? h < 4 || h > 24 : h <= 24) return false;
  }
  return true;
}
