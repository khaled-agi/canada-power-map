"""Archive hourly public outage snapshots, with health-aware comparison.
No inferred restoration if a source fails or an outage has no stable identity."""
import datetime as dt, json, sys, statistics
from outage_analytics import restoration, disruption
from pathlib import Path
from urllib.request import urlopen, Request
UTC=dt.timezone.utc
MAX_AGE=5400  # seconds; an older snapshot is never archived as a new observation
def parse(s):return dt.datetime.fromisoformat(s.replace("Z","+00:00"))
def key(r,source):
    # Composite identity is provisional: utilities can move or split outage markers.
    if not r[3]:return None
    return json.dumps([source,round(r[0],4),round(r[1],4),r[3]],separators=(",",":"))
def main():
    root=Path(sys.argv[1]); root.mkdir(parents=True,exist_ok=True)
    d=json.load(urlopen(Request("https://raw.githubusercontent.com/khaled-agi/canada-power-map/live/live.json?ts="+str(int(dt.datetime.now(UTC).timestamp())),headers={"User-Agent":"CanadaPowerMap"}),timeout=30))
    when=parse(d["updated"]); now=dt.datetime.now(UTC); age=(now-when).total_seconds()
    prevpath=root/"tracking.json"
    prev=json.loads(prevpath.read_text()) if prevpath.exists() else {"active":{},"closed":[],"series":[]}
    # Nothing new to record is normal: GitHub often delays the live collection for hours.
    if prev.get("updated")==d["updated"]:
        if age>=MAX_AGE:print(f"::warning::Live snapshot is {age/3600:.1f} h old and already archived; waiting for the next live collection.")
        return
    if not 0<=age<MAX_AGE:raise ValueError("Power snapshot too old")
    good={s["name"] for s in d["sources"] if s["ok"] and s.get("scope")!="planned" and "planned notices only" not in s["name"]}
    active=prev["active"]; seen=set(); closed=prev["closed"]; current=[]
    for r in d["outages"]:
        s=d["sources"][r[9]]
        if not s["ok"]:continue
        k=key(r,s["name"])
        current.append({"lon":r[0],"lat":r[1],"customers":r[2],"province":r[7],"source":s["name"],"start":r[3],"eta":r[4],"cause":r[6]})
        if k is None:continue
        seen.add(k)
        record=active.get(k,{"start":r[3],"source":s["name"],"province":r[7],"cause":r[6],"firstSeen":d["updated"]})
        record.update(lastSeen=d["updated"],misses=0)
        active[k]=record
    for k,a in list(active.items()):
        if k in seen or a["source"] not in good:continue
        a["misses"]=a.get("misses",0)+1
        if a["misses"]>=2:
            # Last seen to second absent gives a conservative interval; not proof of repair.
            try:
                lo=(parse(a["lastSeen"])-parse(a["start"])).total_seconds()/3600
                hi=(when-parse(a["start"])).total_seconds()/3600
                if 0<=lo<=hi<=24*365:closed.append({**a,"lowerHours":round(lo,2),"upperHours":round(hi,2),"inferredEnd":d["updated"]})
            except (ValueError,TypeError):pass
            del active[k]
    closed=closed[-20000:]
    signals={"electricity":{"value":sum(x["customers"] for x in current),"scope":"|".join(sorted(good))}}
    try:
        r=json.load(urlopen(Request("https://raw.githubusercontent.com/khaled-agi/canada-power-map/resilience-data/resilience.json",headers={"User-Agent":"CanadaPowerMap"}),timeout=30))
        for layer_key,label,scope in [("warnings","weather","ECCC alert feature count"),("roads","roads","DriveBC only"),("telecom","internet","IODA CA alert records"),("municipal","municipalWater","Kitchener only")]:
            layer=r.get("layers",{}).get(layer_key,{})
            if layer.get("ok") and 0<=(now-parse(layer["updated"])).total_seconds()<3*3600:
                signals[label]={"value":len(layer["rows"]),"scope":scope}
    except Exception as error:
        print("Auxiliary archive signals unavailable:",type(error).__name__)
    series=prev["series"]+[{"signals":signals,"time":d["updated"],"count":len(current),"customers":sum(x["customers"] for x in current),"coverage":sorted(good),"file":when.strftime("%Y/%m/%d/%H%M")+".json"}]
    file=root/"snapshots"/series[-1]["file"];file.parent.mkdir(parents=True,exist_ok=True);file.write_text(json.dumps({"time":d["updated"],"rows":current,"sources":d["sources"]},separators=(",",":")))
    series=series[-24*90:]
    stats={}
    for p in sorted({x["province"] for x in closed}):
        a=[x["upperHours"] for x in closed if x["province"]==p]
        stats[p]={"n":len(a),"medianUpperHours":round(statistics.median(a),2),"p90UpperHours":round(sorted(a)[max(0,int(.9*len(a)+.999)-1)],2),"meanUpperHours":round(statistics.mean(a),2)}
    current_total=series[-1]["customers"]
    prior=[x["customers"] for x in series[:-1] if x["coverage"]==series[-1]["coverage"]][-168:]
    baseline=statistics.median(prior) if len(prior)>=24 else None
    anomaly={"baseline":baseline,"n":len(prior),"ratio":round(current_total/baseline,2) if baseline and baseline>0 else None}
    public={"updated":d["updated"],"series":series,"stats":stats,"restoration":restoration(closed,active,when),"disruption":disruption(series),"anomaly":anomaly,"method":"Disappearance from two healthy snapshots, not confirmed restoration; composite identities may change. Comparable source coverage required for anomaly baseline."}
    (root/"index.json").write_text(json.dumps(public,separators=(",",":")))
    prevpath.write_text(json.dumps({"active":active,"closed":closed,"series":series,"updated":d["updated"]},separators=(",",":")))
if __name__=="__main__":main()
