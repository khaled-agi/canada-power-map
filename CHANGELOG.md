# Changelog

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