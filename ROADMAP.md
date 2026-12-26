# Roadmap

| Priority | Work | Acceptance criteria |
|---|---|---|
| P0 | Release validation | Browser fixture and actual deployed map checks, data quality results, documented failures |
| P0 | Confirm repaired feeds | Compare Yukon, FortisAlberta, Maritime Electric and Manitoba Hydro times with their own maps; check storm-centre totals and the IODA and Kitchener checks against live replies |
| P0 | New OMS feeds | Compare GrandBridge, Enova, Oakville, Milton and Saskatoon with their own maps the first time each lists an outage; retry InnPower |
| P1 | NB Power positions | Regional totals only since its map layer stopped on November 20, 2026: ask the utility for a current one |
| P0 | Missing utilities, by size | Ontario first: Elexicon (181,000), London Hydro (169,000), ENWIN (90,000), Burlington (70,000), Niagara Peninsula (59,000), Synergy North (57,000); then ATCO Electric (220,000) and Sherbrooke (96,000). Find each map's data feed and terms, or ask the utility; each verified feed adds its customers to the coverage |
| P1 | People affected | Estimates from customers and household size: pull request 8, to be rebased on the new totals |
| P1 | Roads | Validate Québec MTMD feed in CI; add ON/AB/MB with authorized developer keys, extend other provinces independently |
| P1 | Radar | Coverage outline, so a blank area out of radar range can be told from a dry one |
| P1 | Northern coverage | Parse verified NTPC, Naka, QEC, Yukon notices without guessing dates/location or claiming full service coverage |
| P1 | Municipal water | Separate city adapters; active status and actual location, not historical breaks |
| P1 | Wildfire/smoke | Official fire perimeter and smoke forecast surfaces; clearly distinguish forecast from observation |
| P2 | Historical | Verify multiple snapshots accumulate; deduplication, replay time zone, retention and coverage |
| P2 | Alerts with the page closed | Notices now work only while the page is open. Web push or email needs a small server, stored addresses and a privacy review |
| P2 | Costs | Published charges for cities other than Toronto and Montréal |
| P2 | UI/UX | Layer transparency, search, touch, keyboard, screen reader, visual comparison, responsive layouts |

Continue existing Headwatts-inspired design. No paid services or unauthorized scraping.