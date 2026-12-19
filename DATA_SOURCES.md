# Data sources and coverage

See docs/canada-data-plan.md for electricity modelling assumptions. Data is collected independently of Pages deployment.

| Layer | Source | Coverage / caveat |
|---|---|---|
| Power outages | Utility public maps; live branch | 10 provinces, Yukon planned notices only; incomplete local utility coverage; every 15 min scheduled |
| People on a line, people without power | Statistics Canada 2021 Census, table 98-10-0019-01, with mapped lines and addresses from Overture | Estimates, not utility data; method in pipeline/grid_people.py; blank more than 75 km from a mapped line; the build log prints the share of each province placed |
| Northern candidates | https://www.ntpc.com/safety-environment-outages/outages ; https://www.qec.nu.ca/safety-outages/report-power-outage | Public notices, not automated territory-wide real-time counts |
| Water | ECCC hydrometric-realtime | National reporting stations, measured readings, not flood warnings |
| Air | ECCC aqhi-observations-realtime | Reporting locations only |
| Weather | ECCC citypageweather-realtime | City observations/forecasts; not radar |
| Warnings | ECCC weather-alerts | Official alert polygons |
| Roads | BC Open511 | BC active events only |
| Québec roads | MTMD WFS https://donneesquebec.ca/recherche/dataset/travaux-routiers | Ongoing MTMD roadwork, independent adapter pending live confirmation; not all incidents |
| Ontario / Alberta / Manitoba roads | https://511on.ca/developers/doc ; https://511.alberta.ca/developers/doc ; https://www.manitoba511.ca/developers/doc | Developer credentials required; not enabled |
| Hotspots | NRCan CWFIS dated CSV | Thermal detections, not fire perimeter or smoke |
| Municipal water | Kitchener ArcGIS | Pilot only |
| Calgary water-main records | City of Calgary Events MapServer layer 3 | Independent adapter; provider confirmation pending; not a service-wide outage count |
| Drinking water | ISC short-term advisories | Records lack precise coordinates |
| Warming | Toronto city directory | Open status unconfirmed |
| Internet | IODA country alerts | Failed at baseline; not tower/service-level data |
| Historical disasters | Canadian Disaster Database | Historical catalogue, not live |
| Radar candidate | https://eccc-msc.github.io/open-data/msc-data/obs_radar/readme_radar_geomet_en/ | 6-minute observations, latest 3 hours; adapter implemented; provider and deployment verification pending |

Hourly resilience workflow. Source update time is collection time, not necessarily event timestamp. Check individual source licensing before reuse.

Remote energy: [NRCan RCED 2025](https://open.canada.ca/data/en/dataset/1d912ea1-919b-449d-8e8b-eb6a2313a401), with explicitly dated 2018 service fallback. Community-level capacity/location is not an individual plant, real-time output, or evidence of a grid connection. All known positive-capacity WRI plants in YT/NT/NU are retained; default 100 MW display filter does not apply to those territories.