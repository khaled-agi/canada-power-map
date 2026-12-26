# Release checklist

- Confirm official source, licensing, coverage, schema, data age, coordinates, duplicate IDs, and independent failure handling. No missing-as-zero.
- Run Python unit tests: python -m unittest discover -s pipeline -p 'test_*.py'.
- Run cd web && npm ci && npm run build, then node tests/freshness.mjs (the same cases as the Python tests).
- Run node tests/reliability.mjs: current data, 272 minutes old, expired estimate, failed utility, stale layers, nothing loaded, status page, French, phone. DATA_DIR points it at freshly collected files.
- Run node tests/map.mjs, tests/weather.mjs and tests/place.mjs: shared views, grouping, dark colours, forecast timeline, failed images, and the local report in every province and territory.
- Run node tests/modes.mjs: the four modes, replay, filters and sorting, regional incidents, notices and the report. HISTORY_DIR points it at a copy of the outage-history branch.
- When a utility using the shared OMS software lists its first outage, compare its place, customers and times with the utility's own map (the log prints the fields).
- When Toronto Hydro or Hydro-Québec changes its prices, edit pipeline/tariffs.json with the page and the date.
- In the resilience log, read the GeoMet lines: which forecast layer was chosen for each field, its hours and model run.
- When a utility is added or a count changes, edit pipeline/utilities.json with its source and year, then check the coverage map, the status page and the percentage.
- Read the pull request's "Real sources" summary: every source's read time, data time and notes. Compare anything new with the provider's own page.
- Run Chromium smoke against built site with deterministic fixtures; exercise power, plants, prices, outages, scheduled markers, layer search, weather, road geometry, alerts, language, about, resilience and mobile.
- Verify production with SMOKE_REAL=1 and SMOKE_URL set; review explicit provider failures separately from rendering failures.
- Check browser console, network errors, source timestamps, URL deep links, scroll/zoom, touch, keyboard and visual layout.
- Confirm GitHub Pages deployment and public verification workflow for the exact commit. Check live/resilience/archive branches independently.
- Record test evidence, coverage limitations, remaining defects and status. Do not mark unavailable data as passing live-data verification.