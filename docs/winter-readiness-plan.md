# From power map to winter readiness: needs, features and data

The site helps people in Canada get through winter power outages. It isn't commercial. This
plan starts with what people need, then lists what the site could show for each need and the
open data behind it.

## What people need

Sources: Government of Canada *Get Prepared*, the Canadian Red Cross, Health Canada food
safety guidance, provincial utilities, and research on past outages (1998 ice storm, 2013
Toronto ice storm, Ontario food-and-water study 2023).

1. **Know if it's me, and for how long.** People first want to know whether an outage is on
   their street and when power will return. That estimate decides everything else: stay or go,
   what happens to the food, whether the pipes are at risk.
2. **Stay warm safely.** Cold is the main danger in a winter outage. Carbon monoxide from
   generators, barbecues and heaters used indoors causes deaths after every big storm.
3. **Get through the first 72 hours, or a week or more in rural and northern areas.** People
   need water (2 L per person per day), food, light, a way to charge phones and news. Homes on
   a well lose water when the pump loses power.
4. **Protect the people most at risk.** This means older people, people living alone, babies,
   and people who rely on powered medical equipment (oxygen, CPAP, home dialysis). In past
   disasters they made up most of the deaths.
5. **Find somewhere warm.** People need warming centres, community centres, libraries and
   hospitals, with opening hours and how to get there.
6. **Know what's coming.** An ice storm or blizzard warning is the moment to prepare, not
   after the lines go down. A poll found 57% of people say they are unprepared for a winter
   emergency.
7. **Afterwards.** People need to know when to throw out food, how to restore heat safely, and
   how to deal with burst pipes. They also need help with bills: winter disconnection bans and
   low-income programs.

## What the site could do for each need

| Need | Feature | Status |
|---|---|---|
| 1 | Click an outage: customers, time out, utility's estimate, cause, crew, "does this affect me?" by postal code or location | **Done** |
| 1 | Coverage of every province and territory (see below) | 10 of 13 |
| 1 | "Watch my postal code": the page remembers your FSA (stored in your browser only) and shows your area's status first | Proposed |
| 2, 4, 7 | Advice that changes with how long the power has been out, and advice before planned work | **Done** |
| 6 | **Weather alerts on the map**: ECCC warnings for freezing rain, snowfall, blizzard, extreme cold and wind, shown as areas. Clicking one gives the alert text and the matching preparation steps | Proposed, first choice |
| 6 | "Risk now": your postal area's live outages plus active alerts plus a 72-hour checklist | Proposed |
| 5 | Warming places near you: hospitals, community centres, libraries and arenas from StatCan's open databases, plus city warming-centre lists where cities publish them | Proposed |
| 4 | Context for each outage: how many people aged 65+ live in the affected postal area (census) | Proposed |
| 3 | A printable 72-hour checklist page, in English and French | Proposed |
| 7 | Bill help by province: winter disconnection rules and assistance programs, with links | Proposed |
| 1, 6 | Outage history: keep each 15-minute snapshot so people can see how often and how long their area loses power | Proposed (needs storage, about 70 KB per snapshot) |

## Datasets

| Data | What it gives | Licence | Access | Notes |
|---|---|---|---|---|
| ECCC weather alerts (CAP-CP) | Active warnings, watches and statements with polygons, in English and French | Environment and Climate Change Canada Data Servers End-use Licence (commercial use allowed) | MSC Datamart `dd.weather.gc.ca/alerts/cap/` or GeoMet OGC API `api.weather.gc.ca` | Best value. Attribute the source and don't change alert wording. **Needs the hosts `dd.weather.gc.ca` and `api.weather.gc.ca` added to this environment** |
| StatCan Open Database of Healthcare Facilities (ODHF) | Hospitals and health centres with coordinates | Open Government Licence – Canada | CSV download from statcan.gc.ca (host already allowed) | National |
| StatCan Open Database of Recreational and Sport Facilities | Arenas and community centres (possible warming places) | OGL – Canada | CSV | Coverage varies by province |
| StatCan Open Database of Cultural and Art Facilities | Libraries | OGL – Canada | CSV | |
| City warming-centre lists | Open warming centres, some with hours or occupancy | City open licences (e.g. Open Government Licence – Toronto) | Toronto, Ottawa, Montréal, Edmonton, Calgary, Winnipeg open data portals | City by city; each portal needs its host allowed |
| Census 2021, table 98-10-0027-01 (or the FSA profile) | Population by age per FSA: count of people 65+ | OGL – Canada | StatCan table download (allowed) | Gives the "who lives here" context |
| Heating fuel by province (NRCan Comprehensive Energy Use Database / StatCan household energy) | Share of homes heated by electricity, which matters most when the power is out | OGL – Canada | CSV | Quebec, Manitoba and Newfoundland are mostly electric heat |
| Canadian Disaster Database | Past storms and outages, for history | OGL – Canada | Web search page; no bulk download found yet | Lower priority |
| Utility outage feeds (17 now) | Live outages | Undocumented public map feeds; only Hydro-Québec is open data (CC BY-NC 4.0) | Already running every 15 minutes | Credit each utility; link to its map |

## Provinces and territories not covered yet

| Where | Utility | What exists | Work |
|---|---|---|---|
| Alberta (part) | ATCO Electric (north and east Alberta) | Outage map; feed not yet found | Look for its map's data endpoint |
| Yukon | Yukon Energy, ATCO Electric Yukon | Outage notice pages, no data feed | Read the HTML notices (place names, times); place by community |
| Northwest Territories | Northwest Territories Power Corporation (NTPC) | News and social posts only | Probably link out rather than map |
| Nunavut | Qulliq Energy | "Current power outages" HTML page listing communities | Read the page and place each community; every community runs on its own diesel plant, so an outage covers the whole town |
| Small local utilities (e.g. Lethbridge, Red Deer, Medicine Hat, Kingston, Saint John Energy, Summerside, municipal utilities) | Various | Some have Kubra or ArcGIS maps | Add the ones with structured feeds one by one |

Each new source needs its host added to this environment's network allowlist and to be read
with plain requests, as now.

## Suggested order

1. **Weather alerts layer** (ECCC). It gives the warning before the outage and is national,
   bilingual and openly licensed. It needs two hosts allowed.
2. **Territories** (Qulliq Energy, Yukon notices) and **ATCO**, so the map covers all of
   Canada.
3. **Warming places and hospitals** near any clicked place or outage.
4. **"My area" and a printable 72-hour checklist.**
5. **65+ population and electric-heating context** for each outage.
6. **Bill help** by province.
7. **Outage history.**
