// Forecast maps: Environment Canada's computer models, hour by hour. Always labelled as forecasts,
// with the time of the model run, and never mixed with radar or stations, which are measured.
import { SOURCES, layerHealth, statusOf, type Health, type Status } from './freshness';
import { CANADA, boxKey, picture, viewBox, type Box, type Picture, type Transform } from './wms';

export type Field = 'temp' | 'wind' | 'gust' | 'precip' | 'type' | 'snow' | 'freezing';
export interface Offer { id: Field; layer: string; start: string; end: string; step: number; run: string; title: string }
const HOUR = 3600000, AHEAD = 48;

let offers: Offer[] = [], health: Health | null = null;
let field: Field | null = null, times: number[] = [], at = 0, playing = false, busy = false, failed = false;
let shown: Picture | null = null, shownKey = '', box: Box = CANADA, view: Transform | null = null;
let redraw = () => {}, notify = () => {}, opacity = 0.72, wanted = 0;

export const forecastStatus = (): Status => (offers.length ? statusOf(SOURCES.geomet, health) : 'unavailable');
export const offered = (f: Field) => offers.find((o) => o.id === f) ?? null;
export function setOffers(layer: { rows?: Offer[]; health?: Health; ok?: boolean; updated?: string } | undefined) {
  if (!layer?.rows?.length) return;
  offers = layer.rows; health = layerHealth(layer);
  if (field) choose(field);
}
export function initForecast(draw: () => void, change: () => void) {
  redraw = draw; notify = change;
  setInterval(() => { if (field && playing && !busy && times.length > 1) step((at + 1) % times.length); }, 700);
}

/** The hours that can be shown: from the current one, up to two days ahead. */
function hours(o: Offer): number[] {
  const gap = Math.max(60, o.step) * 60000, first = Date.parse(o.start), last = Math.min(Date.parse(o.end), Date.now() + AHEAD * HOUR), out: number[] = [];
  for (let t = first + Math.max(0, Math.floor((Date.now() - first) / gap)) * gap; t <= last; t += gap) out.push(t);
  return out;
}
export function choose(f: Field | null) {
  const before = times[at] ?? (wanted || undefined);
  field = f;
  if (!f) { playing = false; shown = null; shownKey = ''; return; }
  const o = offered(f);
  times = o ? hours(o) : [];
  // Switching field keeps the hour, so temperature and wind can be compared for the same time.
  const same = times.findIndex((t) => t >= (before ?? Date.now() - 30 * 60000));
  step(same < 0 ? 0 : same);
}
/** Open on this hour (from a shared link) if it is still ahead. */
export const want = (t: number) => { if (Number.isFinite(t)) wanted = t; };
export const setOpacity = (v: number) => { opacity = v; redraw(); };
/** What the layer's own name says about its model and grid. */
export function modelOf(layer: string): { model: 'RDPS' | 'HRDPS' | 'GDPS' | ''; grid: string } {
  const model = /HRDPS/.test(layer) ? 'HRDPS' : /RDPS/.test(layer) ? 'RDPS' : /GDPS/.test(layer) ? 'GDPS' : '';
  return { model, grid: /_(\d+(?:\.\d+)?)km/.exec(layer)?.[1] ?? '' };
}
export function step(i: number) { at = Math.max(0, Math.min(times.length - 1, i)); void load(); notify(); }
export function play(on: boolean) { playing = on && times.length > 1; notify(); }

async function load() {
  const o = field && offered(field);
  if (!o || !times.length) { shown = null; failed = false; redraw(); return; }
  const stamp = (t: number) => new Date(t).toISOString().slice(0, 19) + 'Z', asked = `${o.layer}|${times[at]}|${boxKey(box)}`;
  busy = true;
  try {
    const p = await picture(o.layer, stamp(times[at]), box, o.run);
    if (asked !== `${field && offered(field)?.layer}|${times[at]}|${boxKey(box)}`) return; // moved on meanwhile
    shown = p; shownKey = asked; failed = false;
    for (const n of [1, 2]) if (times[at + n]) void picture(o.layer, stamp(times[at + n]), box, o.run).catch(() => {});
  } catch { if (asked === `${o.layer}|${times[at]}|${boxKey(box)}`) { failed = true; shown = null; shownKey = ''; playing = false; } }
  finally { busy = false; notify(); redraw(); }
}
/** The map stopped moving: ask for a sharper image if it is now closer in. */
export function forecastView(tr: Transform) {
  view = tr;
  const next = viewBox(tr);
  if (boxKey(next) === boxKey(box)) return;
  box = next;
  if (field) void load();
}
export const forecastState = () => ({ field, offer: field ? offered(field) : null, count: times.length, at, time: times[at] ?? 0, playing, busy, failed, shown: Boolean(shown) });
let cut: OffscreenCanvas | null = null, cutKey = '';
/** Drawn over Canada only (`land` is the country at screen size), and kept until something moves. */
export function drawForecast(ctx: CanvasRenderingContext2D, tr: Transform, land: OffscreenCanvas) {
  ctx.canvas.dataset.forecast = shown ? shownKey : '';
  if (field && shown) {
    const key = `${shownKey}|${tr.scale}|${tr.x}|${tr.y}|${land.width}x${land.height}`;
    if (key !== cutKey) {
      if (!cut || cut.width !== land.width || cut.height !== land.height) cut = new OffscreenCanvas(land.width, land.height);
      const g = cut.getContext('2d')!, dpr = land.width / innerWidth;
      g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'copy'; g.drawImage(land, 0, 0);
      g.globalCompositeOperation = 'source-in'; g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.drawImage(shown.canvas, shown.x0 * tr.scale + tr.x, shown.y0 * tr.scale + tr.y, (shown.x1 - shown.x0) * tr.scale, (shown.y1 - shown.y0) * tr.scale);
      cutKey = key;
    }
    ctx.save(); ctx.globalAlpha = opacity; ctx.drawImage(cut!, 0, 0, innerWidth, innerHeight); ctx.restore();
  }
  if (!view) forecastView(tr);
}
