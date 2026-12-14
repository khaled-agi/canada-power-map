"""Descriptive historical infrastructure analytics. Not official restoration forecasts."""
import math, statistics
from datetime import datetime
def parse(t): return datetime.fromisoformat(t.replace("Z","+00:00"))
def km(samples, elapsed, horizon):
    # samples: (observed hours, closed=True or right-censored=False)
    # Closure time uses the upper observation bound, not verified restoration.
    at_risk=sum(t>=elapsed for t,_ in samples)
    if at_risk<20 or sum(c for _,c in samples)<30:return None
    times=sorted(set(t for t,c in samples if c and elapsed<t<=elapsed+horizon))
    surv=1.0
    for t in times:
        n=sum(x>=t for x,_ in samples);d=sum(x==t and c for x,c in samples)
        if not n:continue
        surv*=1-d/n
    if not any(t>=elapsed+horizon for t,_ in samples):return None
    return {"probability":round(1-surv,3),"atRisk":at_risk,"horizonHours":horizon}
def restoration(closed,active,when):
    groups={}
    for c in closed:
        if c.get("upperHours") is not None:groups.setdefault(c["province"],[]).append((c["upperHours"],True))
    for a in active.values():
        try:
            # A missed or failed source is censored at last confirmed observation.
            dur=(parse(a["lastSeen"])-parse(a["start"])).total_seconds()/3600
            if 0<=dur<=8760:groups.setdefault(a["province"],[]).append((dur,False))
        except (ValueError,KeyError,TypeError):pass
    result={}
    for p,s in groups.items():
        for elapsed in [0,1,3,6,12,24,48,72]:
            values=[km(s,elapsed,h) for h in [3,6,12,24]]
            if any(v is not None for v in values):
                result.setdefault(p,{})[str(elapsed)]={str(v["horizonHours"]):v for v in values if v}
    return result
def percentile(current,prior,min_samples=24):
    if len(prior)<min_samples:return None
    return round(100*(sum(x<current for x in prior)+.5*sum(x==current for x in prior))/len(prior),1)
def disruption(series):
    if not series:return {"components":{},"index":None}
    now=series[-1]; components={}
    for name,cur in now.get("signals",{}).items():
        if cur.get("value") is None:continue
        prior=[s["signals"][name]["value"] for s in series[:-1] if name in s.get("signals",{}) and s["signals"][name].get("scope")==cur["scope"] and s["signals"][name].get("value") is not None][-168:]
        v=percentile(cur["value"],prior)
        components[name]={"percentile":v,"n":len(prior),"value":cur["value"],"scope":cur["scope"]}
    ready=[c["percentile"] for c in components.values() if c["percentile"] is not None]
    return {"components":components,"index":round(statistics.mean(ready),1) if len(ready)>=3 else None,"method":"Equal-weight mean of component empirical percentiles; 24 comparable prior samples per component, at least three components. Descriptive burden only, not probability or national completeness."}
