# Resilience monitor

A separate map view reuses Canada Power Map's province geometry and Lambert projection. The independent hourly workflow publishes to resilience-data without changing the existing live branch.

- River/lake observations: ECCC GeoMet hydrometric-realtime; newest observation per station in a two-hour window. Provisional readings, not flood warnings.
- Air quality: ECCC GeoMet AQHI observations; newest observation per location in a six-hour window.
- Drinking water: ISC short-term advisory table, active records only; no guessed coordinates; scope excludes BC and north of 60. Long-term advisories are linked, not ingested.
- Roads: DriveBC active events, BC only. Point or representative line midpoint.
- Electricity: existing live.json, partial utility coverage.

Source failures produce unavailable states. No inferred safety or outage prediction. Feed ages and observation timestamps are visible. Official data may be delayed. Live endpoint verification and browser testing are required before treating the view as production-ready.

Next: provincial and municipal drinking-water and water service feeds; long-term ISC structured import; official flood alerts and station-specific baselines; provincial road APIs; connectivity and emergency resources; durable outage history and validated restoration models.
