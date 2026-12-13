# How Headwatts is built

A study of [headwatts.rmcentush.com](https://headwatts.rmcentush.com/), the US site this project
takes as its model. Everything below was read from the live site's HTML, JS bundle, workers and
data files (studied December 2026). We reuse the *architecture and ideas*, not the author's code,
CSS or name: no license was published with the site.

## What the site does

Enter a ZIP code or a city and the site traces the power plants and lines behind that place's
electricity, hour by hour, for a *typical* day of the year (historical averages, not live data).

Three map views, toggled in the header:

| View | What it shows |
|---|---|
| **Power** (home page) | Animated pulses run along power lines; each takes the color of the nearest large plant. |
| **Plants** | A smooth color field of the fuel making the most power nearby, with dots for plants ≥ 10 MW. Panel: national fuel shares and a stacked 24-hour GW chart. |
| **Prices** | Wholesale (hourly), Delivery, or Retail (annual) price, colored by place. Panel: average, a 24-hour band of the middle 80% of local prices. |

Each heat view can be grouped **U.S. / States / ISOs**, and zoomed into one state or grid operator.

A **ZIP page** shows: the supplier and plan, the headline mix ("54% gas"), the top plants with
miles along the lines, a pie, the weather, the home's hourly use, a 24-hour stacked chart with
the wholesale price line, and the annual retail price split into power and delivery.

## URLs

| URL | Page |
|---|---|
| `/` | Power map, intro |
| `/?heat=plants` · `heat=<fuel>` (`nuclear`, `small-hydro`, …) | Plants map, optionally one fuel |
| `/?heat=prices` · `heat=delivery` · `heat=retail` | Prices map (`prices` = wholesale) |
| `&by=states` or `&by=isos`, `&in=<slug>` | Grouping, and zoom to one region |
| `&sites=all`, `&day=MM-DD` | Show every plant site; pick the day |
| `/<ZIP>?supplier=<id>&plan=<id>&day=MM-DD` | One place's trace |
| `/<state-slug>/` | 51 static pages (SEO), suppliers by state |

Navigation uses `history.pushState`; the last place is kept in `localStorage`.

## Front-end architecture

- **Vite + vanilla TypeScript.** No UI framework. Hashed bundles (`assets/index-<hash>.js`).
- **No map library and no tiles.** The map is drawn by hand on a `<canvas>` with the 2D context:
  shapes are cached as `Path2D`; hit testing uses `isPointInPath` on a 1×1 `OffscreenCanvas`.
  The faint background lines are the site's own power-line data.
- **Projection:** Web Mercator on a 512-px world (`40075/512 * cos(38°)` km per px at zoom 0),
  with Alaska and Hawaii moved in as insets on national maps.
- **Two Web Workers** (module workers, request/response by message id):
  - `heat-worker`: builds the national Plants and Prices fields.
  - `region-worker`: routes one ZIP to its plants and renders the timeline charts as SVG strings.
- **Look:** cream background `#f4f1e9`, Newsreader serif, rounded floating panel at left, pill
  toggles, a play button that animates the 24 hours, one line icon per fuel.
- **Hosting:** static files behind Cloudflare.

## Data architecture

All data is **precomputed offline** into static JSON. Every file name carries a content hash,
and one manifest lists them, so files cache forever and a deploy swaps the manifest.

Loader: `fetch('/data/' + name + '.json')`.

### `data/map.json`: the manifest (128 KB, preloaded)

| Key | Contents |
|---|---|
| `states` | `[{code, name, rings}]`: outlines, delta-encoded integers in 1/1000 degree |
| `files` | `{CA: "CA.9c2959c6", …}`: per-state region file (58, Texas split in two) |
| `grids` | `{CA: "west.ea79ee88", …}`: which interconnection graph each state uses |
| `local` | Off-grid systems: `sites` (plants), `systems` (plants + source link), `places`, `notes` |
| `towns` | `{hash, shards: ["aa", …]}`: search index split by first two letters |
| `lines`, `lowerLines` | Hashes of the line drawings (high and lower voltage) |
| `heat` | Hashes of `plants`, `places`, `facilities`, `regions` |
| `annualPrices` | National `{delivery, retail}` in $/MWh |
| `regions` | Lookup table of region codes |
| `months` | The 12-month window covered (e.g. `2025-12` … `2026-11`) |

### `data/regions/<ST>.<hash>.json`: one state (0.2–1 MB)

| Key | Contents |
|---|---|
| `plants.rows` | `[name, state, fuel, lon, lat, MW, share, [12 monthly GWh], [id, …, owner, ISO, …]]` |
| `grid` | `{nodes: [[lon,lat]], edges: [[a, b, kV, [delta-encoded path]]]}` |
| `zips` | `{"04401": [lon, lat, state, supplierId, planId, ISO, countyFIPS, timeZone]}` |
| `suppliers` | `{id: {name, short, type: "grid"\|"disclosed", plans: [[id, label, mix]], price: [retail, delivery, "measured"\|"estimated", …], portfolio}}` |
| `day.grid` | `{fuels, areas: {ISO: {zone, mix, mw[12 months], sun}}}`: typical hourly mix |
| `day.prices` | `{node: {zone, byMonth: [12 × 24 $/MWh]}}` |
| `homes` | `{countyFIPS: [12 × 24 relative load]}` |
| `weather` | `{countyFIPS: {zone, temperature, cloudCover, isDay: [12 × 24]}}` |

### `data/grids/{west,east,texas}.<hash>.json`

Transmission graph per interconnection: `nodes` `[[lon, lat]]` and `edges`
`[[from, to, kV, [dx, dy, …]]]`. Used for routing along the lines (at most 500 miles).

### `data/lines/<hash>.json`

`{notice, fuels, lines}` where `lines` is one flat integer array of segments
(`band, fuel, setOff, count`, then delta-encoded points). About 100k segments.

### `data/heat/*`

| File | Contents |
|---|---|
| `plants` | 15k plants, **columnar**: `lon[]`, `lat[]`, `fuel[]`, `gwh[]`, `shape[]`, `state[]`, `iso[]`; `shapes` is 865 shared `[timeZone, 288 values = 12 months × 24 h]` output curves |
| `places` | 33k ZIPs, columnar and delta-encoded; `rates` table; `states` / `isos` run-length encoded `[code, count]`; `names` (suppliers); `prices` (142 hourly curves) |
| `facilities` | 6.3k sites: `[id, name, lon, lat, [fuels], MW, state, ISO]` |
| `regions` | 71 grid-operator outlines as shared-arc topology (`isos` + `arcs`) |

### `data/towns/<hash>/<xx>.json`

`[[town, state, zip, parentTown?, flag?]]`, one file per two-letter prefix.

### Compression tricks

- Coordinates as integers (1/1000°), each the difference from the previous point.
- Column arrays instead of arrays of objects.
- Run-length encoding for long runs of the same value.
- Shared curves referenced by index (`shape`), shared borders referenced by arc index.

## Method (from the About dialog)

- Each hour averages weather, home use and fuel mix for that time of year.
- Grid suppliers take their balancing area's hourly mix; disclosed suppliers use their reported
  mix, and market purchases take the local grid's mix.
- **Solid** routes go to plants the supplier owns or buys from; **dashed** routes go to likely
  local sources, chosen by output and distance, at most 500 miles along mapped lines.
- Plants under 10 MW and rarely-run backup units are hidden.
- Wholesale: hourly bulk price; estimated where no market publishes. Retail: annual price of
  power plus delivery for the default supplier.

## US sources used

EIA-860/860M (plants, owners, status), EIA-923 (monthly generation), EIA-930 / Grid Monitor
(hourly grid mix), EIA-861 (retail); CAISO, SPP, MISO, ERCOT, NYISO, ISO-NE (prices);
FERC 714 via Catalyst Cooperative's PUDL; ORNL hydropower assets; US Wind Turbine Database;
OpenStreetMap, California Energy Commission and HIFLD (lines and territories); NREL End-Use Load
Profiles (homes and weather); Census, GeoNames, Wikidata, Nominatim (places). Already some
Canadian data: StatCan tables 25-10-0020-01 and 25-10-0084-01 and the Global Power Plant Database,
for Canadian plants serving northern Maine.
