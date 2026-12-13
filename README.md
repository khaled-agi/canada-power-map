# Canada Power Map

See where your power comes from, anywhere in Canada. Enter a postal code to trace the power
plants and lines behind its electricity, hour by hour, on a typical day of the year.

Inspired by [Headwatts](https://headwatts.rmcentush.com/), which does this for the United States.
This project follows its architecture and ideas with its own code and Canadian data.

> **Status:** scaffold. The map of provinces and territories, the three views, postal-code lookup
> to province, and English/French are in place. Data arrives province by province, starting with
> Ontario.

## Docs

- [How Headwatts is built](docs/headwatts-analysis.md): views, URLs, rendering, and every data file format
- [Canada data plan](docs/canada-data-plan.md): Canadian source for each layer, gaps, and build order

## Layout

```
pipeline/   Python that downloads sources and writes compact JSON to web/public/data/
web/        Vite + TypeScript site; the map is drawn by hand on a 2D canvas (no map library)
.github/    Builds the data and the site, and deploys to GitHub Pages on every push to main
```

## Run it locally

Needs Python 3.11+ and Node 20+.

```bash
python3 pipeline/build_map.py
```

```bash
cd web && npm install && npm run dev
```

## Deploy

In the repository's **Settings → Pages**, set **Source** to **GitHub Actions**. Every push to
`main` then rebuilds the data and publishes the site.

## Data credits

Province outlines: Natural Earth (public domain), to be replaced by Statistics Canada boundary
files (Open Government Licence – Canada). Further sources are listed in the data plan and will be
credited on the site as each is added.
