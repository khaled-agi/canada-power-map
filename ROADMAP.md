# Roadmap

| Priority | Work | Acceptance criteria |
|---|---|---|
| P0 | Release validation | Browser fixture and actual deployed map checks, data quality results, documented failures |
| P0 | Confirm repaired feeds | Compare Yukon, FortisAlberta, Maritime Electric and Manitoba Hydro times with their own maps; check storm-centre totals and the IODA and Kitchener checks against live replies |
| P0 | NB Power | Its feed has not changed since December 13, 2026: find the current one or ask the utility |
| P1 | People affected | Estimates from customers and household size: pull request 8, to be rebased on the new totals |
| P1 | Roads | Validate Québec MTMD feed in CI; add ON/AB/MB with authorized developer keys, extend other provinces independently |
| P1 | Radar | ECCC GeoMet actual timestamped radar frames, aligned to custom Lambert canvas; accessible playback and coverage legend |
| P1 | Northern coverage | Parse verified NTPC, Naka, QEC, Yukon notices without guessing dates/location or claiming full service coverage |
| P1 | Municipal water | Separate city adapters; active status and actual location, not historical breaks |
| P1 | Wildfire/smoke | Official fire perimeter and smoke forecast surfaces; clearly distinguish forecast from observation |
| P2 | Historical | Verify multiple snapshots accumulate; deduplication, replay time zone, retention and coverage |
| P1 | Personal alerts | Opt-in alert when an outage, planned work or ECCC warning reaches a saved postal area (web push or email); needs a privacy review and a small server or scheduled job |
| P2 | UI/UX | Layer transparency, search, touch, keyboard, screen reader, visual comparison, responsive layouts |

Continue existing Headwatts-inspired design. No paid services or unauthorized scraping.