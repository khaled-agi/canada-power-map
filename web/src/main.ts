import '@fontsource/newsreader/400.css';
import '@fontsource/newsreader/500.css';
import './styles.css';
import { decodeRing, loadManifest, type Province } from './data';
import { project } from './projection';
import { text, type Key, type Lang } from './strings';

type View = 'power' | 'plants' | 'prices';

interface Shape {
  province: Province;
  path: Path2D;
  /** Projected bounds, for a cheap test before isPointInPath. */
  bounds: [number, number, number, number];
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('map');
const ctx = canvas.getContext('2d')!;
const hit = new OffscreenCanvas(1, 1).getContext('2d')!;

const state = {
  lang: (new URLSearchParams(location.search).get('lang') === 'fr' ? 'fr' : 'en') as Lang,
  view: viewFromUrl(),
  shapes: [] as Shape[],
  hovered: null as string | null,
  selected: new URLSearchParams(location.search).get('in')?.toUpperCase() ?? null,
  message: null as string | null,
  transform: { scale: 1, x: 0, y: 0 },
};

const t = (key: Key, vars?: Record<string, string>) => text(state.lang, key, vars);

function viewFromUrl(): View {
  const heat = new URLSearchParams(location.search).get('heat');
  if (heat === 'plants') return 'plants';
  if (heat === 'prices' || heat === 'delivery' || heat === 'retail') return 'prices';
  return 'power';
}

function writeUrl() {
  const params = new URLSearchParams();
  if (state.view !== 'power') params.set('heat', state.view);
  if (state.selected) params.set('in', state.selected.toLowerCase());
  if (state.lang === 'fr') params.set('lang', 'fr');
  const query = params.toString();
  history.replaceState(null, '', query ? `?${query}` : location.pathname);
}

// --- Map ---------------------------------------------------------------------------------

function buildShapes(provinces: Province[]): Shape[] {
  return provinces.map((province) => {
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
    return { province, path, bounds: [x0, y0, x1, y1] };
  });
}

/** Fit all shapes into the part of the canvas the panel doesn't cover. */
function fit() {
  const dpr = devicePixelRatio || 1;
  const { innerWidth: w, innerHeight: h } = window;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;

  const wide = w >= 980;
  const left = wide ? 600 : 16;
  const top = wide ? 90 : 80;
  const bottom = wide ? 40 : h * 0.42;
  const [x0, y0, x1, y1] = state.shapes.reduce(
    ([a, b, c, d], { bounds: [e, f, g, k] }) => [Math.min(a, e), Math.min(b, f), Math.max(c, g), Math.max(d, k)],
    [Infinity, Infinity, -Infinity, -Infinity],
  );
  const scale = Math.min((w - left - 32) / (x1 - x0), (h - top - bottom) / (y1 - y0));
  state.transform = {
    scale,
    x: left + (w - left - 32 - (x1 - x0) * scale) / 2 - x0 * scale,
    y: top + (h - top - bottom - (y1 - y0) * scale) / 2 - y0 * scale,
  };
  draw();
}

function draw() {
  const dpr = devicePixelRatio || 1;
  const { scale, x, y } = state.transform;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale * dpr, 0, 0, scale * dpr, x * dpr, y * dpr);
  ctx.lineJoin = 'round';
  ctx.lineWidth = 0.9 / scale;

  for (const { province, path } of state.shapes) {
    const active = province.code === state.selected || province.code === state.hovered;
    ctx.fillStyle = fillFor(active);
    ctx.fill(path, 'evenodd');
    ctx.strokeStyle = active ? '#221f1a' : 'rgba(34, 31, 26, 0.45)';
    ctx.stroke(path);
  }
}

// Placeholder fills until real data arrives: warm, quiet tones that echo the model site.
function fillFor(active: boolean): string {
  if (state.view === 'prices') return active ? '#c9714f' : '#e8b48f';
  if (state.view === 'plants') return active ? '#8fa9c4' : '#cfdbe3';
  return active ? '#e6dccb' : '#ece6da';
}

function shapeAt(clientX: number, clientY: number): Shape | null {
  const { scale, x, y } = state.transform;
  const px = (clientX - x) / scale;
  const py = (clientY - y) / scale;
  for (const shape of state.shapes) {
    const [x0, y0, x1, y1] = shape.bounds;
    if (px < x0 || px > x1 || py < y0 || py > y1) continue;
    if (hit.isPointInPath(shape.path, px, py, 'evenodd')) return shape;
  }
  return null;
}

// --- Panel -------------------------------------------------------------------------------

function provinceName(p: Province) {
  return state.lang === 'fr' ? p.nameFr : p.name;
}

function render() {
  document.documentElement.lang = state.lang;
  document.querySelectorAll<HTMLElement>('[data-text]').forEach((el) => {
    el.textContent = t(el.dataset.text as Key);
  });
  $('lang').textContent = t('switchLang');
  $<HTMLInputElement>('place').setAttribute('aria-label', t('placeLabel'));
  document.querySelectorAll<HTMLButtonElement>('#views button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.view === state.view));
  });

  const selected = state.shapes.find((s) => s.province.code === state.selected)?.province;
  const kicker = $('kicker');
  const headline = $('headline');
  const subline = $('subline');
  const note = $('note');

  if (selected) {
    kicker.textContent = `${t('operator')} · ${selected.operator}`;
    headline.textContent = provinceName(selected);
  } else {
    kicker.textContent = '';
    headline.textContent = state.view === 'power' ? t('homeHeadline') : t(state.view);
  }
  subline.textContent =
    state.view === 'plants' ? t('plantsSubline') : state.view === 'prices' ? t('pricesSubline') : t('homeSubline');
  note.textContent = state.message ?? (state.view === 'power' && !selected ? t('homeNote') : t('comingSoon'));
  draw();
}

// --- Postal codes ------------------------------------------------------------------------

/** Province or territory from a postal code's first letter (and, for X, its FSA). */
function provinceForFsa(fsa: string): string | null {
  const first = fsa[0];
  if (first === 'X') return ['X0A', 'X0B', 'X0C'].includes(fsa) ? 'NU' : 'NT';
  const byLetter: Record<string, string> = {
    A: 'NL', B: 'NS', C: 'PE', E: 'NB', G: 'QC', H: 'QC', J: 'QC', K: 'ON', L: 'ON', M: 'ON',
    N: 'ON', P: 'ON', R: 'MB', S: 'SK', T: 'AB', V: 'BC', Y: 'YT',
  };
  return byLetter[first] ?? null;
}

function search(raw: string) {
  const fsa = raw.toUpperCase().replace(/\s+/g, '').slice(0, 3);
  const code = /^[ABCEGHJ-NPRSTVXY]\d[A-Z]$/.test(fsa) ? provinceForFsa(fsa) : null;
  const province = state.shapes.find((s) => s.province.code === code)?.province;
  if (!province) {
    state.message = t('fsaUnknown');
  } else {
    state.selected = province.code;
    state.message = t('fsaFound', { fsa, province: provinceName(province) });
  }
  $('status').textContent = state.message;
  writeUrl();
  render();
}

// --- Wiring ------------------------------------------------------------------------------

function wire() {
  canvas.addEventListener('pointermove', (e) => {
    const code = shapeAt(e.clientX, e.clientY)?.province.code ?? null;
    canvas.style.cursor = code ? 'pointer' : '';
    if (code !== state.hovered) {
      state.hovered = code;
      draw();
    }
  });
  canvas.addEventListener('pointerleave', () => {
    state.hovered = null;
    draw();
  });
  canvas.addEventListener('click', (e) => {
    const code = shapeAt(e.clientX, e.clientY)?.province.code ?? null;
    state.selected = code === state.selected ? null : code;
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
  window.addEventListener('resize', fit);
}

async function main() {
  $('headline').textContent = t('loading');
  try {
    const manifest = await loadManifest();
    state.shapes = buildShapes(manifest.provinces);
  } catch (error) {
    $('headline').textContent = String((error as Error).message);
    return;
  }
  wire();
  fit();
  render();
}

main();
