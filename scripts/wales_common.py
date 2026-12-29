"""
Shared helpers for the Welsh importers (WALES-ROLLOUT-PLAN.md §5). Standard library only.

  wfs(layer, ...)        DataMapWales WFS (NRW and Welsh Government layers, OGL v3), paged, lon/lat
  arcgis(url, ...)       an ArcGIS FeatureServer layer, paged (Dŵr Cymru's feeds and annual returns)
  simplify_geometry(g)   Douglas-Peucker on a GeoJSON (Multi)Polygon, outer rings kept
  match_points(a, b)     pair each point in `a` with the best point in `b` within a radius, preferring
                         a shared word in the names (Dŵr Cymru's live feed carries no permit number)
"""
import datetime
import os, json
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

WFS = "https://datamap.gov.wales/geoserver/ows"
DCWW = "https://services3.arcgis.com/KLNF7YxtENPLYVey/arcgis/rest/services"
DCWW_LIVE = f"{DCWW}/Spill_Prod__External/FeatureServer/0"
DCWW_NAME = "Dŵr Cymru Welsh Water"
NRW_ATTRIBUTION = "Contains Natural Resources Wales information © Natural Resources Wales and Database Right"
UA = {"User-Agent": "river-hub-importer"}


def q(v):
    return "null" if v is None or v == "" else "'" + str(v).replace("'", "''") + "'"


def _get(url, tries=5):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300) as r:
                return json.load(r)
        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError):
            if i == tries - 1:
                raise
            time.sleep(5 * (i + 1))


def wfs(layer, props=None, bbox=None, cql=None, page=2000):
    """Every feature of a DataMapWales layer. bbox = (west, south, east, north) in lon/lat."""
    out, start = [], 0
    while True:
        p = {"service": "WFS", "version": "2.0.0", "request": "GetFeature", "typeNames": layer,
             "outputFormat": "application/json", "srsName": "EPSG:4326", "count": page, "startIndex": start}
        if props:
            p["propertyName"] = ",".join(props)
        if bbox:
            p["bbox"] = ",".join(str(x) for x in bbox) + ",EPSG:4326"
        if cql:
            p["CQL_FILTER"] = cql
        d = _get(WFS + "?" + urllib.parse.urlencode(p))
        feats = d.get("features", [])
        out += feats
        if len(feats) < page:
            return out
        start += len(feats)


def arcgis(url, where="1=1", fields="*", geometry=True, bbox=None, page=1000):
    """bbox = (west, south, east, north) in lon/lat."""
    out, off = [], 0
    while True:
        p = {"where": where, "outFields": fields, "returnGeometry": "true" if geometry else "false",
             "outSR": 4326, "resultOffset": off, "resultRecordCount": page, "f": "json"}
        if bbox:
            p.update({"geometry": ",".join(str(x) for x in bbox), "geometryType": "esriGeometryEnvelope",
                      "inSR": 4326, "spatialRel": "esriSpatialRelIntersects"})
        d = _get(url + "/query?" + urllib.parse.urlencode(p))
        if "error" in d:
            sys.exit(f"{url}: {d['error']}")
        feats = d.get("features", [])
        out += feats
        if len(feats) < page and not d.get("exceededTransferLimit"):
            return out
        off += len(feats)


# --- geometry -----------------------------------------------------------------------------------------

def _perp(p, a, b):
    (x, y), (x1, y1), (x2, y2) = p, a, b
    dx, dy = x2 - x1, y2 - y1
    if dx == 0 and dy == 0:
        return math.hypot(x - x1, y - y1)
    t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)))
    return math.hypot(x - (x1 + t * dx), y - (y1 + t * dy))


def simplify(points, tol):
    """Douglas-Peucker, iterative."""
    if len(points) < 3:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        s, e = stack.pop()
        best, idx = 0.0, None
        for i in range(s + 1, e):
            d = _perp(points[i], points[s], points[e])
            if d > best:
                best, idx = d, i
        if idx is not None and best > tol:
            keep[idx] = True
            stack += [(s, idx), (idx, e)]
    return [p for p, k in zip(points, keep) if k]


def simplify_geometry(g, tol=0.0002, digits=5):
    """GeoJSON Polygon/MultiPolygon -> simplified MultiPolygon (outer rings only)."""
    polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
    out = []
    for poly in polys:
        ring = simplify([(round(c[0], digits), round(c[1], digits)) for c in poly[0]], tol)
        if ring and ring[0] != ring[-1]:
            ring.append(ring[0])
        if len(ring) >= 4:
            out.append([ring])
    return {"type": "MultiPolygon", "coordinates": out}


def geojson_sql(g):
    return f"ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON({q(json.dumps(g, separators=(',', ':')))}), 4326))"


def bounds(geoms):
    xs, ys = [], []
    for g in geoms:
        polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
        for poly in polys:
            for x, y, *_ in poly[0]:
                xs.append(x)
                ys.append(y)
    return min(xs), min(ys), max(xs), max(ys)   # west, south, east, north


# --- matching -----------------------------------------------------------------------------------------

STOP = {"storm", "overflow", "cso", "sso", "so", "sps", "wwtw", "stw", "pumping", "station", "ps", "combined",
        "sewer", "sewage", "treatment", "works", "the", "of", "and", "rd", "road", "st", "on", "network", "at"}


def metres(a, b):
    (x1, y1), (x2, y2) = a, b
    return math.hypot((x1 - x2) * 111320 * math.cos(math.radians((y1 + y2) / 2)), (y1 - y2) * 110540)


def words(s):
    return {w for w in re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).split() if w not in STOP and len(w) > 1}


def best_match(point, name, candidates, radius=100):
    """candidates: [(point, name, payload)]. Returns (payload, distance_m, shared_words) or None."""
    lw = words(name)
    near = [(metres(point, p), n, pl) for p, n, pl in candidates]
    near = [t for t in near if t[0] <= radius]
    if not near:
        return None
    d, n, pl = min(near, key=lambda t: (-len(lw & words(t[1])), t[0]))
    return pl, d, len(lw & words(n))


def dcww_live(bbox):
    """Dŵr Cymru's live outlets in a bbox: [(dcww_id, name, (lon, lat), receiving_water)]."""
    feats = arcgis(DCWW_LIVE, fields="DCWW_ID,asset_name,Receiving_Water", bbox=bbox)
    return [(f["attributes"]["DCWW_ID"], f["attributes"]["asset_name"], (f["geometry"]["x"], f["geometry"]["y"]),
             f["attributes"]["Receiving_Water"]) for f in feats if f.get("geometry") and f["attributes"].get("DCWW_ID")]


# Dŵr Cymru's annual EDM returns, one layer per year; field names differ a little between years, so
# fields are found by prefix.
DCWW_ANNUAL = {2022: "EDM2022", 2023: "EDM_2023", 2024: "EDM_2024", 2025: "EDM_2025"}
# field-name prefixes per column; EDM_2023 uses its own names (and has no % data or discharge type)
ANNUAL_FIELDS = {"site": "Permitted_site_name", "permit": ("NRW_permit_reference", "Permit_reference", "Permit_Number"),
                 "activity": "Activity_Reference", "duration": ("Duration_of_all_spills", "Total_Duration_hours"),
                 "counted": ("No__of_block_counted_spills", "Counted_Spills_using_12_24"), "pct": "Percentage_complete_data",
                 "type": "Storm_discharge", "lat": "Latitude", "lon": "Longitude"}


def _field(attrs, prefixes):
    for k in attrs:
        if any(k.startswith(p) for p in ((prefixes,) if isinstance(prefixes, str) else prefixes)):
            return attrs[k]
    return None


def dcww_annual(year, bbox):
    """One year of Dŵr Cymru's annual returns inside a bbox: list of dicts with the ANNUAL_FIELDS keys."""
    layer = DCWW_ANNUAL.get(year)
    if not layer:
        return []
    # the layer id isn't always 0 (EDM_2023 is layer 3), so look it up
    info = _get(f"{DCWW}/{layer}/FeatureServer?f=json")
    lid = (info.get("layers") or [{"id": 0}])[0]["id"]
    rows = []
    for f in arcgis(f"{DCWW}/{layer}/FeatureServer/{lid}", bbox=bbox):
        a = f["attributes"]
        r = {k: _field(a, p) for k, p in ANNUAL_FIELDS.items()}
        g = f.get("geometry") or {}
        r["lon"], r["lat"] = r["lon"] or g.get("x"), r["lat"] or g.get("y")
        if r["lon"] is not None and r["lat"] is not None:
            rows.append(r)
    return rows


def annual_pick(rows, live):
    """{dcww_id: ((shared words, -distance), row)}: the one annual-return row that is each live outlet's own,
    the closest and best-named within 100 m. Neighbouring permits can sit within 100 m of the same outlet;
    only the winner is its permit. Used for the yearly figures and for the spill history, so both always
    describe the same permit."""
    best = {}
    for r in rows:
        m = best_match((r["lon"], r["lat"]), r["site"], live, radius=100)
        if m and (m[0] not in best or (m[2], -m[1]) > best[m[0]][0]):
            best[m[0]] = ((m[2], -m[1]), r)
    return best


# Dŵr Cymru's outlets in England report to the EA, whose files key them by a unique id (DCW00125) rather
# than a permit. The EA's all-years annual return carries both.
EA_ANNUAL = ("https://services1.arcgis.com/JZM7qJpmv7vJ0Hzx/arcgis/rest/services/"
             "edm_annual_returns_all_years_public/FeatureServer/0")


def dcww_ea_ids():
    """{unique id: {permit, site, lon, lat}} for Dŵr Cymru's outlets in England."""
    out = {}
    for f in arcgis(EA_ANNUAL, where="unique_id LIKE 'DCW%'",
                    fields="unique_id,permit_reference_ea_condat,site_name_wasc_op_name,site_name_ea_condat"):
        a, g = f["attributes"], f.get("geometry") or {}
        out.setdefault(a["unique_id"], {"permit": a["permit_reference_ea_condat"], "lon": g.get("x"), "lat": g.get("y"),
                                        "site": a["site_name_wasc_op_name"] or a["site_name_ea_condat"] or ""})
    return out


def asset_type(text, name=""):
    """Dŵr Cymru's storm discharge asset type (or the outlet name) -> River Hub asset_type."""
    t = f"{text or ''} {name or ''}".lower()
    if "tank" in t:
        return "storm_tank"
    if "wwtw" in t or "treatment" in t or " stw" in t:
        return "sewage_treatment_works"
    if "pumping" in t or "sps" in t or "pump" in t:
        return "pumping_station"
    return "combined_sewer_overflow"


# --- NRW telemetry (rain gauges) -----------------------------------------------------------------------
# api.naturalresources.wales/telemetry/api (OGL, no key): /stations, /measures, /readings?measureId=…
# Rainfall measures are 15-minute totals ("H055477663 Rainfall Total 15min"); history goes back to early
# 2024. The API rate-limits (429 "Try again in N seconds"), so requests are paced and retried.
NRW_TELEMETRY = "https://api.naturalresources.wales/telemetry/api"
NRW_MEASURE_PREFIX = "nrw:"   # rainfall_stations.ea_measure_rainfall for an NRW gauge: "nrw:<measure id>"


def nrw_get(path, params=None, tries=8):
    url = NRW_TELEMETRY + path + ("?" + urllib.parse.urlencode(params) if params else "")
    for i in range(tries):
        time.sleep(0.5)
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500 or i == tries - 1:
                raise
            m = re.search(r"(\d+) seconds", e.read().decode("utf-8", "replace"))
            time.sleep(min(int(m.group(1)) + 1 if m else 10 * (i + 1), 90))
        except (urllib.error.URLError, TimeoutError, OSError):
            if i == tries - 1:
                raise
            time.sleep(10 * (i + 1))


def nrw_daily_rainfall(measure_id, start, end):
    """{date: mm} daily totals (UTC days) from a 15-minute rainfall measure, start..end as dates,
    fetched in quarter-year windows (a year is ~35,000 readings). Days with gaps are left out."""
    import datetime as dt
    totals, counts, d0 = {}, {}, dt.date.fromisoformat(start)
    stop = dt.date.fromisoformat(end)
    while d0 <= stop:
        d1 = min(d0 + dt.timedelta(days=91), stop + dt.timedelta(days=1))
        for r in nrw_get("/readings", {"measureId": measure_id, "start": f"{d0}T00:00:00Z",
                                       "end": f"{d1}T00:00:00Z"}) or []:
            ts, v = (r.get("timestamp") or "")[:19], r.get("value")
            # a 15-minute total is stamped at the end of its period: 00:00 belongs to the day before
            try:
                t = dt.datetime.fromisoformat(ts.replace(" ", "T")) - dt.timedelta(minutes=15)
                mm = float(v)
            except (TypeError, ValueError):
                continue
            if mm < 0 or mm > 200:   # out-of-range telemetry
                continue
            day = t.date().isoformat()
            totals[day] = totals.get(day, 0.0) + mm
            counts[day] = counts.get(day, 0) + 1
        d0 = d1
    # a day with gaps (a gauge outage) would read as dry and make spills look like dry spills, so only
    # days with at least 87 of their 96 readings are kept; today is kept as it fills up
    today = dt.datetime.utcnow().date().isoformat()
    return {d: round(v, 1) for d, v in totals.items()
            if start <= d <= end and (counts[d] >= 87 or d == today)}


# Permits consolidated part-way through a year. In 2024 DCWW moved ~150 overflows onto new consolidated
# permits and reported each one twice: the surrendered permit (Jan to the switch date) and the new one
# (after it). The EDM_2024 map layer carries only the new permit's row, so on its own it undercounts
# those overflows (Beulah WwTW: layer 55, true 211 + 55 = 266). The full return spreadsheet has both rows.
# A pair shares "Water company's asset ID" and the old permit's surrender date is close to the new
# permit's EDM effective date (the asset ID alone is not enough: Boncath and Clarbeston Road share one).
# Files: dcww-annual-<year>*.xlsx in DCWW_ANNUAL_DIR, else EDM_STARTSTOP_DIR (CI), else ~/dcww-startstop.
# Cynon WwTW: the return gives 25 Sep 2025, a year out (its old permit was surrendered on 24 Sep 2024).
START_FIXES = {"AN0033701": datetime.date(2024, 9, 25)}


def surrendered_rows(year):
    """{new_permit: [(old_permit, counted, duration_hrs)]} for permits consolidated in `year`.
    Empty if there is no spreadsheet for that year."""
    import datetime as _dt
    import glob as _glob
    from openpyxl import load_workbook
    folder = os.path.expanduser(os.environ.get("DCWW_ANNUAL_DIR") or os.environ.get("EDM_STARTSTOP_DIR")
                                or "~/dcww-startstop")
    rows = []
    for path in sorted(_glob.glob(os.path.join(folder, f"dcww-annual-{year}*.xlsx"))):
        wb = load_workbook(path, read_only=True, data_only=True)
        for ws in wb.worksheets:
            col = None
            for row in ws.iter_rows(values_only=True):
                if col is None:
                    hdr = [str(c or "").strip().lower() for c in row]
                    if any(h.startswith("nrw permit reference") for h in hdr):
                        def find(*keys):
                            return next((i for i, h in enumerate(hdr) if any(h.startswith(k) for k in keys)), None)
                        col = {"permit": find("nrw permit reference"), "asset": find("water company's asset id"),
                               "start": find("edm effective date"), "end": find("edm surrender date"),
                               "counted": find("no. of block counted spills"),
                               "duration": find("duration of all spills"), "comment": find("additional comments")}
                    continue
                permit = str(row[col["permit"]] or "").strip()
                if permit:
                    rec = {k: (row[i] if i is not None else None) for k, i in col.items()}
                    rec["permit"] = permit
                    rows.append(rec)
        wb.close()

    def day(v):
        return v.date() if isinstance(v, _dt.datetime) else v if isinstance(v, _dt.date) else None

    # The old permit's surrender date normally falls the day before the new one starts (149 of 152 in 2024);
    # the rest were -1, 31 and 32 days apart, all the same site. Some rows carry no comment. Rows DCWW says
    # it doesn't report are left out.
    old = [r for r in rows if day(r["end"]) and day(r["end"]).year == year
           and "double counting" not in str(r["comment"] or "").lower()]
    out = {}
    for new in rows:
        start = START_FIXES.get(new["permit"]) or day(new["start"])
        if not start or start.year != year or new["asset"] is None:
            continue
        for o in old:
            if o["asset"] == new["asset"] and o["permit"] != new["permit"] \
                    and _dt.timedelta(days=-2) <= start - day(o["end"]) <= _dt.timedelta(days=45):
                pair = (o["permit"], o["counted"], o["duration"])
                if pair not in out.setdefault(new["permit"], []):      # the workbook repeats some rows
                    out[new["permit"]].append(pair)
    # Two old permits against one new permit with several outlets (Glasbury): which outlet each belongs to
    # can't be told, so neither is added.
    return {p: v for p, v in out.items() if len({x[0] for x in v}) == 1}
