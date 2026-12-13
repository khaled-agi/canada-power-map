import '@fontsource/newsreader/400.css';
import '@fontsource/newsreader/500.css';
import './styles.css';
import { priceChart, stackedChart } from './chart';
import { decodeRing, load, loadManifest, type Manifest, type PlantsFile, type PricesFile, type Province } from './data';
import { globalField, regionalField, type FieldPoint } from './field';
import { FUEL_COLOR, FUELS, GRID_ORDER, fuelIcon, priceColor, rgb, type Fuel } from './fuels';
import { project } from './projection';
import { dateLabel, hourLabel, monthName, text, type Key, type Lang } from './strings';

type View = 'power' | 'plants' | 'prices';
type PriceMode = 'wholesale' | 'retail';

interface Shape {
  province: Province;
  index: number; // 1-based region id for the field grid
  path: Path2D;
  bounds: [number, number, number, number];
}

interface Plant {
  name: string;
  code: string;
  fuel: Fuel;
  mw: number;
  share: number;
  owner: string;
  p: [number, number]; // projected
}

const EARTH_KM = 6371;
const CELL = 4; // CSS px per field cell
const PAPER: [number, number, number] = [239, 235, 225]; // the land colour fields fade into

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('map');
const ctx = canvas.getContext('2d')!;
const hit = new OffscreenCanvas(1, 1).getContext('2d')!;
const panel = $('panel');
const tip = $('tip');

const params = new URLSearchParams(location.search);
const now = new Date();
const [dayMonth, dayDate] = (params.get('day') ?? '').split('-').map(Number);

const state = {
  lang: (params.get('lang') === 'fr' ? 'fr' : 'en') as Lang,
  view: viewFromUrl(),
  priceMode: (params.get('heat') === 'wholesale' ? 'wholesale' : 'retail') as PriceMode,
  scope: (params.get('by') === 'provinces' || params.get('in') ? 'provinces' : 'canada') as 'canada' | 'provinces',
  selected: params.get('in')?.toUpperCase() ?? null,
  month: dayMonth >= 1 && dayMonth <= 12 ? dayMonth - 1 : now.getMonth(),
  day: dayDate >= 1 && dayDate <= 31 ? dayDate : now.getDate(),
  hour: Number.isInteger(Number(params.get('hour'))) && params.get('hour') ? Math.min(23, Math.max(0, Number(params.get('hour')))) : now.getHours(),
  allSites: params.get('sites') === 'all',
  hovered: null as string | null,
  message: null as string | null,
  playing: 0,
  transform: { scale: 1, x: 0, y: 0 },
  grid: { w: 0, h: 0, regionOf: new Uint8Array(0) },
};

let manifest: Manifest;
let plantsFile: PlantsFile;
let pricesFile: PricesFile;
let shapes: Shape[] = [];
let plants: Plant[] = [];
let country = new Path2D();
const fieldCache = new Map<string, OffscreenCanvas>();
let hatch: CanvasPattern | null = null;

const t = (key: Key, vars?: Record<string, string>) => text(state.lang, key, vars);

function viewFromUrl(): View {
  const heat = params.get('heat');
  if (heat === 'plants') return 'plants';
  if (heat === 'prices' || heat === 'retail' || heat === 'wholesale') return 'prices';
  return 'power';
}

function writeUrl() {
  const p = new URLSearchParams();
  if (state.view === 'plants') p.set('heat', 'plants');
  if (state.view === 'prices') p.set('heat', state.priceMode === 'wholesale' ? 'wholesale' : 'retail');
  if (state.scope === 'provinces') p.set('by', 'provinces');
  if (state.selected) p.set('in', state.selected.toLowerCase());
  p.set('day', `${String(state.month + 1).padStart(2, '0')}-${String(state.day).padStart(2, '0')}`);
  p.set('hour', String(state.hour));
  if (state.allSites) p.set('sites', 'all');
  if (state.lang === 'fr') p.set('lang', 'fr');
  history.replaceState(null, '', `?${p}`);
}

// --- Data --------------------------------------------------------------------------------

function buildShapes(provinces: Province[]) {
  country = new Path2D();
  shapes = provinces.map((province, i) => {
    const path = new Path2D();
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const ring of province.rings) {
      let first = true;
      for (const [lon, lat] of decodeRing(ring)) {
        const [x, y] = project(lon, lat);
        if (first) path.moveTo(x, y);
        else path.lineTo(x, y);
        first = false;
        x0 = Math.min(x0, x); y0 = Math.min(y0, y);
        x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
      path.closePath();
    }
    country.addPath(path);
    return { province, index: i + 1, path, bounds: [x0, y0, x1, y1] };
  });
}

function buildPlants() {
  plants = plantsFile.rows.map(([name, code, fuel, lon, lat, mw, share, owner]) => ({
    name, code, fuel: plantsFile.fuels[fuel] as Fuel, mw, share, owner, p: project(lon, lat),
  }));
}

/** Average MW from a plant at the chosen month and hour. */
function output(pl: Plant): number {
  const rows = plantsFile.profiles[pl.code]?.[pl.fuel];
  return rows?.[state.month] ? pl.share * rows[state.month][state.hour] : 0;
}

/** Average MW by fuel for a scope (all provinces, or one) and month: [24] per fuel. */
function scopeSeries(code: string | null): { fuel: Fuel; values: number[] }[] {
  const codes = code ? [code] : Object.keys(plantsFile.profiles);
  return GRID_ORDER.map((fuel) => {
    const values = new Array(24).fill(0);
    for (const c of codes) {
      const row = plantsFile.profiles[c]?.[fuel]?.[state.month];
      if (row) row.forEach((v, h) => (values[h] += v));
    }
    return { fuel, values };
  }).filter((s) => s.values.some((v) => v > 0));
}

// --- Map geometry ------------------------------------------------------------------------

function fit() {
  const dpr = devicePixelRatio || 1;
  const { innerWidth: w, innerHeight: h } = window;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;

  const wide = w >= 980;
  const left = wide ? 590 : 12;
  const top = wide ? 96 : 120;
  const bottom = wide ? 48 : h * 0.52 + 20; // the panel docks to the bottom, up to 52vh
  const right = wide ? 40 : 12;
  const [x0, y0, x1, y1] = shapes.reduce(
    ([a, b, c, d], { bounds: [e, f, g, k] }) => [Math.min(a, e), Math.min(b, f), Math.max(c, g), Math.max(d, k)],
    [Infinity, Infinity, -Infinity, -Infinity],
  );
  const availW = w - left - right;
  const availH = Math.max(120, h - top - bottom);
  const scale = Math.min(availW / (x1 - x0), availH / (y1 - y0));
  state.transform = {
    scale,
    x: left + (availW - (x1 - x0) * scale) / 2 - x0 * scale,
    y: top + (availH - (y1 - y0) * scale) / 2 - y0 * scale,
  };
  buildGrid(w, h);
  fieldCache.clear();
  draw();
}

/** Which province each field cell lies in (0 = none). */
function buildGrid(w: number, h: number) {
  const gw = Math.ceil(w / CELL);
  const gh = Math.ceil(h / CELL);
  const off = new OffscreenCanvas(gw, gh);
  const c = off.getContext('2d', { willReadFrequently: true })!;
  const regionOf = new Uint8Array(gw * gh);
  const { scale, x, y } = state.transform;
  for (const s of shapes) {
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, gw, gh);
    c.setTransform(scale / CELL, 0, 0, scale / CELL, x / CELL, y / CELL);
    c.fillStyle = '#000';
    c.fill(s.path, 'evenodd');
    const data = c.getImageData(0, 0, gw, gh).data;
    for (let i = 0; i < regionOf.length; i++) if (data[i * 4 + 3] > 100) regionOf[i] = s.index;
  }
  state.grid = { w: gw, h: gh, regionOf };
}

const toScreen = ([px, py]: [number, number]): [number, number] => [
  px * state.transform.scale + state.transform.x,
  py * state.transform.scale + state.transform.y,
];
const toGrid = (p: [number, number]): [number, number] => {
  const [sx, sy] = toScreen(p);
  return [sx / CELL, sy / CELL];
};
const sigmaCells = (km: number) => ((km / EARTH_KM) * state.transform.scale) / CELL;

// --- Fields ------------------------------------------------------------------------------

function plantsField(): OffscreenCanvas {
  const { w, h } = state.grid;
  const points: FieldPoint[] = [];
  for (const pl of plants) {
    const mw = output(pl);
    if (mw <= 0) continue;
    const [x, y] = toGrid(pl.p);
    points.push({ x, y, weight: mw, values: FUELS.map((f) => (f === pl.fuel ? 1 : 0)) });
  }
  const field = globalField(points, w, h, FUELS.length, sigmaCells(190));
  const land: number[] = [];
  for (let i = 0; i < field.density.length; i++) if (state.grid.regionOf[i]) land.push(field.density[i]);
  land.sort((a, b) => a - b);
  const ref = land[Math.floor(land.length * 0.6)] || 1;

  const img = new ImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const d = field.density[i];
    if (d <= 0) continue;
    let r = 0, g = 0, b = 0, sum = 0;
    for (let c = 0; c < FUELS.length; c++) {
      const share = field.channels[c][i];
      const wgt = share * share * share; // favour the fuel making the most power nearby
      if (!wgt) continue;
      const col = FUEL_COLOR[FUELS[c]];
      r += col[0] * wgt; g += col[1] * wgt; b += col[2] * wgt; sum += wgt;
    }
    if (!sum) continue;
    const a = 0.78 * (1 - Math.exp((-2.2 * d) / ref));
    paint(img, i, [r / sum, g / sum, b / sum], a);
  }
  return toCanvas(img);
}

function retailField(): OffscreenCanvas {
  const { w, h, regionOf } = state.grid;
  const index = new Map(shapes.map((s) => [s.province.code, s.index]));
  const points: FieldPoint[] = pricesFile.retail.map(([, code, lon, lat, cents]) => {
    const [x, y] = toGrid(project(lon, lat));
    return { x, y, weight: 1, values: [cents * 10], region: index.get(code) };
  });
  const field = regionalField(points, regionOf, w, h, 1, sigmaCells(160));
  const covered = new Set(points.map((p) => p.region));
  const img = new ImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const region = regionOf[i];
    if (region && !covered.has(region)) continue;
    if (field.density[i] <= 0) continue;
    const a = 0.92;
    paint(img, i, priceColor(field.channels[0][i]), a);
  }
  return toCanvas(img);
}

function paint(img: ImageData, i: number, [r, g, b]: number[], a: number) {
  // Pre-blend with the paper so the field stays soft where it fades out.
  img.data[i * 4] = PAPER[0] * (1 - a) + r * a;
  img.data[i * 4 + 1] = PAPER[1] * (1 - a) + g * a;
  img.data[i * 4 + 2] = PAPER[2] * (1 - a) + b * a;
  img.data[i * 4 + 3] = 255;
}

function toCanvas(img: ImageData): OffscreenCanvas {
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c;
}

function currentField(): OffscreenCanvas | null {
  if (!state.grid.w) return null;
  let key: string;
  let make: () => OffscreenCanvas;
  if (state.view === 'plants') {
    key = `plants|${state.month}|${state.hour}`;
    make = plantsField;
  } else if (state.view === 'prices' && state.priceMode === 'retail') {
    key = 'retail';
    make = retailField;
  } else return null;
  let c = fieldCache.get(key);
  if (!c) {
    c = make();
    fieldCache.set(key, c);
    if (fieldCache.size > 60) fieldCache.delete(fieldCache.keys().next().value!);
  }
  return c;
}

// --- Drawing -----------------------------------------------------------------------------

function getHatch(): CanvasPattern {
  if (hatch) return hatch;
  const dpr = devicePixelRatio || 1;
  const c = new OffscreenCanvas(8 * dpr, 8 * dpr);
  const g = c.getContext('2d')!;
  g.scale(dpr, dpr);
  g.strokeStyle = 'rgba(36, 34, 31, 0.13)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(0, 8); g.lineTo(8, 0);
  g.moveTo(-2, 2); g.lineTo(2, -2);
  g.moveTo(6, 10); g.lineTo(10, 6);
  g.stroke();
  hatch = ctx.createPattern(c, 'repeat')!;
  hatch.setTransform(new DOMMatrix().scale(1 / dpr));
  return hatch;
}

let layerKey = '';
let layerCanvas: OffscreenCanvas | null = null;

/** The current field drawn at screen resolution and masked to land, cached until it changes. */
function fieldLayer(): OffscreenCanvas | null {
  const field = currentField();
  if (!field) return null;
  const key = `${state.view}|${state.priceMode}|${state.month}|${state.hour}|${canvas.width}x${canvas.height}`;
  if (key === layerKey && layerCanvas) return layerCanvas;
  const dpr = devicePixelRatio || 1;
  const { scale, x, y } = state.transform;
  const c = (layerCanvas = new OffscreenCanvas(canvas.width, canvas.height));
  const g = c.getContext('2d')!;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  const mask = new OffscreenCanvas(canvas.width, canvas.height);
  const m = mask.getContext('2d')!;
  m.setTransform(scale * dpr, 0, 0, scale * dpr, x * dpr, y * dpr);
  m.lineWidth = 2 / scale;
  m.lineJoin = 'round';
  m.fill(country);
  m.stroke(country);
  g.drawImage(mask, 0, 0);
  g.globalCompositeOperation = 'source-in';
  g.drawImage(field, 0, 0, state.grid.w * CELL * dpr, state.grid.h * CELL * dpr);
  layerKey = key;
  return c;
}

function draw(time = performance.now()) {
  const dpr = devicePixelRatio || 1;
  const { scale, x, y } = state.transform;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Field, masked to the country. The mask is the land filled and stroked a little wider,
  // which closes the hairline gaps between separately simplified provincial outlines.
  ctx.setTransform(scale * dpr, 0, 0, scale * dpr, x * dpr, y * dpr);
  ctx.fillStyle = ctx.strokeStyle = 'rgb(239 235 225)';
  ctx.lineWidth = 2 / scale;
  ctx.fill(country);
  ctx.stroke(country);
  const layer = fieldLayer();
  if (layer) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer, 0, 0);
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, x * dpr, y * dpr);
  }

  // Wholesale: Ontario in its price colour, everyone else hatched (no hourly market).
  if (state.view === 'prices') {
    for (const s of shapes) {
      const price = state.priceMode === 'wholesale' ? wholesaleAt(s.province.code) : null;
      const hasRetail = pricesFile.retail.some((r) => r[1] === s.province.code);
      if (state.priceMode === 'wholesale' && price !== null) {
        ctx.fillStyle = rgb(priceColor(price));
        ctx.fill(s.path, 'evenodd');
      } else if (state.priceMode === 'wholesale' || !hasRetail) {
        // Hatch in screen space, so the stripes keep their spacing at any map scale.
        const screenPath = new Path2D();
        screenPath.addPath(s.path, new DOMMatrix([scale, 0, 0, scale, x, y]));
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = getHatch();
        ctx.fill(screenPath, 'evenodd');
        ctx.restore();
      }
    }
  }

  // Borders.
  ctx.lineJoin = 'round';
  for (const s of shapes) {
    const active = s.province.code === state.selected || (state.scope === 'provinces' && s.province.code === state.hovered);
    ctx.lineWidth = (active ? 1.6 : 0.7) / scale;
    ctx.strokeStyle = active ? 'rgb(36 34 31)' : 'rgba(36, 34, 31, 0.42)';
    ctx.stroke(s.path);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (state.view === 'plants') drawDots();
  if (state.view === 'power') drawPulses(time);
}

function visiblePlants(): Plant[] {
  return plants.filter((p) => state.allSites || p.mw >= 100);
}

function drawDots() {
  for (const pl of visiblePlants()) {
    const [sx, sy] = toScreen(pl.p);
    const r = state.allSites ? 2 : 2.6;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = rgb(FUEL_COLOR[pl.fuel]);
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.stroke();
  }
}

/** Power view: plants of 100 MW or more, sized by this hour's output, with soft pulses. */
function drawPulses(time: number) {
  const list = plants.filter((p) => p.mw >= 100).map((p) => ({ p, mw: output(p) })).filter((d) => d.mw > 0);
  list.sort((a, b) => a.mw - b.mw);
  for (const [i, { p, mw }] of list.entries()) {
    const [sx, sy] = toScreen(p.p);
    const r = 1.6 + Math.sqrt(mw) / 6.5;
    const col = FUEL_COLOR[p.fuel];
    const phase = ((time / 2600 + (i * 0.618) % 1) % 1);
    ctx.beginPath();
    ctx.arc(sx, sy, r + phase * r * 2.4, 0, Math.PI * 2);
    ctx.strokeStyle = rgb(col, 0.5 * (1 - phase));
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = rgb(col, 0.9);
    ctx.fill();
  }
}

let raf = 0;
function animate() {
  cancelAnimationFrame(raf);
  if (state.view !== 'power' || matchMedia('(prefers-reduced-motion: reduce)').matches) return draw();
  const loop = (time: number) => {
    draw(time);
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
}

// --- Hit testing -------------------------------------------------------------------------

function shapeAt(cx: number, cy: number): Shape | null {
  const { scale, x, y } = state.transform;
  const px = (cx - x) / scale;
  const py = (cy - y) / scale;
  for (const s of shapes) {
    const [x0, y0, x1, y1] = s.bounds;
    if (px < x0 || px > x1 || py < y0 || py > y1) continue;
    if (hit.isPointInPath(s.path, px, py, 'evenodd')) return s;
  }
  return null;
}

function plantAt(cx: number, cy: number): Plant | null {
  if (state.view === 'prices') return null;
  const list = state.view === 'plants' ? visiblePlants() : plants.filter((p) => p.mw >= 100);
  let best: Plant | null = null;
  let bestD = 64;
  for (const pl of list) {
    const [sx, sy] = toScreen(pl.p);
    const d = (sx - cx) ** 2 + (sy - cy) ** 2;
    if (d < bestD) { best = pl; bestD = d; }
  }
  return best;
}

// --- Prices helpers ----------------------------------------------------------------------

function wholesaleAt(code: string, hour = state.hour): number | null {
  return pricesFile.wholesale[code]?.[state.month]?.[hour] ?? null;
}

function retailFor(code: string | null): number | null {
  const rows = pricesFile.retail.filter((r) => !code || r[1] === code);
  return rows.length ? rows.reduce((s, r) => s + r[4], 0) / rows.length : null;
}

// --- Panel -------------------------------------------------------------------------------

const provinceName = (code: string) => {
  const p = shapes.find((s) => s.province.code === code)?.province;
  return p ? (state.lang === 'fr' ? p.nameFr : p.name) : code;
};
const fmtGW = (mw: number) => (mw >= 1000 ? `${(mw / 1000).toFixed(mw >= 10000 ? 0 : 1)} GW` : `${Math.round(mw)} MW`);
const pct = (v: number) => (v > 0 && v < 0.01 ? '<1%' : `${Math.round(v * 100)}%`);

function dateControl() {
  const iso = `2026-${String(state.month + 1).padStart(2, '0')}-${String(state.day).padStart(2, '0')}`;
  return `<label class="date-pick"><span>${dateLabel(state.lang, state.month, state.day)}</span><input type="date" id="date" value="${iso}" min="2026-01-01" max="2026-12-31"/></label>`;
}

function scopeToggle() {
  return `<div class="seg" role="group">
    <button type="button" data-scope="canada" aria-pressed="${state.scope === 'canada'}">${t('canada')}</button>
    <button type="button" data-scope="provinces" aria-pressed="${state.scope === 'provinces'}">${t('provinces')}</button>
  </div>`;
}

function playButton() {
  return `<button type="button" class="play" id="play" aria-label="${state.playing ? t('pause') : t('play')}">
    ${state.playing ? '<svg viewBox="0 0 20 20"><path d="M7 5v10M13 5v10"/></svg>' : '<svg viewBox="0 0 20 20"><path d="M7.5 5.5v9l7-4.5z" fill="currentColor"/></svg>'}
  </button>`;
}

function legend(unit: 'mwh' | 'kwh') {
  const stops = [0, 20, 40, 70, 100, 150, 200, 300].map((v) => `${rgb(priceColor(v))} ${(v / 300) * 100}%`).join(',');
  const labels = unit === 'mwh' ? ['$0', '$150', '$300+'] : ['0¢', '15¢', '30¢+'];
  return `<div class="legend"><span class="legend-title">${unit === 'mwh' ? t('legendMwh') : t('legendKwh')}</span>
    <span class="legend-bar" style="background:linear-gradient(90deg,${stops})"></span>
    <span class="legend-ticks"><span>${labels[0]}</span><span>${labels[1]}</span><span>${labels[2]}</span></span></div>`;
}

function renderPlants() {
  const code = state.scope === 'provinces' ? state.selected : null;
  if (state.scope === 'provinces' && !code) {
    return `<h1 class="headline">${t('plants')}</h1><p class="subline">${t('pickProvince')}</p>${scopeToggle()}`;
  }
  const series = scopeSeries(code);
  const total = series.reduce((s, f) => s + f.values[state.hour], 0);
  const shares = GRID_ORDER.map((fuel) => ({ fuel, v: (series.find((s) => s.fuel === fuel)?.values[state.hour] ?? 0) / (total || 1) }));
  const top = [...shares].sort((a, b) => b.v - a.v)[0];
  const sub = code
    ? t('ofProvince', { province: provinceName(code), gw: `<strong>${fmtGW(total)}</strong>`, hour: hourLabel(state.lang, state.hour), date: dateControl() })
    : t('ofCountry', { gw: `<strong>${fmtGW(total)}</strong>`, hour: hourLabel(state.lang, state.hour), date: dateControl() });
  const grid = shares
    .filter((s) => series.some((x) => x.fuel === s.fuel) || !code)
    .map(({ fuel, v }) => `<div class="fuel"><span class="fuel-name">${fuelIcon(fuel)}${t(fuel)}</span><span class="fuel-pct">${pct(v)}</span>
      <span class="fuel-bar"><i style="width:${Math.max(v * 100, v > 0 ? 1.5 : 0)}%;background:${rgb(FUEL_COLOR[fuel])}"></i></span></div>`)
    .join('');
  const onRow = code === 'ON' ? pricesFile.wholesale.ON?.[state.month] : null;
  const price = onRow && onRow.every((v) => v !== null) ? onRow : null;
  return `<h1 class="headline">${pct(top.v)} ${t(top.fuel).toLowerCase()}</h1>
    <p class="subline">${sub}</p>
    ${scopeToggle()}
    <div class="fuels">${grid}</div>
    <div class="row-links"><button type="button" class="pill" id="sites" aria-pressed="${state.allSites}">${t('allSites')}</button></div>
    <p class="note small">${t('mapColors')} ${code && code !== 'ON' ? t('estimated') : ''}</p>
    ${price ? `<p class="chart-key"><span class="chart-line"></span>${t('wholesale')} ${t('perMwh')}</p>` : ''}
    <div class="chart-row">${playButton()}<div class="chart-box" id="chart">${stackedChart(series, state.hour, price)}</div></div>`;
}

function renderPrices() {
  const tabs = `<div class="tabs" role="group">
    <button type="button" data-mode="wholesale" aria-pressed="${state.priceMode === 'wholesale'}">${t('wholesale')}</button>
    <button type="button" data-mode="retail" aria-pressed="${state.priceMode === 'retail'}">${t('retail')} <abbr>${t('avg')}</abbr></button>
  </div>`;
  if (state.priceMode === 'wholesale') {
    const row = pricesFile.wholesale.ON?.[state.month];
    const complete = row && row.every((v) => v !== null);
    const price = complete ? (row as number[]) : null;
    const avg = price ? price.reduce((a, b) => a + b, 0) / 24 : null;
    return `${tabs}
      <h1 class="headline">${price ? `$${Math.round(price[state.hour])}` : '—'}</h1>
      <p class="subline">${price ? t('wholesaleSub', { hour: hourLabel(state.lang, state.hour), date: dateControl() }) : t('wholesaleMissing', { month: monthName(state.lang, state.month) }) + ' ' + dateControl()}</p>
      ${legend('mwh')}
      <p class="note">${t('wholesaleNote')}</p>
      ${price ? `<p class="chart-key"><span>${t('wholesale')} ${t('perMwh')}</span><span>${t('avg')} $${Math.round(avg!)}</span></p>
      <div class="chart-row">${playButton()}<div class="chart-box" id="chart">${priceChart(price, state.hour)}</div></div>` : ''}`;
  }
  const code = state.scope === 'provinces' ? state.selected : null;
  const value = retailFor(code);
  const cities = [...pricesFile.retail].sort((a, b) => b[4] - a[4]);
  const max = cities[0][4];
  const list = cities
    .map(([city, prov, , , cents]) => `<li class="${code && prov !== code ? 'dim' : ''}"><span>${city}, ${prov}</span>
      <span class="city-bar"><i style="width:${(cents / max) * 100}%;background:${rgb(priceColor(cents * 10))}"></i></span><span class="city-v">${cents.toFixed(1)}¢</span></li>`)
    .join('');
  return `${tabs}
    <h1 class="headline">${value === null ? '—' : `${value.toFixed(1)}¢`} <span class="headline-small">${t('avg')}</span></h1>
    <p class="subline">${code ? t('retailProvince', { province: provinceName(code) }) : t('retailSub')}</p>
    ${scopeToggle()}
    ${legend('kwh')}
    <ol class="cities">${list}</ol>
    <p class="note small">${t('retailNote')}</p>`;
}

function renderPower() {
  return `<h1 class="headline">${t('homeHeadline')}</h1>
    <p class="subline">${t('homeSubline')}</p>
    <p class="note">${state.message ?? t('homeNote')}</p>
    <p class="note small">${t('homeLines')}</p>`;
}

function render() {
  document.documentElement.lang = state.lang;
  document.querySelectorAll<HTMLElement>('[data-text]').forEach((el) => (el.textContent = t(el.dataset.text as Key)));
  $('lang').textContent = t('switchLang');
  document.querySelectorAll<HTMLButtonElement>('#views button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
  panel.className = `panel view-${state.view}`;
  panel.innerHTML =
    (state.view === 'plants' ? renderPlants() : state.view === 'prices' ? renderPrices() : renderPower()) +
    `<details class="sources"><summary>${t('sources')}</summary><p>${t('sourcesText')}</p></details>`;
  animate();
}

// --- Interaction -------------------------------------------------------------------------

function setHour(h: number) {
  const hour = ((h % 24) + 24) % 24;
  if (hour === state.hour) return;
  state.hour = hour;
  writeUrl();
  render();
}

function togglePlay() {
  if (state.playing) {
    clearInterval(state.playing);
    state.playing = 0;
  } else {
    state.playing = window.setInterval(() => setHour(state.hour + 1), 700);
  }
  render();
}

function showTip(pl: Plant | null, cx: number, cy: number) {
  if (!pl) {
    tip.hidden = true;
    return;
  }
  const mw = output(pl);
  tip.innerHTML = `<strong>${pl.name}</strong><span>${fuelIcon(pl.fuel, 13)} ${t(pl.fuel)} · ${pl.mw.toLocaleString()} MW</span>
    <span>${provinceName(pl.code)}${pl.owner ? ` · ${pl.owner}` : ''}</span>
    <span class="tip-now">~${Math.round(mw).toLocaleString()} MW ${hourLabel(state.lang, state.hour)}</span>`;
  tip.hidden = false;
  const x = Math.min(cx + 14, innerWidth - tip.offsetWidth - 8);
  const y = Math.min(cy + 14, innerHeight - tip.offsetHeight - 8);
  tip.style.transform = `translate(${x}px, ${y}px)`;
}

function provinceForFsa(fsa: string): string | null {
  if (fsa[0] === 'X') return ['X0A', 'X0B', 'X0C'].includes(fsa) ? 'NU' : 'NT';
  const byLetter: Record<string, string> = {
    A: 'NL', B: 'NS', C: 'PE', E: 'NB', G: 'QC', H: 'QC', J: 'QC', K: 'ON', L: 'ON', M: 'ON',
    N: 'ON', P: 'ON', R: 'MB', S: 'SK', T: 'AB', V: 'BC', Y: 'YT',
  };
  return byLetter[fsa[0]] ?? null;
}

function search(raw: string) {
  const fsa = raw.toUpperCase().replace(/\s+/g, '').slice(0, 3);
  const code = /^[ABCEGHJ-NPRSTVXY]\d[A-Z]$/.test(fsa) ? provinceForFsa(fsa) : null;
  if (!code) {
    state.message = t('fsaUnknown');
  } else {
    state.selected = code;
    state.scope = 'provinces';
    if (state.view === 'power') state.view = 'plants';
    state.message = t('fsaFound', { fsa, province: provinceName(code) });
  }
  $('status').textContent = state.message;
  writeUrl();
  render();
}

function wire() {
  canvas.addEventListener('pointermove', (e) => {
    const pl = plantAt(e.clientX, e.clientY);
    showTip(pl, e.clientX, e.clientY);
    const code = shapeAt(e.clientX, e.clientY)?.province.code ?? null;
    canvas.style.cursor = pl || (code && state.view !== 'power') ? 'pointer' : '';
    if (code !== state.hovered) {
      state.hovered = code;
      if (state.view !== 'power') draw();
    }
  });
  canvas.addEventListener('pointerleave', () => {
    state.hovered = null;
    showTip(null, 0, 0);
    draw();
  });
  canvas.addEventListener('click', (e) => {
    const code = shapeAt(e.clientX, e.clientY)?.province.code ?? null;
    if (state.view === 'power' && code) state.view = 'plants';
    state.selected = code === state.selected ? null : code;
    state.scope = state.selected ? 'provinces' : state.scope;
    state.message = null;
    writeUrl();
    render();
  });

  $('views').addEventListener('click', (e) => {
    const view = (e.target as HTMLElement).closest<HTMLButtonElement>('button')?.dataset.view as View | undefined;
    if (!view) return;
    state.view = view;
    state.message = null;
    writeUrl();
    render();
  });

  panel.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!el) return;
    if (el.dataset.scope) {
      state.scope = el.dataset.scope as 'canada' | 'provinces';
      if (state.scope === 'canada') state.selected = null;
    } else if (el.dataset.mode) {
      state.priceMode = el.dataset.mode as PriceMode;
    } else if (el.id === 'sites') {
      state.allSites = !state.allSites;
    } else if (el.id === 'play') {
      return togglePlay();
    } else return;
    writeUrl();
    render();
  });

  panel.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.id !== 'date' || !el.value) return;
    const [, m, d] = el.value.split('-').map(Number);
    state.month = m - 1;
    state.day = d;
    writeUrl();
    render();
  });

  // Scrub the chart to pick the hour.
  const scrub = (e: PointerEvent) => {
    const svg = (e.target as Element).closest('svg.chart');
    if (!svg) return;
    const box = svg.getBoundingClientRect();
    const xIn = ((e.clientX - box.left) / box.width) * 379 - 2; // viewBox width
    setHour(Math.round(Math.min(Math.max(xIn / 339, 0), 1) * 23));
  };
  panel.addEventListener('pointerdown', (e) => {
    if (!(e.target as Element).closest('svg.chart')) return;
    scrub(e);
    const move = (ev: PointerEvent) => scrub(ev);
    const up = () => removeEventListener('pointermove', move);
    addEventListener('pointermove', move);
    addEventListener('pointerup', up, { once: true });
  });

  $('place-form').addEventListener('submit', (e) => {
    e.preventDefault();
    search($<HTMLInputElement>('place').value);
  });
  $('lang').addEventListener('click', () => {
    state.lang = state.lang === 'en' ? 'fr' : 'en';
    state.message = null;
    writeUrl();
    render();
  });
  addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input')) return;
    if (e.key === 'ArrowRight') setHour(state.hour + 1);
    if (e.key === 'ArrowLeft') setHour(state.hour - 1);
  });
  addEventListener('resize', fit);
}

async function main() {
  panel.innerHTML = `<p class="subline">${t('loading')}</p>`;
  try {
    manifest = await loadManifest();
    [plantsFile, pricesFile] = await Promise.all([
      load<PlantsFile>(`heat/${manifest.heat.plants}`),
      load<PricesFile>(`heat/${manifest.heat.prices}`),
    ]);
  } catch (error) {
    panel.innerHTML = `<p class="subline">${(error as Error).message}</p>`;
    return;
  }
  buildShapes(manifest.provinces);
  buildPlants();
  wire();
  render();
  fit();
}

main();
