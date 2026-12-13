// Smooth colour fields for the national maps.
// Points are dropped onto a coarse grid with weights and per-channel values, blurred with a
// Gaussian, then divided by the blurred weight, so each cell holds a weighted average of the
// points around it. Opacity fades where there are few points nearby.

export interface FieldPoint {
  x: number; // grid coordinates
  y: number;
  weight: number;
  values: number[]; // one per channel
  region?: number; // for per-region blurs
}

export interface Field {
  width: number;
  height: number;
  density: Float32Array;
  channels: Float32Array[]; // weighted averages, already divided by density
}

function kernel(sigma: number): Float32Array {
  const radius = Math.ceil(3 * sigma);
  const k = new Float32Array(2 * radius + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) sum += k[i + radius] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

function blur(src: Float32Array, w: number, h: number, k: Float32Array): Float32Array {
  const r = (k.length - 1) / 2;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const v = src[row + x];
      if (!v) continue;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      for (let xx = x0; xx <= x1; xx++) tmp[row + xx] += v * k[xx - x + r];
    }
  }
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      const v = tmp[y * w + x];
      if (!v) continue;
      for (let yy = y0; yy <= y1; yy++) out[yy * w + x] += v * k[yy - y + r];
    }
  }
  return out;
}

function splat(points: FieldPoint[], w: number, h: number, nChannels: number, sigma: number): Field {
  const density = new Float32Array(w * h);
  const sums = Array.from({ length: nChannels }, () => new Float32Array(w * h));
  for (const p of points) {
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    if (x < 0 || y < 0 || x >= w || y >= h || p.weight <= 0) continue;
    const i = y * w + x;
    density[i] += p.weight;
    p.values.forEach((v, c) => (sums[c][i] += p.weight * v));
  }
  const k = kernel(sigma);
  const d = blur(density, w, h, k);
  const channels = sums.map((s) => {
    const b = blur(s, w, h, k);
    for (let i = 0; i < b.length; i++) b[i] = d[i] > 1e-9 ? b[i] / d[i] : 0;
    return b;
  });
  return { width: w, height: h, density: d, channels };
}

/** One blur across the whole country. */
export function globalField(points: FieldPoint[], w: number, h: number, nChannels: number, sigma: number): Field {
  return splat(points, w, h, nChannels, sigma);
}

/**
 * A separate blur inside each region (province), so values don't leak across borders.
 * Cells outside every region take the country-wide blur, which keeps coastlines filled.
 */
export function regionalField(
  points: FieldPoint[],
  regionOf: Uint8Array,
  w: number,
  h: number,
  nChannels: number,
  sigma: number,
): Field {
  const all = splat(points, w, h, nChannels, sigma * 2);
  const regions = new Set(points.map((p) => p.region ?? 0));
  for (const r of regions) {
    const part = splat(points.filter((p) => p.region === r), w, h, nChannels, sigma);
    // Spread each region's average everywhere in it, then let local points pull it around.
    const inRegion = points.filter((p) => p.region === r);
    const totalW = inRegion.reduce((s, p) => s + p.weight, 0);
    const mean = Array.from({ length: nChannels }, (_, c) => inRegion.reduce((s, p) => s + p.weight * p.values[c], 0) / totalW);
    const peak = Math.max(...part.density);
    for (let i = 0; i < regionOf.length; i++) {
      if (regionOf[i] !== r) continue;
      const t = Math.min(1, part.density[i] / (peak * 0.35));
      all.density[i] = Math.max(all.density[i], 1);
      for (let c = 0; c < nChannels; c++) all.channels[c][i] = mean[c] * (1 - t) + part.channels[c][i] * t;
    }
  }
  return all;
}
