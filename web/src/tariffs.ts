// Published residential charges, for the yearly cost of a home (pipeline/tariffs.json).
import file from '../../pipeline/tariffs.json';
export interface Tariff { city: string; province: string; utility: string; from: string; fixed: number; variable: number; energy: [number | null, number][]; rebate: number; how: { en: string; fr: string }; source: string }
export const TARIFFS = file.tariffs as unknown as Tariff[];
/** Dollars for a 30-day month, before sales tax. */
export function monthly(t: Tariff, kwh: number): number {
  let cost = t.fixed + kwh * t.variable, done = 0;
  for (const [limit, price] of t.energy) {
    const used = Math.max(0, Math.min(kwh, limit ?? Infinity) - done);
    cost += used * price;
    done += used;
  }
  return cost * (1 - t.rebate);
}
