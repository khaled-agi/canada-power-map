"""NRCan community-level electricity inventory, separate from individual plants.
Capacity and coordinates describe communities, not necessarily individual plant sites.
Never use these rows to allocate province generation or construct grid connections.
"""
import json
import math
import re
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

MODERN="https://maps-cartes.services.geo.ca/server_serveur/rest/services/NRCan/remote_communities_2025_en/MapServer"
LEGACY="https://geoappext.nrcan.gc.ca/arcgis/rest/services/FGP/remote_communities_2018_en/MapServer/0"
CODES={"yukon":"YT","yukon territory":"YT","yt":"YT","northwest territories":"NT","nt":"NT","nunavut":"NU","nu":"NU","alberta":"AB","ab":"AB","british columbia":"BC","bc":"BC","manitoba":"MB","mb":"MB","new brunswick":"NB","nb":"NB","newfoundland and labrador":"NL","nl":"NL","nova scotia":"NS","ns":"NS","ontario":"ON","on":"ON","prince edward island":"PE","pe":"PE","quebec":"QC","québec":"QC","qc":"QC","saskatchewan":"SK","sk":"SK"}
NORTH={"YT","NT","NU"}
def normal(s):
    return re.sub(r"[^a-z0-9]","",str(s).lower())
def num(v):
    try:
        n=float(v)
        return n if math.isfinite(n) and n>=0 else None
    except (ValueError,TypeError):return None
def request(url,params):
    req=Request(url+"?"+urlencode(params),headers={"User-Agent":"CanadaPowerMap/1.0"})
    with urlopen(req,timeout=30) as r:
        result=json.load(r)
    if "error" in result:raise ValueError(str(result["error"])[:300])
    return result
def parse(features,fields,year):
    aliases={f["name"]:f.get("alias",f["name"]) for f in fields}
    def row_value(p,*keys):
        mapped={normal(k):v for k,v in p.items()}
        mapped.update({normal(aliases.get(k,k)):v for k,v in p.items()})
        return next((mapped[normal(k)] for k in keys if normal(k) in mapped and mapped[normal(k)] not in (None,"")),None)
    out={}
    for f in features:
        p=f.get("properties") or f.get("attributes") or {}
        def value(*keys):return row_value(p,*keys)
        name=str(value("COMMUNITYN","Community name","Name of remote community","Community","Name") or "").strip()
        code=CODES.get(str(value("PROVINCE_T","Province/Territory","Province or territory","Province","Territory") or "").strip().lower())
        power=str(value("MAINPOWERS","Main power source","Primary power source","Main source of electricity","Main energy source") or "").strip()
        kind=str(value("COMMUNITYT","Community type") or "").lower()
        status=str(value("COMMUNITYR","Community record status") or "").lower()
        g=f.get("geometry") or {}
        c=g.get("coordinates") or [g.get("x"),g.get("y")]
        if not isinstance(c,list) or len(c)<2:continue
        try:lon,lat=map(float,c[:2])
        except (ValueError,TypeError):continue
        if not name or not code or not power or not (-142<=lon<=-52 and 41<=lat<=84):continue
        if "commercial" in kind or "closed" in status or "inactive" in status:continue
        fossil=num(value("TOTALFFGEN","Total fossil fuel generating capacity (kW)","Total fossil fuel generation capacity (kW)"))
        renewable=num(value("TOTALREGEN","Total renewable energy generation (kW)","Total renewable generating capacity (kW)","Total renewable energy generating capacity (kW)"))
        provider=str(value("NAMEOFSERV","Name of service provider","Service provider","Utility") or "")
        item=dict(name=name,code=code,lon=round(lon,5),lat=round(lat,5),power=power,provider=provider,fossilKw=fossil,renewableKw=renewable,year=year)
        out[(code,name.casefold())]=item
    rows=list(out.values())
    counts={code:sum(r["code"]==code for r in rows) for code in NORTH}
    if any(counts[c]<10 for c in NORTH):raise ValueError("Insufficient northern RCED coverage: "+str(counts))
    return rows
def collect(layer,year):
    meta=request(layer,{"f":"json"})
    d=request(layer+"/query",{"where":"1=1","outFields":"*","outSR":"4326","returnGeometry":"true","f":"geojson","resultRecordCount":1000})
    if d.get("exceededTransferLimit") or d.get("type")!="FeatureCollection" or not isinstance(d.get("features"),list):
        raise ValueError("Incomplete RCED response")
    return parse(d["features"],meta.get("fields",[]),year)
def inventory(cache:Path):
    # Prefer 2025's published map service, discover the actual community point layer.
    # Fall back to the explicitly dated 2018 government inventory, then last-good cache.
    try:
        meta=request(MODERN,{"f":"json"})
        layers=[l for l in meta.get("layers",[]) if "remote communities by main power source" in str(l.get("name","")).lower()]
        if not layers:raise ValueError("2025 RCED point layer not found")
        rows=collect(MODERN+"/"+str(layers[0]["id"]),2025)
    except Exception as e:
        print("2025 RCED unavailable:",str(e)[:200])
        try:
            if cache.exists():
                previous=json.loads(cache.read_text())
                if previous and previous[0].get("year")==2025:return previous
            rows=collect(LEGACY,2018)
        except Exception as e2:
            print("2018 RCED unavailable:",str(e2)[:200])
            if cache.exists():
                try:return json.loads(cache.read_text())
                except (ValueError,OSError):pass
            return []
    cache.parent.mkdir(parents=True,exist_ok=True)
    tmp=cache.with_suffix(".tmp");tmp.write_text(json.dumps(rows,ensure_ascii=False,allow_nan=False));tmp.replace(cache)
    print("RCED:",len(rows),"communities; north:",{c:sum(r["code"]==c for r in rows) for c in sorted(NORTH)},"source year",rows[0]["year"])
    return rows
