// Local conditions for one place: the nearest city forecast and any ECCC warning covering it.
// Reads the same resilience feed as the weather and layer overlays; never invents a value.
import { layerHealth, SOURCES, statusOf, type Health, type Status } from './freshness';
import { loadResilience } from './resilience-feed';

type Frame = { time?: string; temp?: number | null; condition?: string; conditionFr?: string; wind?: number | null; gust?: number | null; pop?: number | null };
type City = { lon: number; lat: number; name: string; nameFr?: string; current?: Frame; hours?: Frame[] };
type Warning = { properties?: Record<string, unknown>; geometry?: { type: string; coordinates: any } };

const FRESH_MS = 3 * 3600000;
let cities: City[] = [];
let warnings: Warning[] = [];
let weatherHealth: Health | null = null;
let warningsHealth: Health | null = null;
let ready = false;
const listeners: (() => void)[] = [];

export function onLocalConditions(fn: () => void) { listeners.push(fn); }
export const localReady = () => ready;

async function refresh() {
  try {
    const feed = await loadResilience();
    const w = feed.layers.weather, a = feed.layers.warnings;
    // The last good rows are kept when a read fails, with their age.
    cities = Array.isArray(w?.rows) ? w.rows : [];
    weatherHealth = layerHealth(w);
    warnings = Array.isArray(a?.rows) ? a.rows : [];
    warningsHealth = layerHealth(a);
  } catch {
    // Keep what was loaded before: it ages, and says so.
  }
  ready = true;
  listeners.forEach((fn) => fn());
}

export function initLocalConditions() {
  refresh();
  setInterval(refresh, 15 * 60000);
}

export const weatherStatus = (): Status => statusOf(SOURCES.weather, weatherHealth);
export const warningsStatus = (): Status => statusOf(SOURCES.warnings, warningsHealth);
const fresh = (s: Status) => s === 'live' || s === 'delayed';

/** Great-circle distance in km. */
function km(lon1: number, lat1: number, lon2: number, lat2: number) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

export interface LocalWeather {
  city: string;
  km: number;
  temp: number | null;
  condition: string;
  wind: number | null;
  gust: number | null;
  low12: number | null;
  gust12: number | null;
  /** The most notable condition coming in the next 12 hours, if any. */
  ahead: string;
  status: Status;
  health: Health | null;
}

/** The nearest city with a current or forecast reading, within maxKm. */
export function weatherAt(lon: number, lat: number, fr: boolean, maxKm = 80): LocalWeather | null {
  if (weatherStatus() === 'unavailable') return null;
  let best: City | null = null, d = Infinity;
  for (const c of cities) {
    const k = km(lon, lat, c.lon, c.lat);
    if (k < d) { d = k; best = c; }
  }
  if (!best || d > maxKm) return null;
  const now = Date.now();
  const hours = (best.hours ?? []).filter((f) => { const t = Date.parse(f.time ?? ''); return t >= now - 3600000 && t <= now + 12 * 3600000; });
  const cur = best.current && best.current.temp != null && Math.abs(now - Date.parse(best.current.time ?? '')) < FRESH_MS ? best.current : hours[0];
  if (!cur) return null;
  const temps = hours.map((f) => f.temp).filter((v): v is number => v != null);
  const gusts = hours.map((f) => f.gust ?? f.wind).filter((v): v is number => v != null);
  const text = (f: Frame) => (fr && f.conditionFr) || f.condition || '';
  const notable = hours.find((f) => /snow|flurr|blizzard|freezing|ice pellet|rain|shower|thunder|smoke/i.test(f.condition ?? ''));
  return {
    city: (fr && best.nameFr) || best.name,
    km: d,
    temp: cur.temp ?? null,
    condition: text(cur),
    wind: cur.wind ?? null,
    gust: cur.gust ?? null,
    low12: temps.length ? Math.min(...temps) : null,
    gust12: gusts.length ? Math.max(...gusts) : null,
    ahead: notable && notable !== cur ? text(notable) : '',
    status: weatherStatus(),
    health: weatherHealth,
  };
}

function inRing(lon: number, lat: number, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function covers(g: Warning['geometry'], lon: number, lat: number) {
  if (!g) return false;
  const polys: number[][][][] = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  return polys.some((rings) => rings.length > 0 && inRing(lon, lat, rings[0]) && !rings.slice(1).some((h) => inRing(lon, lat, h)));
}

const ENDED = new Set(['ended', 'cancelled', 'canceled']);
const expired = (w: Warning) => { if (ENDED.has(String(w.properties?.status_en ?? '').toLowerCase())) return true; const e = Date.parse(String(w.properties?.expiration_datetime ?? '')); return Number.isFinite(e) && e < Date.now(); };

export interface LocalWarning { name: string; area: string; expires: string }

/** Environment and Climate Change Canada alerts whose area contains the point. Null when none is
 *  known but the feed isn't current: that isn't the same as no alert. */
export function warningsAt(lon: number, lat: number, fr: boolean): LocalWarning[] | null {
  const seen = new Set<string>();
  const out: LocalWarning[] = [];
  for (const w of warnings) {
    if (expired(w) || !covers(w.geometry, lon, lat)) continue;
    const p = w.properties ?? {};
    const name = String(p[fr ? 'alert_name_fr' : 'alert_name_en'] ?? '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, area: String(p[fr ? 'feature_name_fr' : 'feature_name_en'] ?? ''), expires: String(p.expiration_datetime ?? '') });
  }
  return out.length || fresh(warningsStatus()) ? out : null;
}

/** Number of distinct active alert areas across Canada, or null when the feed is stale. */
export function warningsCount(): number | null {
  if (!fresh(warningsStatus())) return null;
  return warnings.filter((w) => !expired(w)).length;
}
