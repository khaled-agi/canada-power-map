# Changelog

## 2026-12-13 — three questions and a real basemap (pending CI)
- Navigation is now three tabs: Power source (with Your power / Plants / Prices lenses), Outages, Weather & risks. The separate Weather and Layers buttons and the Resilience link in the header are gone: weather, alert areas and wildfire hotspots switch on with the Weather & risks tab, the full layer list sits under "More map layers", and the preparedness dashboard is linked from that tab.
- "Your area" (the last traced postal code, stored in the browser) is shown at the top of Outages (outages within 25 km) and Weather & risks (nearest forecast, covering ECCC alerts), with a form to set it without leaving the tab.
- Basemap: Canada on paper, the US and Greenland a shade darker for context (new `pipeline/build_neighbours.py`, Natural Earth 1:50m, committed as `web/src/assets/neighbours.json`), and water tinted at every zoom instead of outline-only. Desktop panel blends into the map instead of a bordered card.
- Trace: grid drawn as faint texture, thinner routes and dots, wider framing, only outages within 25 km shown, compact Supplier/Weather row, and an explicit note when a large share of the province's power (e.g. Yukon diesel) is on plants the mapped lines don't reach.
- Landing map no longer draws outage markers (they belong to the Outages tab).
- Preview-only: `VITE_DATA_BASE` lets a build read data and the live feed from the deployed site; unset in CI and production.
- Smoke test updated for the tab structure (lens, Risks panel controls, weather off outside its tab).
- Verified: local build and Chromium smoke on fixtures; visual check against real deployed data through a temporary preview build (desktop and 500px phone): Toronto, Calgary and Whitehorse traces, Outages and Weather & risks tabs.

## 2026-12-13 — layout and messaging revamp (local only; not committed, CI not run)
- Phone layout: one-row header with search and menu buttons, Weather/Layers as map chips, view switcher above a draggable three-height bottom sheet; weather and layers open as their own sheet.
- Map framing now uses the real panel/sheet geometry (side panel from 900 px wide) instead of a fixed 52 % bottom margin, so laptops 900–1100 px wide get a side panel and a full-size map.
- Landing rewritten around "where your power comes from" and helping others: postal-code search, use-my-location, remembered area card (outages within 25 km, nearest city weather, ECCC alert), shortcut tiles, help-others advice and share link.
- Traced places show nearest Environment Canada city forecast and any ECCC alert polygon covering the point (from the existing resilience feed; hidden when stale).
- About page: new hero message, "How people use it" and "About me" sections (EN/FR).
- Web app manifest and icon for add-to-home-screen.
- Smoke test: phone header height, map space, menu, search and sheet states.
- Verified locally with build + Chromium smoke on fixture data only. Trace view with local conditions not exercised locally (no grid data offline); needs CI and production check.

## 2026-12-13 — audit change set (pending CI)
- Québec MTMD roadwork collector with isolated failure handling and parser tests; preserve BC feed.
- Render MultiLineString roads and use source-specific incident detail.
- Add search and zoom for enabled current observations, including records hidden by decluttering.
- Correct weather legend ranges, add missing condition legend entries and retain timestamp on unavailable state.
- Improve production weather smoke assertion and add layer search fixture test.
- Establish repository engineering, status, data inventory, backlog and release documentation.

- Add observed ECCC GeoMet radar with frame selection, playback and explicit missing-coverage warning; add fixture test.
- Add PR build gate and Python tests before production deployment.

- Add independent Calgary water-main records adapter and unit tests.
- Fix dashboard coverage logic: no confirmed source in a province means unknown, not zero outages.
- Synchronize dashboard layer inventory and radar navigation.

## Prior baseline
- Chromium runner corrected; workflow 49192883162 passed build, deployment, and public smoke checks.