// 24-hour charts drawn as SVG strings: stacked output by fuel, and a price line.

import { FUEL_COLOR, rgb, type Fuel } from './fuels';

const W = 375;
const H = 118;
const PAD_R = 36; // room for the y-axis labels on the right
const X_LABELS = ['12 AM', '6 AM', 'Noon', '6 PM', '12 AM'];

const x = (h: number) => (h / 23) * (W - PAD_R);

/** Smooth path through points with a Catmull–Rom spline. */
function smooth(pts: [number, number][]): string {
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

function niceStep(max: number): number {
  const raw = max / 2;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * mag;
}

function frame(inner: string, yTicks: [number, string][], hour: number, unit: string, bubble?: string, bubbleY?: number) {
  const cursorX = x(hour);
  const grid = [6, 12, 18].map((h) => `<line class="ch-grid" x1="${x(h)}" x2="${x(h)}" y1="0" y2="${H}"/>`).join('');
  const ticks = yTicks
    .map(([y, label]) => `<line class="ch-tick" x1="0" x2="${W - PAD_R}" y1="${y}" y2="${y}"/><text class="ch-y" x="${W - PAD_R + 8}" y="${y + 4}">${label}</text>`)
    .join('');
  const labels = X_LABELS.map((l, i) => `<text class="ch-x" x="${(i / 4) * (W - PAD_R)}" y="${H + 20}" text-anchor="${i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}">${l}</text>`).join('');
  const bubbleSvg =
    bubble && bubbleY !== undefined
      ? `<g class="ch-bubble" transform="translate(${Math.min(Math.max(cursorX, 22), W - PAD_R - 22)},${bubbleY})"><rect x="-22" y="-11" width="44" height="22" rx="11"/><text y="4.5" text-anchor="middle">${bubble}</text></g>`
      : '';
  return `<svg class="chart" viewBox="-2 -12 ${W + 4} ${H + 36}" role="img">
    ${inner}${grid}${ticks}
    <line class="ch-axis" x1="0" x2="${W - PAD_R}" y1="${H}" y2="${H}"/>
    <line class="ch-cursor" x1="${cursorX}" x2="${cursorX}" y1="-6" y2="${H}"/>
    <path class="ch-cursor-head" d="M${cursorX - 4},-10h8l-4,5z"/>
    ${bubbleSvg}${labels}
    <text class="ch-unit" x="${W - PAD_R + 8}" y="${H + 20}">${unit}</text>
    <rect class="ch-hit" x="0" y="-12" width="${W - PAD_R}" height="${H + 36}"/>
  </svg>`;
}

/** Stacked areas of average MW by fuel; optional price line (right axis, $/MWh). */
export function stackedChart(series: { fuel: Fuel; values: number[] }[], hour: number, price?: (number | null)[] | null): string {
  const totals = Array.from({ length: 24 }, (_, h) => series.reduce((s, f) => s + f.values[h], 0));
  const max = Math.max(...totals) * 1.08 || 1;
  const toGW = max >= 1000;
  const step = niceStep(toGW ? max / 1000 : max);
  const y = (v: number) => H - (v / max) * H;
  let base = new Array(24).fill(0);
  let areas = '';
  for (const s of series) {
    const top = base.map((b, h) => b + s.values[h]);
    const upper = top.map((v, h) => [x(h), y(v)] as [number, number]);
    const lower = base.map((v, h) => [x(h), y(v)] as [number, number]).reverse();
    const path = smooth(upper) + 'L' + smooth(lower).slice(1) + 'Z';
    areas += `<path d="${path}" fill="${rgb(FUEL_COLOR[s.fuel])}"/>`;
    base = top;
  }
  const yTicks: [number, string][] = [];
  for (let v = step; v * (toGW ? 1000 : 1) < max; v += step) yTicks.push([y(v * (toGW ? 1000 : 1)), String(Math.round(v * 10) / 10)]);

  let line = '';
  let bubble: string | undefined;
  let bubbleY: number | undefined;
  if (price && price.every((p) => p !== null)) {
    const pmax = Math.max(...(price as number[])) * 1.25;
    const py = (v: number) => H - (v / pmax) * H * 0.9 - H * 0.05;
    const pts = (price as number[]).map((p, h) => [x(h), py(p)] as [number, number]);
    line = `<path class="ch-price-halo" d="${smooth(pts)}"/><path class="ch-price" d="${smooth(pts)}"/>`;
    bubble = `$${Math.round(price[hour] as number)}`;
    bubbleY = py(price[hour] as number);
  }
  return frame(areas + line, yTicks, hour, toGW ? 'GW' : 'MW', bubble, bubbleY);
}

/** A single price line ($/MWh) with a soft fill beneath it. */
export function priceChart(price: number[], hour: number): string {
  const max = Math.max(...price, 50) * 1.2;
  const y = (v: number) => H - (v / max) * H;
  const pts = price.map((p, h) => [x(h), y(p)] as [number, number]);
  const line = smooth(pts);
  const fill = `${line}L${x(23)},${H}L0,${H}Z`;
  const step = niceStep(max);
  const yTicks: [number, string][] = [];
  for (let v = step; v < max; v += step) yTicks.push([y(v), `$${v}`]);
  const inner = `<defs><linearGradient id="pg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="rgb(215 125 83)" stop-opacity=".55"/><stop offset="1" stop-color="rgb(243 204 161)" stop-opacity=".35"/></linearGradient></defs><path d="${fill}" fill="url(#pg)"/><path class="ch-price" d="${line}"/>`;
  return frame(inner, yTicks, hour, '', `$${Math.round(price[hour])}`, y(price[hour]));
}

/** Donut of shares, with the largest slice's fuel icon in the middle. */
export function pie(slices: { fuel: Fuel; value: number }[], center = ''): string {
  const total = slices.reduce((s, x) => s + x.value, 0) || 1;
  const R = 44, r = 27, C = 50;
  let angle = -Math.PI / 2;
  const paths = slices
    .filter((s) => s.value > 0)
    .map((s) => {
      const sweep = (s.value / total) * Math.PI * 2;
      if (sweep >= Math.PI * 2 - 1e-6) {
        return `<path d="M${C},${C - R}A${R},${R} 0 1 1 ${C - 0.01},${C - R}L${C - 0.01},${C - r}A${r},${r} 0 1 0 ${C},${C - r}Z" fill="${rgb(FUEL_COLOR[s.fuel])}"/>`;
      }
      const a0 = angle, a1 = angle + sweep;
      angle = a1;
      const large = sweep > Math.PI ? 1 : 0;
      const p = (rad: number, a: number) => `${(C + rad * Math.cos(a)).toFixed(2)},${(C + rad * Math.sin(a)).toFixed(2)}`;
      return `<path d="M${p(R, a0)}A${R},${R} 0 ${large} 1 ${p(R, a1)}L${p(r, a1)}A${r},${r} 0 ${large} 0 ${p(r, a0)}Z" fill="${rgb(FUEL_COLOR[s.fuel])}" stroke="var(--paper)" stroke-width="1.2"/>`;
    })
    .join('');
  return `<svg class="pie" viewBox="0 0 100 100" role="img">${paths}<g transform="translate(${C - 11} ${C - 11}) scale(1.375)">${center}</g></svg>`;
}
