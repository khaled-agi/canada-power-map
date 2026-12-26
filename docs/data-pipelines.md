# Data pipelines

How observations get from about 30 public sources to the site, and what the site says when they don't.

```
utilities ─ live.py ─ reconcile.py ─► branch `live`             live.json, state.json
ECCC, roads, water, IODA… resilience.py ─► branch `resilience-data`  resilience.json
live.json + state.json ─ outage_archive.py ─► branch `outage-history`  one snapshot an hour
all of it ─ alerts.py ─► GitHub issues labelled data-source
the site reads the branches directly; status.html shows every source
```

## Set up the pace (once)

GitHub starts this repository's scheduled runs hours late. Instead, each **Live grid events** run ends with a job that waits in an environment and then starts the next run. The wait uses no runner time.

1. **Settings → Environments → New environment**, named `pipeline-cadence`.
2. Turn on **Wait timer** and enter `13` minutes. Leave the rest empty and save.
3. **Actions → Live grid events → Run workflow** once.

From then on outages are read about every 15 minutes, and everything else about every 30. Without the timer nothing loops: the last job sees that no time has passed, warns and stops, and only GitHub's own schedule runs.

If the chain breaks, the scheduled runs restart it, and each resilience run checks that it is alive. To stop it, disable the workflow. GitHub turns off schedules after 60 days without a commit, so the status page is the place to look if everything goes out of date at once.

A free outside timer (a Cloudflare Worker cron calling the workflow's dispatch address) would also work, but needs a GitHub token kept elsewhere.

## Freshness

Every source has its own limits in `pipeline/catalogue.json`: `read` for how long ago we read it, `observed` for how old its newest data is, each as [current until, out of date after] in minutes. The worse of the two counts.

| Label | Meaning |
|---|---|
| Current | Read and observed within the source's normal interval |
| Delayed | Later than that, or the newest read failed, or we can't confirm the source is alive |
| Out of date | Past the second limit, or the feed has stopped changing. Shown as last known |
| Historical, Estimated | The past, or calculated: never presented as now |
| Unavailable | Never read successfully |
| No coverage | No source connected: says nothing about conditions |

The rule is written twice, in `feedkit.status_of` and `web/src/freshness.ts`, and both must pass `pipeline/freshness_cases.json`.

A health record keeps `attempted`, `retrieved` and `observed` apart, with the last 30 attempts, the current error and when it began. A source that gives no time for its data says so rather than borrowing ours.

## Reading a source

- 10 s to connect, 30 to 35 s in all, up to three tries after timeouts, dropped connections, 429 and 5xx. Other errors aren't retried.
- A reply without the expected list is an error, never an empty list. ArcGIS layers are read to the end.
- Records outside the province are dropped; if they are a large share, the read fails.
- After a failure the last good rows stay, with their own times.
- For steady sources, half or double the usual number of records is flagged.
- Kubra maps: a tile that answers 403 or 404 is empty; any other failure counts against the read. The result is compared with the utility's own total, and finding nothing while it reports customers out is a failure.

## Outages

`reconcile.py` links each record to one it already knows: by the utility's number if it gives one, else by the same start time within 5 km (crews restore parts of an outage and the marker moves), else by the same spot. Identical records in one feed are dropped. Two utilities' records are treated as one outage only if place (300 m), start (5 min) and customer count all agree; none did in 50 archived snapshots.

| State | When |
|---|---|
| active | Listed in a good read |
| unconfirmed: source | Its feed failed, or was only partly read. Kept 48 h |
| unconfirmed: missing | Gone from one good read |
| unconfirmed: expired | Still listed more than 24 h after its estimate |
| unconfirmed: zero | Still listed with zero customers and a passed estimate |
| unconfirmed: frozen | The whole feed has been identical for 48 h |
| restored: utility | The utility says so |
| restored: delisted | Absent from two good reads at least 20 min apart: likely, not confirmed |
| planned | Announced work, kept apart |

Only active outages count in totals. `customers` are connections, not people. A masked count ("fewer than 20") is added at its ceiling and counted in `atMost`; a missing one is counted in `unknown` and adds nothing.

Two limits to know: storms can start several outages in the same minute within 5 km, and those can swap identities as they shrink; and most utilities don't publish a stable number to check against.

An OMS map (FortisBC, GrandBridge, Enova, Oakville, Milton, Saskatoon) answers with one XML list. No outages is one empty element; any other reply without outages is a failure.

NB Power publishes totals for 14 regions. Each region is one row with `n`, the number of outages it stands for, placed inside the region; the page and the reports say it is a regional total.

## Archive, replay and reports

`archive.yml` keeps about one snapshot an hour on the `outage-history` branch. `index.json` has one entry for each: its time, totals, the utilities it speaks for (`coverage`), and `provinces` with outages and customers. The site reads it for the charts and Historical mode, and never fills in between two snapshots. Totals from before December 26, 2026, 17:00 UTC were counted another way and are marked.

`feeds.py` writes one Atom feed per province or territory to `feeds/` on the `live` branch: outages of 100 customers or more, for seven days. An entry is made once and updated when the utility stops listing the outage. `report.html` needs no job: it is built in the browser from the same files.

## Alerts

One issue per source, labelled `data-source`, opened when it has failed four reads in a row over two hours, stopped changing, gone out of date at the source, or returned an unusual volume twice; also when collection itself is three hours late. The issue's title changes if the problem does, and it closes on recovery. GitHub's notification settings decide who is emailed.

## Costs

Nothing beyond the current free plan: standard runners and wait timers are free for public repositories. Expect about 100 live and 50 resilience runs a day, one to two minutes of work each. The `live` and `resilience-data` branches hold one commit each. `outage-history` grows by one snapshot an hour; to shrink it, drop old files under `snapshots/`.

## Doing things by hand

```bash
python3 -m unittest discover -s pipeline -p 'test_*.py'
python3 pipeline/live.py /tmp/now/live.json /tmp/now        # run twice to see outages followed
python3 pipeline/resilience.py /tmp/now/resilience.json
python3 pipeline/alerts.py /tmp/now /tmp/now                # prints, changes nothing
python3 pipeline/inventory.py /tmp/now                      # refreshes DATA_SOURCES.md
cd web && npm run build && DATA_DIR=/tmp/now node tests/reliability.mjs
```

## Coverage and change over time

- `pipeline/utilities.json` lists every electricity distributor we know of. A utility's customers count as covered only when `level` is `outages`, meaning its outages are collected. The site works out the percentages from this file, and the readable share from the feeds that are current at that moment.
- `live.json` carries `trend` (one total an hour for two days, then every six hours for two weeks) and `covers`, a mark for the set of utilities behind the total. The site compares two totals only when their marks match, so a failed feed never looks like an improvement.
- `demand.py` reads Ontario (IESO, hourly, published once a day, Eastern Standard Time all year) and Quebec (Hydro-Québec, about every 15 minutes).
- When three or more sources time out in the same resilience run for the first time, the watchdog starts one more run on another machine.

## Forecast maps

`geomet.py` asks Environment Canada's GeoMet, once per resilience run, which layer it offers for each field and for which hours, and keeps the first that has hours left. The site shows only those layers and hours. The images go straight from GeoMet to the visitor's browser and aren't stored. Radar works the same way but reads its own times in the browser, because it changes every 6 minutes.
