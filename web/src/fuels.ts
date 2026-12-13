// Fuel colours (matched to the reference site's palette) and small line icons.

export const FUELS = ['solar', 'wind', 'biomass', 'hydro', 'nuclear', 'naturalGas', 'coal', 'other'] as const;
export type Fuel = (typeof FUELS)[number];

export const FUEL_COLOR: Record<Fuel, [number, number, number]> = {
  solar: [201, 154, 40],
  wind: [72, 150, 146],
  biomass: [128, 150, 88],
  hydro: [70, 122, 178],
  nuclear: [150, 118, 178],
  naturalGas: [196, 132, 72],
  coal: [110, 106, 102],
  other: [164, 136, 108],
};

/** Order in the panel's fuel grid, as on the reference site: biggest sources first. */
export const GRID_ORDER: Fuel[] = ['hydro', 'nuclear', 'naturalGas', 'wind', 'solar', 'coal', 'biomass', 'other'];

export const rgb = ([r, g, b]: readonly number[], a = 1) => (a === 1 ? `rgb(${r} ${g} ${b})` : `rgb(${r} ${g} ${b} / ${a})`);

// 16×16 line icons, stroked in the fuel's colour.
const ICON: Record<Fuel, string> = {
  solar:
    '<circle cx="8" cy="8" r="2.8"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>',
  wind: '<path d="M8 7.5V15M6.5 15h3M8 7.5 8.6 1.6M8 7.5l5.2 2.6M8 7.5l-5.4 2.3"/><circle cx="8" cy="7.5" r=".9"/>',
  biomass: '<path d="M3 13c0-6 4-9.5 10-10-0.5 6-4 10-10 10Z"/><path d="M3 13 9 7"/>',
  hydro: '<path d="M1.5 5c1.6-1.3 3.2-1.3 4.8 0s3.2 1.3 4.8 0 2.9-1.3 3.4-.6M1.5 9c1.6-1.3 3.2-1.3 4.8 0s3.2 1.3 4.8 0 2.9-1.3 3.4-.6M1.5 13c1.6-1.3 3.2-1.3 4.8 0s3.2 1.3 4.8 0 2.9-1.3 3.4-.6"/>',
  nuclear:
    '<circle cx="8" cy="8" r="1.2"/><ellipse cx="8" cy="8" rx="6.5" ry="2.6"/><ellipse cx="8" cy="8" rx="6.5" ry="2.6" transform="rotate(60 8 8)"/><ellipse cx="8" cy="8" rx="6.5" ry="2.6" transform="rotate(-60 8 8)"/>',
  naturalGas: '<path d="M8 14.5c-2.8 0-4.5-1.9-4.5-4.4 0-2.8 2.6-4.3 3-8.1 2.2 1.4 3 3.3 2.7 5.3.8-.4 1.3-1.2 1.4-2.1 1.3 1.3 1.9 3 1.9 4.6 0 2.7-1.8 4.7-4.5 4.7Z"/><path d="M8 14.5c-1.2 0-2-.8-2-1.9 0-1.4 1.3-2 1.7-3.4 1.3 1 2.3 2 2.3 3.4 0 1.1-.8 1.9-2 1.9Z"/>',
  coal: '<path d="M1.5 14.5h13M2.5 14.5V8l3.5 2V8l3.5 2V3.5h2.5v11"/><path d="M12 3.5c0-1 .8-2 2-2"/>',
  other: '<rect x="4" y="2" width="8" height="12.5" rx="1.2"/><path d="M4 6h8M4 10.5h8"/>',
};

export function fuelIcon(fuel: Fuel, size = 16) {
  return `<svg class="fuel-icon" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="${rgb(FUEL_COLOR[fuel])}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[fuel]}</svg>`;
}

/** Warm price ramp ($/MWh) matched to the reference site: cream through brick to near-black red. */
export const PRICE_RAMP: [number, [number, number, number]][] = [
  [0, [247, 234, 212]],
  [20, [243, 204, 161]],
  [40, [235, 165, 113]],
  [70, [215, 125, 83]],
  [100, [190, 92, 66]],
  [150, [157, 62, 54]],
  [200, [122, 42, 47]],
  [300, [73, 24, 35]],
];

export function priceColor(value: number): [number, number, number] {
  const ramp = PRICE_RAMP;
  if (value <= ramp[0][0]) return ramp[0][1];
  for (let i = 1; i < ramp.length; i++) {
    const [v1, c1] = ramp[i];
    if (value <= v1) {
      const [v0, c0] = ramp[i - 1];
      const t = (value - v0) / (v1 - v0);
      return [0, 1, 2].map((k) => Math.round(c0[k] + (c1[k] - c0[k]) * t)) as [number, number, number];
    }
  }
  return ramp[ramp.length - 1][1];
}
