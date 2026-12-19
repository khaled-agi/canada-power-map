# Changelog

## 2026-12-19 — people on a line, people without power (not yet run in CI or deployed)
- A traced place shows about how many people depend on the line feeding it, outlines that line and the lines beyond it, and says which current outages are among them (EN/FR).
- Outages, the landing strip, map tips and outage details show people as well as utility customers. Outage lists label their numbers as customers.
- A first version gave each area one main plant, which put 10.8 million people on one Ontario line with real data (run 50518526942). It now splits each area's power over all its plants and counts a line only where it brings more than half.
- New `pipeline/grid_people.py` with unit tests; new source: Statistics Canada table 98-10-0019-01.
- Verified locally with synthetic lines, postal areas and census rows, real plants and a real live.json: Python tests, build and Chromium smoke. Counts on real data need this change's CI and a production check.

## 2026-12-14 — sharper map on Retina screens and phones (local only; not committed)
- The detailed 1:10m outlines are now chosen by device pixels, not by zoom alone: whenever the national outlines (simplified by ~0.025°, ~2.8 km) would be off by more than half a device pixel. Retina laptops and phones get the detailed coast at the national view instead of jagged outlines; standard screens are unchanged until 1.8× zoom as before.
- While the camera moves, the lighter national outlines are used below 1.8× zoom and the map sharpens ~160 ms after it stops, so animation and zooming stay as fast as before.
- Province borders are cached like the land layer instead of re-stroked every frame.
- Removed the land's offset shadow, which doubled coastlines at 2×; land and field masks now stay under one device pixel past the coast.
- The map redraws at the new density when a window moves between a Retina and a standard screen.
- Verified locally at 1280×800@2, 1728×1117@2 and 390×844@3 on fixture data, plus build and Chromium smoke tests; frame times match the current release in a software-rendered browser.

## 2026-12-14 — map restyle (local only; not committed, CI not run)
- Canada is now a solid filled shape (warm sand) on the page, with a hairline shadow; sea and lakes are the page colour. Province borders are thin page-coloured cuts, which also trims specks of Arctic islands too small to read; the selected province is still outlined in ink.
- Heat fields fade into the land colour; city label halos match it.
- Outages and planned work are smaller. Zoomed out (under 2.2× the national view), planned work becomes small amber dots and outages within 22 px merge into one marker with their count; hovering shows the total, clicking zooms to them (EN/FR tooltip).
- Grid pulses slightly thinner and softer; rivers (zoomed in) slightly stronger.
- Desktop map framing: smaller right margin, so the country is drawn larger beside the panel.
- Verified locally with build + Chromium smoke on fixture data only (Natural Earth provinces, WRI plant list with flat profiles, a real live.json snapshot from the live branch). No grid file offline, so pulses and traces were not seen; needs a check against production data.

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