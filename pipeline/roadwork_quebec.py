"""MTMD's documented, in-progress roadwork GeoJSON; separate from BC Open511."""
import hashlib
import json
import math
from resilience import get

URL = "https://ws.mapserver.transports.gouv.qc.ca/swtq?outfile=TravauxRoutiers&outputformat=geojson&request=getfeature&service=wfs&srsname=EPSG%3A4326&typename=ms%3Achantiers_mtmdet&version=2.0.0"

def coordinate(c):
    return isinstance(c, list) and len(c) >= 2 and all(isinstance(x, (int, float)) and math.isfinite(x) for x in c[:2]) and -81 <= c[0] <= -56 and 44 <= c[1] <= 63

def parse(data):
    if not isinstance(data, dict) or data.get("type") != "FeatureCollection" or not isinstance(data.get("features"), list):
        raise ValueError("Unrecognized MTMD feature collection")
    features = data["features"]
    if isinstance(data.get("numberMatched"), int) and data["numberMatched"] > len(features):
        raise ValueError("Incomplete MTMD response")
    rows = {}
    for f in features:
        g = f.get("geometry") or {}
        coords = g.get("coordinates")
        lines = [coords] if g.get("type") == "LineString" else coords if g.get("type") == "MultiLineString" else []
        if not isinstance(lines, list) or not lines or not all(isinstance(line, list) and len(line) >= 2 and all(coordinate(c) for c in line) for line in lines):
            continue
        line = max(lines, key=len)
        lon, lat = line[len(line)//2][:2]
        p = {str(k).lower(): v for k,v in (f.get("properties") or {}).items()}
        def field(*keys):
            return next((str(p[k]) for k in keys if p.get(k) not in (None, "")), "")
        route = field("route", "nom_route", "numero_route", "no_route", "nom_rte")
        description = field("description", "desc_travaux", "travaux", "entrave", "type_entrave", "commentaire")
        identity = str(f.get("id") or hashlib.sha256(json.dumps(g,sort_keys=True).encode()).hexdigest()[:24])
        rows[identity] = dict(id="qc:"+identity, name="Québec roadwork"+(" — "+route if route else ""), nameFr="Travaux routiers"+(" — "+route if route else ""), province="QC", lon=lon, lat=lat, time="", kind="Roadwork / Travaux", description=description, geometry=g)
    if features and not rows:
        raise ValueError("MTMD coordinate/geometry schema not recognized")
    return list(rows.values())

def collect_quebec():
    return parse(get(URL))
