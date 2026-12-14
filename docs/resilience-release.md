# Resilience integration release
- Main map: explicit animated Weather button, 0–24h ECCC city forecast timeline; local point effects rather than radar. Reduced-motion respected. Weather data independent of energy slider.
- Resilience monitor: water, ISC advisories, road pilot, AQHI, city forecasts, CWFIS satellite detections, IODA country-level internet alerts, ECCC weather-alert feed and regional preparedness.
- Archive: hourly snapshots on persistent outage-history branch; replay of recorded observations; health-aware outage disappearance intervals, summary benchmarks, same-source anomaly comparisons after sufficient history.
- Public resource links for municipal water service, smoke forecast, emergency shelter and 211. These are NOT live municipal data or confirmed open shelters. Never claim tower operating status or calibrated outage likelihood from these sources.
- National composite index and model-based restoration prediction are deliberately not fabricated. A historical benchmark becomes available as observations accumulate. Need coverage validation, durable incident IDs, time-censored training and calibration before a prediction can be published.
- Deployment and source run must be checked; feeds report explicit failure.

- Deployment tolerates missing optional daily IESO price reports instead of failing all frontend changes; downloads are written atomically and raw data is cached.

- Added Kitchener municipal water-main incident pilot and Toronto designated warming-centre directory with unconfirmed open status. CWFIS uses most recent dated archive rather than removed undated file; source age is bounded. Other cities link to official water resources. No inferred real-time shelter availability.

- Historical disaster catalogue is sourced from Public Safety Canada's downloadable historical workbook; no reconstructed storm tracks or outage records. The composite index is a mean of comparable empirical component percentiles with explicit minimum samples. Restoration benchmark uses censored historical observation durations and suppresses output below sample thresholds. These are experimental descriptive indicators, not emergency decisions or validated predictions.

- Main map: larger planned-outage targets, full-row accessible buttons, expandable planned-work list, forecast mode switch (conditions, temperature, wind), responsive toolbar, and northern utility directory. Yukon Energy planned notices are community-level and explicitly partial; no automated current-outage coverage is claimed for the territories.

- Layer visual grammar: actual road LineStrings rendered as dashed corridors (motion decorative), gauge discharge-sized rings with measured water-level trend, local AQHI halos, age-coded thermal detections, official warning polygons beneath power lines, and preset lenses. Geometry and trend are collected, not invented. Weather TypeScript hidden-state error corrected. Frontend build runs before expensive downloads.

## Release audit
- The build is gated on real Chromium interaction tests using deterministic, explicitly synthetic data; a second check runs against the deployed public site. No fixtures are published. Tests cover active/planned clicks, camera zoom, weather, geographic layers, mobile, language, About, archive replay and disaster list. A public-site failure is reported separately after publication.
- Manual pan, pinch, wheel and zoom/reset controls; visible source age and active layers; shared resilient fetch; last good data retained but failed feeds clearly marked; archive automatically follows successful grid collections. The official historical catalogue parser now prefers type descriptions and recognizes camel-case headers.

- Archive failure traced to Python local-name shadowing and corrected. Regression test now also clicks a projected scheduled-work marker on the original map.

- Catalogue verification yielded 991 source records; an early Excel serial-date bug was found during data inspection and fixed with date regression tests. Collector-only changes no longer cancel or trigger full website rebuilds; frontend deploys are serialized and workflow-only edits can be tested via manual dispatch. Telecom uses alternate documented alert routes; network failure remains explicitly unavailable.

- Browser gate caught incompatible Ubuntu 26.04 runner before publication. Pin Chromium test/build and public verification jobs to supported Ubuntu 24.04; deployment workflow edits trigger checks too.
