// The weather panel. Three kinds of information, always named apart: what stations and radar
// measured, the city forecasts issued for those stations, and maps from computer models.
import { chip, layerHealth, SOURCES, statusOf, timesText, type Health, type Status } from './freshness';
import { choose, drawForecast, forecastState, forecastStatus, forecastView, initForecast, modelOf, offered, play, setOffers, setOpacity, step, want, type Field } from './forecast';
import { isLayerOn, setLayer } from './layers';
import { project } from './projection';
import { drawRadar, enableRadar, initRadar, RADAR, radarState, radarView, setRadarOpacity } from './radar';
import { loadResilience } from './resilience-feed';
import { legendUrl, type Transform } from './wms';

type Frame = { time?: string; temp?: number | null; condition?: string; conditionFr?: string; wind?: number | null; gust?: number | null; dir?: number; pop?: number | null };
type Place = { lon: number; lat: number; name: string; nameFr: string; time: string; current: Frame; hours: Frame[] };
type Station = 'conditions' | 'temp' | 'wind' | 'gust';
const FIELDS: Field[] = ['temp', 'wind', 'gust', 'precip', 'type', 'snow', 'freezing'];
type Mode = Station | 'radar' | `map-${Field}`;
const MODES: Mode[] = ['conditions', 'temp', 'wind', 'gust', 'radar', ...FIELDS.map((f) => `map-${f}` as Mode)];

let places: Place[] = [], health: Health | null = null, tried = false;
let enabled = false, hour = 0, mode: Mode = 'conditions', withOutages = true;
let callback = () => {}, changed = () => {};
const el = (id: string) => document.getElementById(id)!;
const isFr = () => document.documentElement.lang === 'fr';
const t = (en: string, fr: string) => (isFr() ? fr : en);
const lang = () => (isFr() ? 'fr' : 'en');
const stationStatus = (): Status => (places.length ? statusOf(SOURCES.weather, health) : 'unavailable');
const current = () => ['live', 'delayed'].includes(stationStatus());
const fieldOf = (m: Mode) => (m.startsWith('map-') ? (m.slice(4) as Field) : null);

export const weatherMoving = () => enabled && mode === 'conditions' && current();
/** Whether outages are drawn over the weather. They always are when the panel is closed. */
export const outagesShown = () => !enabled || withOutages;
/** What the panel is showing: nothing, measurements for now, or something still to come. */
export const weatherMode = (): 'off' | 'now' | 'forecast' => (!enabled ? 'off' : fieldOf(mode) || (mode !== 'radar' && hour > 0) ? 'forecast' : 'now');
export const forecastTime = () => (!enabled ? 0 : fieldOf(mode) ? forecastState().time : mode !== 'radar' && hour ? Math.round((Date.now() + hour * 3600000) / 3600000) * 3600000 : 0);
export const wantForecast = want;
export function closeWeather() { if (enabled) open(false); }
export function openForecast() { if (!fieldOf(mode)) mode = FIELDS.map((f) => `map-${f}` as Mode).find((m) => offered(fieldOf(m)!)) ?? 'map-temp'; open(true); }
export function weatherView(tr: Transform) { forecastView(tr); radarView(tr); }

const clock = (at: number) => new Date(at).toLocaleString(isFr() ? 'fr-CA' : 'en-CA', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
function ahead(at: number) {
  const h = Math.round((at - Date.now()) / 3600000);
  return h <= 0 ? t('this hour', 'cette heure') : t(`in ${h} h`, `dans ${h} h`);
}

const SCALES: Record<Station, [string, string, string][]> = {
  conditions: [['#86b6d9', 'Snow', 'Neige'], ['#298a9e', 'Rain', 'Pluie'], ['#9468b6', 'Ice', 'Verglas'], ['#8b796c', 'Smoke', 'Fumée'], ['#b67a3c', 'Strong wind', 'Vent fort'], ['#4565b2', 'Extreme cold', 'Froid extrême']],
  temp: [['#4e69af', '≤ −25°', '≤ −25°'], ['#729bc9', '−24 to −10°', '−24 à −10°'], ['#5f8f7c', '−9 to 0°', '−9 à 0°'], ['#b97a35', '1 to 15°', '1 à 15°'], ['#b95b40', '> 15°', '> 15°']],
  wind: [['#64807f', '0–29 km/h', '0–29 km/h'], ['#a67c35', '30–54', '30–54'], ['#b26947', '55–69', '55–69'], ['#954d61', '70+', '70+']],
  gust: [['#64807f', '0–29 km/h', '0–29 km/h'], ['#a67c35', '30–54', '30–54'], ['#b26947', '55–69', '55–69'], ['#954d61', '70+', '70+']],
};
const colour = (kind: Station, v: number) => {
  const s = SCALES[kind], limits = kind === 'temp' ? [-25, -10, 0, 15] : [29, 54, 69], i = limits.findIndex((x) => v <= x);
  return s[i < 0 ? s.length - 1 : i][0];
};

function showLegend(kind: Station | null, layer: string | null) {
  const box = el('weather-legend');
  if (kind) {
    box.replaceChildren(...SCALES[kind].map(([c, en, fr]) => { const a = document.createElement('span'), dot = document.createElement('i'); dot.style.background = c; a.append(dot, document.createTextNode(t(en, fr))); return a; }));
    return;
  }
  const src: string = layer ? legendUrl(layer, isFr()) : '';
  if (!src) { box.replaceChildren(); return; }
  if (box.querySelector('img')?.getAttribute('src') === src) return;
  // The official colour scale, straight from the same service as the map.
  const img = document.createElement('img');
  img.src = src; img.alt = t('Official colour scale from Environment Canada', 'Échelle de couleurs officielle d’Environnement Canada');
  img.onerror = () => { const a = document.createElement('a'); a.href = src; a.target = '_blank'; a.rel = 'noopener'; a.textContent = t('Open the colour scale', 'Ouvrir l’échelle de couleurs'); box.replaceChildren(a); };
  box.replaceChildren(img);
}

const MODEL: Record<string, [string, string]> = { RDPS: ['Regional model (RDPS)', 'Modèle régional (SRPD)'], HRDPS: ['High-resolution model (HRDPS)', 'Modèle à haute résolution (SHRPD)'], GDPS: ['Global model (GDPS)', 'Modèle mondial (SGPD)'], '': ['Computer model', 'Modèle informatique'] };
function update() {
  document.body.classList.toggle('weather-open', enabled);
  el('weather-key').hidden = !enabled;
  el('opacity-row').hidden = mode !== 'radar' && !fieldOf(mode);
  const name = document.querySelector<HTMLElement>(`[data-weather-mode="${mode}"] .weather-${lang()}`)?.textContent ?? '';
  el('weather-name').textContent = name;
  const status = el('weather-status'), field = fieldOf(mode), station = !field && mode !== 'radar';
  document.querySelectorAll<HTMLElement>('[data-weather-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.weatherMode === mode)));
  el('forecast-options').hidden = !station;
  el('radar-options').hidden = mode !== 'radar';
  el('model-options').hidden = !field;
  enableRadar(enabled && mode === 'radar');
  (el('with-warnings') as HTMLInputElement).checked = isLayerOn('warnings');
  (el('with-outages') as HTMLInputElement).checked = withOutages;
  for (const f of FIELDS) { const b = document.querySelector<HTMLButtonElement>(`[data-weather-mode="map-${f}"]`)!; b.disabled = tried && !offered(f); b.title = b.disabled ? t('Not offered by Environment Canada right now', 'Non offerte par Environnement Canada en ce moment') : ''; }

  if (!field) el('weather-model').textContent = mode === 'radar' ? t('Measured by radar, 1 km', 'Mesuré par radar, 1 km') : hour ? t('City forecasts', 'Prévisions locales') : t('Measured at stations', 'Mesuré aux stations');
  if (mode === 'radar') {
    const r = radarState(), slider = el('radar-frame') as HTMLInputElement, button = el('radar-play') as HTMLButtonElement;
    slider.max = String(Math.max(0, r.count - 1)); slider.value = String(r.selected); slider.disabled = r.count < 2;
    button.disabled = r.count < 2; button.textContent = r.playing ? 'Pause' : t('Play', 'Lecture'); button.setAttribute('aria-pressed', String(r.playing));
    el('radar-time').textContent = r.time ? t(`Measured ${clock(Date.parse(r.time))}`, `Mesuré ${clock(Date.parse(r.time))}`) : '—';
    status.innerHTML = r.busy && !r.count ? t('Loading radar…', 'Chargement du radar…') : !r.count ? `${chip('unavailable', lang())} ${t('Radar unavailable.', 'Radar indisponible.')}`
      : `${chip(r.stale ? 'stale' : 'live', lang())} ${t(`${r.count} images from the last hour or so`, `${r.count} images de la dernière heure environ`)}`;
    showLegend(null, RADAR);
  } else if (field) {
    const s = forecastState(), slider = el('model-hour') as HTMLInputElement, button = el('model-play') as HTMLButtonElement, now = forecastStatus();
    slider.max = String(Math.max(0, s.count - 1)); slider.value = String(s.at); slider.disabled = s.count < 2;
    slider.setAttribute('aria-valuetext', s.time ? `${clock(s.time)}, ${ahead(s.time)}` : '');
    button.disabled = s.count < 2; button.textContent = s.playing ? 'Pause' : t('Play', 'Lecture'); button.setAttribute('aria-pressed', String(s.playing));
    el('model-time').textContent = s.time ? `${t('Valid', 'Valide')} ${clock(s.time)} · ${ahead(s.time)}` : '—';
    const m = modelOf(s.offer?.layer ?? '');
    el('weather-model').textContent = s.offer ? `${t(...MODEL[m.model])}${m.grid ? t(`, ${m.grid} km grid`, `, grille de ${m.grid.replace('.', ',')} km`) : ''}` : '';
    status.innerHTML = !tried ? t('Loading…', 'Chargement…') : !s.offer || !s.count ? `${chip('unavailable', lang())} ${t('This map isn’t offered right now.', 'Cette carte n’est pas offerte en ce moment.')}`
      : s.failed ? `${chip('unavailable', lang())} ${t('Environment Canada didn’t send this image. Try another hour.', 'Environnement Canada n’a pas envoyé cette image. Essayez une autre heure.')}`
      : `${chip(now, lang())} ${t('Forecast, not measured.', 'Prévision, non mesurée.')} ${s.offer.run ? t(`Model run: ${clock(Date.parse(s.offer.run))}`, `Calcul : ${clock(Date.parse(s.offer.run))}`) : ''}${s.busy ? ` ${t('Loading…', 'Chargement…')}` : ''}`;
    showLegend(null, s.offer?.layer ?? null);
  } else {
    const now = stationStatus();
    el('weather-time').textContent = hour === 0 ? t('Measured now', 'Mesuré maintenant') : `${t('City forecast', 'Prévision locale')} · ${clock(Date.now() + hour * 3600000)}`;
    status.innerHTML = !tried ? t('Loading weather…', 'Chargement de la météo…') : `${chip(now, lang())} ${now === 'unavailable' ? t('No weather data can be read.', 'Aucune donnée météo lisible.') : timesText(health, lang()) + (now === 'stale' ? t(' · Forecasts issued before then; check Environment Canada.', ' · Prévisions émises avant ce moment; consultez Environnement Canada.') : '')}`;
    status.dataset.status = now;
    showLegend(mode as Station, null);
  }
  callback();
}

function setMode(next: Mode) {
  mode = next;
  const url = new URL(location.href);
  if (mode === 'conditions') url.searchParams.delete('weatherMode'); else url.searchParams.set('weatherMode', mode);
  history.replaceState(null, '', url);
  choose(enabled ? fieldOf(mode) : null);
  update();
}
function open(value: boolean) {
  enabled = value;
  el('weather-toggle').setAttribute('aria-pressed', String(enabled));
  el('weather-controls').hidden = !enabled;
  if (enabled) { el('layer-controls').hidden = true; el('layers-toggle').setAttribute('aria-expanded', 'false'); }
  const url = new URL(location.href);
  if (enabled) url.searchParams.set('weather', '1'); else { url.searchParams.delete('weather'); play(false); }
  history.replaceState(null, '', url);
  choose(enabled ? fieldOf(mode) : null);
  update();
}

export function initWeather(redraw: () => void, onChange: () => void) {
  callback = () => { redraw(); changed(); };
  try { const v = Number(localStorage.getItem('cpm-opacity')); if (v >= 0.2 && v <= 1) (el('weather-opacity') as HTMLInputElement).value = String(v * 100); } catch { /* storage blocked */ }
  const fade = () => { const v = Number((el('weather-opacity') as HTMLInputElement).value) / 100; setOpacity(v); setRadarOpacity(v); el('opacity-value').textContent = `${Math.round(v * 100)}${t('%', ' %')}`; try { localStorage.setItem('cpm-opacity', String(v)); } catch { /* storage blocked */ } };
  initRadar(redraw, () => { if (mode === 'radar') update(); });
  initForecast(redraw, () => { if (fieldOf(mode)) update(); });
  el('weather-toggle').onclick = () => open(!enabled || Boolean(el('weather-controls').hidden));
  el('weather-close').onclick = () => { open(false); el('weather-toggle').focus(); };
  el('layers-weather').onclick = () => open(true);
  (el('weather-opacity') as HTMLInputElement).oninput = fade; fade();
  el('weather-legend').onclick = () => el('weather-key').classList.toggle('large');
  document.querySelectorAll<HTMLButtonElement>('[data-weather-mode]').forEach((b) => { b.onclick = () => setMode(b.dataset.weatherMode as Mode); });
  (el('weather-hour') as HTMLInputElement).oninput = (e) => { hour = Number((e.target as HTMLInputElement).value); update(); };
  (el('model-hour') as HTMLInputElement).oninput = (e) => { const chosen = Number((e.target as HTMLInputElement).value); play(false); step(chosen); };
  el('model-play').onclick = () => play(!forecastState().playing);
  (el('with-warnings') as HTMLInputElement).onchange = (e) => { setLayer('warnings', (e.target as HTMLInputElement).checked); };
  (el('with-outages') as HTMLInputElement).onchange = (e) => { withOutages = (e.target as HTMLInputElement).checked; redraw(); };
  new MutationObserver(update).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  async function load() {
    try {
      const { layers } = await loadResilience();
      if (Array.isArray(layers.weather?.rows) && layers.weather.rows.length) { places = layers.weather.rows; health = layerHealth(layers.weather); }
      setOffers(layers.geomet);
    } catch { /* keep what was loaded before: its age shows */ }
    tried = true;
    choose(enabled ? fieldOf(mode) : null);
    update();
  }
  void load(); setInterval(load, 10 * 60000);
  const params = new URLSearchParams(location.search), asked = params.get('weatherMode') as Mode | null;
  if (asked && MODES.includes(asked)) mode = asked;
  if (params.get('weather') === '1') open(true); else update();
  changed = onChange;
}

function selected(p: Place): Frame | undefined {
  const target = Date.now() + hour * 3600000;
  if (hour === 0 && p.current?.temp != null && Math.abs(Date.now() - Date.parse(p.current.time || '')) < 3 * 3600000 && (p.current.condition || mode !== 'conditions')) return p.current;
  let best: Frame | undefined, d = Infinity;
  for (const f of p.hours || []) { const dist = Math.abs(Date.parse(f.time || '') - target); if (dist < d) { best = f; d = dist; } }
  return d <= 90 * 60000 ? best : undefined;
}

/** An arrow the way the wind is blowing, turned to this spot's own north on the map. */
function arrow(ctx: CanvasRenderingContext2D, p: Place, x: number, y: number, from: number, color: string) {
  const [ax, ay] = project(p.lon, p.lat), [bx, by] = project(p.lon, p.lat + 0.5), north = Math.atan2(by - ay, bx - ax), a = north + ((from + 180) * Math.PI) / 180;
  ctx.save(); ctx.translate(x, y); ctx.rotate(a); ctx.fillStyle = color; ctx.strokeStyle = '#f4f1e9'; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.moveTo(27, 0); ctx.lineTo(16, -6); ctx.lineTo(16, 6); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
}

export function drawWeather(ctx: CanvasRenderingContext2D, tr: Transform, time: number, reduced: boolean, land: () => OffscreenCanvas) {
  ctx.canvas.dataset.weatherLocations = '0';
  ctx.canvas.dataset.radarTimestamp = '';
  ctx.canvas.dataset.forecast = '';
  if (!enabled) return;
  if (mode === 'radar') { drawRadar(ctx, tr); return; }
  if (fieldOf(mode)) { drawForecast(ctx, tr, land()); return; }
  const now = stationStatus();
  if (now === 'unavailable') return;
  const kind = mode as Station, taken = new Set<string>(), spacing = kind === 'conditions' ? 47 : 58;
  ctx.save(); if (now === 'stale') ctx.globalAlpha = 0.5;
  places.forEach((p, i) => {
    const f = selected(p);
    if (!f) return;
    const [a, b] = project(p.lon, p.lat), x = a * tr.scale + tr.x, y = b * tr.scale + tr.y;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return;
    const cell = `${Math.floor(a * tr.scale / spacing)},${Math.floor(b * tr.scale / spacing)}`;
    if (taken.has(cell)) return;
    if (kind !== 'conditions') {
      const v = kind === 'temp' ? f.temp : kind === 'gust' ? f.gust : f.wind;
      if (v == null) return;
      taken.add(cell);
      const col = colour(kind, v);
      if (kind === 'wind' && f.dir != null) arrow(ctx, p, x, y, f.dir, col);
      ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill(); ctx.strokeStyle = '#f4f1e9'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.font = 'bold 11px system-ui'; ctx.textAlign = 'center'; ctx.fillStyle = '#fff'; ctx.fillText(Math.round(v) + (kind === 'temp' ? '°' : ''), x, y + 4);
      return;
    }
    taken.add(cell);
    const c = (f.condition || '').toLowerCase();
    const smoke = /smoke/.test(c), ice = /freezing rain|freezing drizzle|ice pellets/.test(c), snow = !ice && /snow|flurr|blizzard/.test(c), rain = !ice && !snow && /rain|shower|drizzle/.test(c), wind = (f.gust ?? f.wind ?? 0) >= 55, cold = (f.temp ?? 0) <= -25;
    if (ice || snow || rain || wind || cold || smoke) {
      const color = smoke ? '#8b796c' : ice ? '#8c65ad' : snow ? '#79a9cb' : rain ? '#298a9e' : wind ? '#b67a3c' : '#4565b2';
      const g = ctx.createRadialGradient(x, y, 1, x, y, 32); g.addColorStop(0, color + '66'); g.addColorStop(1, color + '00'); ctx.fillStyle = g; ctx.fillRect(x - 32, y - 32, 64, 64);
      if (ice || snow || rain) {
        ctx.fillStyle = ice ? '#9260bf' : snow ? '#ffffff' : '#277ca5'; ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 1.1;
        for (let j = 0; j < 8; j++) {
          const px = x - 19 + (j * 17 + i * 7) % 38, py = y - 18 + (j * 13 + (reduced || now === 'stale' ? 0 : time * (snow ? 0.009 : 0.027))) % 36;
          ctx.beginPath();
          if (snow || ice) { ctx.arc(px, py, snow ? 1.65 : 1.4, 0, Math.PI * 2); ctx.fill(); } else { ctx.moveTo(px, py); ctx.lineTo(px - 2, py + 6); ctx.stroke(); }
        }
      }
    }
    if (f.temp != null) { ctx.font = '11px system-ui'; ctx.textAlign = 'center'; ctx.lineWidth = 2.5; ctx.strokeStyle = '#f4f1e9'; ctx.strokeText(Math.round(f.temp) + '°', x, y + 3); ctx.fillStyle = ice ? '#6a3d8e' : '#354c64'; ctx.fillText(Math.round(f.temp) + '°', x, y + 3); }
  });
  ctx.canvas.dataset.weatherLocations = String(taken.size);
  ctx.restore();
}
