"""Public environmental and infrastructure observations; no inferred safety status."""
import concurrent.futures
import datetime as dt
import json
import math
import re
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlencode, urljoin, urlparse
from urllib.request import Request, urlopen

from feedkit import SchemaError, describe, inside, newest, record, with_retries

UTC = dt.timezone.utc
GEO = "https://api.weather.gc.ca/collections/"
ISC = "https://isc.gc.ca/eng/1562856509704/1562856530304?wbdisable=true"
ROAD = "https://api.open511.gov.bc.ca/events"
def stamp():
    return dt.datetime.now(UTC).isoformat(timespec="seconds")
def read(url):
    """GET, with a time limit, trying again after timeouts, dropped connections and 5xx replies."""
    req = Request(url, headers={"User-Agent": "CanadaPowerMap/1.0 (public-interest data project)", "Accept": "application/json, text/html"})
    def once():
        with urlopen(req, timeout=35) as r:
            return r.read().decode("utf-8")
    return with_retries(once)
class Rows(list):
    """A collector's rows, with the time of the newest data when it isn't in the rows."""
    def __init__(self, rows=(), observed="", notes=()):
        super().__init__(rows); self.observed=observed; self.notes=list(notes)
def get(url):
    return json.loads(read(url))
def items(collection, params):
    url = GEO + collection + "/items?" + urlencode({"f":"json","limit":1000, **params})
    seen = set()
    for _ in range(65):
        if url in seen or urlparse(url).hostname != "api.weather.gc.ca":
            raise ValueError("Invalid pagination")
        seen.add(url)
        page = get(url)
        features = page["features"]
        yield from features
        nxt = next((x["href"] for x in page.get("links",[]) if x.get("rel")=="next"), None)
        if not nxt:
            if isinstance(page.get("numberMatched"), int) and page["numberMatched"] > len(features) and len(seen)==1:
                raise ValueError("Missing pagination")
            return
        url = urljoin(url,nxt)
    raise ValueError("Pagination limit reached")
def point(g):
    if not g: return None
    c = g.get("coordinates")
    if g.get("type")=="LineString" and c: c=c[len(c)//2]
    if not isinstance(c,list) or len(c)<2 or not all(isinstance(x,(float,int)) and math.isfinite(x) for x in c[:2]): return None
    if not (-180<=c[0]<=180 and -90<=c[1]<=90): return None
    return c[:2]
def numeric(v):
    return v if isinstance(v,(int,float)) and math.isfinite(v) else None
def latest(rows):
    by_id={}
    for row in rows:
        if row["id"] not in by_id or row["time"]>by_id[row["id"]]["time"]:
            by_id[row["id"]]=row
    return list(by_id.values())
def hydrometric():
    now=dt.datetime.now(UTC)
    start=(now-dt.timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
    end=now.strftime("%Y-%m-%dT%H:%M:%SZ")
    rows=[]
    for f in items("hydrometric-realtime",{"datetime":start+"/"+end}):
        p=f["properties"]; xy=point(f.get("geometry"))
        if not xy or not p.get("STATION_NUMBER") or not p.get("DATETIME"): continue
        level,flow=numeric(p.get("LEVEL")),numeric(p.get("DISCHARGE"))
        if level is None and flow is None: continue
        rows.append(dict(id=p["STATION_NUMBER"],name=p.get("STATION_NAME") or p["STATION_NUMBER"],lon=xy[0],lat=xy[1],province=p.get("PROV_TERR_STATE_LOC") or "",time=p["DATETIME"],level=level,flow=flow,quality=p.get("LEVEL_SYMBOL_EN") or p.get("DISCHARGE_SYMBOL_EN") or ""))
    if not rows: raise ValueError("No usable recent observations")
    by_id={}
    for row in rows:by_id.setdefault(row["id"],[]).append(row)
    out=[]
    for samples in by_id.values():
        samples.sort(key=lambda r:r["time"])
        newest=samples[-1].copy()
        # Compare actual observations, never infer a downstream direction.
        for old in samples:
            try: hours=(dt.datetime.fromisoformat(newest["time"].replace("Z","+00:00"))-dt.datetime.fromisoformat(old["time"].replace("Z","+00:00"))).total_seconds()/3600
            except (ValueError,TypeError):continue
            if hours<0.5:continue
            if newest["level"] is not None and old["level"] is not None:
                newest["levelChange"]=round(newest["level"]-old["level"],3)
                newest["changeHours"]=round(hours,2)
                break
        out.append(newest)
    return out
def air():
    rows=[]
    now=dt.datetime.now(UTC)
    start=(now-dt.timedelta(hours=6)).strftime("%Y-%m-%dT%H:%M:%SZ")
    end=now.strftime("%Y-%m-%dT%H:%M:%SZ")
    for f in items("aqhi-observations-realtime",{"datetime":start+"/"+end}):
        p=f["properties"]; xy=point(f.get("geometry")); v=numeric(p.get("aqhi"))
        if not xy or v is None or not p.get("location_id") or not p.get("observation_datetime"): continue
        rows.append(dict(id=str(p["location_id"]),name=p.get("location_name_en") or str(p["location_id"]),nameFr=p.get("location_name_fr"),lon=xy[0],lat=xy[1],time=p["observation_datetime"],aqhi=v))
    if not rows: raise ValueError("No usable recent AQHI observations")
    return latest(rows)
class Tables(HTMLParser):
    def __init__(self):
        super().__init__(); self.tables=[]; self.table=None; self.row=None; self.cell=None; self.heading=None; self.region=""
    def handle_starttag(self, tag, attrs):
        if tag=="h3": self.heading=[]
        if tag=="table": self.table=[]
        if tag=="tr" and self.table is not None: self.row=[]
        if tag in ("td","th") and self.row is not None: self.cell=[]
    def handle_data(self,data):
        if self.heading is not None: self.heading.append(data)
        if self.cell is not None: self.cell.append(data)
    def handle_endtag(self,tag):
        if tag=="h3" and self.heading is not None: self.region=" ".join("".join(self.heading).split()); self.heading=None
        if tag in ("td","th") and self.cell is not None:
            self.row.append(" ".join("".join(self.cell).split())); self.cell=None
        if tag=="tr" and self.row is not None:
            self.table.append(self.row); self.row=None
        if tag=="table" and self.table is not None:
            self.tables.append((self.region,self.table)); self.table=None
def parse_advisories(html):
    parser=Tables(); parser.feed(html); rows=[]; recognized=0
    for region,table in parser.tables:
        if not any(len(r)>=8 and "date revoked" in r[5].lower() and "system" in r[2].lower() for r in table): continue
        recognized+=1
        for r in table:
            if len(r)<8 or r[3].upper() not in ("BWA","DNC","DNU"): continue
            if r[5].strip().lower() not in ("none","aucune","n/a",""): continue
            if not re.fullmatch(r"\d{4}/\d{2}/\d{2}",r[4]): raise ValueError("Unexpected advisory date")
            rows.append(dict(region=region,nation=r[0],name=r[1],system=r[2],kind=r[3].upper(),issued=r[4],population=r[6]))
    if not recognized: raise ValueError("Advisory table not recognized")
    return rows
def page_date(html):
    """The "Date modified" a Government of Canada page ends with."""
    m=re.search(r'dateModified"[^>]*>\s*(\d{4}-\d{2}-\d{2})',html)
    return m.group(1)+"T00:00:00Z" if m else ""
def drinking():
    html=read(ISC)
    return Rows(parse_advisories(html),page_date(html))
def roads():
    url=ROAD+"?"+urlencode({"format":"json","status":"ACTIVE","limit":500})
    rows=[]; seen=set()
    for _ in range(40):
        if url in seen or urlparse(url).hostname!="api.open511.gov.bc.ca": raise ValueError("Invalid road pagination")
        seen.add(url); data=get(url)
        for e in data["events"]:
            if e.get("status")!="ACTIVE": continue
            xy=point(e.get("geography"))
            if not xy: continue
            rows.append(dict(id=str(e.get("id","")),name=e.get("headline") or e.get("event_type","Road event"),lon=xy[0],lat=xy[1],time=e.get("updated") or "",kind=e.get("event_type",""),severity=e.get("severity",""),description=e.get("description",""),province="BC",geometry=e.get("geography") if (e.get("geography") or {}).get("type")=="LineString" else None))
        pagination=data.get("pagination") or {}
        nxt=pagination.get("next_url") or pagination.get("next")
        if isinstance(nxt,dict): nxt=nxt.get("href")
        if not nxt:
            nxt=next((x.get("href") for x in (data.get("links") or []) if isinstance(x,dict) and x.get("rel")=="next"),None)
        if not nxt:
            if len(data["events"])>=500:
                url=ROAD+"?"+urlencode({"format":"json","status":"ACTIVE","limit":500,"offset":len(seen)*500})
                continue
            return latest(rows)
        url=urljoin(url,nxt)
        import time
        time.sleep(1)
    raise ValueError("Road pagination limit")
SOURCES={
    "water":(hydrometric,"https://wateroffice.ec.gc.ca/mainmenu/real_time_data_index_e.html"),
    "air":(air,"https://weather.gc.ca/airquality/pages/index_e.html"),
    "drinking":(drinking,ISC),
    "roads":(roads,"https://www.drivebc.ca/"),
}
PROVINCES={"roads":"BC","roadsQc":"QC","municipal":"ON","municipalCalgary":"AB"}
def times(key,rows):
    """Every time the source gives for its data; the newest one says how current it is."""
    if key=="weather":return [r["current"]["time"] for r in rows if r["current"].get("temp") is not None]
    if key=="warnings":return [r["properties"].get("publication_datetime") for r in rows]
    if key=="disasters":return [(r.get("start") or "") for r in rows]
    return [r.get("time") for r in rows]
def placed(key,rows):
    """Drop rows whose coordinates can't be right. Many at once means the format changed."""
    good=[r for r in rows if "lon" not in r or inside(r["lon"],r["lat"],PROVINCES.get(key))]
    lost=len(rows)-len(good)
    if lost and lost>=max(3,.3*len(rows)):raise SchemaError(f"{lost} of {len(rows)} records are outside the source's area")
    return good,lost
def collect(key,previous,now):
    """One layer: what was read now, or the last good rows with the reason nothing newer was."""
    fn,source=SOURCES[key]
    old=previous.get(key) or {}
    health=old.get("health") or ({"retrieved":old["updated"],"rows":len(old.get("rows",[]))} if (old.get("ok") or old.get("retained")) and old.get("updated") else {})
    try:
        rows=fn()
        observed=getattr(rows,"observed","") or newest(times(key,rows),now)
        notes=list(getattr(rows,"notes",[]))
        rows,lost=placed(key,rows)
        if lost:notes.append("records-dropped")
        h=record(key,health,now,rows=len(rows),observed=observed,notes=notes)
        return {"ok":True,"updated":h["retrieved"],"source":source,"health":h,"rows":rows}
    except Exception as e:
        reason=describe(e)
        print(key,reason,file=sys.stderr)
        h=record(key,health,now,error=reason)
        # The last good rows stay, with the times they were read and observed.
        kept=old.get("rows",[]) if h["retrieved"] else []
        return {"ok":False,"retained":bool(h["retrieved"]),"updated":h["retrieved"],"source":source,"health":h,"rows":kept}
def main():
    """resilience.py <output file> [previous resilience.json]"""
    from resilience_extra import EXTRA
    SOURCES.update(EXTRA)
    now=dt.datetime.now(UTC)
    previous={}
    if len(sys.argv)>2 and Path(sys.argv[2]).exists():
        previous=json.loads(Path(sys.argv[2]).read_text(encoding="utf-8")).get("layers",{})
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        layers=dict(zip(SOURCES,pool.map(lambda k:collect(k,previous,now),SOURCES)))
    output={"schema":1,"updated":stamp(),"layers":layers}
    path=Path(sys.argv[1]); path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(output,ensure_ascii=False,separators=(",",":"),allow_nan=False),encoding="utf-8")
    for k,v in layers.items():
        h=v["health"]
        print(f"{k:18} {'ok    ' if v['ok'] else 'FAILED'} {len(v['rows']):5} rows  data {h.get('observed') or 'undated':20} read {h.get('retrieved') or 'never'}  {' '.join(h.get('notes',[]))} {json.dumps(h['volume']) if h.get('volume') else ''}")
    if not any(v["ok"] for v in layers.values()):print("::error::Every resilience source failed")
if __name__=="__main__": main()
