// The numbers on the national overview, worked out from the published files and nothing else.
import { SOURCES, layerHealth, statusOf, type Status } from './freshness';
import type { GridEvent, Live } from './live';

export interface TrendPoint { at: string; outages: number; customers: number; of: string }

/** What changed since about `hours` ago, or null when there is no reading from then that covers
 *  the same utilities. Two totals from different sets of utilities are never compared. */
export function change(live: Live, hours: number, slack: number): { customers: number; outages: number; at: string } | null {
  if (!live.covers || !live.total) return null;
  const now = live.updated.getTime();
  let best: TrendPoint | null = null, gap = Infinity;
  for (const p of live.trend) {
    const d = Math.abs((now - Date.parse(p.at)) / 3600000 - hours);
    if (p.of === live.covers && d <= slack && d < gap) { best = p; gap = d; }
  }
  return best && { customers: live.total.customers - best.customers, outages: live.total.outages - best.outages, at: best.at };
}

/** The last two days as line segments: broken where readings are missing or cover other utilities. */
export function segments(live: Live): TrendPoint[][] {
  const since = live.updated.getTime() - 48 * 3600000, out: TrendPoint[][] = [];
  let last: TrendPoint | null = null;
  for (const p of live.trend) {
    if (Date.parse(p.at) < since || p.of !== live.covers) { last = null; continue; }
    if (!last || Date.parse(p.at) - Date.parse(last.at) > 3 * 3600000) out.push([]);
    out[out.length - 1].push(p);
    last = p;
  }
  return out;
}

const W = 420, H = 74;
/** Customers without power over two days, as an SVG. Empty until there are enough readings. */
export function trendChart(live: Live, label: string): string {
  const parts = segments(live), all = parts.flat();
  if (all.length < 6) return '';
  const t1 = live.updated.getTime(), t0 = Date.parse(all[0].at), top = Math.max(...all.map((p) => p.customers), 1);
  const x = (p: TrendPoint) => 4 + ((Date.parse(p.at) - t0) / Math.max(1, t1 - t0)) * (W - 12);
  const y = (p: TrendPoint) => H - 6 - (p.customers / top) * (H - 16);
  const end = all[all.length - 1];
  return `<svg class="trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}" data-points='${JSON.stringify(all.map((p) => [Math.round(x(p)), p.at, p.customers]))}'>
    <line x1="0" x2="${W}" y1="${H - 6}" y2="${H - 6}" class="trend-base"/>
    ${parts.map((s) => `<polyline points="${s.map((p) => `${x(p).toFixed(1)},${y(p).toFixed(1)}`).join(' ')}"/>`).join('')}
    <line class="trend-cursor" y1="4" y2="${H - 6}" x1="-9" x2="-9"/><circle cx="${x(end).toFixed(1)}" cy="${y(end).toFixed(1)}" r="4"/></svg>`;
}

type Row = Record<string, any>;
export type Layers = Record<string, { ok?: boolean; retained?: boolean; updated?: string; rows: Row[] }>;
export const layerState = (layers: Layers | null, key: string): Status => statusOf(SOURCES[key], layerHealth(layers?.[key]));
const usable = (layers: Layers | null, key: string) => ['live', 'delayed'].includes(layerState(layers, key));

/** Weather alerts in effect, grouped by name and province, warnings before watches before the rest. */
export interface AlertGroup { name: string; type: string; colour: string; province: string; areas: number; issued: string }
export function alertGroups(layers: Layers | null, fr: boolean): AlertGroup[] | null {
  if (!usable(layers, 'warnings')) return null;
  const out = new Map<string, AlertGroup>(), rank = (g: AlertGroup) => ['warning', 'watch', 'advisory', 'statement'].indexOf(g.type);
  const hue = (g: AlertGroup) => ['red', 'orange', 'yellow', ''].indexOf(g.colour);
  for (const { properties: p = {} } of layers!.warnings.rows) {
    if (/^(ended|cancell?ed)$/i.test(String(p.status_en ?? '')) || Date.parse(p.expiration_datetime) <= Date.now()) continue;
    const name = String(p[fr ? 'alert_name_fr' : 'alert_name_en'] ?? ''), colour = String(p.risk_colour_en ?? '').toLowerCase();
    if (!name) continue;
    const key = `${name}|${p.province}|${colour}`;
    const g = out.get(key) ?? { name, type: String(p.alert_type ?? ''), colour, province: String(p.province ?? ''), areas: 0, issued: '' };
    g.areas++;
    if (String(p.publication_datetime ?? '') > g.issued) g.issued = String(p.publication_datetime);
    out.set(key, g);
  }
  return [...out.values()].sort((a, b) => hue(a) - hue(b) || rank(a) - rank(b) || b.areas - a.areas);
}

/** One line of the incident feed. */
export type Incident =
  | { kind: 'outage'; at: number; event: GridEvent }
  | { kind: 'alert'; at: number; alert: AlertGroup }
  | { kind: 'water' | 'road' | 'internet'; at: number; layer: string; row: Row };

/** What started most recently, newest first: larger outages, alerts, water-main breaks, major road
 *  events and internet signals. Only from sources that are current, and only the last day. */
export function incidents(live: Live | null, layers: Layers | null, fr: boolean, floor = 50): Incident[] {
  const now = Date.now(), recent = (t: number) => t <= now + 300000 && now - t < 24 * 3600000, out: Incident[] = [];
  for (const event of live?.outages ?? []) {
    const at = Date.parse(event.start || event.first);
    if (!event.shared && event.customers >= floor && recent(at)) out.push({ kind: 'outage', at, event });
  }
  for (const alert of alertGroups(layers, fr) ?? []) {
    const at = Date.parse(alert.issued);
    if (alert.type !== 'statement' && recent(at)) out.push({ kind: 'alert', at, alert });
  }
  const add = (layer: string, kind: 'water' | 'road' | 'internet', pick: (r: Row) => boolean) => {
    if (!usable(layers, layer)) return;
    for (const row of layers![layer].rows) { const at = Date.parse(row.time ?? ''); if (recent(at) && pick(row)) out.push({ kind, at, layer, row }); }
  };
  add('municipal', 'water', () => true);
  add('municipalCalgary', 'water', () => true);
  add('roads', 'road', (r) => /major|severe/i.test(r.severity ?? '') && r.kind !== 'CONSTRUCTION');
  add('telecom', 'internet', () => true);
  return out.sort((a, b) => b.at - a.at);
}
