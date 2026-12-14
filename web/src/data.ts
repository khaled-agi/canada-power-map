// Loads the static JSON the pipeline writes to web/public/data/.
// Same conventions as the model site: one unhashed manifest (map.json) listing
// content-hashed files, integer coordinates in 1/1000 degree, delta-encoded.

export interface Province {
  code: string;
  name: string;
  nameFr: string;
  operator: string;
  box: [number, number, number, number];
  /** Each ring: [x0, y0, dx1, dy1, …] in 1/1000 degree. */
  rings: number[][];
}


export async function load<T>(name: string): Promise<T> {
  const url = `${import.meta.env.VITE_DATA_BASE ?? import.meta.env.BASE_URL}data/${name}.json`; // VITE_DATA_BASE: preview builds only
  const response = await fetch(url).catch(() => null);
  if (!response?.ok) throw new Error(`Could not load ${name} (HTTP ${response?.status ?? 0})`);
  return response.json() as Promise<T>;
}

export const loadManifest = () => load<Manifest>('map');

/** Expand one delta-encoded ring into [lon, lat] pairs in degrees. */
export function* decodeRing(ring: number[]): Generator<[number, number]> {
  let x = 0;
  let y = 0;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    x += ring[i];
    y += ring[i + 1];
    yield [x / 1000, y / 1000];
  }
}

export interface RemoteEnergy {name:string;code:string;lon:number;lat:number;power:string;provider:string;fossilKw:number|null;renewableKw:number|null;year:number}
/** heat/plants: individual plants plus independent NRCan community inventory. */
export interface PlantsFile {
  fuels: string[];
  months: string[];
  columns: string[];
  /** [name, province, fuel index, lon, lat, MW, share of its province's output for that fuel, owner] */
  rows: [string, string, number, number, number, number, number, string][];
  /** province → fuel → [12 calendar months][24 hours] average MW */
  profiles: Record<string, Record<string, number[][]>>;
  remote?: RemoteEnergy[];
  notes: Record<string, string>;
}

/** heat/prices: hourly wholesale where a market publishes it, and retail by city. */
export interface PricesFile {
  /** province → [12 calendar months][24 hours] $/MWh, null where not published */
  wholesale: Record<string, (number | null)[][]>;
  /** [city, province, lon, lat, ¢/kWh] */
  retail: [string, string, number, number, number][];
  notes: Record<string, string>;
}

export interface Manifest {
  notice: string;
  provinces: Province[];
  files: Record<string, string>;
  grids: Record<string, string>;
  /** The transmission grid file, grid/<stem>. */
  grid?: string;
  /** Detailed base map and click-to-place lookup, base/<stem>. */
  base?: string;
  places?: string;
  heat: { plants?: string; prices?: string };
  months: string[];
}
