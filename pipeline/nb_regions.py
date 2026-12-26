"""NB Power's outages page: outages and customers for each of its regions, refreshed every 10 minutes.

Its map layer stopped being updated on November 20, 2026, while this page kept going. The page gives
totals by region, not places, so each region is one record at its middle, marked as a region total.
A page without every part we rely on is an error, never "no outages"."""
import re
from datetime import datetime
from html.parser import HTMLParser
from zoneinfo import ZoneInfo

from feedkit import SchemaError

URL = "https://www.nbpower.com/Open/Outages.aspx?lang=en"
# Middle of each region, near its main town, for placing one mark. Not a boundary.
REGIONS = {
    "Acadian Peninsula": (-64.95, 47.72), "Carleton": (-67.55, 46.25), "Central York Sunbury": (-66.65, 45.95),
    "Chaleur": (-65.65, 47.60), "Charlotte Southwest": (-66.95, 45.20), "Kennebecasis Valley Fundy": (-65.80, 45.45),
    "Kent": (-65.00, 46.50), "Kings/Queens": (-65.75, 45.80), "Moncton Riverview Dieppe": (-64.78, 46.09),
    "Northumberland Miramichi": (-65.55, 46.95), "Restigouche": (-66.75, 47.95), "Sackville Port Elgin": (-64.25, 45.95),
    "Shediac Cap Pele": (-64.45, 46.20), "Victoria Madawaska": (-67.90, 47.20),
}


class Words(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.skip = [], 0
    def handle_starttag(self, tag, attrs):
        self.skip += tag in ("script", "style")
    def handle_endtag(self, tag):
        self.skip -= tag in ("script", "style") and self.skip > 0
    def handle_data(self, data):
        if not self.skip:
            self.out.append(data)


def parse(html: str) -> tuple[str, dict[str, tuple[int, int]]]:
    """(when the page was updated, UTC; {region: (outages, customers)})."""
    page = Words()
    page.feed(html)
    text = re.sub(r"[\u2010-\u2015\u2212]", "-", " ".join(" ".join(page.out).split()).replace("Pelé", "Pele"))
    number = r"([\d,]+)"
    found = {}
    for name in [*REGIONS, "Summary"]:
        # The label sits right before its own numbers, so a neighbour's can't be taken for it.
        m = re.search(re.escape(name) + rf"\s+Outages\s+{number}\s+Customers Affected\s+{number}", text, re.I)
        if m:
            found[name] = tuple(int(v.replace(",", "")) for v in m.groups())
    when = re.search(r"Outage Data Last Updated at:\s*(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2}\s*[AP]M)", text, re.I)
    if not when or "Summary" not in found:
        raise SchemaError("NB Power's page has no summary or update time")
    summary = found.pop("Summary")
    missing = set(REGIONS) - set(found)
    if missing:
        raise SchemaError(f"NB Power's page is missing {len(missing)} regions, such as {sorted(missing)[0]}")
    if (sum(v[0] for v in found.values()), sum(v[1] for v in found.values())) != summary:
        raise SchemaError("NB Power's regions don't add up to its own summary")
    at = datetime.strptime(f"{when[1]} {when[2].replace(' ', '').upper()}", "%Y-%m-%d %I:%M%p").replace(tzinfo=ZoneInfo("America/Moncton"))
    return at.astimezone(ZoneInfo("UTC")).strftime("%Y-%m-%dT%H:%MZ"), found


def collect(f, get) -> None:
    updated, regions = parse(get(URL, "-L").decode("utf-8", "replace"))
    f.times.append(updated)
    for name, (outages, customers) in regions.items():
        if outages:
            f.outage(*REGIONS[name], customers, place=f"{name} region", native=f"region:{name}", count=outages)
    f.published = {"outages": sum(v[0] for v in regions.values()), "customers": sum(v[1] for v in regions.values())}
