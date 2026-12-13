# Canada data plan

How each layer of the US model ([headwatts-analysis.md](headwatts-analysis.md)) maps to Canada.

## Layer by layer

| Layer | US source | Canadian source | Notes |
|---|---|---|---|
| Regions | 50 states + DC | 13 provinces and territories | StatCan boundary files (Open Government Licence). The scaffold uses Natural Earth until the pipeline switches. |
| Grid operators | 71 balancing areas | ~12: IESO (ON), AESO (AB), Hydro-Québec, BC Hydro, SaskPower, Manitoba Hydro, NB Power, NS Power, NL Hydro, PEI, Yukon, NWT, Nunavut | Mostly one per province. |
| Place unit | ZIP code | **FSA** (first three characters of a postal code), ~1,640 | StatCan 2021 FSA boundaries are free; full postal codes are licensed by Canada Post. |
| Plants | EIA-860 | NRCan / North American Cooperation on Energy Information power plants (≥ 1 MW), utility plant lists | Keep the 10 MW display floor. |
| Monthly generation per plant | EIA-923 | **No national equivalent.** IESO and AESO publish hourly output per generator. Elsewhere: StatCan 25-10-0015 (monthly generation by province and type) split across plants by capacity. | The biggest modelling gap. |
| Hourly grid mix | EIA-930 | IESO, AESO, Hydro-Québec open data, NB Power, NS Power | BC and Manitoba are ~90%+ hydro; territories are isolated grids (treat like Alaska's local systems). |
| Wholesale prices | Six market operators + estimates | **Only Ontario (IESO) and Alberta (AESO pool price)** | Other provinces are regulated: show "regulated, no hourly market price" rather than inventing numbers. |
| Retail and delivery | EIA-861 | Hydro-Québec's annual *Comparison of Electricity Prices in Major North American Cities*, Ontario Energy Board rates, Alberta regulated rates, provincial rate schedules | |
| Utility territories | HIFLD, commissions | Province-wide utilities in most provinces; Ontario (~60 local distributors) and Alberta (distributors + retailers) need FSA-to-utility mapping | |
| Power lines | OSM + HIFLD | OpenStreetMap `power=line` + NRCan transmission data | Join to US grids at interties so imports and exports can be traced. |
| Home load | NREL ResStock | **Open question:** nearest-climate NREL profiles, or provincial load shapes | |
| Weather | NREL | ECCC Canadian Weather Year for Energy Calculation (CWEC 2020) | |
| Places and search | Census, GeoNames | StatCan population centres, Canadian Geographical Names Database, GeoNames | |

## Canada-specific details

- **Time zones:** Newfoundland is UTC−3:30; most of Saskatchewan does not observe daylight time.
- **Distance:** the 500-mile route limit may need raising for the north and the Prairies.
- **Projection:** national maps use Statistics Canada's Lambert Conformal Conic
  (standard parallels 49° and 77°, central meridian −91.87°), since Web Mercator badly stretches
  the north. Local (zoomed) maps can stay Mercator, as in the US site.
- **French:** needed for Québec. Keep every UI string in one lookup table from day one.
- **Units:** keep $/MWh for comparability; show ¢/kWh on retail, as Canadian bills do.

## Build order

1. **Ontario** end to end: best data (hourly output per generator, real prices, OEB rates).
2. **Alberta**: second real market, per-asset hourly data.
3. **Québec, BC, Manitoba**: hydro provinces with disclosed mixes.
4. **Saskatchewan, the Maritimes, Newfoundland and Labrador.**
5. **Territories**: isolated diesel and hydro systems.

## Pipeline layout

```
pipeline/
  build_map.py        # provinces → web/public/data/map.json (done in the scaffold)
  sources/            # one downloader per source, cached in pipeline/.cache/
  build_regions.py    # per-province region files
  build_heat.py       # national heat-map files
```

Output follows the US site's conventions: content-hashed JSON listed in `map.json`, integer
coordinates in 1/1000°, delta-encoded, columnar where large.
