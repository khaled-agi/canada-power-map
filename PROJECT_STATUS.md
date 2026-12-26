# Project status: 2026-12-26 (Toronto)

**Modes, replay, regional incidents, reports and Ontario feeds** (branch `feature/modes-incidents-reports`, pull request 13). Not merged, not deployed.

- Modes: Live, Historical, Simulation and Forecast, named under the map and in the address (`mode`, `t`, `valid`; `day` and `hour` only in Simulation). `web/src/clock.ts` holds the moment on screen, so ages and estimates read as they did then. Only outages are recorded: weather, planned work and the other layers are left out of Historical.
- Replay reads `index.json` and the snapshots of the `outage-history` branch. The index now carries outages and customers by province; the first archive run after merging fills it in for the 53 older snapshots.
- Regional incidents (`web/src/regions.ts`): same province, 15 km, 3 hours, at most 25 km from the largest; 3 km when a start time is missing. Rows and identifiers in the data files don't change.
- `report.html?region=<code>` and `&t=<time>`; `feeds/<CODE>.xml` on the `live` branch, written by `pipeline/feeds.py` after each collection.
- Notices use the browser and work only while the page is open. A server would be needed to reach someone when it is closed; the province feeds cover that case.
- Ontario: GrandBridge, Enova, Oakville and Milton connected; Saskatoon too. In CI each answered `<NewDataSet />`, the empty list of the software FortisBC also uses, whose nine outages were read in the same run. None of the five has yet been seen with an outage, so their fields are assumed to match FortisBC's.
- Coverage on paper: Ontario 68% to 75%, Saskatchewan 81% to 98%, Canada 86% to 89%. Not connected, by size: about 40 small Ontario distributors, ATCO Electric, Elexicon, London Hydro, Sherbrooke, ENWIN, Burlington, Saint John, InnPower (same software, didn't answer).
- NB Power: 14 regional totals from its own page with its own time, checked against its own sum. No outage positions.
- Toronto (November 1, 2026) and Montréal (April 1, 2026) costs come from the utilities' published charges (`pipeline/tariffs.json`), to be checked when they change.
- CI passed: [run 51997223323](https://github.com/khaled-agi/canada-power-map/actions/runs/51997223323) (commit 59a8558).
- Tests: `web/tests/modes.mjs` on fixtures and on the real archive; all earlier suites; unit checks for grouping, filters and tariffs.

---

**One map, local report and weather maps** (branch `feature/unified-map`, built on pull request 11). Merged and deployed December 26, 2026 (commit 2a5f01a, [run 51987549308](https://github.com/khaled-agi/canada-power-map/actions/runs/51987549308), public check passed).

- One map: search by province, town or postal code; markers of the same layer grouped by zoom; province names; the view, layers and colours kept in the address; layers remembered on the device; a list of what is on screen; optional dark colours on the map page. The resilience page now points to this map and keeps history, preparedness and its replay.
- Local report for any traced place: provider (only as firmly as it is known), outages and work within 5 to 100 km, weather, water, drinking water, roads, internet, help, and yearly cost at three levels of use. Every part is marked local, regional estimate or not available. Up to eight places saved on the device, without an account.
- Weather: measured (stations, radar) and forecast maps (Environment Canada's models, 48 hours) are separate groups with their own times.
- Checked locally with published data: 6,000 observations drawn as fewer than 700 marks; 20 places in all 13 provinces and territories; failed and missing forecast images.
- Pull request 12. CI passed: [run 51984467627](https://github.com/khaled-agi/canada-power-map/actions/runs/51984467627). GeoMet offers all seven forecast fields from its 10 km regional model, hourly to 84 hours. In [run 51986063484](https://github.com/khaled-agi/canada-power-map/actions/runs/51986063484) `tests/geomet-real.mjs` loaded the real images of all seven, a day ahead and closer in, and radar. Radar had failed in the run before: it asked for times with milliseconds. The version before this one had the same fault.
- **Unverified until production:** wind direction at stations, and how the images look on real phones.
- Not possible with current sources: water interruptions outside Kitchener and Calgary, roads outside BC and Quebec, local internet outages, community resources outside Toronto. The report says so in each place.

**Utility coverage and national overview** (branch `feature/coverage-and-dashboard`, from main 31ca515). Not merged, not deployed.

- `pipeline/utilities.json`: 49 entries for electricity distributors in all 13 provinces and territories, with customers, year, source, access, towns and what we receive. Outage feeds reach about 86% of the customers counted (14.9 of 17.2 million).
- **No new utility feed was added.** Several missing utilities have public maps (London Hydro, Elexicon, Enova, Oakville, Burlington, Kingston), but no documented data feed was found for any of them, and their sites can't be opened from the development session. Someone needs to look at each map's requests and terms before an adapter is written.
- Coverage map and table (comprehensive, partial, notices only, not connected), and a warning on a traced place whose town is served by a utility that isn't connected.
- The home panel is now a national overview: customers without power, outages, planned work, warnings, coverage, provincial chart, two-day line, largest outages, incident feed, and Ontario and Quebec demand.
- Pull request 11. CI passed: [run 51982184501](https://github.com/khaled-agi/canada-power-map/actions/runs/51982184501), with Ontario (IESO) and Quebec (Hydro-Québec) demand read from the real sources. Changes over time appear only after the new version has collected for an hour, a day and a week.
- One automatic retry of the resilience run when several sources time out together.

**Data reliability: merged and deployed** (pull request 9, merge commit 31ca515, 2026-12-26 17:03 UTC).

- Build, deploy and public check: [run 51979645716](https://github.com/khaled-agi/canada-power-map/actions/runs/51979645716). First live run [51979645625](https://github.com/khaled-agi/canada-power-map/actions/runs/51979645625): collected, archived, alerted (issue 10, NB Power), waited 13 minutes and started run 51981299258 by itself at 17:17 UTC.
- The first resilience run (51979645603) timed out on five federal sources; run 51980570759, minutes later on another machine, read all 13.

---

# Earlier status: data reliability, before the merge

**Data reliability change set** (branch `fix/data-reliability`, from main 1d06c65). Not merged, not deployed.

- Done: source catalogue, health records, retries and time limits, schema and volume checks, last known data kept on failure; stable outage identities, active / unconfirmed / restored / planned states, history of customers, honest totals; new pace for collection with a watchdog; alerts as GitHub issues; the same freshness labels on every page and layer; public status page.
- Pull request 9.
- Tested locally: Python unit tests, shared freshness cases in Python and TypeScript, both browser suites, replay of the 50 archived snapshots, and the workflow steps against a local copy of the data branches.
- CI passed on commit b79c2e1, [run 51977441129](https://github.com/khaled-agi/canada-power-map/actions/runs/51977441129): build with real data, both browser suites, and all 31 real sources read twice and rendered. The run before it (51977302001) failed because Statistics Canada answered 522; downloads now fall back to the last good copy.
- **Not tested:** the live, archive, alert and resilience workflows on GitHub, which only run from main, and the wait timer.
- Needs the owner: the `pipeline-cadence` environment (docs/data-pipelines.md). Without it, collection stays on GitHub's slow schedule and the site will say so.
- Replaces pull request 7 (archive failures). Pull requests 3 and 8 touch the same files and will need a rebase.

The audit's findings and the state of every source are in DATA_SOURCES.md.

---

# Earlier status: 2026-12-13 (Toronto)

Baseline main commit 45e0c1ee32149ba74f4a12b53aaa1b1e1405965c. [Release 49192883162](https://github.com/khaled-agi/canada-power-map/actions/runs/49192883162): build, Chromium fixture test, Pages deployment, and public smoke job succeeded. This does not verify every live interaction; the production test skipped some real-data assertions.

Published branch observations at 01:36 UTC Dec 14: water 1,740, AQHI 119, BC roads 380, weather 822, hotspots 123, warnings 67, ISC drinking advisories 27, Kitchener active incidents 0 (not national zero), historical disasters 991, Toronto warming sites 7. Telecom failed. Live branch 01:19 UTC: 18 reporting sources including Yukon planned notices only; no NT/NU automated coverage. Archive index: 2 snapshots. Source counts change continuously.

This change set adds a Québec MTMD roadwork adapter (independent of BC), multiline road rendering, searchable layer observations, weather legend and availability fixes, and stronger smoke checks. New code requires CI and live-source confirmation; no claim of production deployment yet.

Remaining: national road and municipal coverage, radar provider verification, smoke/fire perimeters, telecom reliability, territorial coverage, richer replay, full UI/UX and accessibility audit. See ROADMAP.md.

Radar mode is implemented on this branch using ECCC GeoMet's timestamped precipitation-type WMS frames, geographic-to-Lambert canvas reprojection, a timeline and optional playback. Real WMS response, alignment and deployment remain to be verified; fixture QA added.

Additional fixes: Calgary water-main adapter and fixture tests, dashboard source inventory, correct regional no-coverage state (especially territories), and direct radar navigation. Provider verification pending.

Northern plant gap diagnosed: pipeline removed plants below 10 MW and frontend hid plants below 100 MW. Corrected both for YT/NT/NU, added separately labelled RCED community records; actual counts and source year must be verified in deployment logs.