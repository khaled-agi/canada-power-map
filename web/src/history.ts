// Recorded outages: the hourly snapshots this project has kept since December 13, 2026. A recorded
// moment is shown exactly as collected; nothing is filled in between two of them.
import { SOURCES } from './freshness';
import { parse, type Live, type LiveFile } from './live';

const RAW = 'https://raw.githubusercontent.com/khaled-agi/canada-power-map/outage-history/';
export interface Shot {
  time: string; count: number; customers: number; atMost?: number; unknown?: number;
  coverage: string[]; file: string;
  /** {province: [outages, customers]} */
  provinces?: Record<string, [number, number]>;
}
/** Before this, small outages and doubtful ones were counted differently, so totals don't compare. */
export const COUNTING_CHANGED = Date.parse('2026-12-26T17:00:00Z');
/** The utilities a recorded total speaks for. Since the change above the archive leaves out feeds
 *  that had stopped; before it, NB Power's was listed although it had been frozen since November 20. */
const spoke = (s: Pick<Shot, 'time' | 'coverage'>) => s.coverage.filter((n) => n !== 'NB Power' || Date.parse(s.time) >= COUNTING_CHANGED);

let list: Shot[] = [], read = 0, pending: Promise<Shot[]> | null = null;
export const shots = () => list;
export function loadShots(): Promise<Shot[]> {
  if (list.length && Date.now() - read < 10 * 60000) return Promise.resolve(list);
  pending ??= fetch(`${RAW}index.json?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store', signal: AbortSignal.timeout(20000) })
    .then((r) => { if (!r.ok) throw Error(`HTTP ${r.status}`); return r.json(); })
    .then((d) => {
      if (!Array.isArray(d.series)) throw Error('no series');
      list = d.series.filter((s: Shot) => Number.isFinite(Date.parse(s.time)) && s.file && Array.isArray(s.coverage)).sort((a: Shot, b: Shot) => a.time.localeCompare(b.time));
      read = Date.now();
      return list;
    }).finally(() => { pending = null; });
  return pending;
}
export const nearest = (at: number) => list.reduce((best, s, i) => (Math.abs(Date.parse(s.time) - at) < Math.abs(Date.parse(list[best].time) - at) ? i : best), 0);

interface Saved { time: string; rows: Record<string, any>[]; sources: { id?: string; name: string; province: string; ok: boolean; scope?: string; outages?: number; planned?: number }[] }
const kept = new Map<string, Promise<Live>>();
/** One recorded moment, in the same form as the latest data. */
export function loadShot(shot: Shot): Promise<Live> {
  let job = kept.get(shot.file);
  if (!job) {
    job = fetch(`${RAW}snapshots/${shot.file}`, { signal: AbortSignal.timeout(20000) }).then((r) => { if (!r.ok) throw Error(`HTTP ${r.status}`); return r.json(); }).then((d: Saved) => convert(d, new Set(spoke(shot))));
    kept.set(shot.file, job);
    job.catch(() => kept.delete(shot.file));
    if (kept.size > 40) kept.delete(kept.keys().next().value!);
  }
  return job;
}
export function convert(d: Saved, good: Set<string>): Live {
  const at = Date.parse(d.time), index = new Map(d.sources.map((s, i) => [s.name, i]));
  const file: LiveFile = {
    updated: d.time, areas: [], planned: [],
    sources: d.sources.map((s) => ({ ...s, map: '', licence: '', outages: s.outages ?? 0, planned: 0, scope: s.scope as 'planned' | undefined,
      ok: s.ok && (s.scope === 'planned' || good.has(s.name)), health: { retrieved: d.time } })),
    outages: d.rows.filter((r) => index.has(r.source)).map((r) => [r.lon, r.lat, r.customers ?? 0, r.start ?? '', r.eta ?? '', r.status ?? '', r.cause ?? '', r.province, r.place ?? '', index.get(r.source)!,
      { id: r.id ?? `${r.source}:${r.lon},${r.lat},${r.start}`, last: d.time, ...(r.atMost ? { atMost: 1 as const } : {}), ...(r.unknown || r.customers == null || (!r.customers && at < COUNTING_CHANGED) ? { unknown: 1 as const } : {}), ...(r.n ? { n: r.n } : {}), ...(good.has(r.source) ? {} : { why: 'source' }) }]),
  };
  const live = parse(file, at);
  live.recorded = new Date(d.time);
  for (const s of live.sources) s.recorded = true;
  return live;
}

// --- The history chart --------------------------------------------------------------------

export interface Reading { at: number; value: number; index: number; set: string }
/** Readings of one place, each with a mark for what it covers: only equal marks are joined. */
export function readings(code: string | null, hours: number, now: number): Reading[] {
  const mine = new Set(Object.values(SOURCES).filter((x) => x.group === 'power' && x.scope !== 'planned' && (!code || x.provinces.includes(code))).map((x) => x.label.en));
  return list.map((s, index) => {
    const at = Date.parse(s.time), names = spoke(s).filter((n) => mine.has(n)).sort();
    // A place where nothing could be read then has no value, not a zero.
    const value = !names.length ? NaN : code ? (s.provinces ? s.provinces[code]?.[1] ?? 0 : NaN) : s.customers;
    return { at, index, value, set: `${at < COUNTING_CHANGED ? 'old' : 'new'}|${names.join('|')}` };
  }).filter((r) => Number.isFinite(r.value) && now - r.at <= hours * 3600000 && r.at <= now);
}
const W = 420, H = 118, LEFT = 4, BASE = H - 20;
/** Customers without power over time, as dots joined where they compare, with the recorded moment
 *  on screen marked. Empty with fewer than two readings. */
export function historyChart(rows: Reading[], hours: number, now: number, chosen: number | null, label: string, day: (at: number) => string, count: (n: number) => string): string {
  if (rows.length < 2) return '';
  const from = Math.max(now - hours * 3600000, rows[0].at - 1800000), top = Math.max(...rows.map((r) => r.value), 1);
  const x = (at: number) => LEFT + (at - from) / (now - from) * (W - LEFT - 10), y = (v: number) => BASE - v / top * (BASE - 18);
  const parts: Reading[][] = [];
  rows.forEach((r, i) => { const p = rows[i - 1]; if (!p || p.set !== r.set || r.at - p.at > 9 * 3600000) parts.push([]); parts[parts.length - 1].push(r); });
  const ticks: number[] = [], step = hours <= 24 ? 6 : hours <= 168 ? 24 : 72, first = new Date(from); first.setMinutes(0, 0, 0);
  for (let t = first.getTime(); t < now; t += 3600000) { const h = new Date(t).getHours(); if (t > from && (step < 24 ? h % step === 0 : h === 0 && Math.round((t - from) / 86400000) % (step / 24) === 0)) ticks.push(t); }
  const change = COUNTING_CHANGED > from && COUNTING_CHANGED < now && rows.some((r) => r.at < COUNTING_CHANGED);
  return `<svg class="history" viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}" data-readings='${JSON.stringify(rows.map((r) => [Math.round(x(r.at)), r.index, r.at, r.value]))}'>
    <line class="trend-base" x1="0" x2="${W}" y1="${BASE}" y2="${BASE}"/><text x="${LEFT}" y="11">${count(top)}</text>
    ${ticks.map((t) => `<text x="${Math.min(W - 30, x(t)).toFixed(0)}" y="${H - 5}">${day(t)}</text><line class="tick" x1="${x(t).toFixed(1)}" x2="${x(t).toFixed(1)}" y1="${BASE}" y2="${BASE + 4}"/>`).join('')}
    ${change ? `<line class="changed" x1="${x(COUNTING_CHANGED).toFixed(1)}" x2="${x(COUNTING_CHANGED).toFixed(1)}" y1="16" y2="${BASE}"/>` : ''}
    ${parts.filter((p) => p.length > 1).map((p) => `<polyline points="${p.map((r) => `${x(r.at).toFixed(1)},${y(r.value).toFixed(1)}`).join(' ')}"/>`).join('')}
    ${rows.map((r) => `<circle cx="${x(r.at).toFixed(1)}" cy="${y(r.value).toFixed(1)}" r="${r.index === chosen ? 5.5 : 2.6}"${r.index === chosen ? ' class="chosen"' : ''}/>`).join('')}
    <line class="trend-cursor" x1="-9" x2="-9" y1="14" y2="${BASE}"/></svg>`;
}
