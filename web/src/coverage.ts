// How much of Canada the outage totals can speak for: every distribution utility we know of, how
// many customers it has, and whether its outages reach this site (pipeline/utilities.json).
import file from '../../pipeline/utilities.json';
import { covers, sourceStatus, type Live } from './live';

export interface Utility {
  name: string; province: string;
  /** Customer connections, or null when no figure was found. */
  customers: number | null; year: number | null; source: string; official: boolean;
  /** Its source in catalogue.json when connected. */
  feed: string | null;
  /** What we receive: its outages, planned notices only, or nothing. */
  level: 'outages' | 'notices' | 'none';
  access: string; page: string; note: { en: string; fr: string };
  /** Main places it serves: [name, lon, lat]. */
  towns: [string, number, number][];
}
export const UTILITIES = file.utilities as unknown as Utility[];

/** comprehensive: at least 90 % of known customers. notices: the public can read notices, but no
 *  list of current outages reaches us. */
export type Level = 'comprehensive' | 'partial' | 'notices' | 'unavailable';
export const LEVELS: Level[] = ['comprehensive', 'partial', 'notices', 'unavailable'];

export interface Coverage {
  /** Customers of every utility whose size is known. */
  known: number;
  /** Of those, customers of utilities whose outages are connected. */
  connected: number;
  /** Of those, customers of utilities whose outages can be read right now. */
  readable: number;
  share: number;
  level: Level;
  /** Utilities left out because no size was found. */
  unsized: Utility[];
}

export function coverageOf(live: Live | null, code?: string): Coverage {
  const list = UTILITIES.filter((u) => !code || u.province === code);
  const good = new Set((live?.sources ?? []).filter((s) => covers(s) && ['live', 'delayed'].includes(sourceStatus(s))).map((s) => s.id));
  let known = 0, connected = 0, readable = 0;
  for (const u of list) {
    known += u.customers ?? 0;
    if (u.level !== 'outages') continue;
    connected += u.customers ?? 0;
    if (u.feed && good.has(u.feed)) readable += u.customers ?? 0;
  }
  const share = known ? connected / known : 0;
  const level = share >= 0.9 ? 'comprehensive' : share > 0 ? 'partial' : list.some((u) => u.level === 'notices' || u.access === 'notices') ? 'notices' : 'unavailable';
  return { known, connected, readable, share, level, unsized: list.filter((u) => u.customers === null) };
}

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^greater /, '').trim();

/** The utility that serves most of a town but isn't connected, so its silence means nothing. */
export function unconnectedAt(town: string | undefined, province: string): { utility: Utility; town: string } | null {
  if (!town) return null;
  const name = plain(town);
  for (const utility of UTILITIES) {
    if (utility.province !== province || utility.level === 'outages') continue;
    const hit = utility.towns.find(([t]) => name === plain(t) || name.startsWith(`${plain(t)} `));
    if (hit) return { utility, town: hit[0] };
  }
  return null;
}
