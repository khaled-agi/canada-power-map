# Canada Power Map

See where your power comes from, anywhere in Canada. Enter a postal code to trace the power
plants and lines behind its electricity, hour by hour, on a typical day of the year.

Inspired by [Headwatts](https://headwatts.rmcentush.com/), which does this for the United States.
This project follows its architecture and ideas with its own code and Canadian data.

> **Status:** see [PROJECT_STATUS.md](PROJECT_STATUS.md) for verified release state, [ROADMAP.md](ROADMAP.md) for outstanding work, [DATA_SOURCES.md](DATA_SOURCES.md) for coverage, and [QA_CHECKLIST.md](QA_CHECKLIST.md) for release standards. City weather, resilience layers and historical replay now exist; continuous radar and complete nationwide coverage remain open.

**What's on the site now**

- **Plants:** Generating stations of 10 MW or more (all positive-capacity recorded stations in the territories), plus a separate NRCan remote-community inventory, and a smooth map of the fuel making the
  most power nearby, hour by hour for a typical day of any month. Canada-wide or by province,
  with a 24-hour stacked chart you can scrub or play.
- **Prices → Retail:** home electricity prices per kWh in 12 cities (Hydro-Québec's 2025
  comparison), shaded across each province.
- **Prices → Wholesale:** Ontario's hourly market price (IESO). Provinces with regulated
  utilities and no hourly market are hatched.
- **Power (landing):** Canada's high-voltage grid (146,000 km of lines) in grey, with pulses in
  the colour of the large plant nearest along the wires, and live outages on top (click one to
  trace the lines feeding it).
- **Trace:** click anywhere, or enter a postal code. The map finds the forward sortation area
  (FSA, the first three characters of a postal code) there, flies to it, and draws the routes
  along the power lines from the plants that feed it. Solid routes are plants owned by the
  supplier (Hydro-Québec, BC Hydro, OPG…); dashed ones are likely grid sources. The panel gives
  the supplier, the place's own fuel mix at that hour (every plant in the province counts by its
  output that hour and its distance along the lines, so two postal areas in one province differ),
  the top plants with their distances, the day's output
  chart and the yearly cost of 1,000 kWh a month. A click is named by the postal area most
  addresses around it share (in 0.05° squares), and the route ends at the exact point clicked.
- **Outages (live):** current outages, the areas out, and planned interruptions for the next
  week across Canada, from 17 utilities: Hydro-Québec (open data), BC Hydro, FortisBC, ENMAX,
  FortisAlberta, EPCOR, SaskPower, Manitoba Hydro, Hydro One, Toronto Hydro, Hydro Ottawa,
  Alectra, NB Power, Nova Scotia Power, Maritime Electric, Newfoundland Power and NL Hydro. They
  show on the landing map too; click one to trace the lines feeding it, and a traced place lists
  outages and planned work within 25 km. The **Live grid events** workflow reads every feed each
  15 minutes and publishes `live.json` to the `live` branch; the site re-reads it every 5 minutes.
  Not covered yet: ATCO (its map needs a sign-in), the territories, and smaller local utilities.
- **People:** a traced place shows about how many people depend on the line feeding it, outlines
  that line and the lines beyond it, and counts the current outages among those people. Outages
  are shown as people as well as utility customers. Both are estimates: see below.
- **Base map:** Canada alone, drawn on the page itself: OpenStreetMap's provincial borders and
  coastline (via Overture), simplified together so neighbouring provinces share one border, with
  a finer set once zoomed in; lakes and rivers cut at the border, and city names.

**Reported vs estimated:** Ontario's hourly output and prices are reported by IESO, and monthly
generation by province comes from Statistics Canada. Outside Ontario, each fuel's hour-by-hour
shape is estimated from those monthly totals, and each plant's output is its share of its
province's capacity for that fuel. A traced place's mix is its province's mix at that hour; the
plants feeding it are weighted by their output and their distance along the lines.

**People on a line:** no utility publishes this. `pipeline/grid_people.py` spreads each postal
area's 2021 Census population over its addresses, joins each 0.05° square to the nearest mapped
grid point in its province (up to 75 km), and routes every plant's share of its power along the
lines. A line's number is everyone who gets more than half their power through it. Real grids can reroute, so this is who a line
normally serves, not who would lose power if it failed. **People without power** is utility
customers times the province's average people per home; customers also include businesses.

## Docs

- [How Headwatts is built](docs/headwatts-analysis.md): views, URLs, rendering, and every data file format
- [Canada data plan](docs/canada-data-plan.md): Canadian source for each layer, gaps, and build order

## Layout

```
pipeline/   Python that downloads sources and writes compact JSON to web/public/data/
web/        Vite + TypeScript site; the map is drawn by hand on a 2D canvas (no map library)
.github/    Builds the data and the site, and deploys to GitHub Pages on every push to main
```

## Run it locally

Needs Python 3.11+ and Node 20+.

```bash
python3 pipeline/download.py
```

```bash
pip install pyarrow && python3 pipeline/fetch_overture.py && python3 pipeline/fetch_fsa.py
```

```bash
python3 pipeline/build_map.py && python3 pipeline/build_heat.py && python3 pipeline/build_grid.py && python3 pipeline/build_base.py
```

```bash
cd web && npm install && npm run dev
```

## Deploy

In the repository's **Settings → Pages**, set **Source** to **GitHub Actions**. Every push to
`main` then rebuilds the data and publishes the site. The live outage file is refreshed separately
by `.github/workflows/live.yml` on its own branch, so it doesn't redeploy the site.

## Data credits

- Plants: [WRI Global Power Plant Database](https://datasets.wri.org/datasets/global-power-plant-database) (CC BY 4.0), mostly from Natural Resources Canada
- Generation: Statistics Canada, table 25-10-0015-01 (Open Government Licence – Canada)
- Ontario hourly output and prices: [IESO](https://reports-public.ieso.ca/public/)
- Population and homes by postal area: Statistics Canada, 2021 Census, table 98-10-0019-01 (Statistics Canada Open Licence)
- Retail prices: Hydro-Québec, *Comparison of Electricity Prices in Major North American Cities*, 2025
- Power lines and postal areas: [Overture Maps](https://overturemaps.org/) infrastructure and address layers; the lines come from OpenStreetMap (© OpenStreetMap contributors, ODbL)
- Province and territory outlines: OpenStreetMap boundaries and coastline via Overture Maps' divisions layer (ODbL); lakes, rivers and city names: Natural Earth (public domain)
- Outages and planned interruptions: Hydro-Québec, Info-pannes (CC BY-NC 4.0: non-commercial use
  only). Every other utility's outages are read from its own public outage map: the feeds are
  public but undocumented, the data belongs to each utility, and none is published under an open
  licence. Ask the utility before any commercial use.

The map's look follows Headwatts: a hand-drawn canvas, a warm price ramp and fuel colours,
and Gaussian-blurred colour fields clipped to land.
