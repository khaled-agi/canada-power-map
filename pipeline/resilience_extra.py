"""Additional official and research data feeds; no fabricated observations."""
import csv, io, datetime as dt, math, os, re
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from resilience import read, get, items, point, stamp

def val(x,lang="en"):
    if isinstance(x,dict):
        return val(x.get("value",x.get(lang)),lang)
    return x
def num(x):
    try:
        v=float(val(x))
        return v if math.isfinite(v) else None
    except (ValueError,TypeError): return None
def sequence(x):
    return x if isinstance(x,list) else [x] if isinstance(x,dict) else []
def weather():
    rows=[]
    now_time=dt.datetime.now(dt.timezone.utc)
    for f in items("citypageweather-realtime",{}):
        p=f["properties"]; xy=point(f.get("geometry"))
        if not xy: continue
        current=p.get("currentConditions") or {}
        def frame(x):
            w=x.get("wind") or {}
            return dict(time=val(x.get("timestamp")),temp=num(x.get("temperature")),condition=val(x.get("condition")) or "",conditionFr=val(x.get("condition"),"fr") or "",wind=num(w.get("speed")),gust=num(w.get("gust")),pop=num(x.get("lop")))
        forecasts=[frame(x) for x in sequence((p.get("hourlyForecastGroup") or {}).get("hourlyForecasts")) if x.get("timestamp")]
        now=frame(current)
        def fresh(x):
            try:return abs((dt.datetime.fromisoformat(str(x["time"]).replace("Z","+00:00"))-now_time).total_seconds())<=26*3600
            except (ValueError,TypeError):return False
        forecasts=[x for x in forecasts if fresh(x)]
        if not forecasts and (now["temp"] is None or not fresh(now)):continue
        rows.append(dict(id=str(p.get("id") or f.get("id")),name=val(p.get("name")) or "",nameFr=val(p.get("name"),"fr") or "",province=str(p.get("id") or f.get("id","")).split("-")[0].upper(),lon=xy[0],lat=xy[1],time=val(p.get("lastUpdated")) or now["time"],current=now,hours=forecasts))
    if not rows: raise ValueError("No weather observations or forecasts")
    return rows
def fires():
    folder="https://cwfis.cfs.nrcan.gc.ca/downloads/hotspots/"
    # The undated file is no longer always published. Select the newest dated archive.
    listing=read(folder)
    names=sorted(set(re.findall(r"\b20\d{6}\.csv\b",listing)))
    if not names:raise ValueError("No dated CWFIS hotspot files")
    newest=names[-1]
    day=dt.datetime.strptime(newest[:8],"%Y%m%d").date()
    if (dt.datetime.now(dt.timezone.utc).date()-day).days>3:raise ValueError("Latest hotspot archive is more than three days old")
    source=read(folder+newest)
    r=csv.DictReader(io.StringIO(source.lstrip("\ufeff")))
    if not {"lat","lon","rep_date"}.issubset(set(r.fieldnames or [])): raise ValueError("Hotspot schema not recognized")
    out=[]
    for i,p in enumerate(r):
        x,y=num(p["lon"]),num(p["lat"])
        if x is None or y is None or not (-141<=x<=-52 and 41<=y<=84):continue
        when=p["rep_date"].replace(" ","T")
        if not when.endswith("Z") and "+" not in when:when+="Z"
        out.append(dict(id=str(i),name="Satellite thermal hotspot",lon=x,lat=y,time=when,sensor=p.get("sensor",""),fwi=num(p.get("fwi"))))
    return out
def telecom():
    now=int(dt.datetime.now(dt.timezone.utc).timestamp())
    args=urlencode({"entityType":"country","entityCode":"CA","from":now-86400,"until":now})
    hosts=["https://api.ioda.inetintel.cc.gatech.edu","https://api.ioda.caida.org"]
    last=None
    # Try both documented country-specific and query-parameter alert routes.
    # Do not mix summaries with signal-level alerts in the same history metric.
    urls=[hosts[0]+"/v2/outages/alerts/country/CA?"+urlencode({"from":now-86400,"until":now}),hosts[0]+"/v2/outages/alerts?"+args,hosts[1]+"/v2/outages/alerts?"+args]
    for url in urls:
        try:
            d=get(url)
            if not isinstance(d.get("data"),list):raise ValueError("IODA data schema not recognized")
            rows=[]
            for i,p in enumerate(d["data"]):
                entity=p.get("entity") or {}
                code=entity.get("code",p.get("entityCode"))
                if str(code).upper()!="CA":continue
                ts=p.get("time")
                try: when=dt.datetime.fromtimestamp(float(ts),dt.timezone.utc).isoformat()
                except (ValueError,TypeError,OverflowError):when=str(ts or "")
                rows.append(dict(id=str(i),name="Canada internet signal",time=when,level=str(p.get("level","")),signal=str(p.get("datasource","")),value=p.get("value")))
            return rows
        except (HTTPError,URLError,TimeoutError,ValueError) as e:last=e
    raise RuntimeError("IODA endpoints unavailable: "+str(last))
def warnings():
    out=[]
    for f in items("weather-alerts",{}):
        p=f["properties"]; g=f.get("geometry") or {}
        # Preserve agency alert wording; no invented polygon centres or severity.
        out.append(dict(id=str(f.get("id","")),properties=p,geometry=g))
    return out
def municipal_water():
    # Official City of Kitchener hourly water-main break inventory.
    url="https://services1.arcgis.com/qAo1OsXi67t7XgmS/ArcGIS/rest/services/Water_Main_Breaks/FeatureServer/0/query"
    now=dt.datetime.now(dt.timezone.utc)
    cutoff=(now-dt.timedelta(days=14)).strftime("%Y-%m-%d %H:%M:%S")
    where="STATUS IN ('UNDER INVESTIGATION','TO BE REPAIRED TOMORROW','REPAIR IN PROGRESS') AND STATUS_DATE >= TIMESTAMP '"+cutoff+"'"
    d=get(url+"?"+urlencode({"where":where,"outFields":"OBJECTID,STREET,STATUS,STATUS_DATE,INCIDENT_DATE,HOUR_IMPACTED,UNITS_IMPACTED","outSR":"4326","returnGeometry":"true","f":"geojson"}))
    if d.get("exceededTransferLimit") or not isinstance(d.get("features"),list):raise ValueError("Incomplete Kitchener response")
    rows=[]
    for f in d["features"]:
        p=f["properties"];xy=point(f.get("geometry"))
        if not xy:continue
        raw=p.get("STATUS_DATE")
        when=dt.datetime.fromtimestamp(raw/1000,dt.timezone.utc).isoformat() if isinstance(raw,(int,float)) else str(raw or "")
        rows.append(dict(id=str(p["OBJECTID"]),name="Kitchener — "+str(p.get("STREET") or "Water-main incident"),province="ON",lon=xy[0],lat=xy[1],time=when,status=p.get("STATUS"),eta=p.get("HOUR_IMPACTED"),impact=p.get("UNITS_IMPACTED")))
    return rows

def calgary_water():
    # City-published current water-main break map, not a verified service-outage count.
    url="https://gis.calgary.ca/arcgis/rest/services/pub_CalgaryDotCa/Events/MapServer/3/query"
    params={"where":"1=1","outFields":"OBJECTID,HOUSEHOLDS_IMPACTED,BUSINESS_IMPACTED,COMMUNITY_NAME,UPDATED_DATE,TYPEWORK,WATER_WAGON_STATUS,PRIORITY","outSR":"4326","returnGeometry":"true","f":"geojson"}
    return parse_calgary_water(get(url+"?"+urlencode(params)))

def parse_calgary_water(d):
    if d.get("exceededTransferLimit") or d.get("type")!="FeatureCollection" or not isinstance(d.get("features"),list):
        raise ValueError("Incomplete or invalid Calgary response")
    rows=[]
    for f in d["features"]:
        p={str(k).upper():v for k,v in (f.get("properties") or {}).items()}
        xy=point(f.get("geometry"))
        if not xy or not (-114.4<=xy[0]<=-113.7 and 50.8<=xy[1]<=51.3) or p.get("OBJECTID") is None:continue
        raw=p.get("UPDATED_DATE")
        try:
            when=dt.datetime.fromtimestamp(raw/1000,dt.timezone.utc).isoformat() if isinstance(raw,(int,float)) else dt.datetime.fromisoformat(str(raw).replace("Z","+00:00")).isoformat()
        except (ValueError,TypeError,OverflowError,OSError):when=""
        rows.append(dict(id="calgary:"+str(p["OBJECTID"]),name="Calgary — "+str(p.get("COMMUNITY_NAME") or "Water-main record"),province="AB",lon=xy[0],lat=xy[1],time=when,status=str(p.get("TYPEWORK") or "Reported water-main record"),impact=p.get("HOUSEHOLDS_IMPACTED"),businesses=p.get("BUSINESS_IMPACTED"),description=str(p.get("WATER_WAGON_STATUS") or "")))
    if d["features"] and not rows:raise ValueError("Calgary geometry or field schema not recognized")
    return rows

def warming():
    # Publish designated sites, not an inferred open status.
    from resilience import Tables
    url="https://www.toronto.ca/community-people/housing-shelter/homeless-help/toronto-warming-centres/"
    parser=Tables();parser.feed(read(url))
    rows=[]
    for region,table in parser.tables:
        for r in table:
            if len(r)<2 or "Address:" not in r[1] or "Operator:" not in r[1]:continue
            # Limit to publicly designated municipal sites; no private locations.
            m=re.search(r"Address:\s*(.+?)(?:\s*\(Directions\)|\s*Intersection:|\s*Operator:)",r[1])
            if not m:continue
            rows.append(dict(id=str(len(rows)),name=r[0],address=m.group(1).strip(),province="ON",city="Toronto",status="Availability not confirmed",details=r[1][:650]))
    if not rows:raise ValueError("Warming centre table not recognized")
    return rows
from roadwork_quebec import collect_quebec
from historical_disasters import catalogue
EXTRA={
 "roadsQc":(collect_quebec,"https://www.quebec511.gouv.qc.ca/"),
 "weather":(weather,"https://weather.gc.ca/"),
 "fires":(fires,"https://cwfis.cfs.nrcan.gc.ca/"),
 "telecom":(telecom,"https://ioda.inetintel.cc.gatech.edu/country/CA"),
 "warnings":(warnings,"https://weather.gc.ca/warnings/index_e.html"),
 "municipalCalgary":(calgary_water,"https://www.calgary.ca/water/water-utility/water-outages.html"),
 "municipal":(municipal_water,"https://www.kitchenerutilities.ca/safety/outages-and-news/outages/"),
 "disasters":(catalogue,"https://open.canada.ca/data/en/dataset/1c3d15f9-9cfa-4010-8462-0d67e493d9b9"),
 "warming":(warming,"https://www.toronto.ca/community-people/housing-shelter/homeless-help/toronto-warming-centres/"),
}
