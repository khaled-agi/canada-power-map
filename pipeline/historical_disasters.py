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
def date(v,year_only=False,date1904=False):
    if v is None or v=="":return ""
    try:
        x=float(v)
        if year_only and 1900<=x<=2100 and x.is_integer():return str(int(x))
        if 1<=x<=90000:
            # Excel's fictitious 1900-02-29 affects serials below 60.
            origin=dt.date(1904,1,1) if date1904 else dt.date(1899,12,31) if x<60 else dt.date(1899,12,30)
            return (origin+dt.timedelta(days=int(x))).isoformat()
        if date1904 and x==0:return "1904-01-01"
        return ""
    except (ValueError,TypeError):pass
    for fmt in ("%Y-%m-%d","%Y-%m-%d %H:%M:%S","%m/%d/%Y","%Y/%m/%d"):
        try:return dt.datetime.strptime(str(v),fmt).date().isoformat()
        except ValueError:pass
    try:return dt.datetime.fromisoformat(str(v).replace("Z","+00:00")).date().isoformat()
    except ValueError:return ""
def read_xlsx(data):
    z=zipfile.ZipFile(io.BytesIO(data)); shared=[]
    wp=ET.fromstring(z.read("xl/workbook.xml")).find("s:workbookPr",NS) if "xl/workbook.xml" in z.namelist() else None
    date1904=wp is not None and wp.get("date1904") in ("1","true")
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
            start_key=next((k for k in rec if any(x in k for x in ("start date","event start","begin date")) and rec[k]),"")
            if not start_key:start_key=next((k for k in rec if "year" in k and rec[k]),"")
            end_key=next((k for k in rec if any(x in k for x in ("end date","event end")) and rec[k]),"")
            start=date(rec.get(start_key),"year" in start_key and "date" not in start_key,date1904)
            end=date(rec.get(end_key),False,date1904)
            if not start:continue
            yield {"id":str(pick("event id") or str(row.get("r"))+"-"+name),"name":str(pick("event name","event title","event location","location","place") or kind)[:220],"kind":kind,"start":start,"end":end,"region":str(pick("province","territory","location","place"))[:220]}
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
