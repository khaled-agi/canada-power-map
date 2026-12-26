// Images from Environment Canada's GeoMet, laid onto the map's own projection. GeoMet draws them
// in latitude and longitude; here each is cut into a fine mesh and placed piece by piece.
import { project, unproject } from './projection';

export type Transform = { scale: number; x: number; y: number };
type P = [number, number];
export interface Box { west: number; east: number; south: number; north: number }
export interface Picture { canvas: HTMLCanvasElement; x0: number; y0: number; x1: number; y1: number }

const endpoint = 'https://geo.weather.gc.ca/geomet';
export const CANADA: Box = { west: -142, east: -52, south: 40, north: 84 };
const NX = 24, NY = 12;
export const query = (params: Record<string, string>) => `${endpoint}?${new URLSearchParams({ service: 'WMS', version: '1.3.0', ...params })}`;
export const legendUrl = (layer: string, fr: boolean) => query({ request: 'GetLegendGraphic', format: 'image/png', layer, sld_version: '1.1.0', lang: fr ? 'fr' : 'en' });

/** The area to ask for: all of Canada far out; closer in, what is on screen and a margin, so the
 *  image is as sharp as the data. Edges are rounded so small moves reuse the same image. */
export function viewBox(tr: Transform): Box {
  let west = 180, east = -180, south = 90, north = -90;
  for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
    const [lon, lat] = unproject((innerWidth * i / 8 - tr.x) / tr.scale, (innerHeight * j / 8 - tr.y) / tr.scale);
    west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat);
  }
  if (!(east - west < 42) || north - south > 30) return CANADA;
  const step = 2 ** Math.floor(Math.log2(Math.max(0.5, east - west) / 3)), pad = (east - west) * 0.1;
  const down = (v: number) => Math.floor(v / step) * step, up = (v: number) => Math.ceil(v / step) * step;
  return { west: Math.max(-180, down(west - pad)), east: Math.min(-40, up(east + pad)), south: Math.max(38, down(south - pad)), north: Math.min(89, up(north + pad)) };
}
export const boxKey = (b: Box) => [b.west, b.south, b.east, b.north].join(',');

function triangle(ctx: CanvasRenderingContext2D, img: ImageBitmap, s: P[], d: P[]) {
  const [a, b, c] = s, [u, v, w] = d, det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
  if (!det) return;
  const A = ((v[0] - u[0]) * (c[1] - a[1]) - (w[0] - u[0]) * (b[1] - a[1])) / det, C = ((w[0] - u[0]) * (b[0] - a[0]) - (v[0] - u[0]) * (c[0] - a[0])) / det;
  const B = ((v[1] - u[1]) * (c[1] - a[1]) - (w[1] - u[1]) * (b[1] - a[1])) / det, D = ((w[1] - u[1]) * (b[0] - a[0]) - (v[1] - u[1]) * (c[0] - a[0])) / det;
  // Each piece reaches slightly past its edges, so no hairline shows between neighbours.
  const mx = (u[0] + v[0] + w[0]) / 3, my = (u[1] + v[1] + w[1]) / 3, grow = ([x, y]: P): P => { const l = Math.hypot(x - mx, y - my) || 1; return [x + (x - mx) / l * 0.7, y + (y - my) / l * 0.7]; };
  ctx.save(); ctx.beginPath(); ctx.moveTo(...grow(u)); ctx.lineTo(...grow(v)); ctx.lineTo(...grow(w)); ctx.closePath(); ctx.clip();
  ctx.setTransform(A, B, C, D, u[0] - A * a[0] - C * a[1], u[1] - B * a[0] - D * a[1]); ctx.drawImage(img, 0, 0); ctx.restore();
}

function place(img: ImageBitmap, box: Box): Picture {
  const nodes: P[] = [];
  for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) nodes.push(project(box.west + (box.east - box.west) * i / NX, box.north - (box.north - box.south) * j / NY));
  const xs = nodes.map((p) => p[0]), ys = nodes.map((p) => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const scale = 1400 / Math.max(x1 - x0, y1 - y0), canvas = document.createElement('canvas');
  canvas.width = Math.ceil((x1 - x0) * scale); canvas.height = Math.ceil((y1 - y0) * scale);
  const ctx = canvas.getContext('2d')!, to = (i: number): P => [(nodes[i][0] - x0) * scale, (nodes[i][1] - y0) * scale], w = img.width / NX, h = img.height / NY;
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const n = j * (NX + 1) + i, a: P = [i * w, j * h], b: P = [(i + 1) * w, j * h], c: P = [i * w, (j + 1) * h], d: P = [(i + 1) * w, (j + 1) * h];
    triangle(ctx, img, [a, b, c], [to(n), to(n + 1), to(n + NX + 1)]);
    triangle(ctx, img, [b, d, c], [to(n + 1), to(n + NX + 2), to(n + NX + 1)]);
  }
  return { canvas, x0, y0, x1, y1 };
}

/** Kept while recent, so playing a loop twice asks for nothing twice. */
const kept = new Map<string, Promise<Picture>>();
const KEEP = 60;
export function picture(layer: string, time: string, box: Box, run = ''): Promise<Picture> {
  const key = `${layer}|${time}|${run}|${boxKey(box)}`, old = kept.get(key);
  if (old) { kept.delete(key); kept.set(key, old); return old; }
  const width = 1024, height = Math.round(Math.min(1024, Math.max(300, box === CANADA ? 512 : width * (box.north - box.south) / ((box.east - box.west) * Math.cos((box.south + box.north) * Math.PI / 360)))));
  const job = (async () => {
    const r = await fetch(query({ request: 'GetMap', layers: layer, styles: '', crs: 'EPSG:4326', bbox: [box.south, box.west, box.north, box.east].join(','), width: String(width), height: String(height), format: 'image/png', transparent: 'true', time, ...(run ? { DIM_REFERENCE_TIME: run } : {}) }), { signal: AbortSignal.timeout(20000) });
    // GeoMet reports problems as XML with a normal reply code.
    if (!r.ok || !r.headers.get('content-type')?.includes('image/')) throw Error('no image');
    const bitmap = await createImageBitmap(await r.blob());
    try { return place(bitmap, box); } finally { bitmap.close(); }
  })();
  kept.set(key, job);
  job.catch(() => kept.delete(key));
  if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  return job;
}
export function drawPicture(ctx: CanvasRenderingContext2D, p: Picture, tr: Transform, alpha: number) {
  ctx.save(); ctx.globalAlpha = alpha;
  ctx.drawImage(p.canvas, p.x0 * tr.scale + tr.x, p.y0 * tr.scale + tr.y, (p.x1 - p.x0) * tr.scale, (p.y1 - p.y0) * tr.scale);
  ctx.restore();
}
