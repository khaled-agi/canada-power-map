// Where an outage is, in words: the utility's own name for it, the town of its postal area, or the
// nearest town on the base map with the word "near".
import type { City, Places } from './base';
import { EARTH_KM } from './grid';
import type { GridEvent } from './live';

/** Rural postal areas are filed under the province's name, which says nothing about where. */
const vague = (city: string, province: { name: string; nameFr: string } | undefined) => !city || city === province?.name || city === province?.nameFr;

export function placeName(e: GridEvent, places: Places | null, cities: City[], province: { name: string; nameFr: string } | undefined, fr: boolean): string {
  if (e.place) return e.place;
  const near = places?.at(e.lon, e.lat, 12);
  if (near && !vague(near.city, province)) return near.city;
  let best: City | null = null, distance = 90 / EARTH_KM;
  for (const c of cities) {
    const d = Math.hypot(c.p[0] - e.p[0], c.p[1] - e.p[1]);
    if (d < distance) { distance = d; best = c; }
  }
  if (best) return distance * EARTH_KM < 8 ? best.name : `${fr ? 'près de' : 'near'} ${best.name}`;
  return `${e.lat.toFixed(2)}°, ${Math.abs(e.lon).toFixed(2)}° ${fr ? 'O' : 'W'}`;
}
