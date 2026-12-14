"""Conservative Yukon Energy planned notice parser.

Only dated, weekday-consistent notices for recognized community names.
Community-level location, not a service boundary. Unknown times are not guessed.
"""
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
import re

URL="https://yukonenergy.ca/customer-service/power-outages/"
PLACES={"dawson":(-139.4333,64.0601),"mayo":(-135.8998,63.5927),"whitehorse":(-135.0568,60.7212),"faro":(-133.3558,62.228),"carmacks":(-136.29,62.09),"haines junction":(-137.51,60.75),"watson lake":(-128.71,60.06)}
class Page(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True);self.text=[];self.links=[];self.current=None
    def handle_starttag(self,tag,attrs):
        if tag=="a":self.current=[dict(attrs).get("href",""),[]]
    def handle_data(self,data):
        self.text.append(data)
        if self.current is not None:self.current[1].append(data)
    def handle_endtag(self,tag):
        if tag=="a" and self.current is not None:
            self.links.append((self.current[0]," ".join(self.current[1]).strip()));self.current=None
def parsed(html):
    p=Page();p.feed(html);return p
def schedule(text,now):
    text=" ".join(text.split())
    pattern=r"(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s+([A-Za-z]+)\s+(\d{1,2})\s+from\s+(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?))\s+to\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s+([A-Za-z]+)\s+(\d{1,2})\s+at\s+(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?))"
    m=re.search(pattern,text,re.I)
    if not m:return None
    def build(day,month,n,time,year):
        time=re.sub(r"[.\s]","",time).upper()
        if ":" not in time:time=time[:-2]+":00"+time[-2:]
        x=datetime.strptime(f"{year} {month} {n} {time}","%Y %B %d %I:%M%p").replace(tzinfo=ZoneInfo("America/Whitehorse"))
        if x.strftime("%A").lower()!=day.lower():raise ValueError("Weekday mismatch")
        return x
    for year in (now.year,now.year+1):
        try:
            a=build(*m.groups()[:4],year);b=build(*m.groups()[4:],year)
            if a<=now+timedelta(days=14) and now<=b and a<b:return a,b
        except ValueError:pass
    return None
def collect(f,get,stamp,now):
    page=parsed(get(URL,"-L").decode("utf-8"))
    if not re.search(r"Planned Power Outages", " ".join(page.text),re.I):raise ValueError("Yukon notice section not recognized")
    found=0; matched=0
    for href,title in page.links:
        url=urljoin(URL,href)
        if urlparse(url).hostname not in ("yukonenergy.ca","www.yukonenergy.ca") or not urlparse(url).path.startswith("/customer-service/power-outages/") or url.rstrip("/")==URL.rstrip("/") or "report-an-outage" in url:continue
        if not re.search(r"January|February|March|April|May|June|July|August|September|October|November|December",title,re.I):continue
        found+=1
        place=next((p for p in PLACES if re.search(r"\b"+re.escape(p)+r"\b",title,re.I)),None)
        if not place:continue
        body=" ".join(parsed(get(url,"-L").decode("utf-8")).text)
        window=schedule(body,now)
        if not window:continue
        a,b=window;lon,lat=PLACES[place]
        f.plan(lon,lat,0,stamp(a),stamp(b),"maintenance",title+" (community location)")
        matched+=1
    # An unrecognized notice is not evidence of a healthy feed or no scheduled events.
    if found and not matched:raise ValueError("Yukon notice dates/locations not recognized")
    if not found:raise ValueError("No parseable listed Yukon notices; check official page")
