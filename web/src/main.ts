import { initWeather, drawWeather, closeWeather, forecastTime, openForecast, outagesShown, weatherMode, weatherMoving, weatherView, wantForecast } from './weather';
import { initLocalConditions, onLocalConditions, warningsAt, warningsStatus, weatherAt } from './local';
import { initLayers, drawLayerFields, drawLayers, layersMoving, layerClick, layerTip, openLayer, setView } from './layers';
import '@fontsource/newsreader/400.css';
import '@fontsource/newsreader/500.css';
import './styles.css';
import './fresh.css';
import { Base, Places, type BaseFile, type PlacesFile } from './base';
import { pie, priceChart, stackedChart } from './chart';
import { decodeRing, load, loadManifest, type Manifest, type PlantsFile, type PricesFile, type Province, type RemoteEnergy } from './data';
import { globalField, regionalField, type FieldPoint } from './field';
import { FUEL_COLOR, FUELS, GRID_ORDER, fuelIcon, priceColor, rgb, type Fuel } from './fuels';
import { addStretch, distanceTo, EARTH_KM, Grid, measure, pointAt, polyline, type Fsa, type GridFile, type Polyline } from './grid';
import { clock, setClock } from './clock';
import { COUNTING_CHANGED, historyChart, loadShot, loadShots, nearest, readings, shots } from './history';
import { filtering, NO_FILTER, order, passes, regions, SORTS, type Filter, type Region, type Sort } from './regions';
import { monthly as tariffCost, TARIFFS } from './tariffs';
import { coverageOf, LEVELS, unconnectedAt, UTILITIES, type Level } from './coverage';
import { alertGroups, change, incidents, layerState, trendChart, type AlertGroup, type Layers } from './dashboard';
import { ageText, chip, noteTexts, reasonText, sourceChip, timesText, undated, type Status } from './freshness';
import { dropPlace, keepPlace, keptPlaces, provider, scopeTag, surroundings } from './report';
import { loadResilience } from './resilience-feed';
import { placeName as nameEvent } from './naming';
import { PlaceIndex, POSTAL } from './places';
import { ink, initTheme, muted, page, setTheme, theme } from './theme';
import { covered, covers, instant, loadLive, provinceStatus, readable, provinceTime, sourceStatus, stampIn, tally, type GridEvent, type Live, type Tally } from './live';
import { project, unproject } from './projection';
import { dateLabel, hourLabel, monthName, text, type Key, type Lang } from './strings';

type View = 'power' | 'plants' | 'prices' | 'outages';
type PriceMode = 'wholesale' | 'retail';
type Transform = { scale: number; x: number; y: number };
type Box = [number, number, number, number];

interface Shape {
  province: Province;
  index: number; // 1-based region id for the field grid
  path: Path2D;
  bounds: Box;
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

/** One plant feeding a traced place, with its route along the lines. */
interface Source {
  plant: Plant;
  km: number;
  mapped: boolean; // false: no line route, drawn straight
  owned: boolean; // owned by the place's supplier: drawn solid
  line: Polyline; // plant → place
  weight: number; // day-average output, discounted by distance
  share: number; // of the place's power this hour
  shown: number; // eased share, for drawing
}

interface Trace {
  fsa: Fsa;
  sources: Source[];
  /** Every plant in the province with its distance to the place, kept or not. */
  pool: { plant: Plant; decay: number }[];
  /** This place's mix this hour: nearer plants count for more. */
  mix: Map<Fuel, number>;
  startedAt: number;
}

const CELL = 4; // CSS px per field cell
const FLY_MS = 1400;
const DRAW_MS = 1000;
const RIPPLE_MS = 700;
// Pulses on the landing map's lines (screen px), after the reference site's settings.
const WIRE = { spacing: 230, speed: 70, trail: 110, width: 1.5, glow: 4, steps: [0.2, 0.5, 1] };
// Pulses along a traced route: px per second, seconds between pulses, trail length in px.
const ROUTE = { speed: 160, every: 1.2, trail: 72 };

// Each province's main supplier, and how to recognise the plants it owns.
const SUPPLIER: Record<string, { name: string; owns?: RegExp }> = {
  QC: { name: 'Hydro-Québec', owns: /hydro-qu[ée]bec/i },
  BC: { name: 'BC Hydro', owns: /bc hydro|british columbia hydro/i },
  MB: { name: 'Manitoba Hydro', owns: /manitoba hydro/i },
  SK: { name: 'SaskPower', owns: /saskpower|saskatchewan power/i },
  NB: { name: 'NB Power', owns: /nb power|new brunswick power/i },
  NL: { name: 'Newfoundland and Labrador Hydro', owns: /newfoundland|nalcor|churchill falls|nl hydro/i },
  NS: { name: 'Nova Scotia Power', owns: /nova scotia power|emera/i },
  PE: { name: 'Maritime Electric', owns: /maritime electric/i },
  ON: { name: 'supplierON', owns: /ontario power generation|\bopg\b|^darlington$|^pickering|sir adam beck|saunders/i },
  AB: { name: 'supplierAB' },
  YT: { name: 'Yukon Energy', owns: /yukon energy/i },
  NT: { name: 'Northwest Territories Power Corporation', owns: /northwest territories power|ntpc/i },
  NU: { name: 'Qulliq Energy', owns: /qulliq/i },
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('map');
const ctx = canvas.getContext('2d')!;
const hit = new OffscreenCanvas(1, 1).getContext('2d')!;
const panel = $('panel');
const tip = $('tip');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const params = new URLSearchParams(location.search);
const now = new Date();
const [dayMonth, dayDate] = (params.get('day') ?? '').split('-').map(Number);

function filterFromUrl(): Filter {
  const duration = params.get('lasting') ?? '', min = Number(params.get('min'));
  return { ...NO_FILTER, utility: params.get('utility') ?? '', cause: params.get('cause') ?? '', duration: (['short', 'day', 'long'].includes(duration) ? duration : '') as Filter['duration'], min: min > 0 ? min : 0 };
}

const state = {
  lang: (params.get('lang') === 'fr' ? 'fr' : 'en') as Lang,
  view: viewFromUrl(),
  priceMode: (params.get('heat') === 'wholesale' ? 'wholesale' : 'retail') as PriceMode,
  scope: (params.get('by') === 'provinces' || params.get('in') ? 'provinces' : 'canada') as 'canada' | 'provinces',
  selected: params.get('in')?.toUpperCase() ?? null,
  month: dayMonth >= 1 && dayMonth <= 12 ? dayMonth - 1 : now.getMonth(),
  day: dayDate >= 1 && dayDate <= 31 ? dayDate : now.getDate(),
  hour: params.get('heat') && Number.isInteger(Number(params.get('hour'))) && params.get('hour') ? Math.min(23, Math.max(0, Number(params.get('hour')))) : now.getHours(),
  allSites: params.get('sites') === 'all',
  hovered: null as string | null,
  message: null as string | null,
  playing: 0,
  transform: { scale: 1, x: 0, y: 0 } as Transform,
  grid: { w: 0, h: 0, regionOf: new Uint8Array(0) },
  trace: null as Trace | null,
  focus: null as Source | null,
  /** The coverage map: which parts of the country the outage totals can speak for. */
  coverage: params.get('coverage') === '1',
  /** What the outage list and map are narrowed to (the province is `selected`), and its order. */
  filter: filterFromUrl(),
  sort: (SORTS.includes(params.get('sort') as Sort) ? params.get('sort') : 'largest') as Sort,
  /** A recorded moment on screen: its place among the snapshots. */
  replay: null as { index: number; playing: number } | null,
  /** An outage or planned interruption opened for its details. */
  event: null as GridEvent | null,
  /** The answer to "does this affect me?" for the open event. */
  check: null as { verdict: 'inside' | 'area' | 'near' | 'nearby' | 'clear' | 'other' | 'unknown'; km: number; label: string } | null,
};

let manifest: Manifest;
let plantsFile: PlantsFile;
let pricesFile: PricesFile;
let grid: Grid | null = null;
let base: Base | null = null;
let places: Places | null = null;
let shapes: Shape[] = [];
let plants: Plant[] = [];
let country = new Path2D();
const fieldCache = new Map<string, OffscreenCanvas>();
let hatch: CanvasPattern | null = null;
/** The whole-country view; fields are computed in this frame. */
let homeView: Transform = { scale: 1, x: 0, y: 0 };
let flight: { from: Transform; to: Transform; start: number } | null = null;
const ripples: { p: [number, number]; start: number }[] = [];
let wiresAlpha = 1; // the landing map's colours and pulses fade out while a place is traced
let wirePaths: Map<string, Path2D> | null = null;
const icons = new Map<Fuel, HTMLImageElement>();
/** The outages on screen: the latest reading, or a recorded moment. */
let live: Live | null = null;
let latest: Live | null = null;
let liveTried = false;
const LIVE_MS = 5 * 60 * 1000; // re-read the live file this often

const t = (key: Key, vars?: Record<string, string>) => text(state.lang, key, vars);

function viewFromUrl(): View {
  const heat = params.get('heat');
  if (params.get('show') === 'outages' || params.get('mode') === 'historical') return 'outages';
  if (heat === 'plants') return 'plants';
  if (heat === 'prices' || heat === 'retail' || heat === 'wholesale') return 'prices';
  return 'power';
}

function writeUrl() {
  const p = new URLSearchParams();
  if (state.trace) {
    p.set('at', placeText(state.trace.fsa));
  }
  else {
    if (state.view === 'plants') p.set('heat', 'plants');
    if (state.view === 'outages') p.set('show', 'outages');
    if (state.view === 'outages' && state.coverage) p.set('coverage', '1');
    if (state.view === 'prices') p.set('heat', state.priceMode === 'wholesale' ? 'wholesale' : 'retail');
    if (state.scope === 'provinces') p.set('by', 'provinces');
    if (state.selected) p.set('in', state.selected.toLowerCase());
    if (state.allSites) p.set('sites', 'all');
  }
  const m = mode();
  if (m !== 'live') p.set('mode', m);
  if (m === 'simulation') { // the only mode with a chosen day and hour
    p.set('day', `${String(state.month + 1).padStart(2, '0')}-${String(state.day).padStart(2, '0')}`);
    p.set('hour', String(state.hour));
  }
  if (state.replay) p.set('t', shots()[state.replay.index].time);
  if (m === 'forecast' && forecastTime()) p.set('valid', new Date(forecastTime()).toISOString().slice(0, 16) + 'Z');
  if (state.view === 'outages' && !state.trace) {
    if (state.sort !== 'largest') p.set('sort', state.sort);
    const f = state.filter;
    for (const [key, v] of [['utility', f.utility], ['cause', f.cause], ['lasting', f.duration], ['min', f.min ? String(f.min) : '']]) if (v) p.set(key, v);
  }
  const camera = cameraText();
  if (camera) p.set('map', camera);
  if (theme.dark) p.set('theme', 'dark');
  const existing = new URLSearchParams(location.search);
  for (const key of ['weather','weatherMode','layers']) { const val = existing.get(key); if (val) p.set(key,val); }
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

/** Average MW from a plant at the chosen month and an hour. */
function output(pl: Plant, hour = state.hour): number {
  const rows = plantsFile.profiles[pl.code]?.[pl.fuel];
  return rows?.[state.month] ? pl.share * rows[state.month][hour] : 0;
}

function dayOutput(pl: Plant): number {
  let sum = 0;
  for (let h = 0; h < 24; h++) sum += output(pl, h);
  return sum / 24;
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

/** Fuel shares of a province's generation at an hour. */
function mixAt(code: string, hour = state.hour): Map<Fuel, number> {
  const series = scopeSeries(code);
  const total = series.reduce((s, f) => s + f.values[hour], 0) || 1;
  return new Map(series.map((s) => [s.fuel, s.values[hour] / total]));
}

/** Fuel icons as images, for labels drawn on the canvas. */
function iconImage(fuel: Fuel): HTMLImageElement {
  let img = icons.get(fuel);
  if (!img) {
    img = new Image();
    img.onload = () => request();
    img.src = `data:image/svg+xml,${encodeURIComponent(fuelIcon(fuel, 32).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '))}`;
    icons.set(fuel, img);
  }
  return img;
}

// --- Map geometry and camera -------------------------------------------------------------

/** Phone layout: the panel is a bottom sheet. */
const WIDE = 900;
const isWide = () => innerWidth >= WIDE;
type Sheet = 'min' | 'mid' | 'max';
const sheet = (): Sheet => (document.body.dataset.sheet as Sheet) || 'mid';
/** Height the map should leave for the sheet; a full-height sheet covers the map, so frame for the middle one. */
const sheetPx = () => (sheet() === 'min' ? 176 : innerHeight * 0.46);
const toolbarBottom = () => Number.parseFloat(document.documentElement.style.getPropertyValue('--toolbar-bottom')) || (isWide() ? 72 : 60);

/** The part of the screen the map can use, around the panel, header and controls. */
function margins() {
  const top = toolbarBottom();
  if (isWide()) {
    const r = panel.getBoundingClientRect(), bar = (document.getElementById('timebar')?.offsetHeight ?? 0) + 34;
    return { left: document.body.classList.contains('panel-hidden') ? 28 : r.width ? Math.round(r.right) + 24 : 520, top: top + 40, bottom: bar, right: 40 };
  }
  // Below the overlay chips; above the sheet and the view switcher that rides on it.
  return { left: 10, top: top + 46, bottom: sheetPx() + 58 + (document.getElementById('timebar')?.offsetHeight ?? 0), right: 10 };
}

/** Re-frame the whole country after the free space changes, without a jump. */
function refit() {
  homeView = frame(countryBox());
  buildGrid(innerWidth, innerHeight);
  fieldCache.clear();
  layerKey = '';
  flyTo(target());
}

function setSheet(next: Sheet) {
  if (isWide() || next === sheet()) return;
  document.body.dataset.sheet = next;
  // A full-height sheet covers the map anyway: keep the camera where it was.
  if (next !== 'max') refit();
}

/** The transform that fits a box into the free part of the screen. */
function frame([x0, y0, x1, y1]: Box, minKm = 0): Transform {
  const { innerWidth: w, innerHeight: h } = window;
  const m = margins();
  const min = minKm / EARTH_KM;
  if (x1 - x0 < min) { const c = (x0 + x1) / 2; x0 = c - min / 2; x1 = c + min / 2; }
  if (y1 - y0 < min) { const c = (y0 + y1) / 2; y0 = c - min / 2; y1 = c + min / 2; }
  const availW = Math.max(120, w - m.left - m.right);
  const availH = Math.max(120, h - m.top - m.bottom);
  const scale = Math.min(availW / (x1 - x0), availH / (y1 - y0));
  return {
    scale,
    x: m.left + (availW - (x1 - x0) * scale) / 2 - x0 * scale,
    y: m.top + (availH - (y1 - y0) * scale) / 2 - y0 * scale,
  };
}

function countryBox(): Box {
  return shapes.reduce<Box>(
    ([a, b, c, d], { bounds: [e, f, g, k] }) => [Math.min(a, e), Math.min(b, f), Math.max(c, g), Math.max(d, k)],
    [Infinity, Infinity, -Infinity, -Infinity],
  );
}

/** Where the camera should be for the current state. */
function target(): Transform {
  if (state.event) {
    const [x, y] = state.event.p;
    const r = 12 / EARTH_KM;
    return frame([x - r, y - r, x + r, y + r]);
  }
  if (state.trace) return frame(traceBox(state.trace), 160);
  if (state.view === 'outages' && live && new Set(live.sources.filter(covers).map((x) => x.province)).size === 1) {
    // Only one utility's feed so far: frame where its customers live, not the whole province.
    const box = eventsBox([...live.outages, ...live.planned]);
    if (box) return frame(box, 300);
  }
  if (state.selected && state.view !== 'power') {
    const s = shapes.find((x) => x.province.code === state.selected);
    if (s) return frame(s.bounds);
  }
  return homeView;
}

function flyTo(to: Transform) {
  const from = state.transform;
  const same = Math.abs(from.scale / to.scale - 1) < 1e-6 && Math.abs(from.x - to.x) < 0.5 && Math.abs(from.y - to.y) < 0.5;
  if (reducedMotion || same) {
    state.transform = to;
    flight = null;
  } else {
    flight = { from: { ...from }, to, start: performance.now() };
  }
  request();
}

const easeInOut = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
const easeOut = (u: number) => 1 - (1 - u) ** 3;

/** Advance the camera: zoom evenly in log space while the centre moves in step with the zoom. */
function stepFlight(time: number) {
  if (!flight) return;
  const u = Math.min(1, (time - flight.start) / FLY_MS);
  const e = easeInOut(u);
  const { from, to } = flight;
  const cx = innerWidth / 2, cy = innerHeight / 2;
  const centre = (tr: Transform) => [(cx - tr.x) / tr.scale, (cy - tr.y) / tr.scale];
  const [ax, ay] = centre(from), [bx, by] = centre(to);
  const scale = Math.exp(Math.log(from.scale) + (Math.log(to.scale) - Math.log(from.scale)) * e);
  // Moving the centre by the change in 1/scale keeps the target steady on screen as it nears.
  const span = 1 / to.scale - 1 / from.scale;
  const k = Math.abs(span) > 1e-12 ? Math.min(1, Math.max(0, (1 / scale - 1 / from.scale) / span)) : e;
  const wx = ax + (bx - ax) * k, wy = ay + (by - ay) * k;
  state.transform = { scale, x: cx - wx * scale, y: cy - wy * scale };
  if (u >= 1) {
    state.transform = to;
    flight = null;
  }
}

/** Redraw at the new density when a window moves between a Retina and a standard screen,
 *  which changes devicePixelRatio without a resize event. */
function watchDensity() {
  const query = matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`);
  query.addEventListener('change', () => { hatch = null; fit(); watchDensity(); }, { once: true });
}

function fit() {
  const dpr = devicePixelRatio || 1;
  const { innerWidth: w, innerHeight: h } = window;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  homeView = frame(countryBox());
  flight = null;
  state.transform = target();
  buildGrid(w, h);
  fieldCache.clear();
  layerKey = '';
  request();
}

/** Which province each field cell lies in (0 = none), in the whole-country frame. */
function buildGrid(w: number, h: number) {
  const gw = Math.ceil(w / CELL);
  const gh = Math.ceil(h / CELL);
  const off = new OffscreenCanvas(gw, gh);
  const c = off.getContext('2d', { willReadFrequently: true })!;
  const regionOf = new Uint8Array(gw * gh);
  const { scale, x, y } = homeView;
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

const toScreen = ([px, py]: [number, number], tr = state.transform): [number, number] => [px * tr.scale + tr.x, py * tr.scale + tr.y];
const toWorld = (sx: number, sy: number): [number, number] => [(sx - state.transform.x) / state.transform.scale, (sy - state.transform.y) / state.transform.scale];
const toGrid = (p: [number, number]): [number, number] => {
  const [sx, sy] = toScreen(p, homeView);
  return [sx / CELL, sy / CELL];
};
const sigmaCells = (km: number) => ((km / EARTH_KM) * homeView.scale) / CELL;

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
    paint(img, i, priceColor(field.channels[0][i]), 0.92);
  }
  return toCanvas(img);
}

function paint(img: ImageData, i: number, [r, g, b]: number[], a: number) {
  // Pre-blend with the paper so the field stays soft where it fades out.
  img.data[i * 4] = theme.land[0] * (1 - a) + r * a;
  img.data[i * 4 + 1] = theme.land[1] * (1 - a) + g * a;
  img.data[i * 4 + 2] = theme.land[2] * (1 - a) + b * a;
  img.data[i * 4 + 3] = 255;
}

function toCanvas(img: ImageData): OffscreenCanvas {
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c;
}

function currentField(): OffscreenCanvas | null {
  if (!state.grid.w || state.trace) return null;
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
  g.strokeStyle = ink(0.13);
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

/** The coverage map's fills. Pattern as well as shade tells the levels apart. */
const levelFills = new Map<Level, CanvasPattern | string>();
function levelFill(level: Level): CanvasPattern | string {
  const known = levelFills.get(level);
  if (known) return known;
  if (level === 'comprehensive') { levelFills.set(level, 'rgba(47, 100, 70, 0.62)'); return 'rgba(47, 100, 70, 0.62)'; }
  const dpr = devicePixelRatio || 1, size = level === 'partial' ? 6 : 8, c = new OffscreenCanvas(size * dpr, size * dpr), g = c.getContext('2d')!;
  g.scale(dpr, dpr);
  if (level === 'partial') {
    g.fillStyle = 'rgba(47, 100, 70, 0.26)'; g.fillRect(0, 0, size, size);
    g.fillStyle = 'rgba(47, 100, 70, 0.6)'; g.beginPath(); g.arc(size / 2, size / 2, 1.1, 0, Math.PI * 2); g.fill();
  } else {
    if (level === 'notices') { g.fillStyle = 'rgba(191, 136, 38, 0.2)'; g.fillRect(0, 0, size, size); }
    g.strokeStyle = level === 'notices' ? 'rgba(138, 90, 0, 0.55)' : ink(0.3);
    g.beginPath(); g.moveTo(0, size); g.lineTo(size, 0); g.moveTo(-2, 2); g.lineTo(2, -2); g.moveTo(size - 2, size + 2); g.lineTo(size + 2, size - 2); g.stroke();
  }
  const pattern = ctx.createPattern(c, 'repeat')!;
  pattern.setTransform(new DOMMatrix().scale(1 / dpr));
  levelFills.set(level, pattern);
  return pattern;
}
function drawCoverage(dpr: number) {
  const { scale, x, y } = state.transform;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const seen: string[] = [];
  for (const s of shapes) {
    const level = coverageOf(live, s.province.code).level, path = new Path2D();
    path.addPath(provincePath(s), new DOMMatrix([scale, 0, 0, scale, x, y]));
    ctx.fillStyle = levelFill(level);
    ctx.fill(path, 'evenodd');
    seen.push(`${s.province.code}:${level}`);
  }
  ctx.restore();
  canvas.dataset.coverage = seen.join(' ');
}
/** Towns served by a utility that isn't connected: outages there would not show. */
function drawMissingTowns(dpr: number) {
  const { scale, x, y } = state.transform;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = '500 11px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  const labels: Box[] = [];
  for (const u of UTILITIES) {
    if (u.level === 'outages') continue;
    for (const [name, lon, lat] of u.towns) {
      const p = project(lon, lat), px = p[0] * scale + x, py = p[1] * scale + y;
      if (px < -20 || py < -20 || px > innerWidth + 20 || py > innerHeight + 20) continue;
      ctx.fillStyle = page();
      ctx.strokeStyle = ink();
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.rect(px - 3.5, py - 3.5, 7, 7); ctx.fill(); ctx.stroke();
      if (farOut()) continue;
      const w = ctx.measureText(name).width, box: Box = [px + 6, py - 7, px + 10 + w, py + 7];
      if (labels.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      labels.push(box);
      halo(name, px + 8, py, theme.ink);
    }
  }
}

let layerKey = '';
let layerCanvas: OffscreenCanvas | null = null;

/** The current field drawn at screen resolution and masked to land, cached until it changes. */
function fieldLayer(): OffscreenCanvas | null {
  const field = currentField();
  if (!field) return null;
  const { scale, x, y } = state.transform;
  const key = `${state.view}|${state.priceMode}|${state.month}|${state.hour}|${canvas.width}x${canvas.height}|${scale}|${x}|${y}|${detailed()}`;
  if (key === layerKey && layerCanvas) return layerCanvas;
  const dpr = devicePixelRatio || 1;
  if (!layerCanvas || layerCanvas.width !== canvas.width || layerCanvas.height !== canvas.height) {
    layerCanvas = new OffscreenCanvas(canvas.width, canvas.height);
  }
  const g = layerCanvas.getContext('2d')!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, layerCanvas.width, layerCanvas.height);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  // Mask: the land filled and stroked a little wider, which closes the hairline gaps between
  // separately simplified provincial outlines.
  g.setTransform(scale * dpr, 0, 0, scale * dpr, x * dpr, y * dpr);
  g.lineWidth = 0.8 / (scale * dpr); // under a device pixel: no halo past the coast
  g.lineJoin = 'round';
  g.fill(landPath());
  g.stroke(landPath());
  g.globalCompositeOperation = 'source-in';
  // The field lives in the whole-country frame: map it into the current one.
  const k = scale / homeView.scale;
  g.setTransform(k * dpr, 0, 0, k * dpr, (x - homeView.x * k) * dpr, (y - homeView.y * k) * dpr);
  g.drawImage(field, 0, 0, state.grid.w * CELL, state.grid.h * CELL);
  layerKey = key;
  return layerCanvas;
}

/** Zoom relative to the whole-country view. */
const zoomK = () => state.transform.scale / homeView.scale;
/** Use the 1:10m outlines once zoomed in enough for the national ones to look coarse. */
/** Use the detailed outlines whenever the national ones (simplified by about 0.025°, ~2.8 km)
 *  would be off by more than about half a device pixel. Counted in device pixels, so Retina
 *  laptops and phones get the detailed coast right away instead of jagged national outlines. */
const NATIONAL_TOL = (0.025 * Math.PI) / 180; // in projected units (unit sphere)
const detailed = () => !!base && (zoomK() > 1.8 || (!cameraMoving() && state.transform.scale * (devicePixelRatio || 1) * NATIONAL_TOL > 0.5));

/** While the camera flies, zooms or is dragged, the lighter national outlines keep frames
 *  fast; a moment after it stops, the map redraws with the detailed ones. */
const SETTLE_MS = 160;
let lastMove = 0;
let lastCamera = '';
let settleTimer = 0;
const cameraMoving = () => performance.now() - lastMove < SETTLE_MS;
function noteCamera() {
  const { scale, x, y } = state.transform;
  const camera = `${scale}|${x}|${y}`;
  if (camera === lastCamera) return;
  lastCamera = camera;
  lastMove = performance.now();
  clearTimeout(settleTimer);
  settleTimer = window.setTimeout(() => { request(); settled(); }, SETTLE_MS + 20);
}

/** The point of the map in the middle of the space the panel leaves free. */
const middle = (): [number, number] => { const m = margins(); return [(m.left + innerWidth - m.right) / 2, (m.top + innerHeight - m.bottom) / 2]; };
/** "zoom/latitude/longitude" once someone has moved the map away from where the page puts it, so
 *  a shared link opens on the same view. Empty otherwise. */
function cameraText(): string {
  if (!shapes.length || flight) return '';
  const to = target(), at = state.transform, [cx, cy] = middle();
  const world = (tr: Transform): [number, number] => [(cx - tr.x) / tr.scale, (cy - tr.y) / tr.scale];
  const here = world(at), there = world(to);
  if (Math.abs(at.scale / to.scale - 1) < 0.02 && Math.hypot(here[0] - there[0], here[1] - there[1]) * at.scale < 24) return '';
  const [lon, lat] = unproject(here[0], here[1]);
  return `${zoomK().toFixed(2)}/${lat.toFixed(3)}/${lon.toFixed(3)}`;
}
/** Put the map where a shared link says. */
function openCamera(text: string | null): boolean {
  const [zoom, lat, lon] = (text ?? '').split('/').map(Number);
  if (!(zoom >= 0.5 && zoom <= 300 && Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return false;
  const [px, py] = project(lon, lat), [cx, cy] = middle(), scale = homeView.scale * zoom;
  flight = null;
  state.transform = { scale, x: cx - px * scale, y: cy - py * scale };
  request();
  return true;
}
/** Once the map stops: remember the view in the address and recount what is on screen. */
function settled() {
  if (cameraMoving() || flight) return;
  writeUrl();
  setView(state.transform, inViewText());
  weatherView(state.transform);
}
/** Outages and planned work on screen, for the layer panel. */
function inViewText(): string {
  if (!live) return '';
  const { scale, x, y } = state.transform;
  const seen = (e: GridEvent) => { const px = e.p[0] * scale + x, py = e.p[1] * scale + y; return px >= 0 && py >= 0 && px <= innerWidth && py <= innerHeight; };
  const sum = tally(narrow(live.outages).filter(seen));
  return t(current() ? 'inViewOutages' : 'inViewOld', { outages: fmtNumber(sum.outages), customers: fmtNumber(sum.customers), planned: fmtNumber(upcoming().filter(seen).length) });
}
const landPath = () => (detailed() ? base!.country : country);
const provincePath = (s: Shape) => (detailed() && base!.provinces.get(s.province.code)) || s.path;

/** Canada as one filled shape, cached until the camera moves. */
let landKey = '';
let landCanvas: OffscreenCanvas | null = null;
function landLayer(): OffscreenCanvas {
  const { scale, x, y } = state.transform;
  const path = landPath();
  const key = `${canvas.width}x${canvas.height}|${scale}|${x}|${y}|${detailed()}`;
  if (key === landKey && landCanvas) return landCanvas;
  const dpr = devicePixelRatio || 1;
  if (!landCanvas || landCanvas.width !== canvas.width || landCanvas.height !== canvas.height) {
    landCanvas = new OffscreenCanvas(canvas.width, canvas.height);
  }
  const g = landCanvas.getContext('2d')!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, landCanvas.width, landCanvas.height);
  g.lineJoin = 'round';
  g.setTransform(scale * dpr, 0, 0, scale * dpr, x * dpr, y * dpr);
  // Stroked in its own colour too, which closes hairline gaps between provincial outlines.
  g.fillStyle = g.strokeStyle = rgb(theme.land);
  g.lineWidth = 0.8 / (scale * dpr);
  g.fill(path);
  g.stroke(path);
  landKey = key;
  return landCanvas;
}

/** The borders between provinces, cached like the land: the detailed outlines are too heavy
 *  to stroke on every frame of the animation. */
let bordersKey = '';
let bordersCanvas: OffscreenCanvas | null = null;
function bordersLayer(): OffscreenCanvas {
  const { scale, x, y } = state.transform;
  const key = `${canvas.width}x${canvas.height}|${scale}|${x}|${y}|${detailed()}`;
  if (key === bordersKey && bordersCanvas) return bordersCanvas;
  const dpr = devicePixelRatio || 1;
  if (!bordersCanvas || bordersCanvas.width !== canvas.width || bordersCanvas.height !== canvas.height) {
    bordersCanvas = new OffscreenCanvas(canvas.width, canvas.height);
  }
  const g = bordersCanvas.getContext('2d')!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, bordersCanvas.width, bordersCanvas.height);
  g.setTransform(scale * dpr, 0, 0, scale * dpr, x * dpr, y * dpr);
  g.lineJoin = g.lineCap = 'round';
  g.lineWidth = 1.1 / scale;
  g.strokeStyle = page();
  for (const sh of shapes) g.stroke(provincePath(sh));
  bordersKey = key;
  return bordersCanvas;
}

/** Lakes (and rivers, closer in) over the land, ranked so only the important ones show far out. */
const LABELS: Record<string, [number, number]> = {
  BC: [-124.4, 54.4], AB: [-114.8, 55], SK: [-106, 54.2], MB: [-97.4, 55.2], ON: [-86.6, 50.7], QC: [-72.4, 52.4], NB: [-66.4, 46.6],
  NS: [-63.2, 45.15], PE: [-62.6, 46.85], NL: [-61.3, 53.5], YT: [-135.6, 63.5], NT: [-120.4, 64.4], NU: [-95.8, 65.3],
};
/** Province and territory names under the marks: in full where they fit, else their two letters. */
function drawProvinceLabels() {
  const { scale, x, y } = state.transform, k = zoomK();
  if (k > 14) return;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `500 ${k > 2.5 ? 13 : 11}px Newsreader, Georgia, serif`;
  ctx.fillStyle = ink(theme.dark ? 0.5 : 0.42);
  const left = isWide() ? margins().left - 40 : 0;
  let drawn = 0;
  for (const s of shapes) {
    const at = LABELS[s.province.code];
    if (!at) continue;
    const p = project(at[0], at[1]), px = p[0] * scale + x, py = p[1] * scale + y;
    if (px < left || py < 60 || px > innerWidth || py > innerHeight) continue;
    const name = provinceName(s.province.code).toUpperCase(), room = (s.bounds[2] - s.bounds[0]) * scale;
    ctx.letterSpacing = '1.5px';
    ctx.fillText(ctx.measureText(name).width < room * 0.62 ? name : s.province.code, px, py);
    drawn++;
  }
  ctx.letterSpacing = '0px';
  ctx.textAlign = 'start';
  canvas.dataset.provinceLabels = String(drawn);
}

function drawWater(dpr: number) {
  if (!base) return;
  const k = zoomK();
  const { scale } = state.transform;
  inWorld(dpr);
  const lakeRank = k < 1.8 ? 2 : k < 4 ? 5 : k < 10 ? 8 : 12;
  // Lakes are cut out of the land in the page's colour; closer in, a faint shore sharpens them.
  ctx.fillStyle = page();
  ctx.strokeStyle = ink(0.16);
  ctx.lineWidth = 0.6 / scale;
  base.lakes.forEach((path, rank) => {
    if (!path || rank > lakeRank) return;
    ctx.fill(path, 'evenodd');
    if (k >= 1.8) ctx.stroke(path);
  });
  if (k < 2.5) return;
  const riverRank = k < 5 ? 5 : k < 12 ? 7 : 12;
  ctx.strokeStyle = 'rgba(112, 146, 170, 0.35)';
  ctx.lineWidth = 0.8 / scale;
  base.rivers.forEach((path, rank) => {
    if (path && rank <= riverRank) ctx.stroke(path);
  });
}

/** City names, closer in, wherever they don't collide with the map's own labels. */
function drawCities(taken: Box[]) {
  if (!base) return;
  const k = zoomK();
  if (k < 1.6) return;
  const maxRank = k < 3 ? 2 : k < 6 ? 4 : k < 12 ? 6 : 10;
  const left = isWide() ? margins().left - 50 : 4;
  ctx.font = '400 12.5px Newsreader, Georgia, serif';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  for (const c of base.cities) {
    if (c.rank > maxRank) continue;
    const [sx, sy] = toScreen(c.p);
    const w = ctx.measureText(c.name).width;
    const box: Box = [sx - 3, sy - 8, sx + 7 + w, sy + 8];
    if (box[0] < left || box[2] > innerWidth - 4 || box[1] < 70 || box[3] > innerHeight - 4) continue;
    if (taken.some((o) => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1])) continue;
    taken.push(box);
    ctx.beginPath();
    ctx.arc(sx, sy, 2, 0, Math.PI * 2);
    ctx.fillStyle = ink(0.5);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = rgb(theme.land, 0.9);
    ctx.strokeText(c.name, sx + 6, sy);
    ctx.fillStyle = muted();
    ctx.fillText(c.name, sx + 6, sy);
  }
}

function inWorld(dpr: number) {
  const { scale, x, y } = state.transform;
  ctx.setTransform(scale * dpr, 0, 0, scale * dpr, x * dpr, y * dpr);
}

function draw(time = performance.now()) {
  const dpr = devicePixelRatio || 1;
  const { scale } = state.transform;
  noteCamera();
  canvas.dataset.cameraScale=String(scale);
  canvas.dataset.cameraX=String(state.transform.x);canvas.dataset.cameraY=String(state.transform.y);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = page();
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Canada alone, on the page: a solid shape, with the fields and borders drawn over it.
  ctx.drawImage(landLayer(), 0, 0);
  inWorld(dpr);
  const layer = fieldLayer();
  if (layer) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer, 0, 0);
    inWorld(dpr);
  }

  // Outages: provinces where no utility can be read are hatched, so an empty map there isn't
  // taken for a quiet one.
  if (state.coverage && state.view === 'outages' && !state.trace && !state.event) drawCoverage(dpr);
  else if (live && state.view === 'outages' && !state.trace) {
    const { x, y } = state.transform;
    let blank = 0;
    for (const s of shapes) {
      if (covered(live, s.province.code)) continue;
      blank++;
      const screenPath = new Path2D();
      screenPath.addPath(provincePath(s), new DOMMatrix([scale, 0, 0, scale, x, y]));
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = getHatch();
      ctx.fill(screenPath, 'evenodd');
      ctx.restore();
    }
    canvas.dataset.uncoveredProvinces = String(blank);
  }

  // Wholesale: Ontario in its price colour, everyone else hatched (no hourly market).
  if (state.view === 'prices' && !state.trace) {
    const { x, y } = state.transform;
    for (const s of shapes) {
      const price = state.priceMode === 'wholesale' ? wholesaleAt(s.province.code) : null;
      const hasRetail = pricesFile.retail.some((r) => r[1] === s.province.code);
      if (state.priceMode === 'wholesale' && price !== null) {
        ctx.fillStyle = rgb(priceColor(price));
        ctx.fill(provincePath(s), 'evenodd');
      } else if (state.priceMode === 'wholesale' || !hasRetail) {
        // Hatch in screen space, so the stripes keep their spacing at any map scale.
        const screenPath = new Path2D();
        screenPath.addPath(provincePath(s), new DOMMatrix([scale, 0, 0, scale, x, y]));
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = getHatch();
        ctx.fill(screenPath, 'evenodd');
        ctx.restore();
      }
    }
  }

  drawWater(dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!state.replay) drawLayerFields(ctx, state.transform);
  inWorld(dpr);

  // Borders: thin cuts in the page's colour between provinces (which also trims specks of
  // islands too small to read), and the chosen province outlined in ink on top.
  ctx.lineJoin = ctx.lineCap = 'round';
  const isActive = (s: Shape) => !state.trace && (s.province.code === state.selected || (state.scope === 'provinces' && state.view !== 'power' && s.province.code === state.hovered));
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(bordersLayer(), 0, 0);
  inWorld(dpr);
  ctx.lineWidth = 1.6 / scale;
  ctx.strokeStyle = ink();
  for (const s of shapes) if (isActive(s)) ctx.stroke(provincePath(s));

  let taken: Box[] = [];
  if (!state.trace) { ctx.setTransform(dpr, 0, 0, dpr, 0, 0); drawProvinceLabels(); inWorld(dpr); }
  // Weather and the other layers go under the outages, which must stay readable whatever is on.
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!state.replay) { // only outages are recorded: today's weather under an old map would mislead
    drawWeather(ctx, state.transform, time, reducedMotion, landLayer);
    drawLayers(ctx, state.transform, time, reducedMotion);
  }
  inWorld(dpr);
  if (state.view === 'power' || state.view === 'outages' || state.trace || state.event) {
    const mapCoverage = state.coverage && state.view === 'outages' && !state.trace && !state.event;
    if (mapCoverage) drawMissingTowns(dpr);
    else {
      drawWires(time, dpr);
      if (outagesShown()) drawEvents(time, dpr);
    }
    drawSelected(time, dpr);
    drawRipples(time, dpr);
    if (state.trace) taken = drawTrace(state.trace, time, dpr);
  } else {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (state.view === 'plants') drawDots();
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawCities(taken);
}

/** Paths for the grid's lines, grouped by fuel and voltage band, in world units. */
function getWirePaths(): Map<string, Path2D> {
  if (wirePaths) return wirePaths;
  wirePaths = new Map();
  for (const e of grid?.edges ?? []) {
    const key = `${e.fuel ?? '-'}|${band(e.kv)}`;
    let p = wirePaths.get(key);
    if (!p) wirePaths.set(key, (p = new Path2D()));
    p.moveTo(e.xy[0], e.xy[1]);
    for (let k = 2; k < e.xy.length; k += 2) p.lineTo(e.xy[k], e.xy[k + 1]);
  }
  return wirePaths;
}

const band = (kv: number) => (kv >= 450 ? 3 : kv >= 200 ? 2 : kv >= 100 ? 1 : 0);
const BAND_WIDTH = [0.55, 0.8, 1.1, 1.5];
const fuelRgb = (fuel: Fuel | null): readonly number[] => (fuel ? FUEL_COLOR[fuel] : [150, 144, 134]);
const blend = (a: readonly number[], b: readonly number[], u: number) => a.map((v, i) => v + (b[i] - v) * u);

/** The grid: faint lines, coloured by fuel on the landing map, with pulses running along them. */
function drawWires(time: number, dpr: number) {
  if (!grid) return;
  const { scale } = state.transform;
  const goal = state.trace || state.event || state.view === 'outages' ? 0 : 1;
  wiresAlpha += (goal - wiresAlpha) * 0.08;
  if (Math.abs(wiresAlpha - goal) < 0.01) wiresAlpha = goal;
  inWorld(dpr);
  ctx.setLineDash([]);
  const zoom = Math.min(2.2, Math.max(1, Math.sqrt(scale / homeView.scale)));
  for (const [key, path] of getWirePaths()) {
    const [fuel, b] = key.split('|');
    // Crisp grey lines, a hint of their fuel on the landing map; the pulses carry the colour.
    const col = blend([128, 122, 112], fuelRgb(fuel === '-' ? null : (fuel as Fuel)), 0.3 * wiresAlpha);
    ctx.strokeStyle = rgb(col, 0.3 + 0.1 * wiresAlpha);
    ctx.lineWidth = (BAND_WIDTH[Number(b)] * zoom) / scale;
    ctx.stroke(path);
  }
  if (wiresAlpha < 0.02 || reducedMotion) return;

  // Pulses, set in screen pixels and converted to world units.
  const spacing = WIRE.spacing / scale;
  const trail = WIRE.trail / scale;
  const travel = ((time / 1000) * WIRE.speed) / scale;
  const [vx0, vy0] = toWorld(-20, -20);
  const [vx1, vy1] = toWorld(innerWidth + 20, innerHeight + 20);
  const steps = WIRE.steps.length;
  const paths = new Map<string, Path2D>();
  // Like the reference site, the lower voltages only pulse once you zoom in.
  const minBand = scale / homeView.scale < 2.5 ? 1 : 0;
  for (const e of grid.edges) {
    if (band(e.kv) < minBand && e.kv !== 0) continue;
    if (e.box[0] > vx1 || e.box[2] < vx0 || e.box[1] > vy1 || e.box[3] < vy0) continue;
    const length = e.along[e.along.length - 1];
    if (length * scale < 6) continue;
    for (let n = (e.phase * spacing + travel) % spacing; n < length + trail; n += spacing) {
      for (let j = 0; j < steps; j++) {
        const s0 = Math.max(0, n - trail + (j * trail) / steps);
        const s1 = Math.min(length, n - trail + ((j + 1) * trail) / steps);
        if (s1 - s0 <= 0.5 / scale) continue;
        const key = `${e.fuel ?? '-'}|${j}`;
        let p = paths.get(key);
        if (!p) paths.set(key, (p = new Path2D()));
        addStretch(p, e, s0, s1);
      }
    }
  }
  for (const [key, path] of paths) {
    const [fuel, j] = key.split('|');
    const col = fuelRgb(fuel === '-' ? null : (fuel as Fuel));
    const a = WIRE.steps[Number(j)] * wiresAlpha;
    if (Number(j) === steps - 1) {
      ctx.strokeStyle = rgb(col, 0.14 * a);
      ctx.lineWidth = WIRE.glow / scale;
      ctx.stroke(path);
    }
    ctx.strokeStyle = rgb(col, 0.8 * a);
    ctx.lineWidth = WIRE.width / scale;
    ctx.stroke(path);
  }
}

function drawRipples(time: number, dpr: number) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (let i = ripples.length - 1; i >= 0; i--) {
    const u = (time - ripples[i].start) / RIPPLE_MS;
    if (u >= 1) { ripples.splice(i, 1); continue; }
    if (u < 0) continue;
    const [sx, sy] = toScreen(ripples[i].p);
    ctx.beginPath();
    ctx.arc(sx, sy, 4 + 22 * easeOut(u), 0, Math.PI * 2);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = rgb(theme.ink, 0.6 * (1 - u));
    ctx.stroke();
  }
}

const routeWidth = (share: number) => 1.3 + 7 * Math.sqrt(share);
const dotRadius = (share: number) => 3 + 5 * Math.sqrt(share);

function drawTrace(trace: Trace, time: number, dpr: number): Box[] {
  const { scale } = state.transform;
  const u = Math.min(1, Math.max(0, (time - trace.startedAt) / DRAW_MS));
  const drawn = easeInOut(u);
  for (const s of trace.sources) s.shown += (s.share - s.shown) * 0.15;
  const order = [...trace.sources].sort((a, b) => a.shown - b.shown);
  inWorld(dpr);
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const s of order) {
    if (drawn <= 0) break;
    const col = FUEL_COLOR[s.plant.fuel];
    const focused = !state.focus || state.focus === s;
    const alpha = (s.share > 0.002 ? 0.84 : 0.2) * (focused ? 1 : 0.3);
    const length = s.line.along[s.line.along.length - 1];
    const width = routeWidth(s.shown);
    ctx.setLineDash(s.owned && s.mapped ? [] : [5 / scale, 4 / scale]);
    ctx.strokeStyle = rgb(col, alpha);
    ctx.lineWidth = width / scale;
    ctx.beginPath();
    const [, head] = addStretch(ctx, s.line, 0, drawn * length);
    ctx.stroke();
    if (drawn < 1) {
      // A bright head while the route draws in.
      ctx.setLineDash([]);
      const s0 = Math.max(0, drawn * length - (ROUTE.trail * 0.6) / scale);
      const tail = pointAt(s.line, s0);
      const g = ctx.createLinearGradient(tail[0], tail[1], head[0], head[1]);
      g.addColorStop(0, rgb(col, 0));
      g.addColorStop(1, rgb(col, Math.min(1, alpha * 1.2)));
      ctx.strokeStyle = g;
      ctx.lineWidth = (width + 1.6) / scale;
      ctx.beginPath();
      addStretch(ctx, s.line, s0, drawn * length);
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);

  // Pulses from each plant toward the place, once the routes are drawn.
  if (drawn >= 1 && !reducedMotion) {
    const seconds = (time - trace.startedAt - DRAW_MS) / 1000;
    const speed = ROUTE.speed / scale;
    const trail = ROUTE.trail / scale;
    for (const s of order) {
      if (s.share <= 0.002 || (state.focus && state.focus !== s)) continue;
      const col = FUEL_COLOR[s.plant.fuel];
      const length = s.line.along[s.line.along.length - 1];
      ctx.lineWidth = (routeWidth(s.shown) + 1.6) / scale;
      const first = Math.max(0, Math.ceil((seconds * speed - length - trail) / (ROUTE.every * speed)));
      for (let k = first; k <= Math.floor(seconds / ROUTE.every); k++) {
        const head = (seconds - k * ROUTE.every) * speed;
        const s0 = Math.max(0, head - trail), s1 = Math.min(head, length);
        if (s1 - s0 < 0.5 / scale) continue;
        const a = pointAt(s.line, s0), b = pointAt(s.line, s1);
        const fade = (d: number) => Math.max(0, Math.min(1, (d - head + trail) / trail));
        const g = ctx.createLinearGradient(a[0], a[1], b[0], b[1]);
        g.addColorStop(0, rgb(col, fade(s0)));
        g.addColorStop(1, rgb(blend(col, [255, 255, 255], 0.35), fade(s1)));
        ctx.strokeStyle = g;
        ctx.beginPath();
        addStretch(ctx, s.line, s0, s1);
        ctx.stroke();
      }
    }
  }

  // Plants, the place, and labels, in screen space.
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const shown = Math.min(1, u / 0.15);
  for (const s of order) {
    const [sx, sy] = toScreen(s.plant.p);
    const focused = !state.focus || state.focus === s;
    ctx.globalAlpha = shown * (focused ? 1 : 0.4);
    ctx.beginPath();
    ctx.arc(sx, sy, dotRadius(s.shown), 0, Math.PI * 2);
    ctx.fillStyle = rgb(FUEL_COLOR[s.plant.fuel]);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const [hx, hy] = toScreen(trace.fsa.p);
  ctx.beginPath();
  ctx.arc(hx, hy, 11, 0, Math.PI * 2);
  ctx.fillStyle = rgb(theme.ink, 0.1);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(hx, hy, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = rgb(theme.ink);
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  return drawLabels(trace, shown);
}

/** Plant names beside their dots, skipping any that would overlap. */
function drawLabels(trace: Trace, alpha: number): Box[] {
  if (alpha <= 0) return [];
  const [hx, hy] = toScreen(trace.fsa.p);
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const taken: Box[] = [];
  const m = margins();
  const left = isWide() ? m.left - 50 : 4;
  const free = (b: Box) =>
    b[0] > left && b[2] < innerWidth - 4 && b[1] > 70 && b[3] < innerHeight - 4 &&
    !taken.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
  ctx.globalAlpha = alpha;
  ctx.font = '500 15px Newsreader, Georgia, serif';
  const place = trace.fsa.code;
  taken.push([hx - 12, hy - 12, hx + 12, hy + 12]);
  const placeBox: Box = [hx + 12, hy - 10, hx + 12 + ctx.measureText(place).width, hy + 10];
  halo(place, placeBox[0], hy, theme.ink);
  taken.push(placeBox);
  for (const s of trace.sources) {
    const [sx, sy] = toScreen(s.plant.p);
    const r = dotRadius(s.shown);
    taken.push([sx - r, sy - r, sx + r, sy + r]);
  }
  ctx.font = '400 13px Newsreader, Georgia, serif';
  for (const s of [...trace.sources].sort((a, b) => b.share - a.share)) {
    if (state.focus && state.focus !== s) continue;
    const [sx, sy] = toScreen(s.plant.p);
    const r = dotRadius(s.shown) + 4;
    const name = shorten(s.plant.name);
    const w = 17 + ctx.measureText(name).width;
    const h = 16;
    const box = ([
      [sx + r, sy - h / 2, sx + r + w, sy + h / 2],
      [sx - r - w, sy - h / 2, sx - r, sy + h / 2],
      [sx - w / 2, sy - r - h, sx + w / 2, sy - r],
      [sx - w / 2, sy + r, sx + w / 2, sy + r + h],
    ] as Box[]).find(free);
    if (!box) continue;
    taken.push(box);
    ctx.globalAlpha = alpha * (s.share > 0.002 ? 1 : 0.55);
    const img = iconImage(s.plant.fuel);
    const cy = (box[1] + box[3]) / 2;
    if (img.complete && img.naturalWidth) {
      ctx.fillStyle = page(0.9);
      ctx.beginPath();
      ctx.arc(box[0] + 6.5, cy, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.drawImage(img, box[0], cy - 6.5, 13, 13);
    }
    halo(name, box[0] + 17, cy, theme.ink);
  }
  ctx.globalAlpha = 1;
  return taken;
}

function halo(label: string, x: number, y: number, col: readonly number[]) {
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = page(0.94);
  ctx.strokeText(label, x, y);
  ctx.fillStyle = rgb(col, 0.92);
  ctx.fillText(label, x, y);
}

const shorten = (name: string) => (name.length > 26 ? `${name.slice(0, 24).trimEnd()}…` : name);

const northern = (code:string) => ['YT','NT','NU'].includes(code);
function visiblePlants(): Plant[] {
  return plants.filter((p) => state.allSites || p.mw >= 100 || northern(p.code));
}
function remoteSites(): RemoteEnergy[] {
  return plantsFile?.remote ?? [];
}
function remoteAt(cx:number,cy:number):RemoteEnergy|null{
  if(state.view!=='plants'||state.trace)return null;
  let best:RemoteEnergy|null=null,d=81;
  for(const r of remoteSites()){
    const [x,y]=toScreen(project(r.lon,r.lat)),n=(cx-x)**2+(cy-y)**2;
    if(n<d){d=n;best=r}
  }return best;
}
function escaped(s:string){const entities:Record<string,string>={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};return s.replace(/[&<>"']/g,c=>entities[c]??c)}
function remoteTip(r:RemoteEnergy):string{
  const fr=state.lang==='fr',fmt=(v:number|null)=>v==null?'—':v.toLocaleString()+' kW';
  return '<strong>'+escaped(r.name)+'</strong><span>'+escaped(r.power)+' · '+escaped(r.provider||r.code)+'</span><span>'+(fr?'Capacité fossile : ':'Fossil capacity: ')+fmt(r.fossilKw)+'</span><span>'+(fr?'Capacité renouvelable : ':'Renewable capacity: ')+fmt(r.renewableKw)+'</span><span>'+(fr?'RNCan · emplacement de la communauté · ':'NRCan · community location · ')+r.year+'</span><span>'+(fr?'Pas de production en direct':'Not live plant output')+'</span>';
}

function drawDots() {
  const inventory=remoteSites();
  for(const r of inventory){
    const [x,y]=toScreen(project(r.lon,r.lat));if(x<0||y<0||x>innerWidth||y>innerHeight)continue;
    const color=/diesel|oil/i.test(r.power)?'#756653':/hydro/i.test(r.power)?'#467f96':/gas/i.test(r.power)?'#a97048':'#747e74';
    ctx.beginPath();ctx.arc(x,y,4,0,Math.PI*2);ctx.fillStyle='#f4f1e9';ctx.fill();ctx.strokeStyle=color;ctx.lineWidth=1.7;ctx.stroke();
  }
  canvas.dataset.northernPlants=String(visiblePlants().filter(p=>northern(p.code)).length);
  canvas.dataset.northernCommunities=String(inventory.filter(r=>northern(r.code)).length);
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

// --- Animation loop ----------------------------------------------------------------------

let raf = 0;
function request() {
  if (!raf) raf = requestAnimationFrame(frameLoop);
}

function frameLoop(time: number) {
  raf = 0;
  stepFlight(time);
  draw(time);
  const moving =
    (!reducedMotion && (weatherMoving() || layersMoving())) ||
    flight !== null ||
    ripples.length > 0 ||
    (!reducedMotion && (state.view === 'power' || state.trace !== null || state.event !== null || (state.view === 'outages' && !!live?.outages.length && current() && !live.recorded))) ||
    (state.trace?.sources.some((s) => Math.abs(s.shown - s.share) > 0.001) ?? false) ||
    (wiresAlpha > 0 && wiresAlpha < 1);
  if (moving) request();
}

// --- Live outages and planned work -------------------------------------------------------

const OUTAGE: [number, number, number] = [214, 64, 44];
const PLANNED: [number, number, number] = [196, 134, 22];

/** Planned interruptions worth drawing: those under way or starting in the next week. */
function upcoming(): GridEvent[] {
  if (!live) return [];
  const week = stampIn(7);
  return live.planned.filter((e) => (!e.end || e.end >= stampIn(0)) && (!e.start || e.start <= week));
}

/** Zoomed out to the whole country or a region: planned work shrinks to dots and nearby
 *  outages merge, so the south isn't buried under overlapping circles. */
const farOut = () => zoomK() < 2.2;

function eventRadius(e: GridEvent): number {
  // Outages are the news: they stay larger than planned work of the same size.
  if (e.why) return farOut() ? 3 : outageRadius(e.customers) - 0.5;
  if (e.kind === 'outage') return outageRadius(e.customers);
  return farOut() ? 2.4 : Math.min(7.5, 3.5 + Math.sqrt(e.customers) * 0.18);
}
const outageRadius = (customers: number) => Math.min(10, 3.5 + Math.sqrt(customers) * 0.3);

const filterNow = (): Filter => ({ ...state.filter, province: state.view === 'outages' ? state.selected ?? '' : '' });
const narrowed = () => state.view === 'outages' && !state.trace && !state.event && (filtering(state.filter) > 0 || !!state.selected);
/** The list as narrowed by the filters of the Outages view; elsewhere, everything. */
const narrow = (list: GridEvent[]) => { if (!narrowed()) return list; const f = filterNow(), now = clock(); return list.filter((e) => passes(e, f, now)); };

/** Outages that fall within a few pixels of each other on screen, drawn as one marker. */
interface OutageGroup { members: GridEvent[]; x: number; y: number; customers: number }
const groupCount = (g: OutageGroup) => g.members.reduce((s, e) => s + e.count, 0);
const GROUP_PX = 22;
function outageGroups(): OutageGroup[] {
  if (!live) return [];
  const { scale, x, y } = state.transform;
  const groups: OutageGroup[] = [];
  // Largest first, so each group sits on its biggest outage.
  for (const e of [...narrow(live.outages)].sort((a, b) => b.customers - a.customers)) {
    const px = e.p[0] * scale + x, py = e.p[1] * scale + y;
    const near = farOut() ? groups.find((g) => Math.hypot(g.x - px, g.y - py) < GROUP_PX) : undefined;
    if (near) { near.members.push(e); near.customers += e.customers; }
    else groups.push({ members: [e], x: px, y: py, customers: e.customers });
  }
  return groups;
}
const groupRadius = (g: OutageGroup) => (groupCount(g) > 1 ? Math.max(7.5, outageRadius(g.customers)) : outageRadius(g.customers));

/** A group of two or more outages under the pointer. */
function groupAt(cx: number, cy: number): OutageGroup | null {
  if (!farOut() || !(state.view === 'outages' || state.view === 'power' || state.trace || state.event)) return null;
  return outageGroups().find((g) => g.members.length > 1 && Math.hypot(g.x - cx, g.y - cy) < groupRadius(g) + 4) ?? null;
}

function groupTip(g: OutageGroup): string {
  const customers = countText(tally(g.members));
  return `<span>${t('outageGroup', { n: String(groupCount(g)), customers })}</span>`;
}

function openGroup(g: OutageGroup) {
  const box = eventsBox(g.members);
  if (!box) return;
  // Padded, so the outages at its edges aren't cut off.
  const [x0, y0, x1, y1] = box, pad = Math.max(x1 - x0, y1 - y0) * 0.25;
  flyTo(frame([x0 - pad, y0 - pad, x1 + pad, y1 + pad], 120));
  placeTip(null, 0, 0);
}

function eventsBox(events: GridEvent[]): Box | null {
  if (!events.length) return null;
  const xs = events.map((e) => e.p[0]).sort((a, b) => a - b);
  const ys = events.map((e) => e.p[1]).sort((a, b) => a - b);
  // The middle 96%, so one remote event doesn't zoom the map out.
  const q = (v: number[], f: number) => v[Math.min(v.length - 1, Math.max(0, Math.round(f * (v.length - 1))))];
  return [q(xs, 0.02), q(ys, 0.02), q(xs, 0.98), q(ys, 0.98)];
}

/** Unconfirmed outages worth a mark: one that left its utility's list hours ago is only counted. */
function doubtful(): GridEvent[] {
  return (live?.unconfirmed ?? []).filter((e) => e.why !== 'missing' || clock() - (instant(e.last)?.getTime() ?? 0) < 3 * 3600000);
}

/** Whether the outage picture is recent enough to be called live. */
const current = () => !!live && readable(provinceStatus(live));

/** Outage areas, outages (pulsing) and planned work, in screen pixels over the map. Old data is
 *  faint and still; an outage we can't vouch for is a hollow dashed ring. */
function drawEvents(time: number, dpr: number) {
  if (!live) return;
  const { scale, x, y } = state.transform;
  const now = current();
  const faded = (state.trace ? 0.75 : 1) * (now ? 1 : 0.5);
  canvas.dataset.outageMarks = `${live.outages.length} active, ${doubtful().length} unconfirmed`;
  inWorld(dpr);
  ctx.fillStyle = rgb(OUTAGE, 0.16 * faded);
  ctx.strokeStyle = rgb(OUTAGE, 0.5 * faded);
  ctx.lineWidth = 0.8 / scale;
  // Areas don't say which outage they belong to, so a narrowed map leaves them out.
  if (!narrowed()) { ctx.fill(live.areas, 'nonzero'); ctx.stroke(live.areas); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const at = (e: GridEvent) => [e.p[0] * scale + x, e.p[1] * scale + y];
  // Planned: far out, small amber dots; closer in, hollow amber rings, dashed.
  const far = farOut();
  ctx.setLineDash(far ? [] : [2.5, 2]);
  ctx.lineWidth = 1.2;
  for (const e of narrow(upcoming())) {
    const [px, py] = at(e);
    if (px < -20 || py < -20 || px > innerWidth + 20 || py > innerHeight + 20) continue;
    ctx.beginPath();
    ctx.arc(px, py, eventRadius(e), 0, Math.PI * 2);
    if (far) {
      ctx.fillStyle = rgb(PLANNED, 0.6 * faded);
      ctx.fill();
      continue;
    }
    ctx.fillStyle = rgb(PLANNED, 0.14 * faded);
    ctx.fill();
    ctx.strokeStyle = rgb(PLANNED, 0.9 * faded);
    ctx.stroke();
  }
  ctx.setLineDash([3, 2.5]);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = muted(0.95 * faded);
  ctx.fillStyle = page(0.75 * faded);
  for (const e of narrow(doubtful())) {
    const [px, py] = at(e);
    if (px < -20 || py < -20 || px > innerWidth + 20 || py > innerHeight + 20) continue;
    ctx.beginPath();
    ctx.arc(px, py, eventRadius(e), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.setLineDash([]);
  // Outages: solid red, with a ring spreading out from each; nearby ones merged far out,
  // with their count.
  ctx.font = '600 10px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const g of outageGroups()) {
    const { x: px, y: py } = g;
    if (px < -30 || py < -30 || px > innerWidth + 30 || py > innerHeight + 30) continue;
    const r = groupRadius(g);
    if (!reducedMotion && now && !live.recorded) {
      const phase = ((time / 1600 + (g.members[0].lon * 7.3) % 1) % 1 + 1) % 1;
      ctx.beginPath();
      ctx.arc(px, py, r + phase * 10, 0, Math.PI * 2);
      ctx.strokeStyle = rgb(OUTAGE, 0.4 * (1 - phase) * faded);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fillStyle = rgb(OUTAGE, 0.9 * faded);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    if (groupCount(g) > 1) {
      ctx.fillStyle = `rgba(255, 255, 255, ${faded})`;
      ctx.fillText(String(groupCount(g)), px, py + 0.5);
    }
  }
  ctx.textAlign = 'start';
}

/** A ring around the open event, and the checked place if there is one. */
function drawSelected(time: number, dpr: number) {
  const e = state.event;
  if (!e) return;
  const { scale, x, y } = state.transform;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const px = e.p[0] * scale + x, py = e.p[1] * scale + y;
  ctx.setLineDash([]);
  ctx.strokeStyle = ink();
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(px, py, eventRadius(e) + 6 + (reducedMotion ? 0 : Math.sin(time / 300) * 1.5), 0, Math.PI * 2);
  ctx.stroke();
  if (checkedAt) {
    const cx = checkedAt[0] * scale + x, cy = checkedAt[1] * scale + y;
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = ink(0.6);
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(cx, cy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = ink();
    ctx.beginPath();
    ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

function eventAt(cx: number, cy: number): GridEvent | null {
  if (!live || !(state.view === 'outages' || state.view === 'power' || state.trace || state.event)) return null;
  const { scale, x, y } = state.transform;
  let best: GridEvent | null = null;
  let bestD = Infinity;
  for (const e of narrow([...live.outages, ...upcoming(), ...doubtful()])) {
    const d = Math.hypot(e.p[0] * scale + x - cx, e.p[1] * scale + y - cy) - eventRadius(e);
    // Outages sit on top of planned work: prefer them when both are under the pointer.
    const rank = Math.hypot(e.p[0] * scale + x - cx, e.p[1] * scale + y - cy) + (e.kind === 'planned' ? 0.5 : e.why ? 0.4 : 0);
    if (d < 10 && rank < bestD) { best = e; bestD = rank; }
  }
  return best;
}

/** Where an event is, in words. */
function eventPlace(e: GridEvent): string {
  const province = shapes.find((x) => x.province.code === e.province)?.province;
  return nameEvent(e, places, base?.cities ?? [], province, state.lang === 'fr') || provinceName(e.province);
}

/** A UTC stamp → "2:05 p.m." if it's today where the event is, else "Dec 14, 2:05 p.m.",
 *  in the province's own time. */
function when(stamp: string, province: string): string {
  const d = instant(stamp);
  if (!d) return '—';
  const locale = state.lang === 'fr' ? 'fr-CA' : 'en-CA';
  const { at, timeZone } = provinceTime(d, province);
  const day = (x: Date) => x.toLocaleDateString('en-CA', { timeZone });
  const time = at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone });
  return day(at) === day(provinceTime(new Date(clock()), province).at) ? time : `${at.toLocaleDateString(locale, { month: 'short', day: 'numeric', timeZone })}, ${time}`;
}

/** A planned window, without repeating the day when it ends the day it starts. */
function span(e: GridEvent): string {
  const start = when(e.start, e.province);
  const end = when(e.end, e.province);
  return `${start} – ${end.includes(', ') && start.split(', ')[0] === end.split(', ')[0] ? end.split(', ').pop() : end}`;
}

function customersText(e: GridEvent): string {
  if (e.unknown) return t('customersUnknown');
  return e.atMost ? t('fewerThan', { n: fmtNumber(e.customers + 1) }) : t(e.customers === 1 ? 'customer1' : 'customers', { n: fmtNumber(e.customers) });
}

/** A total in words, saying what it leaves out: "119 customers, 2 not given". */
function countText(sum: Tally): string {
  if (sum.outages === sum.unknown) return t('customersUnknown');
  return t(sum.customers === 1 ? 'customer1' : 'customers', { n: fmtNumber(sum.customers) }) + (sum.unknown ? `, ${t('notGiven', { n: fmtNumber(sum.unknown) })}` : '');
}

/** "back by 2:05 p.m.", or that the estimate has passed. A passed estimate isn't a restoration. */
function etaText(e: GridEvent): string {
  const due = instant(e.end);
  if (!due) return t('noEta');
  return t(due.getTime() < clock() ? 'etaPassed' : 'eta', { time: when(e.end, e.province) });
}

function eventTip(e: GridEvent): string {
  const customers = customersText(e);
  if (e.kind === 'outage') {
    return `<strong>${t(e.why ? 'unconfirmedAt' : 'outageAt', { place: eventPlace(e) })}</strong><span>${customers} · ${t(`cause_${e.cause || 'unknown'}` as Key)}</span>
      ${e.start ? `<span>${t('since', { time: when(e.start, e.province) })}</span>` : ''}
      <span class="tip-now">${e.why ? t(`why_${e.why}`, { time: when(e.last, e.province) }) : etaText(e)}</span>
      ${e.status ? `<span>${t(`crew_${e.status}` as Key)}</span>` : ''}
      <span>${e.utility} · ${t('clickForDetails')}</span>`;
  }
  return `<strong>${t('plannedAt', { place: eventPlace(e) })}</strong><span>${customers}</span>
    <span class="tip-now">${span(e)}</span><span>${e.utility} · ${t('clickForDetails')}</span>`;
}

/** The label at the edge of the map: how current the outages are, and how many utilities that covers. */
function updateFeedBadge() {
  const el = document.getElementById('feed-status');
  if (!el) return;
  const lang = state.lang;
  const total = live?.sources.filter(covers) ?? [];
  const good = total.filter((x) => readable(sourceStatus(x))).length;
  const status: Status = live ? provinceStatus(live) : 'unavailable';
  const text = live?.recorded ? t('badgeThen', { good: String(good), total: String(total.length), time: moment(live.recorded.getTime()) }) : live ? `${t('badge', { good: String(good), total: String(total.length), age: ageText(live.updated, lang) })}` : t('badgeNone');
  el.innerHTML = `${chip(status, lang)} · <a href="./status.html${lang === 'fr' ? '?lang=fr' : ''}">${text}</a>`;
  el.dataset.health = status === 'live' && good === total.length ? 'ok' : status === 'live' || status === 'delayed' ? 'partial' : 'stale';
}

function refreshFeeds() {
  loadResilience().then((d) => { feeds = d.layers as Layers; }).catch(() => { /* what was read before stays, with its age */ }).finally(() => {
    feedsTried = true;
    if ((state.view === 'power' || state.trace) && !state.event) keepScroll(render);
  });
}

function refreshLive() {
  loadLive().then((l) => {
    liveTried = true;
    const initial = !live;
    if (l) {
      latest = l;
      notifyChanges();
      if (!state.replay) live = l;
      if(state.event){const old=state.event;const found=(old.kind==='outage'?[...l.outages,...l.unconfirmed]:l.planned).find(e=>old.id?e.id===old.id:e.utility===old.utility&&e.start===old.start&&Math.abs(e.lon-old.lon)<.0001&&Math.abs(e.lat-old.lat)<.0001);if(found)state.event=found;}
    }
    if (initial && !state.replay && state.view === 'outages' && !state.trace && !state.event && !params.get('map')) flyTo(target());
    setView(state.transform, inViewText());
    if (state.replay) renderTimebar(); else keepScroll(render);
    updateFeedBadge();
  });
}

// --- One outage, in detail ----------------------------------------------------------------

let checkedAt: [number, number] | null = null; // the place checked against the open event
let lastView: { trace: Trace | null } = { trace: null };

function openEvent(e: GridEvent) {
  stopPlaying();
  if (!state.event) lastView = { trace: state.trace };
  state.event = e;
  state.check = null;
  checkedAt = null;
  state.trace = null;
  state.focus = null;
  placeTip(null, 0, 0);
  flyTo(target());
  render();
  panel.scrollTop=0;
}

function closeEvent() {
  state.event = null;
  state.check = null;
  checkedAt = null;
  state.trace = lastView.trace;
  lastView = { trace: null };
  flyTo(target());
  render();
}

/** Is a point inside an area the utilities have drawn as out? */
function insideOutageArea(p: [number, number]): boolean {
  return !!live && hit.isPointInPath(live.areas, p[0], p[1], 'nonzero');
}

/** Compare a place with the open event: inside its area, close, nearby or clear. */
function checkPlace(p: [number, number], label: string, province: string | null) {
  const e = state.event;
  if (!e) return;
  const km = Math.hypot(p[0] - e.p[0], p[1] - e.p[1]) * EARTH_KM;
  let verdict: 'inside' | 'near' | 'nearby' | 'clear' | 'other';
  if (province && province !== e.province) verdict = 'other';
  else if (km < 25 && insideOutageArea(p)) verdict = 'inside';
  else if (km < 2) verdict = 'near';
  else if (km < 10) verdict = 'nearby';
  else verdict = 'clear';
  state.check = { verdict, km, label };
  checkedAt = p;
  render();
  request();
}

function checkPostal(raw: string) {
  const fsa = fsaFromInput(raw);
  if (!fsa) {
    state.check = { verdict: 'unknown', km: 0, label: raw.toUpperCase().slice(0, 3) };
    checkedAt = null;
    return render();
  }
  checkPlace(fsa.p, `${fsa.code}${fsa.city ? `, ${fsa.city}` : ''}`, fsa.province);
  // A rural postal area can stretch hundreds of km: its centre being far proves little if the
  // outage itself is inside the area.
  const e = state.event, c = state.check;
  if (e && c && (c.verdict === 'nearby' || c.verdict === 'clear') && places?.holds(fsa.code, e.lon, e.lat)) {
    state.check = { ...c, verdict: 'area', label: fsa.code };
    render();
  }
}

function checkHere() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const p = project(pos.coords.longitude, pos.coords.latitude);
      const place = placeAt(p);
      checkPlace(p, t('yourLocation'), place?.province ?? null);
    },
    () => {
      state.check = { verdict: 'unknown', km: 0, label: t('yourLocation') };
      render();
    },
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
  );
}

/** "2 days 4 h", "5 h 10 min", "40 min". */
function duration(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60000));
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  if (d) return t('durDays', { d: String(d), h: String(h) });
  if (h) return t('durHours', { h: String(h), m: String(m) });
  return t('durMinutes', { m: String(m) });
}

function verdictText(): string {
  const c = state.check;
  if (!c) return '';
  const km = c.km < 1 ? '<1' : c.km.toFixed(c.km < 10 ? 1 : 0);
  const key = ({ inside: 'checkInside', area: 'checkArea', near: 'checkNear', nearby: 'checkNearby', clear: 'checkClear', other: 'checkOther', unknown: 'checkUnknown' } as const)[c.verdict];
  const text = t(key, { place: c.label, km, utility: state.event?.utility ?? '' });
  return `<p class="verdict verdict-${c.verdict}">${text.charAt(0).toUpperCase()}${text.slice(1)}</p>`;
}

/** What to do, given how long the power has been out (or will be). */
function adviceFor(e: GridEvent): string {
  const now = clock();
  const since = instant(e.start)?.getTime();
  const until = instant(e.end)?.getTime();
  const tips: Key[] = [];
  if (e.kind === 'planned') {
    tips.push('tipPlanCharge', 'tipPlanFridge', 'tipPlanHeat', 'tipPlanMedical', 'tipPlanWater');
  } else {
    const hours = since ? (now - since) / 3600000 : 0;
    const left = until ? (until - now) / 3600000 : null;
    tips.push('tipHeat', 'tipCO');
    if (hours >= 4 || (left !== null && hours + left >= 4)) tips.push('tipFridge4h');
    else tips.push('tipFridgeShut');
    if (hours >= 12 || left === null || left > 8) tips.push('tipPipes', 'tipWarming');
    tips.push('tipMedical', 'tipLines', 'tipNeighbours', 'tipRestore');
  }
  return `<ul class="advice">${tips.map((k) => `<li>${t(k)}</li>`).join('')}</ul>`;
}

function renderEvent(e: GridEvent): string {
  const now = clock();
  const since = instant(e.start);
  const until = instant(e.end);
  const source = live?.sources.find((x) => x.name === e.utility);
  const lang = state.lang;
  const near = (live ? [...live.outages, ...upcoming()] : [])
    .filter((x) => x !== e && Math.hypot(x.p[0] - e.p[0], x.p[1] - e.p[1]) * EARTH_KM <= 25);
  let headline: string, status: string;
  if (e.kind === 'outage') {
    headline = e.why ? t('evDoubtHeadline', { n: customersText(e) }) : e.unknown ? t('evOutHeadlineUnknown') : e.atMost ? t('evOutHeadlineFew', { n: fmtNumber(e.customers + 1) }) : t(e.customers === 1 ? 'evOutHeadline1' : 'evOutHeadline', { n: fmtNumber(e.customers) });
    status = e.why ? `<strong>${t(`why_${e.why}`, { time: when(e.last, e.province) })}.</strong> ${t(`whyLong_${e.why}`)}` : since ? t('evOutFor', { d: duration(now - since.getTime()), time: when(e.start, e.province) }).replace('..', '.') : t('evOutSinceUnknown');
  } else {
    headline = e.unknown ? t('evPlanHeadlineUnknown') : t('evPlanHeadline', { n: (e.atMost ? '<' : '') + fmtNumber(e.customers + (e.atMost ? 1 : 0)) });
    status = since && since.getTime() > now ? t('evPlanIn', { d: duration(since.getTime() - now) }) : t('evPlanNow');
  }
  const eta = e.kind === 'outage'
    ? (until ? (until.getTime() > now ? t('evEtaIn', { time: when(e.end, e.province), d: duration(until.getTime() - now) }) : t('evEtaPassed', { time: when(e.end, e.province) })) : t('noEta'))
    : span(e);
  const facts: [string, string][] = [
    [t(e.kind === 'outage' ? 'factEta' : 'factWindow'), eta],
    ...(e.kind === 'outage' ? [[t('factCause'), t(`cause_${e.cause || 'unknown'}` as Key)] as [string, string]] : []),
    ...(e.status ? [[t('factCrew'), t(`crew_${e.status}` as Key)] as [string, string]] : []),
    ...(e.why && e.start ? [[t('factStart'), when(e.start, e.province)] as [string, string]] : []),
    ...(e.kind === 'outage' && !e.start && e.first ? [[t('factFirst'), when(e.first, e.province)] as [string, string]] : []),
    ...(e.kind === 'outage' && e.last ? [[t('factLast'), t('ago', { age: ageText(e.last, lang) })] as [string, string]] : []),
    ...(e.history.length > 1 ? [[t('factHistory'), e.history.slice(-6).map(([at, n]) => `${n === null ? '—' : fmtNumber(n)} <small>${when(at, e.province)}</small>`).join(' → ')] as [string, string]] : []),
    [t('factUtility'), source?.map ? `<a href="${source.map}" target="_blank" rel="noopener">${e.utility} ↗</a>${` <small>${t('utilityData')}</small> ${sourceChip(sourceStatus(source), source.health, lang)}`}` : e.utility],
  ];
  return `<button type="button" class="back" id="back-event"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5"/></svg>${t('back')}</button>
    <p class="eyebrow">${e.kind === 'planned' ? t('evPlanned') : e.why ? t('evUnconfirmed') : t('evOutage')} · ${eventPlace(e)}, ${e.province}</p>
    <h1 class="headline headline-event">${headline}</h1>
    <p class="subline">${status}</p>
    <dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    <p class="mini-title">${t('checkTitle')}</p>
    <form class="check" id="check-form"><input id="check-input" autocomplete="postal-code" placeholder="${t('checkPlaceholder')}" aria-label="${t('checkPlaceholder')}" maxlength="7" />
      <button type="submit">${t('checkButton')}</button><button type="button" id="check-here" class="link-button">${t('checkHere')}</button></form>
    ${verdictText()}
    <p class="note small">${t('checkNote', { utility: e.utility })}</p>
    <p class="mini-title">${t(e.kind === 'outage' ? 'adviceTitle' : 'advicePlanTitle')}</p>
    ${adviceFor(e)}
    <button type="button" class="pill trace-here" id="trace-event">${t('traceThis')}</button>
    ${near.length ? `<p class="mini-title">${t('alsoNear')}</p><ol class="events-list">${near.slice(0, 4).map((x) => eventItem(x)).join('')}</ol>` : ''}
    <p class="note small">${t('adviceSource')}</p>`;
}

// --- Tracing a place ---------------------------------------------------------------------

/** The plants feeding a place, with routes along the grid where one reaches it. */
function computeTrace(fsa: Fsa): Trace {
  const code = fsa.province;
  // One search per connected piece of grid, each starting at the line nearest the place, so
  // plants on a separate grid (Newfoundland's island and Labrador, say) still route along lines.
  // Only the leg from the place to that nearest line is straight.
  const searches = new Map<number, { km: Float64Array; via: Int32Array; homeLink: number }>();
  const searchFor = (component: number) => {
    let s = searches.get(component);
    if (!s && grid) {
      const node = grid.nearestNode(fsa.p, component);
      const homeLink = Math.hypot(grid.nodes[2 * node] - fsa.p[0], grid.nodes[2 * node + 1] - fsa.p[1]) * EARTH_KM;
      s = { ...grid.paths(node, 4000), homeLink };
      searches.set(component, s);
    }
    return s;
  };
  const owns = SUPPLIER[code]?.owns;
  const all: Source[] = [];
  plants.forEach((plant, i) => {
    if (plant.code !== code) return;
    const link = grid?.links[i];
    let line: Polyline, dist: number, mapped = false;
    const search = grid && link ? searchFor(grid.component[link[0]]) : undefined;
    if (grid && link && search && Number.isFinite(search.km[link[0]])) {
      line = polyline([plant.p[0], plant.p[1], ...grid.route(link[0], search.via), fsa.p[0], fsa.p[1]]);
      dist = search.km[link[0]] + link[1] + search.homeLink;
      mapped = true;
    } else {
      line = polyline([plant.p[0], plant.p[1], fsa.p[0], fsa.p[1]]);
      dist = Math.hypot(plant.p[0] - fsa.p[0], plant.p[1] - fsa.p[1]) * EARTH_KM * 1.25;
    }
    all.push({
      plant, km: dist, mapped, line,
      owned: !!owns && (owns.test(plant.owner) || owns.test(plant.name)),
      weight: dayOutput(plant) * decay(dist),
      share: 0, shown: 0,
    });
  });
  // Keep the plants that matter most over the day.
  const totalWeight = all.reduce((sum, s) => sum + s.weight, 0) || 1;
  all.sort((a, b) => b.weight - a.weight);
  const kept: Source[] = [];
  let covered = 0;
  for (const s of all) {
    const v = s.weight / totalWeight;
    if (v < 0.01 || kept.length >= 12 || (covered > 0.9 && kept.length >= 4)) break;
    kept.push(s);
    covered += v;
  }
  const pool = all.map((s) => ({ plant: s.plant, decay: decay(s.km) }));
  const trace: Trace = { fsa, sources: kept, pool, mix: new Map(), startedAt: 0 };
  updateShares(trace);
  for (const s of kept) s.shown = s.share;
  return trace;
}

/** How much a plant's output counts at a place this far away along the lines. Power mixes
 *  across a whole grid, but nearby plants make up more of what reaches a place. */
function decay(km: number): number {
  return 1 / (1 + (km / 150) ** 2);
}

/** Each source's share of the place's power this hour, and the place's mix: every plant in
 *  the province counts by its output this hour, discounted by distance along the lines. */
function updateShares(trace: Trace) {
  let total = 0;
  const byFuel = new Map<Fuel, number>();
  for (const { plant, decay: d } of trace.pool) {
    const v = output(plant) * d;
    total += v;
    byFuel.set(plant.fuel, (byFuel.get(plant.fuel) ?? 0) + v);
  }
  total ||= 1;
  trace.mix = new Map([...byFuel].map(([f, v]) => [f, v / total]));
  for (const s of trace.sources) s.share = (output(s.plant) * decay(s.km)) / total;
}

function traceBox(trace: Trace): Box {
  let [x0, y0, x1, y1] = [trace.fsa.p[0], trace.fsa.p[1], trace.fsa.p[0], trace.fsa.p[1]];
  // Frame the place and the plants giving most of its power, not every far-off source.
  for (const s of [...trace.sources].sort((a, b) => b.share - a.share).slice(0, 6)) {
    const { box } = measure(s.line.xy);
    x0 = Math.min(x0, box[0]); y0 = Math.min(y0, box[1]); x1 = Math.max(x1, box[2]); y1 = Math.max(y1, box[3]);
  }
  const pad = Math.max(x1 - x0, y1 - y0) * 0.08;
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

function startTrace(fsa: Fsa, from?: [number, number]) {
  leaveHistory(); // a place report is about now
  stopPlaying();
  state.focus = null;
  state.trace = computeTrace(fsa);
  state.message = null;
  rememberPlace(placeText(fsa));
  if (sheet() === 'min') setSheet('mid');
  ripples.push({ p: from ?? fsa.p, start: performance.now() });
  flyTo(target());
  state.trace.startedAt = performance.now() + (flight ? 0.55 * FLY_MS : 0);
  $<HTMLInputElement>('place').value = fsa.code;
  $('status').textContent = t('tracing', { fsa: fsa.code, city: fsa.city });
  writeUrl();
  render();
}

function clearTrace() {
  state.trace = null;
  state.focus = null;
  $<HTMLInputElement>('place').value = '';
  layerKey = '';
  flyTo(target());
  writeUrl();
  render();
}

function stopPlaying() {
  if (state.playing) clearInterval(state.playing);
  state.playing = 0;
}

// --- What moment the page is showing ------------------------------------------------------

export type Mode = 'live' | 'historical' | 'simulation' | 'forecast';
/** Live: latest readings. Historical: a recorded moment. Simulation: typical-day estimates.
 *  Forecast: weather still to come. Worked out from what is on screen, so it can't disagree. */
function mode(): Mode {
  if (state.replay) return 'historical';
  if (!state.trace && !state.event && (state.view === 'plants' || state.view === 'prices')) return 'simulation';
  return weatherMode() === 'forecast' ? 'forecast' : 'live';
}

let wantedShot = -1;
/** Show a recorded moment. The latest reading keeps being collected underneath. */
async function openShot(index: number) {
  const list = await loadShots().catch(() => []);
  if (!list.length) { state.message = null; historyFailed = true; renderTimebar(); render(); return; }
  const i = Math.max(0, Math.min(list.length - 1, index));
  wantedShot = i;
  closeWeather();
  try {
    const shot = await loadShot(list[i]);
    if (wantedShot !== i) return; // moved on meanwhile
    const entering = !state.replay;
    if (entering) { stopPlaying(); state.trace = null; state.event = null; state.view = 'outages'; state.coverage = false; }
    if (state.event) state.event = null;
    state.replay = { index: i, playing: state.replay?.playing ?? 0 };
    live = shot;
    setClock(shot.recorded!.getTime());
    historyFailed = false;
    writeUrl();
    keepScroll(render);
    if (list[i + 1]) void loadShot(list[i + 1]).catch(() => {});
  } catch { historyFailed = true; if (state.replay?.playing) playHistory(false); renderTimebar(); }
}
let historyFailed = false;
function playHistory(on: boolean) {
  if (!state.replay) return;
  clearInterval(state.replay.playing);
  state.replay.playing = on ? window.setInterval(() => {
    const i = state.replay!.index;
    if (i >= shots().length - 1) { playHistory(false); return; }
    void openShot(i + 1);
  }, 1100) : 0;
  renderTimebar();
}
/** Back to the latest reading. */
function leaveHistory() {
  wantedShot = -1;
  if (!state.replay) return;
  clearInterval(state.replay.playing);
  state.replay = null;
  state.event = null;
  setClock(null);
  live = latest;
}
function setMode(next: Mode) {
  if (next === mode() && next !== 'historical') return;
  if (next === 'historical') { void loadShots().then((l) => openShot(state.replay?.index ?? l.length - 1)).catch(() => { historyFailed = true; renderTimebar(); }); return; }
  leaveHistory();
  if (next === 'forecast') {
    if (state.view === 'plants' || state.view === 'prices') state.view = 'power';
    openForecast();
  } else {
    closeWeather();
    state.trace = null; state.event = null;
    if (next === 'simulation') state.view = 'plants';
    else if (state.view === 'plants' || state.view === 'prices') state.view = 'power';
  }
  flyTo(target()); writeUrl(); render();
}
const moment = (at: number) => new Date(at).toLocaleString(locale(), { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** The bar under the map: which kind of moment this is, and the control that moves through it. */
function renderTimebar() {
  const m = mode(), bar = $('timebar'), kind = weatherMode();
  bar.dataset.mode = m;
  bar.querySelectorAll<HTMLButtonElement>('[data-mode-choice]').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.modeChoice === m)); b.textContent = t(`mode_${b.dataset.modeChoice}` as Key); b.title = t(`modeAbout_${b.dataset.modeChoice}` as Key); });
  $('tb-history').hidden = m !== 'historical';
  $('tb-simulation').hidden = m !== 'simulation';
  $('tb-weather').hidden = m === 'historical' || m === 'simulation' || kind === 'off';
  let text = '';
  if (historyFailed) text = `${chip('unavailable', state.lang)} ${t('historyFailed')}`;
  else if (m === 'historical') {
    const list = shots(), i = state.replay!.index, slider = $<HTMLInputElement>('history-at');
    slider.max = String(list.length - 1); slider.value = String(i);
    slider.setAttribute('aria-valuetext', moment(Date.parse(list[i].time))); slider.setAttribute('aria-label', t('historySlider'));
    $('history-play').textContent = state.replay!.playing ? 'Pause' : t('replay');
    $('history-when').textContent = moment(Date.parse(list[i].time));
    $<HTMLButtonElement>('history-back').disabled = i === 0; $<HTMLButtonElement>('history-next').disabled = i === list.length - 1;
    text = t('modeText_historical', { n: String(i + 1), total: String(list.length) });
  } else if (m === 'simulation') {
    const slider = $<HTMLInputElement>('sim-hour');
    slider.value = String(state.hour); slider.setAttribute('aria-valuetext', hourLabel(state.lang, state.hour)); slider.setAttribute('aria-label', t('simSlider'));
    $('sim-play').textContent = state.playing ? 'Pause' : t('replay');
    $('sim-when').textContent = `${dateLabel(state.lang, state.month, state.day)}, ${hourLabel(state.lang, state.hour)}`;
    text = t('modeText_simulation');
  } else if (m === 'forecast') text = t('modeText_forecast', { age: live ? ageText(live.updated, state.lang) : '—' });
  else text = live ? t('modeText_live', { age: ageText(live.updated, state.lang) }) : liveTried ? `${chip('unavailable', state.lang)} ${t('outagesUnavailable')}` : t('loading');
  $('tb-text').innerHTML = text;
  document.documentElement.style.setProperty('--timebar-h', `${bar.offsetHeight}px`);
  document.documentElement.style.setProperty('--panel-right', `${document.body.classList.contains('panel-hidden') ? 0 : Math.round(panel.getBoundingClientRect().right)}px`);
  $('panel-toggle').title = t(document.body.classList.contains('panel-hidden') ? 'panelShow' : 'panelHide');
  $('panel-toggle').setAttribute('aria-label', $('panel-toggle').title);
}


// --- Hit testing -------------------------------------------------------------------------

function shapeAt(cx: number, cy: number): Shape | null {
  return shapeAtWorld(toWorld(cx, cy));
}

function shapeAtWorld([px, py]: [number, number]): Shape | null {
  const fine = detailed();
  for (const s of shapes) {
    const [x0, y0, x1, y1] = s.bounds;
    if (px < x0 || px > x1 || py < y0 || py > y1) continue;
    const path = (fine && base?.provinces.get(s.province.code)) || s.path;
    if (hit.isPointInPath(path, px, py, 'evenodd')) return s;
  }
  return null;
}

/** Name a point on the map: the postal area and city most addresses around it share, or
 *  failing that the nearest FSA centre in the same province. The route ends at the point. */
function placeAt(p: [number, number]): Fsa | null {
  const code = shapeAtWorld(p)?.province.code ?? null;
  const [lon, lat] = unproject(p[0], p[1]);
  const hit = places?.at(lon, lat);
  const known = hit ? grid?.fsas.find((f) => f.code === hit.fsa) : undefined;
  const province = code ?? known?.province;
  if (hit && province && (!known || known.province === province)) {
    return { code: hit.fsa, city: hit.city || known?.city || '', province, p, away: hit.km };
  }
  const near = grid?.nearestFsa(p, code);
  return near ? { ...near, p, away: Math.hypot(near.p[0] - p[0], near.p[1] - p[1]) * EARTH_KM } : null;
}

function plantAt(cx: number, cy: number): Plant | null {
  if (state.view !== 'plants' || state.trace) return null;
  let best: Plant | null = null;
  let bestD = 64;
  for (const pl of visiblePlants()) {
    const [sx, sy] = toScreen(pl.p);
    const d = (sx - cx) ** 2 + (sy - cy) ** 2;
    if (d < bestD) { best = pl; bestD = d; }
  }
  return best;
}

/** The traced source under the cursor: its dot, or near its route. */
function sourceAt(cx: number, cy: number): Source | null {
  const trace = state.trace;
  if (!trace) return null;
  let best: Source | null = null, bestD = Infinity;
  for (const s of trace.sources) {
    const [sx, sy] = toScreen(s.plant.p);
    const d = Math.hypot(sx - cx, sy - cy) - dotRadius(s.shown) - 4;
    if (d < 0 && d < bestD) { best = s; bestD = d; }
  }
  if (best) return best;
  const [wx, wy] = toWorld(cx, cy);
  for (const s of trace.sources) {
    const d = distanceTo(s.line.xy, wx, wy) * state.transform.scale - routeWidth(s.shown) / 2;
    if (d < 5 && d < bestD) { best = s; bestD = d; }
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

/** The nearest city with a published home price, in the same province. */
function retailNear(fsa: Fsa): { city: string; cents: number } | null {
  let best: { city: string; cents: number } | null = null, bestD = Infinity;
  for (const [city, code, lon, lat, cents] of pricesFile.retail) {
    if (code !== fsa.province) continue;
    const [x, y] = project(lon, lat);
    const d = Math.hypot(x - fsa.p[0], y - fsa.p[1]);
    if (d < bestD) { bestD = d; best = { city, cents }; }
  }
  return best;
}

function ontarioPrices(code: string | null): number[] | null {
  const row = code === 'ON' ? pricesFile.wholesale.ON?.[state.month] : null;
  return row && row.every((v) => v !== null) ? (row as number[]) : null;
}

// --- Panel -------------------------------------------------------------------------------

const provinceName = (code: string) => {
  const p = shapes.find((s) => s.province.code === code)?.province;
  return p ? (state.lang === 'fr' ? p.nameFr : p.name) : code;
};
const locale = () => (state.lang === 'fr' ? 'fr-CA' : 'en-CA');
const fmtGW = (mw: number) => (mw >= 1000 ? `${(mw / 1000).toFixed(mw >= 10000 ? 0 : 1)} GW` : `${Math.round(mw)} MW`);
const pct = (v: number) => { const sign = state.lang === 'fr' ? '\u00a0%' : '%'; return v > 0 && v < 0.01 ? `<1${sign}` : `${Math.round(v * 100)}${sign}`; };
const fmtKm = (km: number) => `${km < 10 ? km.toFixed(1) : Math.round(km).toLocaleString(locale())} km`;
const money = (v: number) => v.toLocaleString(locale(), { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 });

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
  const local=remoteSites().filter(r=>!code||r.code===code),fr=state.lang==='fr';
  const northNote=local.length?'<p class="note small">○ '+local.length+' '+(fr?'collectivités éloignées (RNCan, ':'remote communities (NRCan, ')+local[0].year+'). '+(fr?'Coordonnées communautaires; capacité, pas production en direct.':'Community locations; capacity, not live output.')+'</p>':(!code||northern(code))?'<p class="note small">'+(fr?'Inventaire des collectivités indisponible.':'Remote community inventory unavailable.')+'</p>':'';
  const counts=['YT','NT','NU'].map(c=>c+': '+remoteSites().filter(r=>r.code===c).length).join(' · ');
  const shares = GRID_ORDER.map((fuel) => ({ fuel, v: (series.find((s) => s.fuel === fuel)?.values[state.hour] ?? 0) / (total || 1) }));
  const top = [...shares].sort((a, b) => b.v - a.v)[0];
  const sub = code
    ? t('ofProvince', { province: provinceName(code), gw: `<strong>${fmtGW(total)}</strong>`, hour: hourLabel(state.lang, state.hour), date: dateControl() })
    : t('ofCountry', { gw: `<strong>${fmtGW(total)}</strong>`, hour: hourLabel(state.lang, state.hour), date: dateControl() });
  const fuels = shares
    .filter((s) => series.some((x) => x.fuel === s.fuel) || !code)
    .map(({ fuel, v }) => `<div class="fuel"><span class="fuel-name">${fuelIcon(fuel)}${t(fuel)}</span><span class="fuel-pct">${pct(v)}</span>
      <span class="fuel-bar"><i style="width:${Math.max(v * 100, v > 0 ? 1.5 : 0)}%;background:${rgb(FUEL_COLOR[fuel])}"></i></span></div>`)
    .join('');
  const price = ontarioPrices(code);
  return `<p class="eyebrow">${chip('estimated', state.lang, t(code === 'ON' ? 'chipTypicalReported' : 'chipTypical'))}</p><h1 class="headline">${total>0?`${pct(top.v)} ${t(top.fuel).toLowerCase()}`:(fr?'Production indisponible':'Generation data unavailable')}</h1>
    <p class="subline">${total>0?sub:(fr?'La capacité installée ne mesure pas la production.':'Installed capacity is not measured generation.')}</p>
    ${scopeToggle()}
    ${northNote}${!code?`<p class="note small">${counts}</p>`:''}
    <div class="fuels">${fuels}</div>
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
    const price = ontarioPrices('ON');
    const avg = price ? price.reduce((a, b) => a + b, 0) / 24 : null;
    return `${tabs}
      <p class="eyebrow">${chip('historical', state.lang, t('chipPastPrices'))}</p>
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
    <p class="eyebrow">${chip('historical', state.lang, t('chipRetail'))}</p>
    <h1 class="headline">${value === null ? '—' : `${value.toFixed(1)}¢`} <span class="headline-small">${t('avg')}</span></h1>
    <p class="subline">${code ? t('retailProvince', { province: provinceName(code) }) : t('retailSub')}</p>
    ${scopeToggle()}
    ${legend('kwh')}
    <ol class="cities">${list}</ol>
    <p class="note small">${t('retailNote')}</p>`;
}

/** Everything but outages, for the overview (weather, water, roads, internet, demand). */
let feeds: Layers | null = null;
let feedsTried = false;
let barMode: 'customers' | 'share' = 'customers';

/** "1,240 fewer than a day ago", from readings that cover the same utilities. */
function changeText(): string {
  if (!live) return '';
  const spans: [number, number, Key][] = [[1, 0.6, 'agoHour'], [24, 1.6, 'agoDay'], [168, 5, 'agoWeek']];
  const parts = spans.map(([hours, slack, key]) => {
    const d = change(live!, hours, slack);
    if (!d) return '';
    if (!d.customers) return t('changeSame', { when: t(key) });
    return `<span class="delta"><b aria-hidden="true">${d.customers > 0 ? '▲' : '▼'}</b> ${t(d.customers > 0 ? 'changeMore' : 'changeFewer', { n: fmtNumber(Math.abs(d.customers)), when: t(key) })}</span>`;
  }).filter(Boolean);
  return parts.length ? `<p class="deltas">${parts.join('')}</p>` : '';
}

/** Customers without power in every province and territory. Places with no outage feed say so in
 *  the row instead of showing a zero. */
function provinceChart(): string {
  if (!live) return '';
  const rows = shapes.map(({ province: { code } }) => {
    const sum = tally(live!.outages.filter((e) => e.province === code)), cover = coverageOf(live, code), status = provinceStatus(live!, code);
    return { code, sum, cover, status, share: cover.connected ? sum.customers / cover.connected : 0, known: covered(live!, code) };
  });
  const value = (r: (typeof rows)[number]) => (barMode === 'share' ? r.share : r.sum.customers);
  rows.sort((a, b) => Number(b.known) - Number(a.known) || value(b) - value(a) || b.sum.outages - a.sum.outages || a.code.localeCompare(b.code));
  const top = Math.max(...rows.filter((r) => r.known).map(value), 1e-9);
  const share = (v: number) => {
    const sign = state.lang === 'fr' ? '\u00a0%' : '%', least = (0.01).toLocaleString(locale());
    return v > 0 && v < 0.0001 ? `<${least}${sign}` : `${(v * 100).toLocaleString(locale(), { maximumFractionDigits: 2 })}${sign}`;
  };
  return `<div class="chart-head"><h2 class="mini-title">${t('chartTitle')}</h2><div class="seg small" role="group" aria-label="${t('chartTitle')}">
      <button type="button" data-bars="customers" aria-pressed="${barMode === 'customers'}">${t('barCustomers')}</button><button type="button" data-bars="share" aria-pressed="${barMode === 'share'}">${t('barShare')}</button></div></div>
    <ul class="bars" id="province-bars">${rows.map((r) => {
      const name = provinceName(r.code);
      const text = !r.known ? (r.status === 'none' ? t(r.cover.level === 'notices' ? 'barNotices' : 'barNone') : t('barOld'))
        : r.sum.outages && r.sum.unknown === r.sum.outages ? t('customersUnknown') : barMode === 'share' ? share(r.share) : fmtNumber(r.sum.customers);
      const tipText = r.known ? `${name}: ${t('barTip', { customers: fmtNumber(r.sum.customers), outages: fmtNumber(r.sum.outages), share: pct(r.cover.share) })}` : `${name}: ${text}`;
      return `<li><button type="button" class="bar${r.known ? '' : ' bar-none'}" data-province="${r.code}" title="${tipText}" aria-label="${tipText}"><span class="bar-code">${r.code}</span>
        <span class="bar-track">${r.known ? `<i style="width:${value(r) ? Math.max(0.6, (value(r) / top) * 100) : 0}%"></i>` : ''}</span><span class="bar-value">${text}${r.known && r.cover.level === 'partial' ? '<sup>*</sup>' : ''}</span></button></li>`;
    }).join('')}</ul>
    <p class="note small">${t(barMode === 'share' ? 'barNoteShare' : 'barNote')}</p>`;
}

/** Demand and output where an operator publishes them, each with its own time. */
function demandBlock(): string {
  const lang = state.lang, gw = (mw: number) => `${(mw / 1000).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GW`;
  const rows = (['demandOn', 'demandQc'] as const).map((key) => {
    const row = feeds?.[key]?.rows?.[0], status = layerState(feeds, key), code = key === 'demandOn' ? 'ON' : 'QC';
    if (!row || status === 'unavailable') return `<li><strong>${provinceName(code)}</strong><span>${feedsTried ? chip('unavailable', lang) : t('loading')}</span></li>`;
    const fuels = Object.entries((row.fuels ?? {}) as Record<string, number>).sort((a, b) => b[1] - a[1]), total = fuels.reduce((s, [, v]) => s + v, 0);
    const made = row.generation ? `<span>${t('generating', { gw: gw(row.generation) })}${total ? ` · ${pct(fuels[0][1] / total)} ${t(fuels[0][0] as Fuel).toLowerCase()}` : ''}${row.generationTime !== row.time ? ` <small>(${when(row.generationTime, code)})</small>` : ''}</span>` : '';
    return `<li><strong>${provinceName(code)}</strong><b class="big">${gw(row.demand)}</b><span>${t('usedAt', { time: when(row.time, code) })} ${chip(status, lang)}</span>${made}</li>`;
  });
  return `<h2 class="mini-title">${t('demandTitle')}</h2><ul class="demand" id="demand">${rows.join('')}</ul><p class="note small">${t('demandNote')}</p>`;
}

/** A road event is named by the start of its description; its own name is only its category. */
function incidentName(row: Record<string, any>, fr: boolean): string {
  const name = String((fr && row.nameFr) || row.name || ''), about = String(row.description ?? '').split(/\. |\n/)[0];
  return name && name !== name.toUpperCase() ? name : about.length > 90 ? `${about.slice(0, 88).trimEnd()}…` : about || name;
}
/** The newest incidents of every kind, in one short list. */
function incidentFeed(): string {
  const fr = state.lang === 'fr', list = incidents(live && current() ? live : null, feeds, fr).slice(0, 8);
  const ago = (at: number) => t('ago', { age: ageText(new Date(at), state.lang) });
  const line = (dot: string, attrs: string, place: string, detail: string, n: string) => `<li><button type="button" class="event-row" ${attrs}><span class="ev-dot ${dot}"></span>
    <span class="ev-text"><span class="ev-place">${place}</span><span class="ev-when">${detail}</span></span><span class="ev-n">${n}</span><span class="event-chevron" aria-hidden="true">›</span></button></li>`;
  const html = list.map((x) => {
    if (x.kind === 'outage') return line('ev-outage', `data-event="outage:${live!.outages.indexOf(x.event)}"`, `${escaped(eventPlace(x.event))}, ${x.event.province}`, `${t('feedOutage')} · ${x.event.start ? ago(x.at) : t('firstSeen', { age: ageText(new Date(x.at), state.lang) })} · ${x.event.utility}`, `${x.event.atMost ? '<' : ''}${fmtNumber(x.event.customers + (x.event.atMost ? 1 : 0))}`);
    if (x.kind === 'alert') return line('ev-alert', 'data-layer="warnings"', `${escaped(x.alert.name[0].toUpperCase() + x.alert.name.slice(1))}, ${x.alert.province}`, `${t('feedAlert')} · ${ago(x.at)}`, t(x.alert.areas === 1 ? 'area1' : 'areas', { n: String(x.alert.areas) }));
    const kind = { water: 'feedWater', road: 'feedRoad', internet: 'feedInternet' }[x.kind] as Key;
    return line(`ev-${x.kind}`, `data-layer="${x.layer}"`, escaped(incidentName(x.row, fr)), `${t(kind)} · ${ago(x.at)}`, x.row.province ?? '');
  }).join('');
  return `<h2 class="mini-title">${t('feedTitle')}</h2>${html ? `<ol class="events-list" id="incidents">${html}</ol>` : `<p class="note small">${t(feedsTried ? 'feedEmpty' : 'loading')}</p>`}<p class="note small">${t('feedNote')}</p>`;
}

/** The national overview: what is known to be happening now, and how much of the country it covers. */
function renderPower() {
  const lang = state.lang, fr = lang === 'fr';
  const key = GRID_ORDER.filter((f) => f !== 'other' && f !== 'biomass')
    .map((f) => `<span><i style="background:${rgb(FUEL_COLOR[f])}"></i>${t(f)}</span>`)
    .join('');
  const help = ['tipNeighbours', 'tipWarming', 'tipMedical', 'tipCO', 'tipLines'] as Key[];
  const now = current(), sum = live ? tally(live.outages) : null, cover = coverageOf(live);
  const groups = alertGroups(feeds, fr), severe = groups?.filter((g) => g.type === 'warning') ?? [], areas = (list: AlertGroup[]) => list.reduce((s, g) => s + g.areas, 0);
  const planned = live ? upcoming() : [], underway = planned.filter((e) => e.start && e.start <= stampIn(0));
  const good = live?.sources.filter((x) => covers(x) && readable(sourceStatus(x))).length ?? 0, all = live?.sources.filter(covers).length ?? 0;
  const largest = live ? order(regions(live.outages), 'largest').filter((g) => g.customers > 0).slice(0, 5) : [];
  const title = !live ? (liveTried ? t('headUnavailable') : t('loading')) : headline(sum!);
  const trend = live ? trendChart(live, t('trendTitle')) : '';
  return `<p class="kicker">${t('homeKicker')}</p>
    <h1 class="headline">${title}</h1>
    <p class="eyebrow home-fresh">${live ? `${chip(provinceStatus(live), lang)} · ${t('readAgo', { age: ageText(live.updated, lang) })}` : liveTried ? chip('unavailable', lang) : ''}</p>
    ${live ? `<p class="subline">${t(now ? 'homeSub' : 'homeSubOld', { outages: fmtNumber(sum!.outages), share: pct(cover.readable / cover.known) })}</p>` : ''}
    ${changeText()}
    <p class="home-ask">${t('homeHeadline')}</p>
    <form id="home-form" class="home-search" novalidate>
      <input id="home-input" autocomplete="off" list="place-list" spellcheck="false" maxlength="60" placeholder="${t('homePlaceholder')}" aria-label="${t('homePlaceholder')}">
      <button type="submit">${t('homeTrace')}</button>
    </form>
    <button type="button" class="link-button home-locate" id="home-locate"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5"/><path d="M8 1v3M8 12v3M1 8h3M12 8h3"/></svg>${t('homeLocate')}</button>
    ${state.message ? `<p class="note">${state.message}</p>` : `<p class="note small">${t('homeNote')}</p>`}
    ${myPlace()}
    ${notifyBlock()}
    <div class="stats" id="stats">
      <button type="button" data-goto="outages"><small>${t('statOutages')}</small><b>${live ? fmtNumber(sum!.outages) : '—'}</b><span>${live ? t('statUnconfirmed', { n: fmtNumber(live.unconfirmed.length) }) : t('statUnknown')}</span></button>
      <button type="button" data-goto="outages"><small>${t('statPlanned')}</small><b>${live ? fmtNumber(planned.length) : '—'}</b><span>${live ? t('statUnderway', { n: fmtNumber(underway.length) }) : t('statUnknown')}</span></button>
      <button type="button" data-layer="warnings"><small>${t('statWarnings')}</small><b>${groups ? fmtNumber(areas(severe)) : '—'}</b><span>${groups ? (severe.length ? escaped(severe[0].name) + (severe.length > 1 ? ` ${t('statAndMore', { n: String(severe.length - 1) })}` : '') : t('statNoWarnings')) : feedsTried ? t('statUnknown') : t('loading')}</span></button>
      <button type="button" data-coverage="1"><small>${t('statCoverage')}</small><b>${pct(cover.share)}</b><span>${live ? t('statReadable', { good: String(good), total: String(all), share: pct(cover.readable / cover.known) }) : t('statUnknown')}</span></button>
    </div>
    ${provinceChart()}
    ${trend ? `<h2 class="mini-title">${t('trendTitle')}</h2>${trend}<p class="note small" id="trend-value">${t('trendNote')}</p>` : ''}
    ${largest.length && now ? `<h2 class="mini-title">${t('largestDisruptions')}</h2><ol class="events-list" id="largest">${largest.map(regionItem).join('')}</ol>` : ''}
    ${incidentFeed()}
    ${demandBlock()}
    <div class="home-tiles">
      <button type="button" class="tile" id="open-weather"><span><span class="tile-icon" style="color:#466b86">☁</span> ${t('tileWeather')}</span><small>${t('tileWeatherSub')}</small></button>
      <button type="button" class="tile" data-goto="plants"><span><svg class="bolt" aria-hidden="true" style="fill:${rgb(FUEL_COLOR.hydro)}"><use href="#bolt" /></svg> ${t('tilePlants')}</span><small>${t('tilePlantsSub')}</small></button>
      <a class="tile" href="./resilience.html${fr ? '?lang=fr' : ''}"><span><span class="tile-icon" style="color:#427181">+</span> ${t('tileReady')}</span><small>${t('tileReadySub')}</small></a>
      <a class="tile" href="./status.html${fr ? '?lang=fr' : ''}"><span><span class="tile-icon">◷</span> ${t('tileStatus')}</span><small>${t('tileStatusSub')}</small></a>
    </div>
    <details class="home-more"><summary>${t('helpTitle')}</summary>
      <ul class="advice">${help.map((k) => `<li>${t(k)}</li>`).join('')}</ul>
      <div class="share-row"><button type="button" class="pill" id="share-link">${t('shareMap')}</button></div>
      <p class="note small">${t('adviceSource')}</p>
    </details>
    <details class="home-more"><summary>${t('readMap')}</summary>
      <div class="mix-key">${key}</div>
      <p class="note small">${t('homeLines')}</p>
    </details>`;
}

const LEVEL_KEY: Record<Level, Key> = { comprehensive: 'levelFull', partial: 'levelPartial', notices: 'levelNotices', unavailable: 'levelNone' };
/** How much of each province the outage feeds cover, by customers, and the switch for its map. */
function coverageBlock(): string {
  const lang = state.lang, national = coverageOf(live);
  const rows = shapes.map(({ province: { code } }) => ({ code, c: coverageOf(live, code) })).sort((a, b) => b.c.share - a.c.share || b.c.known - a.c.known);
  const missing = UTILITIES.filter((u) => u.level !== 'outages').sort((a, b) => (b.customers ?? 0) - (a.customers ?? 0));
  return `<section class="coverage" id="coverage"><div class="chart-head"><h2 class="mini-title">${t('coverTitle')}</h2><button type="button" class="pill" data-coverage="toggle" aria-pressed="${state.coverage}">${t(state.coverage ? 'coverHide' : 'coverShow')}</button></div>
    <p class="note small">${t('coverSub', { share: pct(national.share), connected: fmtNumber(Math.round(national.connected / 1e5) / 10), known: fmtNumber(Math.round(national.known / 1e5) / 10) })}</p>
    <p class="ev-legend">${LEVELS.map((l) => `<span><i class="lv lv-${l}"></i>${t(LEVEL_KEY[l])}</span>`).join('')}<span><i class="lv-town"></i>${t('levelTown')}</span></p>
    <ul class="bars">${rows.map(({ code, c }) => `<li><div class="bar"><span class="bar-code">${code}</span><span class="bar-track cover-track"><i class="lv-${c.level}" style="width:${c.share * 100}%"></i></span><span class="bar-value">${c.level === 'notices' || c.level === 'unavailable' ? t(LEVEL_KEY[c.level]) : pct(c.share)}${c.unsized.length ? '<sup>†</sup>' : ''}</span></div></li>`).join('')}</ul>
    <details class="utilities"><summary>${t('notConnected')} · ${missing.length}</summary><ul>${missing.map((u) => `<li><span><strong>${u.province}</strong> ${u.page ? `<a href="${u.page}" target="_blank" rel="noopener">${u.name}</a>` : u.name} ${chip('none', lang, t(u.level === 'notices' || u.access === 'notices' ? 'levelNotices' : 'levelNone'))}</span>
      <small>${u.customers ? t('utilitySize', { n: fmtNumber(u.customers), year: String(u.year) }) : t('utilityNoSize')}${u.note[lang] ? ` · ${u.note[lang]}` : ''}</small></li>`).join('')}</ul></details>
    <p class="note small">† ${t('coverUnsized')} ${t('coverNote')}</p></section>`;
}

const SAVED = 'cpm-place';
function savedPlace(): string | null { try { return localStorage.getItem(SAVED); } catch { return null; } }
function rememberPlace(code: string | null) { try { if (code) localStorage.setItem(SAVED, code); else localStorage.removeItem(SAVED); } catch { /* storage blocked */ } }

/** What `at=` in the address holds: a postal area, or the point that was clicked. */
function placeText(fsa: Fsa): string {
  if (fsa.away === undefined) return fsa.code;
  const [lon, lat] = unproject(fsa.p[0], fsa.p[1]);
  return `${lat.toFixed(4)},${lon.toFixed(4)}`;
}
function placeFrom(at: string): Fsa | null {
  const point = at.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
  return point ? placeAt(project(Number(point[2]), Number(point[1]))) : fsaFromInput(at);
}
const placeName = (fsa: Fsa) => `${fsa.city || provinceName(fsa.province)} (${fsa.code})`;

/** The places kept on this device, or the last one traced: a one-glance daily check. */
function myPlace(): string {
  const last = savedPlace(), kept = keptPlaces();
  const list = (kept.length ? kept : last ? [{ at: last, label: '' }] : []).map((k) => ({ ...k, fsa: grid ? placeFrom(k.at) : null }));
  return list.map(({ at, label, fsa }) => {
    if (!fsa) return '';
    const gap = (fsa.away ?? 0) <= 6 ? unconnectedAt(fsa.city, fsa.province) : null;
    let status = '';
    if (live && (gap || provinceStatus(live, fsa.province) === 'none')) status = t('myPlaceNoCoverage');
    else if (live && !covered(live, fsa.province)) status = t('myPlaceOld', { age: ageText(live.updated, state.lang) });
    else if (live) {
      const near = (e: GridEvent) => kmTo(fsa, e) <= radius;
      const out = live.outages.filter(near).length, planned = upcoming().filter(near).length;
      status = (out ? (out === 1 ? t('myPlaceOut1', { km: String(radius) }) : t('myPlaceOut', { n: fmtNumber(out), km: String(radius) })) : t('myPlaceClear', { km: String(radius) })) + (planned ? ' ' + t('myPlacePlanned', { n: fmtNumber(planned) }) : '');
    }
    const [lon, lat] = unproject(fsa.p[0], fsa.p[1]), fr = state.lang === 'fr';
    const w = weatherAt(lon, lat, fr), alerts = warningsAt(lon, lat, fr);
    const weather = w ? ` ${w.temp != null ? Math.round(w.temp) + '°' : ''} ${w.condition}`.trim() : '';
    return `<div class="my-place"><span class="label">${t(kept.length ? 'myPlace' : 'lastPlace')}</span>
      <button type="button" class="pill open" data-open-place="${escaped(at)}">${t('myPlaceOpen')} →</button>
      <strong>${escaped(label || placeName(fsa))}${weather ? ` · ${weather}` : ''}</strong>
      <p>${status}${alerts?.length ? ` <span class="place-alert">${t('localAlert', { name: alerts.map((a) => a.name).join(', ') })}</span>` : ''} <button type="button" class="link-button" data-forget-place="${escaped(at)}">${t('myPlaceForget')}</button></p></div>`;
  }).join('');
}

// Notices about saved places, while this page is open. Without a server nothing can reach someone
// once it is closed, so the page says so and points to the province feeds, which any reader can follow.
const NOTIFY = 'cpm-notify';
const canNotify = () => 'Notification' in window && 'serviceWorker' in navigator;
let notifying = (() => { try { return localStorage.getItem(NOTIFY) === '1'; } catch { return false; } })();
let known: Set<string> | null = null;
function notifyBlock(): string {
  const kept = keptPlaces();
  if (!kept.length) return '';
  const on = notifying && canNotify() && Notification.permission === 'granted';
  const codes = [...new Set(kept.map((k) => (grid ? placeFrom(k.at)?.province : null)).filter(Boolean))] as string[];
  return `<div class="notify" id="notify"><label><input type="checkbox" id="notify-on"${on ? ' checked' : ''}${canNotify() ? '' : ' disabled'}> ${t('notifyLabel')}</label>
    <p class="note small">${!canNotify() ? t('notifyNo') : Notification.permission === 'denied' ? t('notifyBlocked') : t('notifyNote')} ${codes.map((c) => `<a href="${feedUrl(c)}" target="_blank" rel="noopener">${t('notifyFeed', { province: provinceName(c) })}</a>`).join(' · ')}</p></div>`;
}
/** Everything worth a notice around the saved places, as stable marks with their words. */
function noticesNow(): Map<string, { title: string; body: string; at: string }> {
  const out = new Map<string, { title: string; body: string; at: string }>();
  for (const k of keptPlaces()) {
    const fsa = grid ? placeFrom(k.at) : null;
    if (!fsa || !latest) continue;
    for (const e of latest.outages) if (e.id && e.count === 1 && kmTo(fsa, e) <= radius) out.set(`${k.at}|${e.id}`, { title: t('noticeOutage', { place: k.label }), body: `${eventPlace(e)}: ${customersText(e)}. ${etaText(e)}. ${e.utility}`, at: k.at });
    const [lon, lat] = unproject(fsa.p[0], fsa.p[1]);
    for (const a of warningsAt(lon, lat, state.lang === 'fr') ?? []) out.set(`${k.at}|w|${a.name}`, { title: t('noticeAlert', { place: k.label }), body: a.name, at: k.at });
  }
  return out;
}
function notifyChanges() {
  const now = noticesNow(), before = known;
  // Marks are kept: an outage that comes back after its utility couldn't be read isn't news.
  known = new Set([...(before ?? []), ...now.keys()]);
  if (!before || !notifying || !canNotify() || Notification.permission !== 'granted') return; // the first look is where things stand, not news
  const fresh = [...now].filter(([key]) => !before.has(key));
  panel.dataset.notices = String(fresh.length);
  for (const [key, n] of fresh.slice(0, 3)) void navigator.serviceWorker.ready.then((w) => w.showNotification(n.title, { body: n.body, tag: key, data: { url: `./?at=${encodeURIComponent(n.at)}` } })).catch(() => {});
}
async function setNotify(on: boolean) {
  notifying = false;
  if (on && canNotify()) {
    if (Notification.permission === 'default') await Notification.requestPermission().catch(() => 'denied');
    if (Notification.permission === 'granted') { await navigator.serviceWorker.register('./sw.js').catch(() => null); notifying = true; known = new Set(noticesNow().keys()); }
  }
  try { localStorage.setItem(NOTIFY, notifying ? '1' : '0'); } catch { /* storage blocked */ }
  keepScroll(render);
}

const kmTo = (fsa: Fsa, e: GridEvent) => Math.hypot(e.p[0] - fsa.p[0], e.p[1] - fsa.p[1]) * EARTH_KM;
/** How far around a place to look, and how much power a home uses, both kept on this device. */
const RADII = [5, 10, 25, 50, 100], USES = [500, 1000, 2000];
const kept = (key: string, allowed: number[], fallback: number) => { try { const v = Number(localStorage.getItem(key)); return allowed.includes(v) ? v : fallback; } catch { return fallback; } };
let radius = kept('cpm-radius', RADII, 25), monthly = kept('cpm-kwh', USES, 1000);

/** Weather and Environment Canada alerts at a traced place. */
function localConditions(fsa: Fsa): string {
  const [lon, lat] = unproject(fsa.p[0], fsa.p[1]);
  const fr = state.lang === 'fr';
  const w = weatherAt(lon, lat, fr);
  const alerts = warningsAt(lon, lat, fr);
  if (!w && alerts === null && warningsStatus() === 'unavailable') return `<p class="mini-title">${t('localTitle', { fsa: fsa.code })}</p><p class="note small">${chip('unavailable', state.lang)} ${t('localUnavailable')}</p>`;
  const alertHtml = alerts?.length
    ? alerts.map((a) => `<div class="local-alert">${t('localAlert', { name: a.name })}</div>`).join('')
    : `<small>${alerts === null ? `${chip(warningsStatus(), state.lang)} ${t('localAlertsOld')}` : t('localNoAlert')}</small>`;
  const body = w
    ? `<div class="local-now">${w.temp != null ? `<span class="local-temp">${Math.round(w.temp)}°</span>` : ''}<span>${w.condition}${w.wind != null ? ` · ${Math.round(w.wind)} km/h${w.gust ? ` (${Math.round(w.gust)})` : ''}` : ''}</span></div>
       ${w.low12 != null && w.gust12 != null ? `<div>${t('localNext', { low: String(Math.round(w.low12)), gust: String(Math.round(w.gust12)) })}${w.ahead ? ' ' + t('localAhead', { cond: w.ahead.toLowerCase() }) : ''}</div>` : ''}
       <small>${chip(w.status, state.lang)} ${t('localFrom', { city: w.city, km: String(Math.round(w.km)) })} · ${timesText(w.health, state.lang)}</small>`
    : `<small>${t('localNone')}</small>`;
  return `<h2 class="mini-title">${t('localTitle', { fsa: fsa.city || fsa.code })} ${scopeTag(w ? (w.km <= 25 ? 'local' : 'regional') : 'none', state.lang)}</h2><div class="local">${body}${alertHtml}
    <button type="button" class="link-button" id="open-weather">${t('localOpenWeather')} →</button></div>`;
}

async function shareCurrent(button: HTMLElement) {
  const url = location.href;
  try {
    if (navigator.share) { await navigator.share({ title: document.title, url }); return; }
    await navigator.clipboard.writeText(url);
    button.textContent = t('shareCopied');
  } catch { /* cancelled */ }
}

function locate() {
  if (!navigator.geolocation) { state.message = t('locateFailed'); return render(); }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const p = project(pos.coords.longitude, pos.coords.latitude);
      const place = placeAt(p);
      if (place) startTrace(place, p);
      else { state.message = t('locateFailed'); render(); }
    },
    () => { state.message = t('locateFailed'); render(); },
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
  );
}

function fmtNumber(n: number): string {
  return n.toLocaleString(state.lang === 'fr' ? 'fr-CA' : 'en-CA');
}

const eventList = (kind: string) => (!live ? [] : kind === 'outage' ? live.outages : kind === 'unconfirmed' ? live.unconfirmed : live.planned);

function eventItem(e: GridEvent, km?: number): string {
  const kind = e.kind === 'planned' ? 'planned' : e.why ? 'unconfirmed' : 'outage';
  const detail = e.why && e.kind === 'outage' ? t(`why_${e.why}`, { time: when(e.last, e.province) })
    : e.kind === 'outage' ? [e.start ? t('since', { time: when(e.start, e.province) }) : '', etaText(e)].filter(Boolean).join(' · ')
    : span(e) + (e.why ? ` · ${t('plannedLastKnown')}` : '');
  return `<li><button type="button" class="event-row" data-event="${kind}:${eventList(kind).indexOf(e)}"><span class="ev-dot ev-${kind}"></span>
    <span class="ev-text"><span class="ev-place">${escaped(capital(eventPlace(e)))}, ${e.province}${km === undefined ? '' : ` · ${fmtKm(km)}`}</span><span class="ev-when">${detail} · ${e.utility}</span></span>
    <span class="ev-n">${e.unknown ? '—' : (e.atMost ? '<' : '') + fmtNumber(e.customers + (e.atMost ? 1 : 0))}</span><span class="event-chevron" aria-hidden="true">›</span></button></li>`;
}

function eventsLegend(): string {
  return `<p class="ev-legend"><span><i class="ev-dot ev-outage"></i>${t('legendOutage')}</span><span><i class="ev-dot ev-unconfirmed"></i>${t('legendUnconfirmed')}</span><span><i class="ev-dot ev-planned"></i>${t('legendPlanned')}</span><span><i class="ev-area"></i>${t('legendArea')}</span><span><i class="ev-hatch"></i>${t('legendNone')}</span></p>`;
}

function northernCoverage(): string {
  const fr = state.lang === 'fr';
  return '<section class="north-coverage"><p class="mini-title">'+(fr?'Couverture du Nord':'Northern coverage')+'</p><p class="note small">'+(fr?'Les avis publics ne constituent pas une carte exhaustive des pannes.':'Public notices do not provide comprehensive live outage coverage.')+'</p>'+
    '<div class="north-row"><strong>YT</strong><div><a href="https://yukonenergy.ca/customer-service/power-outages/" target="_blank" rel="noopener">Yukon Energy</a> · <a href="https://www.atcoelectricyukon.com/en-ca/outages-safety.html" target="_blank" rel="noopener">ATCO Electric Yukon</a><small>'+(fr?'Avis de travaux et carte du distributeur':'Planned notices and distributor map')+'</small></div></div>'+
    '<div class="north-row"><strong>NT</strong><div><a href="https://www.ntpc.com/safety-environment-outages/outages" target="_blank" rel="noopener">NTPC</a> · <a href="https://www.nakapower.com/en-ca/power-outages.html" target="_blank" rel="noopener">Naka Power</a><small>'+(fr?'Avis de fournisseurs; couverture partielle':'Utility notices; incomplete coverage')+'</small></div></div>'+
    '<div class="north-row"><strong>NU</strong><div><a href="https://www.qec.nu.ca/safety-outages" target="_blank" rel="noopener">Qulliq Energy</a><small>'+(fr?'Avis publics et services isolés':'Public notices and isolated community grids')+'</small></div></div></section>';
}

/** Small counts are published as ceilings and some utilities are missing, so a total is a rounded
 *  estimate: "approximately 16,900". The exact sum is in the methodology note. */
const rounded = (n: number) => (n < 100 ? n : n < 1000 ? Math.round(n / 10) * 10 : Math.round(n / 100) * 100);
const about = (n: number) => (n < 100 ? fmtNumber(n) : t('approximately', { n: fmtNumber(rounded(n)) }));
function headline(sum: Tally): string {
  if (!sum.outages) return t('headNone');
  const n = about(sum.customers);
  return t(live?.recorded ? 'headThen' : !current() ? 'headOld' : sum.customers === 1 ? 'head1' : 'head', { n: n[0].toUpperCase() + n.slice(1) });
}

const capital = (x: string) => (x ? x[0].toUpperCase() + x.slice(1) : x);
const townOf = (e: GridEvent) => capital(eventPlace(e).includes('°') ? eventPlace(e) : eventPlace(e).split(',')[0]);
const openRegions = new Set<string>();
/** A regional incident: one line, which opens to every utility record in it. */
function regionItem(g: Region): string {
  if (g.members.length === 1) return eventItem(g.members[0]);
  const e = g.members[0], since = g.first === null ? '' : t('firstOut', { time: when(new Date(g.first).toISOString(), g.province) });
  const parts = [t('regionOutages', { n: fmtNumber(g.outages) }), since, g.cause ? t(`cause_${g.cause}` as Key) : '', g.utilities.join(', ')].filter(Boolean);
  return `<li class="region"><details data-region="${escaped(g.id)}"${openRegions.has(g.id) ? ' open' : ''}><summary class="event-row"><span class="ev-dot ev-group">${g.members.length}</span>
    <span class="ev-text"><span class="ev-place">${/^(Near|Près de) /.test(townOf(e)) ? `${escaped(townOf(e))}, ${g.province}` : t('regionName', { place: escaped(townOf(e)), province: g.province })}</span><span class="ev-when">${parts.join(' · ')}</span></span>
    <span class="ev-n">${g.unknown === g.outages ? '—' : fmtNumber(g.customers)}</span><span class="event-chevron" aria-hidden="true">›</span></summary>
    <ol class="events-list">${g.members.map((m) => eventItem(m)).join('')}</ol><button type="button" class="link-button" data-zoom-region="${escaped(g.id)}">${t('regionZoom')}</button></details></li>`;
}

/** Sorting and filters. Choices come from what is listed now, so none leads to an empty page. */
function outageControls(all: GridEvent[], planned: GridEvent[]): string {
  const f = state.filter, lang = state.lang, on = filtering(f);
  const option = (value: string, label: string, chosen: string) => `<option value="${escaped(value)}"${value === chosen ? ' selected' : ''}>${escaped(label)}</option>`;
  const here = state.sort === 'planned' ? planned : all, seen = (pick: (e: GridEvent) => string) => [...new Set(here.filter((e) => !state.selected || e.province === state.selected).map(pick))].sort((a, b) => a.localeCompare(b, lang));
  const utilities = [...new Set([...seen((e) => e.utility), ...(f.utility ? [f.utility] : [])])], causes = [...new Set([...seen((e) => e.cause || 'unknown'), ...(f.cause ? [f.cause] : [])])];
  const select = (id: string, label: string, options: string) => `<label><span>${label}</span><select data-filter="${id}">${options}</select></label>`;
  return `<div class="outage-controls"><div class="seg small" role="group" aria-label="${t('sortBy')}">${SORTS.filter((x) => x !== 'planned' || !live?.recorded).map((x) => `<button type="button" data-sort="${x}" aria-pressed="${state.sort === x}">${t(`sort_${x}`)}</button>`).join('')}</div>
    <details class="filters" id="filters"${filtersOpen ? ' open' : ''}><summary>${t('filters')}${on || state.selected ? ` · ${on + (state.selected ? 1 : 0)}` : ''}</summary><div class="filter-grid">
      ${select('province', t('filterProvince'), option('', t('filterAny'), state.selected ?? '') + shapes.map((x) => x.province.code).sort().map((c) => option(c, provinceName(c), state.selected ?? '')).join(''))}
      ${select('utility', t('factUtility'), option('', t('filterAny'), f.utility) + utilities.map((u) => option(u, u, f.utility)).join(''))}
      ${state.sort === 'planned' ? '' : select('cause', t('factCause'), option('', t('filterAny'), f.cause) + causes.map((c) => option(c, t(`cause_${c}` as Key), f.cause)).join(''))}
      ${state.sort === 'planned' ? '' : select('duration', t('filterDuration'), option('', t('filterAny'), f.duration) + option('short', t('lastingShort'), f.duration) + option('day', t('lastingDay'), f.duration) + option('long', t('lastingLong'), f.duration))}
      ${select('min', t('filterMin'), [0, 10, 50, 100, 500, 1000, 5000].map((n) => option(String(n), n ? t('atLeast', { n: fmtNumber(n) }) : t('filterAny'), String(f.min))).join(''))}
      <button type="button" class="link-button" id="clear-filters"${on || state.selected ? '' : ' disabled'}>${t('filterClear')}</button></div>
      ${f.duration ? `<p class="note small">${t('durationNote')}</p>` : ''}</details></div>`;
}
let filtersOpen = false;

const RANGES: [number, Key][] = [[24, 'range24'], [168, 'range7'], [24 * 90, 'rangeAll']];
let range = 168;
/** Recorded totals for the country or the province chosen; every dot opens that moment. */
function historyBlock(): string {
  const code = state.selected, end = Date.now(), list = shots();
  const rows = readings(code, range, end), chosen = state.replay?.index ?? null;
  const day = (at: number) => new Date(at).toLocaleString(locale(), range <= 24 ? { hour: 'numeric' } : { month: 'short', day: 'numeric' });
  const chart = historyChart(rows, range, end, chosen, t('historyTitle'), day, fmtNumber);
  return `<section id="history-block"><div class="chart-head"><h2 class="mini-title">${t('historyTitle')}${code ? `, ${provinceName(code)}` : ''}</h2><div class="seg small" role="group" aria-label="${t('historyTitle')}">${RANGES.map(([h, key]) => `<button type="button" data-range="${h}" aria-pressed="${range === h}">${t(key)}</button>`).join('')}</div></div>
    ${chart || `<p class="note small">${list.length || (historyAsked && !historyFailed && historyRead) ? t('historyFew') : historyFailed ? `${chip('unavailable', state.lang)} ${t('historyFailed')}` : t('historyLoading')}</p>`}
    ${chart ? `<p class="note small" id="history-value">${t('historyNote', { n: String(rows.length) })}</p>` : ''}</section>`;
}

/** How the numbers are made: everything the headline leaves out, in one place. */
function methodology(sum: Tally): string {
  const left = live!.unconfirmed.filter((e) => e.why === 'missing').length, line = (x: string) => `<li>${x}</li>`;
  return `<details class="utilities" id="methodology"><summary>${t('methodTitle')}</summary><ul class="method">
    ${line(t('methodTotal', { n: fmtNumber(sum.customers), outages: fmtNumber(sum.outages) }))}${line(t('customerIs'))}
    ${sum.atMost ? line(t('totalCeilings', { n: fmtNumber(sum.atMost) })) : ''}${sum.unknown ? line(t('totalUnknown', { n: fmtNumber(sum.unknown) })) : ''}
    ${line(t('partialCoverage'))}${live!.outages.some((e) => e.count > 1) ? line(t('methodRegionTotals')) : ''}${line(t('methodRegions'))}${line(t('methodUnconfirmed'))}
    ${left ? line(t('leftList', { n: fmtNumber(left) })) : ''}${live!.restored.length ? line(t('restoredCount', { n: fmtNumber(live!.restored.length) })) : ''}
    ${line(t('methodEta'))}${line(t('outagesCredit'))}</ul></details>`;
}

const keepScroll = (draw: () => void) => { const at = panel.scrollTop; draw(); panel.scrollTop = at; };
let shownItems = 8;
function renderOutages() {
  if (!live) return `<p class="eyebrow">${liveTried ? chip('unavailable', state.lang) : ''}</p><h1 class="headline">${t('outages')}</h1>
    <p class="subline">${liveTried ? t('outagesUnavailable') : t('loading')}</p>`;
  const lang = state.lang, status = provinceStatus(live, state.selected ?? undefined), then = live.recorded, now = current();
  const all = live.outages, list = narrow(all), sum = tally(list), code = state.selected, filtered = filtering(state.filter) > 0;
  const planned = narrow(upcoming()).sort((a, b) => (a.start || '9999').localeCompare(b.start || '9999'));
  const groups = state.sort === 'planned' ? [] : order(regions(list), state.sort);
  const doubt = narrow(live.unconfirmed.filter((e) => e.why !== 'missing')).sort((a, b) => b.customers - a.customers);
  const good = live.sources.filter((x) => covers(x) && readable(sourceStatus(x))), cover = coverageOf(live, code ?? undefined);
  const nowhere = code && !covered(live, code);
  const total = state.sort === 'planned' ? planned.length : groups.length;
  const rows = state.sort === 'planned' ? planned.slice(0, shownItems).map((e) => eventItem(e)) : groups.slice(0, shownItems).map(regionItem);
  return `<p class="eyebrow">${chip(status, lang)} · ${then ? moment(then.getTime()) : t('readAgo', { age: ageText(live.updated, lang) })}${code ? ` · <strong>${provinceName(code)}</strong>` : ''}</p>
    <h1 class="headline">${nowhere ? t(status === 'none' ? 'placeUnknown' : 'placeOld') : headline(sum)}</h1>
    ${now || then ? '' : `<p class="fresh-note">${t('oldPicture', { age: ageText(live.updated, lang) })}</p>`}
    ${then && then.getTime() < COUNTING_CHANGED ? `<p class="fresh-note" id="old-counting">${t('oldCounting')}</p>` : ''}
    <p class="subline">${nowhere ? t('nearbyNotCovered', { province: provinceName(code) }) : t(then ? 'outagesSubThen' : 'outagesSub', { outages: fmtNumber(sum.outages), utilities: String(code ? good.filter((x) => x.province === code).length : good.length), share: pct(cover.readable / cover.known), planned: fmtNumber(planned.length) })}</p>
    ${filtered ? `<p class="note small" id="filtered-note">${t('filteredNote', { n: fmtNumber(list.length), total: fmtNumber(all.length) })}</p>` : ''}
    ${code ? `<div class="row-links"><button type="button" class="pill" id="all-provinces">← ${t('allProvinces')}</button><a class="pill" href="./report.html?region=${code}${then ? `&t=${live.recorded!.toISOString()}` : ''}${lang === 'fr' ? '&lang=fr' : ''}">${t('reportLink')}</a><a class="pill" href="${feedUrl(code)}" target="_blank" rel="noopener">${t('feedLink')}</a></div>` : `${provinceChart()}<p class="row-links"><a class="pill" href="./report.html${lang === 'fr' ? '?lang=fr' : ''}${then ? `${lang === 'fr' ? '&' : '?'}t=${live.recorded!.toISOString()}` : ''}">${t('reportLink')}</a></p>`}
    ${historyBlock()}
    <h2 class="mini-title">${t(state.sort === 'planned' ? 'plannedNext' : 'incidentsTitle')} · ${fmtNumber(total)}</h2>
    ${outageControls(all, upcoming())}
    ${rows.length ? `<ol class="events-list" id="outage-list">${rows.join('')}</ol>` : `<p class="note small">${t(filtered ? 'filterEmpty' : 'outagesNone')}</p>`}
    ${total > rows.length ? `<button class="pill" type="button" id="more-items">${t('showMore', { n: fmtNumber(Math.min(20, total - rows.length)) })}</button>` : ''}
    ${eventsLegend()}
    ${live.unconfirmed.length ? `<details class="utilities" id="unconfirmed"><summary id="unconfirmed-title">${t('unconfirmedTitle')} · ${fmtNumber(live.unconfirmed.length)}</summary><p class="note small">${t('unconfirmedNote')}</p>
      ${doubt.length ? `<ol class="events-list">${doubt.slice(0, 20).map((e) => eventItem(e)).join('')}</ol>` : ''}</details>` : ''}
    ${methodology(sum)}
    ${then ? '' : `${coverageBlock()}${utilityList()}${northernCoverage()}`}`;
}
const feedUrl = (code: string) => `https://raw.githubusercontent.com/khaled-agi/canada-power-map/live/feeds/${code}.xml`;

/** Every utility with how current it is, then the ones that aren't connected. */
/** How many readable utilities never say when their data is from. */
const undatedCount = () => (live?.sources ?? []).filter((x) => covers(x) && undated(sourceStatus(x), x.health)).length;
function utilityList(): string {
  const lang = state.lang;
  const rows = live!.sources.map((x) => ({ x, status: sourceStatus(x) }));
  const bad = rows.filter((r) => covers(r.x) && !readable(r.status));
  return `<details class="utilities" id="utility-list"${bad.length ? ' open' : ''}><summary>${t('utilities')} · ${t('utilitiesCount', { good: String(rows.filter((r) => covers(r.x)).length - bad.length), total: String(rows.filter((r) => covers(r.x)).length) })}</summary>${undatedCount() ? `<p class="note small">${t('undatedNote', { n: String(undatedCount()) })}</p>` : ''}
    <ul>${rows.map(({ x, status }) => `<li><span><strong>${x.province}</strong> <a href="${x.map}" target="_blank" rel="noopener">${lang === 'fr' && x.id === 'nb-power' ? 'Énergie NB' : x.name}</a> ${sourceChip(status, x.health, lang)}</span>
      <small>${timesText(x.health, lang)}${x.health.error ? ` · ${reasonText(x.health.error, lang)}` : ''}${x.health.frozen ? ` · ${t('frozenSince', { age: ageText(x.health.unchangedSince, lang) })}` : ''}${noteTexts(x.health, lang).map((n) => ` · ${n}`).join('')}</small></li>`).join('')}</ul>
    <p><a href="./status.html${lang === 'fr' ? '?lang=fr' : ''}">${t('allSources')} →</a></p></details>`;
}

/** Outages and planned work around a traced place, nearest first, and what the silence means. */
function nearbyEvents(fsa: Fsa): string {
  if (!live) return liveTried ? `<p class="note small">${chip('unavailable', state.lang)} ${t('outagesUnavailable')}</p>` : '';
  const status = provinceStatus(live, fsa.province), lang = state.lang;
  const km = (e: GridEvent) => kmTo(fsa, e);
  const picker = `<div class="radius" role="group" aria-label="${t('radius')}"><span>${t('radius')}</span>${RADII.map((r) => `<button type="button" data-radius="${r}" aria-pressed="${r === radius}">${r}</button>`).join('')}<span>km</span></div>`;
  const near = [...live.outages, ...doubtful(), ...upcoming()].filter((e) => km(e) <= radius).sort((a, b) => (a.kind === b.kind ? Number(!!a.why) - Number(!!b.why) || km(a) - km(b) : a.kind === 'outage' ? -1 : 1));
  const gap = localGap(fsa), silent = silentUtility(fsa), inside = insideOutageArea(fsa.p);
  return `<h2 class="mini-title">${t('nearbyTitle', { km: String(radius) })} ${scopeTag(status === 'none' || gap ? 'none' : 'local', lang)}</h2>${picker}
    ${status === 'none' ? `<p class="note small">${chip('none', lang)} ${t('nearbyNotCovered', { province: provinceName(fsa.province) })}</p>` : `<p class="note small">${chip(status, lang)} · ${t('readAgo', { age: ageText(live.updated, lang) })}</p>`}
    ${inside && covered(live, fsa.province) ? `<p class="fresh-note" id="inside-note">${t(fsa.away === undefined ? 'insideCentre' : 'insidePoint')}</p>` : ''}
    ${gap ? `<p class="fresh-note" id="gap-note">${t('gapNote', { town: gap.town, utility: /^(Other|Municipal|About)/.test(gap.utility.name) ? t('gapLocal') : gap.utility.name })}${gap.utility.page ? ` <a href="${gap.utility.page}" target="_blank" rel="noopener">${t('gapLink')} ↗</a>` : ''}</p>` : ''}
    ${silent ? `<p class="fresh-note" id="silent-note">${t('silentNote', { utility: silent })}</p>` : ''}
    ${near.length ? `<ol class="events-list">${near.slice(0, 5).map((e) => eventItem(e, km(e))).join('')}</ol>${near.length > 5 ? `<p class="note small">${t('nearbyMore', { n: String(near.length - 5) })}</p>` : ''}` : status === 'none' ? '' : `<p class="note small">${t(!covered(live, fsa.province) || silent ? 'nearbyOld' : gap ? 'nearbyGap' : 'nearbyNone')}</p>`}`;
}
/** The utility that serves this town but isn't connected, unless the place is far from the town. */
const localGap = (fsa: Fsa) => ((fsa.away ?? 0) <= 6 ? unconnectedAt(fsa.city, fsa.province) : null);

/** The town's own utility, when it is connected but can't be read at the moment shown. */
function silentUtility(fsa: Fsa): string | null {
  const p = (fsa.away ?? 0) <= 6 ? provider(fsa.city, fsa.province) : null;
  if (!live || p?.basis !== 'town' || !p.utility.feed) return null;
  const source = live.sources.find((x) => x.id === p.utility.feed);
  return source && readable(sourceStatus(source)) ? null : p.utility.name;
}

/** The first thing to know about a place: what is listed around it, or that we can't tell. */
function placeHeadline(fsa: Fsa): string {
  if (!live) return liveTried ? t('headUnavailable') : t('loading');
  if (provinceStatus(live, fsa.province) === 'none' || localGap(fsa)) return t('placeUnknown');
  if (!covered(live, fsa.province) || silentUtility(fsa)) return t('placeOld');
  const n = live.outages.filter((e) => kmTo(fsa, e) <= radius).length;
  return n ? t(n === 1 ? 'placeOut1' : 'placeOut', { n: fmtNumber(n), km: String(radius) }) : t('placeNone', { km: String(radius) });
}

/** Who delivers power here, said only as firmly as it is known. */
function providerLine(fsa: Fsa): string {
  const p = provider((fsa.away ?? 0) <= 6 ? fsa.city : '', fsa.province);
  const name = p ? (p.utility.page ? `<a href="${p.utility.page}" target="_blank" rel="noopener">${p.utility.name}</a>` : p.utility.name) : t('providerUnknown');
  return `<p class="supplier" id="provider"><span>${t('supplier')}</span><strong>${name}</strong><small>${p ? t(p.basis === 'town' ? 'providerTown' : 'providerProvince', { town: fsa.city, province: provinceName(fsa.province) }) : t('providerMany', { province: provinceName(fsa.province) })}</small></p>`;
}

function provinceLine(code: string): string {
  const [fuel, share] = [...mixAt(code).entries()].sort((a, b) => b[1] - a[1])[0] ?? ['other', 0];
  return t('provinceMix', { province: provinceName(code), share: pct(share), fuel: t(fuel as Fuel).toLowerCase() });
}

function renderPlace(trace: Trace) {
  const { fsa } = trace;
  const code = fsa.province;
  const ranked = [...trace.mix.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const [topFuel, topShare] = ranked[0] ?? (['other', 0] as [Fuel, number]);
  const top = [...trace.sources].sort((a, b) => b.share - a.share).slice(0, 3);
  const list = top
    .map((s) => `<li data-source="${trace.sources.indexOf(s)}"><span class="src-name">${fuelIcon(s.plant.fuel, 15)}<span>${s.plant.name}</span></span>
      <span class="src-km">${fmtKm(s.km)}</span><span class="src-pct">${pct(s.share)}</span></li>`)
    .join('');
  const retail = retailNear(fsa), tariff = TARIFFS.find((x) => x.province === code && (x.province !== 'ON' || provider((fsa.away ?? 0) <= 6 ? fsa.city : '', code)?.utility.name === x.utility));
  const yearly = tariff ? tariffCost(tariff, monthly) * 12 : retail ? retail.cents * monthly * 0.12 : null;
  const cost = yearly !== null
    ? `<div class="cost"><span class="cost-big">${money(yearly)}</span><span class="cost-unit">${t('perYear')}</span></div>
       <div class="radius" role="group" aria-label="${t('homeUse')}"><span>${t('homeUse')}</span>${USES.map((k) => `<button type="button" data-kwh="${k}" aria-pressed="${k === monthly}">${fmtNumber(k)}</button>`).join('')}<span>${t('kwhMonth')}</span></div>
       <p class="note small" id="cost-note">${tariff ? t('tariffNote', { utility: tariff.utility, city: tariff.city, from: new Date(`${tariff.from}T12:00:00`).toLocaleDateString(locale(), { year: 'numeric', month: 'long', day: 'numeric' }), how: tariff.how[state.lang] }) + ` <a href="${tariff.source}" target="_blank" rel="noopener">${tariff.utility} ↗</a>` : t('costNote', { cents: retail!.cents.toFixed(1), city: retail!.city })}</p>`
    : `<p class="note small">${t('noCost')}</p>`;
  const price = ontarioPrices(code);
  const [lon, lat] = unproject(fsa.p[0], fsa.p[1]), isKept = keptPlaces().some((k) => k.at === placeText(fsa));
  const anyMapped = trace.sources.some((s) => s.mapped);
  return `<button type="button" class="back" id="back"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5"/></svg>${t('canada')}</button>
    <p class="eyebrow"><strong>${fsa.code}</strong> · ${fsa.city ? `${(fsa.away ?? 0) > 6 ? t('near', { city: fsa.city }) : fsa.city}, ` : ''}${code}</p>
    <h1 class="headline headline-place">${placeHeadline(fsa)}</h1>
    <div class="share-row"><button type="button" class="pill" id="keep-place" aria-pressed="${isKept}">${t(isKept ? 'placeKept' : 'placeKeep')}</button></div>
    ${providerLine(fsa)}
    ${nearbyEvents(fsa)}
    ${localConditions(fsa)}
    <h2 class="mini-title">${t('mixTitle')} ${scopeTag('regional', state.lang)}</h2><p class="note small">${chip('estimated', state.lang, t('mode_simulation'))} ${t('mixIsTypical')}</p>
    <p class="subline mix-line"><strong>${pct(topShare)} ${t(topFuel).toLowerCase()}</strong> · ${t('placeSub', { fsa: fsa.code, hour: hourLabel(state.lang, state.hour), date: dateControl(), province: provinceName(code) })}</p>
    <div class="place-mix">
      ${pie(ranked.map(([fuel, value]) => ({ fuel, value })), fuelIcon(topFuel, 16))}
      <div class="place-top"><p class="mini-title">${t('topSources')}</p>${trace.sources.length ? `<ol class="sources-list">${list}</ol>` : `<p class="note small">${t('noPlants')}</p>`}</div>
    </div>
    <div class="mix-key">${ranked.filter(([, v]) => v >= 0.005).map(([f, v]) => `<span><i style="background:${rgb(FUEL_COLOR[f])}"></i>${t(f)} ${pct(v)}</span>`).join('')}</div>
    <p class="note small">${provinceLine(code)}</p>
    <p class="chart-key">${price ? `<span class="chart-line"></span>${t('wholesale')} ${t('perMwh')}` : `<span>${t('provinceDay', { province: provinceName(code) })}</span>`}</p>
    <div class="chart-row">${playButton()}<div class="chart-box" id="chart">${stackedChart(scopeSeries(code), state.hour, price)}</div></div>
    <h2 class="mini-title">${t('homeCost')} ${scopeTag(tariff || retail ? 'regional' : 'none', state.lang)}</h2>
    ${cost}
    ${surroundings({ lon, lat, province: code, town: (fsa.away ?? 0) <= 6 ? fsa.city : '' }, feeds, feedsTried, radius, state.lang)}
    <p class="route-key"><span class="solid"></span>${t('owned')}<span class="dashed"></span>${t('estimatedSource')}</p>
    <p class="note small">${anyMapped ? t('routeNote') : t('noLines')} ${code !== 'ON' ? t('estimated') : ''}</p>`;
}

function render() {
  if (document.documentElement.lang !== state.lang) document.documentElement.lang = state.lang;
  updateFeedBadge();
  document.querySelectorAll<HTMLElement>('[data-text]').forEach((el) => (el.textContent = t(el.dataset.text as Key)));
  $('lang').textContent = t('switchLang');
  $('theme').textContent = t(theme.dark ? 'lightMap' : 'darkMap');
  $('theme').setAttribute('aria-pressed', String(theme.dark));
  $<HTMLInputElement>('place').placeholder = t('searchShort');
  $<HTMLInputElement>('place').setAttribute('aria-label', t('homePlaceholder'));
  document.querySelectorAll<HTMLButtonElement>('#views button').forEach((b) => b.setAttribute('aria-pressed', String(!state.trace && b.dataset.view === state.view)));
  panel.className = `panel view-${state.event ? 'event' : state.trace ? 'place' : state.view}`;
  // For checks: how many traced sources lack a route along the lines.
  panel.dataset.unmapped = state.trace ? String(state.trace.sources.filter((s) => !s.mapped).length) : '';
  const typed = (document.getElementById('home-input') as HTMLInputElement | null);
  const keep = typed ? { value: typed.value, focused: document.activeElement === typed } : null;
  panel.innerHTML = `<button type="button" class="sheet-handle" id="sheet-handle" aria-label="${t('sheetToggle')}"></button>` +
    (state.event ? renderEvent(state.event) : state.trace ? renderPlace(state.trace) : state.view === 'plants' ? renderPlants() : state.view === 'prices' ? renderPrices() : state.view === 'outages' ? renderOutages() : renderPower()) +
    (state.event || state.trace ? `<div class="share-row" style="margin-top:16px"><button type="button" class="pill" id="share-link">${t('shareThis')}</button></div>` : '') +
    `<details class="sources"><summary>${t('sources')}</summary><p>${t('sourcesText')}</p></details>`;
  const input = document.getElementById('home-input') as HTMLInputElement | null;
  if (input && keep) { input.value = keep.value; if (keep.focused) input.focus(); }
  renderTimebar();
  if (state.view === 'outages' && !shots().length && !historyAsked) { historyAsked = true; loadShots().then(() => { historyRead = true; }, () => { historyFailed = true; }).then(() => keepScroll(render)); }
  request();
}
let historyAsked = false, historyRead = false;

// --- Interaction -------------------------------------------------------------------------

function setHour(h: number) {
  const hour = ((h % 24) + 24) % 24;
  if (hour === state.hour) return;
  state.hour = hour;
  if (state.trace) updateShares(state.trace);
  writeUrl();
  render();
}

function togglePlay() {
  if (state.playing) stopPlaying();
  else state.playing = window.setInterval(() => setHour(state.hour + 1), 700);
  render();
}

function placeTip(html: string | null, cx: number, cy: number) {
  if (!html) {
    tip.hidden = true;
    return;
  }
  tip.innerHTML = html;
  tip.hidden = false;
  const x = Math.min(cx + 14, innerWidth - tip.offsetWidth - 8);
  const y = Math.min(cy + 14, innerHeight - tip.offsetHeight - 8);
  tip.style.transform = `translate(${x}px, ${y}px)`;
}

function plantTip(pl: Plant): string {
  return `<strong>${pl.name}</strong><span>${fuelIcon(pl.fuel, 13)} ${t(pl.fuel)} · ${pl.mw.toLocaleString()} MW</span>
    <span>${provinceName(pl.code)}${pl.owner ? ` · ${pl.owner}` : ''}</span>
    <span class="tip-now">${plantsFile.profiles[pl.code]?.[pl.fuel]?.[state.month]?`~${Math.round(output(pl)).toLocaleString()} MW ${hourLabel(state.lang,state.hour)}`:(state.lang==='fr'?'Production indisponible':'Generation unavailable')}</span>`;
}

function sourceTip(s: Source): string {
  const basis = s.owned && s.mapped ? t('owned') : t('estimatedSource');
  return `<strong>${s.plant.name}</strong><span>${fuelIcon(s.plant.fuel, 13)} ${t(s.plant.fuel)} · ${basis} · ${fmtKm(s.km)}</span>
    <span>${s.plant.mw.toLocaleString()} MW${s.plant.owner ? ` · ${s.plant.owner}` : ''}</span>
    <span class="tip-now">${t('shareNow', { pct: pct(s.share), hour: hourLabel(state.lang, state.hour) })}</span>
    ${s.mapped ? '' : `<span>${t('notMapped')}</span>`}`;
}

function fsaFromInput(raw: string): Fsa | null {
  const code = raw.toUpperCase().replace(/\s+/g, '').slice(0, 3);
  const known = grid?.fsas.find((f) => f.code === code);
  if (known) return known;
  // Some rural areas have no address centre; the place grid still knows where they are.
  const spot = places?.centre(code);
  const place = spot ? placeAt(project(spot.lon, spot.lat)) : null;
  return spot && place ? { code, p: place.p, province: place.province, city: spot.city || place.city } : null;
}

let index: PlaceIndex | null = null;
/** Built when someone first types, and again once the detailed map has brought more towns. */
function placeIndex(): PlaceIndex {
  index ??= new PlaceIndex(shapes.map((s) => ({ code: s.province.code, name: s.province.name, nameFr: s.province.nameFr, p: [(s.bounds[0] + s.bounds[2]) / 2, (s.bounds[1] + s.bounds[3]) / 2] })), base, grid, (p) => shapeAtWorld(p)?.province.code ?? null);
  return index;
}
/** Offer matching towns and provinces under a search box as someone types. */
function suggest(input: HTMLInputElement) {
  const list = $('place-list');
  list.replaceChildren(...(/\d/.test(input.value) ? [] : placeIndex().find(input.value)).map((h) => { const o = document.createElement('option'); o.value = h.label; return o; }));
}
function search(raw: string) {
  const text = raw.trim(), code = text.toUpperCase().replace(/\s+/g, '').slice(0, 3), postal = POSTAL.test(text);
  const fsa = postal || /^[A-Z]\d[A-Z]$/i.test(text) ? fsaFromInput(code) : null;
  if (fsa) return startTrace(fsa);
  const hit = postal ? undefined : placeIndex().find(text, 1)[0];
  if (hit?.kind === 'province') {
    state.trace = null; state.event = null; state.message = null;
    state.view = 'outages'; state.selected = hit.province;
    flyTo(target()); writeUrl(); render(); panel.scrollTop = 0;
    return;
  }
  const near = hit && placeAt(hit.p);
  if (hit && near) { state.event = null; return startTrace({ ...near, province: hit.province, city: hit.label.replace(/, [A-Z]{2}$/, ''), away: Math.min(near.away ?? 0, 6) }); }
  if (hit) { state.message = t('townNoArea', { town: hit.label }); const r = 25 / EARTH_KM; flyTo(frame([hit.p[0] - r, hit.p[1] - r, hit.p[0] + r, hit.p[1] + r])); return render(); }
  state.trace = null;
  state.view = 'power';
  state.message = postal ? t('fsaNotFound', { fsa: code }) : t('fsaUnknown');
  $('status').textContent = state.message;
  flyTo(target());
  writeUrl();
  render();
}

let skipMapClick = false;
/** Fly in on a point of the map: a group too wide for its own frame still splits. */
function zoomBy(factor: number, wx: number, wy: number) {
  const scale = Math.min(homeView.scale * 280, state.transform.scale * factor), [cx, cy] = middle();
  flyTo({ scale, x: cx - wx * scale, y: cy - wy * scale });
}
function zoomMap(factor:number,cx:number,cy:number) {
  if(!Number.isFinite(factor)||factor<=0)return;
  const before=state.transform;
  const scale=Math.min(homeView.scale*280,Math.max(homeView.scale*.65,before.scale*factor));
  const k=scale/before.scale;
  flight=null;state.transform={scale,x:cx-(cx-before.x)*k,y:cy-(cy-before.y)*k};request();
}
function mapNavigation(){
 const pts=new Map<number,{x:number;y:number}>();
 let dragged=false;
 $('map-zoom-in').onclick=()=>{const [x,y]=middle();zoomMap(1.5,x,y)};
 $('map-zoom-out').onclick=()=>{const [x,y]=middle();zoomMap(1/1.5,x,y)};
 $('map-reset').onclick=()=>flyTo(target());
 canvas.addEventListener('wheel',e=>{e.preventDefault();zoomMap(Math.exp(-Math.max(-200,Math.min(200,e.deltaY))*.003),e.clientX,e.clientY)},{passive:false});
 canvas.addEventListener('pointerdown',e=>{
  if(e.button!==0&&e.pointerType==='mouse')return;
  if(!pts.size){dragged=false;skipMapClick=false}
  pts.set(e.pointerId,{x:e.clientX,y:e.clientY});if(pts.size>1)dragged=true;
  canvas.setPointerCapture(e.pointerId);
 });
 canvas.addEventListener('pointermove',e=>{
  const old=pts.get(e.pointerId);if(!old)return;
  const dx=e.clientX-old.x,dy=e.clientY-old.y;
  if(!dragged&&Math.hypot(dx,dy)<5)return;
  const other=[...pts.entries()].find(([id])=>id!==e.pointerId)?.[1];
  flight=null;dragged=true;skipMapClick=true;
  if(other){
   const previous=Math.hypot(old.x-other.x,old.y-other.y),next=Math.hypot(e.clientX-other.x,e.clientY-other.y);
   if(previous>5)zoomMap(next/previous,(other.x+old.x)/2,(other.y+old.y)/2);
   state.transform.x+=dx/2;state.transform.y+=dy/2;
  }else{state.transform.x+=dx;state.transform.y+=dy}
  pts.set(e.pointerId,{x:e.clientX,y:e.clientY});canvas.style.cursor='grabbing';placeTip(null,0,0);request();
 });
 const end=(e:PointerEvent)=>{pts.delete(e.pointerId);if(!pts.size){skipMapClick=dragged;canvas.style.cursor='';if(dragged)setTimeout(()=>{skipMapClick=false},350)}};
 canvas.addEventListener('pointerup',end);canvas.addEventListener('pointercancel',end);
}

function wire() {
  mapNavigation();
  canvas.addEventListener('pointermove', (e) => {
    if (skipMapClick) return;
    const { clientX: cx, clientY: cy } = e;
    const group = groupAt(cx, cy);
    if (group) {
      placeTip(groupTip(group), cx, cy);
      canvas.style.cursor = 'zoom-in';
      return;
    }
    const ev = eventAt(cx, cy);
    if (ev) {
      placeTip(eventTip(ev), cx, cy);
      canvas.style.cursor = 'pointer';
      return;
    }
    const inLayer = layerTip(cx, cy);
    if (inLayer) {
      placeTip(inLayer, cx, cy);
      canvas.style.cursor = 'zoom-in';
      return;
    }
    if (state.trace) {
      const s = sourceAt(cx, cy);
      if (s !== state.focus) {
        state.focus = s;
        request();
      }
      placeTip(s ? sourceTip(s) : null, cx, cy);
      canvas.style.cursor = s || shapeAt(cx, cy) ? 'pointer' : '';
      return;
    }
    const shape = shapeAt(cx, cy);
    const code = shape?.province.code ?? null;
    if (state.view === 'power' || state.view === 'outages') {
      const fsa = shape ? placeAt(toWorld(cx, cy)) : null;
      placeTip(fsa ? `<span>${t('traceHint', { fsa: `<strong>${fsa.code}</strong>`, city: fsa.city || provinceName(fsa.province) })}</span>` : null, cx, cy);
      canvas.style.cursor = fsa ? 'pointer' : '';
      return;
    }
    const pl = plantAt(cx, cy),remote=remoteAt(cx,cy);
    placeTip(pl ? plantTip(pl) : remote?remoteTip(remote):null, cx, cy);
    canvas.style.cursor = pl || remote || code ? 'pointer' : '';
    if (code !== state.hovered) {
      state.hovered = code;
      request();
    }
  });
  canvas.addEventListener('pointerleave', () => {
    state.hovered = null;
    state.focus = null;
    placeTip(null, 0, 0);
    request();
  });
  canvas.addEventListener('click', (e) => {
    if (skipMapClick) return;
    const { clientX: cx, clientY: cy } = e;
    const shape = shapeAt(cx, cy);
    const code = shape?.province.code ?? null;
    const group = groupAt(cx, cy);
    if (group) return openGroup(group);
    const ev = eventAt(cx, cy);
    if (ev) return openEvent(ev);
    if (layerClick(cx, cy)) return;
    if (state.event) return; // a detail is open: clicks elsewhere on the map do nothing
    if (state.view === 'power' || state.view === 'outages' || state.trace) {
      // Anywhere on land: find the postal area there and trace its power.
      if (!shape) return;
      const fsa = placeAt(toWorld(cx, cy));
      if (fsa) startTrace(fsa);
      placeTip(null, 0, 0);
      return;
    }
    const remote=remoteAt(cx,cy);if(remote&&!plantAt(cx,cy)){placeTip(remoteTip(remote),cx,cy);return}
    state.selected = code === state.selected ? null : code;
    state.scope = state.selected ? 'provinces' : state.scope;
    state.message = null;
    flyTo(target());
    writeUrl();
    render();
  });

  panel.addEventListener('submit', (e) => {
    if ((e.target as HTMLElement).id === 'home-form') {
      e.preventDefault();
      search($<HTMLInputElement>('home-input').value);
      return;
    }
    if ((e.target as HTMLElement).id !== 'check-form') return;
    e.preventDefault();
    checkPostal($<HTMLInputElement>('check-input').value);
  });

  $('views').addEventListener('click', (e) => {
    const view = (e.target as HTMLElement).closest<HTMLButtonElement>('button')?.dataset.view as View | undefined;
    if (!view) return;
    const leaving = state.view === 'outages' || state.view === 'power';
    if (view !== 'outages') leaveHistory();
    if (view === 'plants' || view === 'prices') closeWeather();
    state.event = null;
    state.check = null;
    checkedAt = null;
    state.view = view;
    state.message = null;
    if (leaving) state.selected = null; // a province picked in the outage chart, not in Plants or Prices
    state.trace = null;
    state.focus = null;
    $<HTMLInputElement>('place').value = '';
    flyTo(target());
    writeUrl();
    render();
  });

  document.querySelector('.wordmark')!.addEventListener('click', (e) => {
    e.preventDefault();
    leaveHistory();
    closeWeather();
    state.view = 'power';
    state.selected = null;
    state.scope = 'canada';
    clearTrace();
  });

  panel.addEventListener('click', (e) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>('[data-event]');
    if (item && live) {
      const [kind, i] = item.dataset.event!.split(':');
      const ev = eventList(kind)[Number(i)];
      if (ev) openEvent(ev);
      return;
    }
    const el = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!el) return;
    if (el.id === 'back') return clearTrace();
    if (el.id === 'sheet-handle') return; // handled by the drag code
    if (el.id === 'home-locate') return locate();
    if (el.id === 'share-link') { shareCurrent(el); return; }
    if (el.id === 'open-weather') { const w = $('weather-toggle'); if (w.getAttribute('aria-pressed') !== 'true') w.click(); return; }
    if (el.dataset.openPlace) { const f = placeFrom(el.dataset.openPlace); if (f) startTrace(f); return; }
    if (el.dataset.forgetPlace) { dropPlace(el.dataset.forgetPlace); if (savedPlace() === el.dataset.forgetPlace) rememberPlace(null); keepScroll(render); return; }
    if (el.id === 'keep-place' && state.trace) {
      const { fsa } = state.trace, at = placeText(fsa);
      if (keptPlaces().some((k) => k.at === at)) dropPlace(at); else keepPlace({ at, label: placeName(fsa) });
      keepScroll(render);
      return;
    }
    if (el.dataset.radius) { radius = Number(el.dataset.radius); try { localStorage.setItem('cpm-radius', String(radius)); } catch { /* storage blocked */ } keepScroll(render); return; }
    if (el.dataset.kwh) { monthly = Number(el.dataset.kwh); try { localStorage.setItem('cpm-kwh', String(monthly)); } catch { /* storage blocked */ } keepScroll(render); return; }
    if (el.id === 'back-event') return closeEvent();
    if (el.dataset.sort) { state.sort = el.dataset.sort as Sort; shownItems = 8; writeUrl(); keepScroll(render); return; }
    if (el.dataset.range) { range = Number(el.dataset.range); keepScroll(render); return; }
    if (el.id === 'more-items') { shownItems += 20; keepScroll(render); return; }
    if (el.id === 'clear-filters' || el.id === 'all-provinces') { if (el.id === 'clear-filters') state.filter = { ...NO_FILTER }; state.selected = null; shownItems = 8; flyTo(target()); writeUrl(); if (el.id === 'clear-filters') keepScroll(render); else { render(); panel.scrollTop = 0; } return; }
    if (el.dataset.zoomRegion) { const g = regions(narrow(live?.outages ?? [])).find((x) => x.id === el.dataset.zoomRegion); if (g) openGroup({ members: g.members, x: 0, y: 0, customers: g.customers }); return; }
    if (el.dataset.bars) { barMode = el.dataset.bars as typeof barMode; keepScroll(render); return; }
    if (el.dataset.layer) { openLayer(el.dataset.layer); return; }
    if (el.dataset.province) {
      state.view = 'outages'; state.selected = el.dataset.province; state.coverage = false; shownItems = 8;
      flyTo(target()); writeUrl(); render(); panel.scrollTop = 0;
      return;
    }
    if (el.dataset.coverage) {
      const toggled = el.dataset.coverage === 'toggle';
      state.coverage = toggled ? !state.coverage : true;
      state.view = 'outages';
      if (!toggled) { state.selected = null; flyTo(target()); }
      writeUrl();
      if (toggled) keepScroll(render); else { render(); document.getElementById('coverage')?.scrollIntoView({ block: 'start' }); }
      return;
    }
    if (el.id === 'check-here') return checkHere();
    if (el.id === 'trace-event' && state.event) {
      const place = placeAt(state.event.p);
      state.event = null;
      state.check = null;
      checkedAt = null;
      if (place) startTrace(place);
      return;
    }
    if (el.dataset.scope) {
      state.scope = el.dataset.scope as 'canada' | 'provinces';
      if (state.scope === 'canada') state.selected = null;
      flyTo(target());
    } else if (el.dataset.mode) {
      state.priceMode = el.dataset.mode as PriceMode;
    } else if (el.id === 'sites') {
      state.allSites = !state.allSites;
    } else if (el.dataset.goto) {
      if (el.dataset.goto === 'plants') closeWeather();
      state.view = el.dataset.goto as View;
      flyTo(target());
    } else if (el.id === 'play') {
      return togglePlay();
    } else return;
    writeUrl();
    render();
  });

  // Hovering a plant in the list highlights its route.
  panel.addEventListener('pointerover', (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('[data-source]');
    const s = li && state.trace ? state.trace.sources[Number(li.dataset.source)] ?? null : null;
    if (s !== state.focus) {
      state.focus = s;
      request();
    }
  });

  // Remember which groups and boxes are open, so a refresh doesn't fold them.
  panel.addEventListener('toggle', (e) => {
    const d = e.target as HTMLDetailsElement;
    if (d.dataset.region) { if (d.open) openRegions.add(d.dataset.region); else openRegions.delete(d.dataset.region); }
    if (d.id === 'filters') filtersOpen = d.open;
  }, true);
  const historyDot = (e: MouseEvent) => {
    const svg = (e.target as Element).closest<SVGSVGElement>('svg.history');
    if (!svg) return null;
    const box = svg.getBoundingClientRect(), at = ((e.clientX - box.left) / box.width) * 420;
    const dots = JSON.parse(svg.dataset.readings!) as [number, number, number, number][];
    return { svg, dot: dots.reduce((a, b) => (Math.abs(b[0] - at) < Math.abs(a[0] - at) ? b : a)) };
  };
  panel.addEventListener('pointermove', (e) => {
    const hit = historyDot(e), out = document.getElementById('history-value');
    if (!hit || !out) return;
    hit.svg.querySelector('.trend-cursor')!.setAttribute('x1', String(hit.dot[0])); hit.svg.querySelector('.trend-cursor')!.setAttribute('x2', String(hit.dot[0]));
    out.textContent = `${moment(hit.dot[2])}: ${t('customers', { n: fmtNumber(hit.dot[3]) })}. ${t('historyOpen')}`;
  });
  panel.addEventListener('click', (e) => { const hit = historyDot(e); if (hit) void openShot(hit.dot[1]); });
  const bar = $('timebar');
  bar.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!b) return;
    if (b.dataset.modeChoice) return setMode(b.dataset.modeChoice as Mode);
    if (b.id === 'history-play') { if (!state.replay) return; if (!state.replay.playing && state.replay.index >= shots().length - 1) void openShot(0).then(() => playHistory(true)); else playHistory(!state.replay.playing); }
    if (b.id === 'history-back' || b.id === 'history-next') { playHistory(false); void openShot(state.replay!.index + (b.id === 'history-next' ? 1 : -1)); }
    if (b.id === 'sim-play') togglePlay();
  });
  $('history-at').addEventListener('input', (e) => { const i = Number((e.target as HTMLInputElement).value); playHistory(false); void openShot(i); });
  $('sim-hour').addEventListener('input', (e) => { const h = Number((e.target as HTMLInputElement).value); stopPlaying(); setHour(h); });
  $('panel-toggle').addEventListener('click', () => {
    const hidden = document.body.classList.toggle('panel-hidden');
    $('panel-toggle').setAttribute('aria-expanded', String(!hidden));
    renderTimebar();
    refit();
  });

  panel.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.id === 'notify-on') { void setNotify(el.checked); return; }
    if (el.dataset.filter) {
      const key = el.dataset.filter;
      if (key === 'province') { state.selected = el.value || null; flyTo(target()); }
      else if (key === 'min') state.filter.min = Number(el.value);
      else if (key === 'utility' || key === 'cause') state.filter[key] = el.value;
      else state.filter.duration = el.value as Filter['duration'];
      shownItems = 8; writeUrl(); keepScroll(render);
      return;
    }
    if (el.id !== 'date' || !el.value) return;
    const [, m, d] = el.value.split('-').map(Number);
    state.month = m - 1;
    state.day = d;
    if (state.trace) {
      // A new month changes every plant's output: pick the sources again, keep the view.
      const startedAt = state.trace.startedAt;
      state.trace = { ...computeTrace(state.trace.fsa), startedAt };
    }
    writeUrl();
    render();
  });

  // Point at the two-day line to read a value.
  panel.addEventListener('pointermove', (e) => {
    const svg = (e.target as Element).closest<SVGSVGElement>('svg.trend'), out = document.getElementById('trend-value');
    if (!svg || !out) return;
    const box = svg.getBoundingClientRect(), at = ((e.clientX - box.left) / box.width) * 420;
    const points = JSON.parse(svg.dataset.points!) as [number, string, number][];
    const p = points.reduce((a, b) => (Math.abs(b[0] - at) < Math.abs(a[0] - at) ? b : a));
    svg.querySelector('.trend-cursor')!.setAttribute('x1', String(p[0]));
    svg.querySelector('.trend-cursor')!.setAttribute('x2', String(p[0]));
    out.textContent = `${new Date(p[1]).toLocaleString(locale(), { weekday: 'short', hour: 'numeric', minute: '2-digit' })}: ${t('customers', { n: fmtNumber(p[2]) })}`;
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
  document.addEventListener('input', (e) => { const el = e.target as HTMLInputElement; if (el.id === 'place' || el.id === 'home-input') suggest(el); });
  $('theme').addEventListener('click', () => {
    setTheme(!theme.dark);
    landKey = bordersKey = layerKey = '';
    hatch = null;
    levelFills.clear();
    fieldCache.clear();
    writeUrl();
    render();
  });
  $('lang').addEventListener('click', () => {
    state.lang = state.lang === 'en' ? 'fr' : 'en';
    state.message = null;
    writeUrl();
    render();
  });
  addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input,button,select,textarea,a')) return;
    if (e.key === 'ArrowRight') setHour(state.hour + 1);
    if (e.key === 'ArrowLeft') setHour(state.hour - 1);
    if (e.key === 'Escape' && state.event) closeEvent();
    else if (e.key === 'Escape' && state.trace) clearTrace();
  });
  addEventListener('resize', fit);
  watchDensity();
  wireChrome();
}

/** Phone header menus and the bottom sheet's handle. */
function wireChrome() {
  const top = document.querySelector<HTMLElement>('.top')!;
  const menu = $('menu-toggle'), find = $('search-toggle');
  const setOpen = (cls: string, button: HTMLElement, open: boolean) => { top.classList.toggle(cls, open); button.setAttribute('aria-expanded', String(open)); };
  menu.addEventListener('click', () => setOpen('menu-open', menu, !top.classList.contains('menu-open')));
  find.addEventListener('click', () => {
    const open = !top.classList.contains('search-open');
    setOpen('search-open', find, open);
    if (open) $<HTMLInputElement>('place').focus();
  });
  document.addEventListener('click', (e) => {
    if (!top.contains(e.target as Node)) setOpen('menu-open', menu, false);
  });
  $('site-nav').addEventListener('click', () => setOpen('menu-open', menu, false));
  $('place-form').addEventListener('submit', () => { if (!isWide()) setOpen('search-open', find, false); });

  // Drag or tap the handle: three resting heights.
  let drag: { y: number; h: number; moved: boolean } | null = null;
  panel.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).id !== 'sheet-handle' || isWide()) return;
    drag = { y: e.clientY, h: panel.getBoundingClientRect().height, moved: false };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    panel.style.transition = 'none';
  });
  panel.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = e.clientY - drag.y;
    if (Math.abs(dy) > 4) drag.moved = true;
    if (drag.moved) panel.style.height = `${Math.max(120, Math.min(innerHeight - toolbarBottom(), drag.h - dy))}px`;
  });
  const end = (e: PointerEvent) => {
    if (!drag) return;
    const h = drag.moved ? drag.h - (e.clientY - drag.y) : null;
    panel.style.height = '';
    panel.style.transition = '';
    const order: Sheet[] = ['min', 'mid', 'max'];
    let next: Sheet;
    if (h === null) next = order[(order.indexOf(sheet()) + 1) % 3];
    else {
      const heights: Record<Sheet, number> = { min: 176, mid: innerHeight * 0.46, max: innerHeight - toolbarBottom() };
      next = order.reduce((a, b) => (Math.abs(heights[b] - h) < Math.abs(heights[a] - h) ? b : a));
    }
    drag = null;
    setSheet(next);
  };
  panel.addEventListener('pointerup', end);
  panel.addEventListener('pointercancel', end);
}

initTheme();
async function main() {
  panel.innerHTML = `<p class="subline">${t('loading')}</p>`;
  try {
    manifest = await loadManifest();
    const [p, pr, g] = await Promise.all([
      load<PlantsFile>(`heat/${manifest.heat.plants}`),
      load<PricesFile>(`heat/${manifest.heat.prices}`),
      manifest.grid ? load<GridFile>(`grid/${manifest.grid}`) : Promise.resolve(null),
    ]);
    plantsFile = p;
    pricesFile = pr;
    if (g) grid = new Grid(g);
  } catch (error) {
    panel.innerHTML = `<p class="subline">${(error as Error).message}</p>`;
    return;
  }
  buildShapes(manifest.provinces);
  buildPlants();
  wire();
  initWeather(request, () => { renderTimebar(); writeUrl(); });
  if (!document.body.dataset.sheet) document.body.dataset.sheet = 'mid';
  initLocalConditions();
  onLocalConditions(() => { if (!state.event && (state.trace || state.view === 'power')) render(); });
  initLayers(request, (lon, lat) => { const [x,y] = project(lon,lat); const r=20/EARTH_KM; flyTo(frame([x-r,y-r,x+r,y+r])); }, (west, south, east, north) => {
    const at = [project(west, south), project(west, north), project(east, south), project(east, north)], xs = at.map((p) => p[0]), ys = at.map((p) => p[1]);
    const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], pad = Math.max(x1 - x0, y1 - y0) * 0.2;
    const box = frame([x0 - pad, y0 - pad, x1 + pad, y1 + pad], 20);
    if (box.scale < state.transform.scale * 1.3) return zoomBy(2.2, (x0 + x1) / 2, (y0 + y1) / 2);
    flyTo(box);
  });
  const toolbar = document.querySelector<HTMLElement>('.top')!;
  const toolbarSize = () => document.documentElement.style.setProperty('--toolbar-bottom', `${Math.ceil(toolbar.getBoundingClientRect().bottom + 4)}px`);
  new ResizeObserver(toolbarSize).observe(toolbar);
  toolbarSize();
  const at = params.get('at');
  const fsa = at ? fsaFromInput(at) : null;
  if (params.get('valid')) wantForecast(Date.parse(params.get('valid')!));
  fit();
  openCamera(params.get('map'));
  render();
  let barHeight = $('timebar').offsetHeight;
  new ResizeObserver(() => {
    const h = $('timebar').offsetHeight;
    document.documentElement.style.setProperty('--timebar-h', `${h}px`);
    if (Math.abs(h - barHeight) > 4) { barHeight = h; if (!cameraText()) refit(); else homeView = frame(countryBox()); }
  }).observe($('timebar'));
  if (params.get('mode') === 'forecast' && !params.get('weather')) { openForecast(); render(); }
  if (params.get('mode') === 'historical') void loadShots().then((l) => openShot(params.get('t') ? nearest(Date.parse(params.get('t')!)) : l.length - 1)).catch(() => { historyFailed = true; renderTimebar(); });
  refreshLive();
  setInterval(refreshLive, LIVE_MS);
  // Phones pause timers in the background: catch up when the page is looked at again.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshLive(); });
  refreshFeeds();
  setInterval(refreshFeeds, 10 * 60000);
  // The detailed map and the place lookup aren't needed for the first paint.
  const extras = Promise.all([
    manifest.base ? load<BaseFile>(`base/${manifest.base}`).then((f) => { base = new Base(f); layerKey = ''; index = null; request(); }) : null,
    manifest.places ? load<PlacesFile>(`base/${manifest.places}`).then((f) => { places = new Places(f); }) : null,
  ]).catch(() => null);
  void extras.then(() => { if (live && !state.trace) keepScroll(render); }); // towns can be named now
  const point = at?.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
  if (point) {
    // A shared link to a clicked point: lat,lon.
    await extras;
    const p = project(Number(point[2]), Number(point[1]));
    const place = placeAt(p);
    if (place) startTrace(place);
  } else if (fsa) startTrace(fsa); // arrive at the whole country, then fly to the place
  if (at && params.get('map')) { openCamera(params.get('map')); writeUrl(); }
}

main();
