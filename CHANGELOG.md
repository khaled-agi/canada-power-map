# Changelog

## 2026-12-26: modes, replay, regional incidents, reports (pull request 13, not merged)
- Four modes, each named under the map and in the address: Live, Historical (recorded outages, with replay), Simulation (typical-day estimates; the only one with a day and hour) and Forecast.
- Customers out over 24 hours, 7 days or the whole archive, for Canada or one province. Points are joined only when they count the same utilities the same way. A province that nothing could read has no value, not a zero.
- Outages close together (15 km, 3 hours) show as one regional incident that opens to every utility record. The grouping is ours and says so.
- Outage page: rounded headline, chart by province, filters (province, utility, cause, duration, customers), sorting, and the qualifications in one expandable section with the exact sum.
- Weather: timeline under the map, larger colour scale, opacity, model and grid size, valid time; the side panel folds away.
- `report.html`: a report for a province, territory or Canada that rebuilds itself from the latest data, can be tied to a recorded moment, copied as text, or printed.
- Notices for saved places while the page is open, and one Atom feed per province for outages of 100 customers or more.
- New outage feeds: GrandBridge Energy, Enova Power, Oakville Hydro, Milton Hydro and Saskatoon Light & Power. NB Power is read from its regional totals page, because its map layer stopped on November 20, 2026. An empty list counts only when it has the shape of one.
- Toronto and Montréal costs use published 2026 charges; other cities still use the April 2025 comparison and say so.
- "Utility-estimated restoration" everywhere, and "Retrieved recently: observation age unknown" for sources that never date their data.
- A place whose own utility can't be read says so, even when neighbours can.

## 2026-12-26: one map, local report, weather maps (pull request 12, merged and deployed)
- Search takes a province, a town or a postal code, in English or French.
- Layer markers group by zoom and stay under the outages. Shapes are projected once, so thousands of observations stay quick.
- The address keeps the position, layers, weather map and colours; layers and saved places stay on the device.
- Dark colours for the map page, province and territory names, a key to the marks, and counts of what is on screen.
- The traced place is a local report with a chosen radius. Places served by a utility that isn't connected say "We can't see outages here".
- Forecast maps from Environment Canada (temperature, wind, gusts, precipitation, type, snow, freezing risk) with a 48-hour timeline, the model run and the official colour scale. Radar and stations are labelled as measured. Closer in, sharper images are requested.
- The resilience page links to the main map instead of drawing a second one.

## 2026-12-26: utility coverage and national overview (pull request 11, merged and deployed)
- Inventory of electricity distributors in every province and territory (`pipeline/utilities.json`), with customer counts and where they come from. Coverage is now stated as a share of customers, on the home panel, in Outages, on the status page and in DATA_SOURCES.md.
- Coverage map with four levels, and the towns served by utilities that aren't connected. Tracing a place in one of them says so instead of "none listed".
- The home panel is a national overview built only from collected data. Provinces without a feed say so in the chart; they never show a zero.
- Changes and the two-day line compare totals only when they cover the same utilities.
- Ontario (IESO) and Quebec (Hydro-Québec) demand and generation. No national figure, because none is published live.
- The resilience run retries once on another machine when several sources time out together.

## 2026-12-26: data reliability (pull request 9, merged and deployed)
- One source catalogue (`pipeline/catalogue.json`) with coverage, licence, expected interval and limits, used by the collectors, the site, the status page, the alerts and DATA_SOURCES.md.
- Time read and time observed are kept apart for every source. Seven labels, one rule, on every page and layer. "Unavailable" now means no data at all; old data stays visible, faint and still, as last known.
- Public status page (`status.html`), English and French.
- Outages keep one identifier while they move and shrink. New states: active, not confirmed (with the reason), restored (only when the utility says so, or after two good reads without it) and planned. A passed estimate or a failed feed never means restored.
- Totals count active outages only, say when counts are ceilings or missing, and name utilities that aren't connected. "Customers" is explained as connections, not people.
- Fixed times: FortisAlberta and Manitoba Hydro (UTC), Maritime Electric (local), and provinces that stopped changing their clocks.
- An error reply or missing map tiles are failures, no longer "no outages". Kubra maps are checked against the utility's own total.
- Yukon notices that have ended no longer fail the feed. Ended weather alerts are dropped. Feeds that stop changing are detected (NB Power).
- Collection paces itself with a wait timer instead of GitHub's delayed schedule, with a watchdog. The archive runs right after each collection and no longer fails on old snapshots; its durations are rebuilt with stable identities.
- Repeated failures, frozen feeds and unusual volumes open one GitHub issue per source, closed on recovery.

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