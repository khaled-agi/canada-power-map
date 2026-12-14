# Changelog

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