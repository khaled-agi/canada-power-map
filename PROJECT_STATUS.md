# Project status — 2026-12-13 (Toronto)

Baseline main commit 45e0c1ee32149ba74f4a12b53aaa1b1e1405965c. [Release 49192883162](https://github.com/khaled-agi/canada-power-map/actions/runs/49192883162): build, Chromium fixture test, Pages deployment, and public smoke job succeeded. This does not verify every live interaction; the production test skipped some real-data assertions.

Published branch observations at 01:36 UTC Dec 14: water 1,740, AQHI 119, BC roads 380, weather 822, hotspots 123, warnings 67, ISC drinking advisories 27, Kitchener active incidents 0 (not national zero), historical disasters 991, Toronto warming sites 7. Telecom failed. Live branch 01:19 UTC: 18 reporting sources including Yukon planned notices only; no NT/NU automated coverage. Archive index: 2 snapshots. Source counts change continuously.

This change set adds a Québec MTMD roadwork adapter (independent of BC), multiline road rendering, searchable layer observations, weather legend and availability fixes, and stronger smoke checks. New code requires CI and live-source confirmation; no claim of production deployment yet.

Remaining: national road and municipal coverage, radar provider verification, smoke/fire perimeters, telecom reliability, territorial coverage, richer replay, full UI/UX and accessibility audit. See ROADMAP.md.

Radar mode is implemented on this branch using ECCC GeoMet's timestamped precipitation-type WMS frames, geographic-to-Lambert canvas reprojection, a timeline and optional playback. Real WMS response, alignment and deployment remain to be verified; fixture QA added.

Additional fixes: Calgary water-main adapter and fixture tests, dashboard source inventory, correct regional no-coverage state (especially territories), and direct radar navigation. Provider verification pending.

Northern plant gap diagnosed: pipeline removed plants below 10 MW and frontend hid plants below 100 MW. Corrected both for YT/NT/NU, added separately labelled RCED community records; actual counts and source year must be verified in deployment logs.

2026-12-19, archive workflow: it failed with "Power snapshot too old" whenever its own schedule ran more than 90 minutes after the last live collection, even though that snapshot was already archived (for example runs 50493530428 and 50456849112). It now finishes without changes and leaves a warning; an old snapshot that was never archived still fails. Fetching and pushing the history branch are retried after dropped connections (runs 50377818534 and 50412180588), and an empty history is started only if the branch doesn't exist. Known and not fixed: GitHub runs the 15-minute live schedule only every few hours, so live data is often older than 90 minutes.
