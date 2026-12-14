"""Read the public Canadian Disaster Database XLSX without third-party dependencies."""
import datetime as dt, io, re, zipfile, xml.etree.ElementTree as ET
from urllib.request import Request,urlopen
URL="https://open.canada.ca/data/dataset/1c3d15f9-9cfa-4010-8462-0d67e493d9b9/resource/c701e05e-4554-4c96-b7c9-0ec4a845fe91/download/cdd-extract-1.xlsx"
NS={"s":"http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
def norm(v):
    v=re.sub(r"([a-z])([A-Z])",r"\1 \2",str(v))
    return re.sub(r"[^a-z0-9]+"," ",v.lower()).strip()
def cell_index(ref):
    letters=re.match(r"[A-Z]+",ref or "")
    n=0
    for c in letters[0] if letters else "A":n=n*26+ord(c)-64
    return n-1
def date(v):
    if not v:return ""
    try:
        x=float(v)
        if 1900<=x<=2100 and x.is_integer():return str(int(x))
        if 1000<=x<=90000:return (dt.date(1899,12,30)+dt.timedelta(days=x)).isoformat()
    except (ValueError,TypeError):pass
    return str(v)[:40]
def read_xlsx(data):
    z=zipfile.ZipFile(io.BytesIO(data)); shared=[]
    if "xl/sharedStrings.xml" in z.namelist():
        shared=["".join(x.text or "" for x in n.findall(".//s:t",NS)) for n in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("s:si",NS)]
    for name in sorted(n for n in z.namelist() if re.fullmatch(r"xl/worksheets/sheet\d+\.xml",n)):
        root=ET.fromstring(z.read(name)); headers=None
        for row in root.findall(".//s:row",NS):
            vals={}
            for c in row.findall("s:c",NS):
                v=c.findtext("s:v","",NS); typ=c.get("t")
                if typ=="s" and v:v=shared[int(v)]
                if typ=="inlineStr":v="".join(n.text or "" for n in c.findall(".//s:t",NS))
                vals[cell_index(c.get("r"))]=v
            if headers is None:
                h={k:norm(v) for k,v in vals.items()}
                if any("event type" in v or "disaster type" in v or v=="type" for v in h.values()) and any("date" in v or "year" in v for v in h.values()):headers=h
                continue
            rec={h:vals.get(k,"") for k,h in headers.items()}
            kind=next((v for k,v in rec.items() if ("type description" in k or "type name" in k) and v),"") or next((v for k,v in rec.items() if ("event type" in k or "disaster type" in k or k=="type") and v),"")
            if not re.search(r"flood|storm|hurricane|wildfire|forest fire|tornado|cold|heat|drought|earthquake|landslide|power failure|ice|snow|blizzard|avalanche|wind|hail",kind,re.I):continue
            def pick(*keys):
                return next((v for k,v in rec.items() if v and any(x in k for x in keys)),"")
            yield {"id":str(len(vals))+"-"+str(row.get("r"))+"-"+name,"name":str(pick("event name","event title","event location","location","place") or kind)[:220],"kind":kind,"start":date(pick("start date","event start","begin date","year")),"end":date(pick("end date","event end")),"region":str(pick("province","territory","location","place"))[:220]}
def catalogue():
    with urlopen(Request(URL,headers={"User-Agent":"CanadaPowerMap/1.0"}),timeout=50) as r: data=r.read(20_000_000)
    rows=list(read_xlsx(data))
    if not rows:
        z=zipfile.ZipFile(io.BytesIO(data))
        for n in z.namelist():
            if re.fullmatch(r"xl/worksheets/sheet\d+\.xml",n):
                root=ET.fromstring(z.read(n)); print("CDD sheet",n,"rows",len(root.findall(".//s:row",NS)))
        raise ValueError("Historical catalogue schema not recognized")
    return rows
