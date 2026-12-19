# Release checklist

- Confirm official source, licensing, coverage, schema, data age, coordinates, duplicate IDs, and independent failure handling. No missing-as-zero.
- Run Python unit tests: python -m unittest discover -s pipeline -p 'test_*.py'.
- Run cd web && npm ci && npm run build.
- Run Chromium smoke against built site with deterministic fixtures; exercise power, plants, prices, outages, scheduled markers, layer search, weather, road geometry, alerts, language, about, resilience and mobile.
- Verify production with SMOKE_REAL=1 and SMOKE_URL set; review explicit provider failures separately from rendering failures.
- Check browser console, network errors, source timestamps, URL deep links, scroll/zoom, touch, keyboard and visual layout.
- Confirm GitHub Pages deployment and public verification workflow for the exact commit. Check live/resilience/archive branches independently.
- Record test evidence, coverage limitations, remaining defects and status. Do not mark unavailable data as passing live-data verification.
- People on a line: in the Build data log, check the share of people placed in each province and that the busiest lines are plausible; then trace a city, a rural and a northern place.
