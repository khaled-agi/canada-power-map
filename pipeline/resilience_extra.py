"""Additional official and research data feeds; no fabricated observations."""
import csv, io, datetime as dt, math, os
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
    for f in items("citypageweather-realtime",{}):
        p=f["properties"]; xy=point(f.get("geometry"))
        if not xy: continue
        current=p.get("currentConditions") or {}
        def frame(x):
            w=x.get("wind") or {}
            return dict(time=val(x.get("timestamp")),temp=num(x.get("temperature")),condition=val(x.get("condition")) or "",conditionFr=val(x.get("condition"),"fr") or "",wind=num(w.get("speed")),gust=num(w.get("gust")),pop=num(x.get("lop")))
        forecasts=[frame(x) for x in sequence((p.get("hourlyForecastGroup") or {}).get("hourlyForecasts")) if x.get("timestamp")]
        now=frame(current)
        if not forecasts and now["temp"] is None: continue
        rows.append(dict(id=str(p.get("id") or f.get("id")),name=val(p.get("name")) or "",nameFr=val(p.get("name"),"fr") or "",province=str(p.get("id") or f.get("id","")).split("-")[0].upper(),lon=xy[0],lat=xy[1],time=val(p.get("lastUpdated")) or now["time"],current=now,hours=forecasts))
    if not rows: raise ValueError("No weather observations or forecasts")
    return rows
def fires():
    source=read("https://cwfis.cfs.nrcan.gc.ca/downloads/hotspots/hotspots.csv")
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
    url="https://api.ioda.inetintel.cc.gatech.edu/v2/outages/alerts?"+urlencode({"entityType":"country","entityCode":"CA","from":now-86400,"until":now})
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
def warnings():
    out=[]
    for f in items("weather-alerts",{}):
        p=f["properties"]; g=f.get("geometry") or {}
        # Preserve agency alert wording; no invented polygon centres or severity.
        out.append(dict(id=str(f.get("id","")),properties=p,geometry=g))
    return out
EXTRA={
 "weather":(weather,"https://weather.gc.ca/"),
 "fires":(fires,"https://cwfis.cfs.nrcan.gc.ca/"),
 "telecom":(telecom,"https://ioda.inetintel.cc.gatech.edu/country/CA"),
 "warnings":(warnings,"https://weather.gc.ca/warnings/index_e.html"),
}
