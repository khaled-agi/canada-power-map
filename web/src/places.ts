// Finding a province, town or postal area by what someone types.
import { UTILITIES } from './coverage';
import type { Base } from './base';
import type { Grid } from './grid';
import { project } from './projection';

export interface Hit { label: string; kind: 'province' | 'town'; province: string; p: [number, number]; weight: number }
export const POSTAL = /^[ABCEGHJ-NPRSTVXY]\d[A-Z](\s*\d[A-Z]\d)?$/i;
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[-.'’]/g, ' ').replace(/\bsaint\b/g, 'st').replace(/\bsainte\b/g, 'ste').replace(/\s+/g, ' ').trim();

export class PlaceIndex {
  private list: { hit: Hit; key: string }[] = [];

  /** Towns come from the base map (with population), from postal areas, and from the list of
   *  utilities; the first that names a town in a province wins its position. */
  constructor(provinces: { code: string; name: string; nameFr: string; p: [number, number] }[], base: Base | null, grid: Grid | null, provinceOf: (p: [number, number]) => string | null) {
    const seen = new Map<string, Hit>();
    const add = (name: string, province: string | null, p: [number, number], weight: number) => {
      if (!name || !province) return;
      const key = plain(name), id = `${key}|${province}`, old = seen.get(id);
      if (old) { old.weight = Math.max(old.weight, weight); return; }
      const hit: Hit = { label: `${name}, ${province}`, kind: 'town', province, p, weight };
      seen.set(id, hit);
      this.list.push({ hit, key });
    };
    for (const { code, name, nameFr, p } of provinces) for (const key of new Set([plain(name), plain(nameFr), code.toLowerCase()])) this.list.push({ key, hit: { label: key === plain(nameFr) && key !== plain(name) ? nameFr : name, kind: 'province', province: code, p, weight: 1e9 } });
    for (const c of base?.cities ?? []) add(c.name, provinceOf(c.p), c.p, c.pop);
    const areas = new Map<string, { city: string; province: string; x: number; y: number; n: number }>();
    for (const f of grid?.fsas ?? []) {
      const id = `${f.city}|${f.province}`, a = areas.get(id) ?? { city: f.city, province: f.province, x: 0, y: 0, n: 0 };
      a.x += f.p[0]; a.y += f.p[1]; a.n++;
      areas.set(id, a);
    }
    for (const a of areas.values()) add(a.city, a.province, [a.x / a.n, a.y / a.n], a.n * 8000);
    for (const u of UTILITIES) for (const [name, lon, lat] of u.towns) add(name, u.province, project(lon, lat), 1000);
  }

  /** Best matches first: whole name, then its start, then the start of a later word. */
  find(text: string, limit = 7): Hit[] {
    const [name, where] = text.split(',').map(plain);
    if (!name || name.length < 2) return [];
    const scored: { hit: Hit; score: number }[] = [];
    for (const { hit, key } of this.list) {
      if (where && hit.kind === 'town' && !hit.province.toLowerCase().startsWith(where)) continue;
      const score = key === name ? 3 : key.startsWith(name) ? 2 : key.includes(` ${name}`) ? 1 : 0;
      if (score) scored.push({ hit, score });
    }
    const out: Hit[] = [];
    for (const { hit } of scored.sort((a, b) => b.score - a.score || b.hit.weight - a.hit.weight)) {
      if (!out.some((o) => o.label === hit.label || (o.kind === 'province' && hit.kind === 'province' && o.province === hit.province))) out.push(hit);
      if (out.length >= limit) break;
    }
    return out;
  }
}
