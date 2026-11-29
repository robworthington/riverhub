#!/usr/bin/env python3
"""
Import EA Water Quality Archive per-SAMPLE observations for a catchment (granular, sample-level) into
wq_samples (shared by every river that uses the point) and wq_point_orgs. See ../WATER-TESTING-DATA-SOURCES.md.

Two-stage: (1) discover the catchment's EA sampling points (notation + location + WFD water body) from
the CaBA WQA summary-statistics ArcGIS layer by bbox; (2) for each point, pull every observation since
EA_OBS_FROM from the EA WQ Archive FastAPI ( /water-quality/sampling-point/{notation}/observation ,
Accept: text/csv, paginated with limit/skip). Config-driven, idempotent.

Env:  EA_OBS_FROM  earliest sample date (default 2021-01-01)
Usage:
    python3 import_ea_wq_samples.py --config ../config/catchments/dart.json > /tmp/eaobs.sql
    docker run --rm -i postgres:16 psql "$DB_URL" < /tmp/eaobs.sql
"""
import csv, io, json, os, ssl, sys, time, urllib.error, urllib.parse, urllib.request
from datetime import datetime, timezone

import catchment_config

_SSL = ssl.create_default_context(); _SSL.check_hostname = False; _SSL.verify_mode = ssl.CERT_NONE
SITES_FS = os.environ.get(
    "EAWQ_FS_URL",
    "https://services3.arcgis.com/Bb8lfThdhugyc4G3/arcgis/rest/services/"
    "WIMs_summary_statistics/FeatureServer/0",
)
OBS_BASE = os.environ.get("EAWQ_OBS_BASE", "https://environment.data.gov.uk/water-quality")
FROM = os.environ.get("EA_OBS_FROM", "2021-01-01")
PAGE = 250  # API max per page (observation limit ≤ 250)


PAUSE = float(os.environ.get("EA_OBS_PAUSE", "0.25"))  # seconds between observation requests


def get_json(url, params):
    """Sampling-point lookup. Retried like get_csv, so a brief network drop doesn't skip the river."""
    return json.loads(fetch(f"{url}?{urllib.parse.urlencode(params)}", "application/json", pause=0))


def get_csv(url, tries=6):
    return fetch(url, "text/csv", tries)


def fetch(url, accept, tries=6, pause=None):
    """GET with backoff on 429/5xx/timeouts/DNS failures (the EA API rate-limits batch loads)."""
    req = urllib.request.Request(url, headers={"User-Agent": "river-hub", "Accept": accept})
    for attempt in range(tries):
        try:
            time.sleep(PAUSE if pause is None else pause)
            with urllib.request.urlopen(req, timeout=120, context=_SSL) as r:
                return r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500 or attempt == tries - 1:
                raise
            wait = int(e.headers.get("Retry-After") or 0) or 5 * 2 ** attempt
        except (urllib.error.URLError, TimeoutError, OSError):
            if attempt == tries - 1:
                raise
            wait = 5 * 2 ** attempt
        time.sleep(min(wait, 120))


def sites(cfg):
    """Distinct EA sampling points in the catchment bbox: notation + lat/lng + label + water body."""
    s, w, n, e = cfg["geo"]["bbox"]
    env = json.dumps({"xmin": w, "ymin": s, "xmax": e, "ymax": n, "spatialReference": {"wkid": 4326}})
    seen, offset = {}, 0
    while True:
        page = get_json(f"{SITES_FS}/query", {
            "where": "1=1", "geometry": env, "geometryType": "esriGeometryEnvelope", "inSR": 4326,
            "spatialRel": "esriSpatialRelIntersects",
            "outFields": "sample_samplingPoint_notation,sample_samplingPoint_label,wb_name",
            "returnGeometry": "true", "outSR": 4326, "resultOffset": offset, "resultRecordCount": 1000,
            "f": "json"})
        feats = page.get("features", [])
        for f in feats:
            a = f["attributes"]; g = f.get("geometry") or {}
            note = (a.get("sample_samplingPoint_notation") or "").strip()
            if note and note not in seen:
                seen[note] = {"notation": note, "label": a.get("sample_samplingPoint_label"),
                              "wb": a.get("wb_name"), "lon": g.get("x"), "lat": g.get("y")}
        if len(feats) < 1000:
            return list(seen.values())
        offset += len(feats)


def observations(notation):
    """All observations for a sampling point since FROM (paginated). Returns None when a page still
    fails after retries, so the caller keeps that point's existing rows instead of losing them."""
    rows, skip = [], 0
    while True:
        url = f"{OBS_BASE}/sampling-point/{urllib.parse.quote(notation)}/observation?" + urllib.parse.urlencode(
            {"dateFrom": FROM, "limit": PAGE, "skip": skip})
        try:
            text = get_csv(url)
        except Exception as e:
            print(f"-- obs fetch failed {notation} (skip {skip}): {e}; keeping its existing rows", file=sys.stderr)
            return None
        recs = list(csv.DictReader(io.StringIO(text)))
        rows += recs
        if len(recs) < PAGE:
            return rows
        skip += len(recs)


def q(v):
    return "null" if v is None or v == "" else "'" + str(v).replace("'", "''") + "'"


def num(v):
    if v in (None, ""):
        return "null"
    try:
        return repr(float(str(v).lstrip("<>").strip()))
    except (TypeError, ValueError):
        return "null"


def qualifier(v):
    """'<' or '>' when the EA reports a censored reading ("<0.03" = below the detection limit).
    The number itself is stored in result; the qualifier says it is a limit, not a measurement."""
    v = (v or "").strip()
    return q(v[0]) if v[:1] in ("<", ">") else "null"


def main():
    cfg = catchment_config.load()
    org = cfg["org_id"]
    pts = sites(cfg)
    print(f"-- {len(pts)} EA sampling points in {cfg['river']} bbox; pulling observations since {FROM}",
          file=sys.stderr)

    rows, failed = [], []
    for i, p in enumerate(pts):
        obs = observations(p["notation"])
        if obs is None:
            failed.append(p["notation"])
            continue
        for o in obs:
            ts = (o.get("phenomenonTime") or "").strip()
            det = (o.get("determinand.prefLabel") or "").strip()
            if not ts or not det:
                continue
            rows.append({
                "notation": p["notation"], "label": p["label"], "wb": p["wb"],
                "lon": p["lon"], "lat": p["lat"],
                "determinand": det, "unit": (o.get("unit") or "").strip() or None,
                "result": o.get("result"), "sampled_at": ts,
                "material": (o.get("sampleMaterialType") or "").strip() or None,
                "purpose": (o.get("samplingPurpose") or "").strip() or None,
            })
        if (i + 1) % 25 == 0:
            print(f"--  {i+1}/{len(pts)} points, {len(rows)} observations so far", file=sys.stderr)

    if not rows:
        sys.exit("no EA observations returned — check the catchment bbox / EA API")
    print(f"-- {len(rows)} EA observations across {len(pts)} points"
          + (f"; {len(failed)} points failed and keep their existing rows: {', '.join(failed)}" if failed else ""),
          file=sys.stderr)
    if len(failed) > len(pts) / 2:
        sys.exit(f"{len(failed)} of {len(pts)} points failed — EA API trouble; nothing written")

    orgl = q(org) + "::uuid"
    out = [f"-- River Hub: EA WQ Archive per-sample observations for {cfg['river']} (OGL v3). Idempotent.",
           "begin;",
           "create temp table _o(notation text, label text, wb text, lon float, lat float, "
           "determinand text, unit text, result numeric, qualifier text, sampled_at timestamptz, material text, "
           "purpose text) on commit drop;"]
    tuples = ["(" + ",".join([
            q(r["notation"]), q(r["label"]), q(r["wb"]),
            "null" if r["lon"] is None else repr(r["lon"]), "null" if r["lat"] is None else repr(r["lat"]),
            q(r["determinand"]), q(r["unit"]), num(r["result"]), qualifier(r["result"]), q(r["sampled_at"]),
            q(r["material"]), q(r["purpose"]),
        ]) + ")" for r in rows]
    BATCH = 1000  # multi-row inserts: ~1 round-trip per 1000 rows instead of per row
    for i in range(0, len(tuples), BATCH):
        out.append("insert into _o values " + ",".join(tuples[i:i + BATCH]) + ";")
    # Samples are stored once per sampling point and shared by every river that uses it (migration 0140):
    # wq_samples holds the samples, wq_point_orgs which rivers use which points. ea_wq_samples is a view
    # over the two. Replace only the points fetched in full: a point that failed keeps its samples and
    # its place on this river.
    failed_sql = "(" + ",".join(q(n) for n in failed) + ")" if failed else None
    keep = "" if not failed else f" and notation not in {failed_sql}"
    # one load at a time writes the shared sample tables (rivers share points, so parallel loads would
    # collide on the same rows); the lock is released at commit
    out.append("select pg_advisory_xact_lock(hashtext('wq_samples'));")
    # only this river's EA points: on a border river (WALES-W5-PLAN.md W5b) the NRW importer owns the
    # NRW ones. EA notations contain a dash ("SW-50150125"); NRW's never do ("S100009").
    out.append(f"create temp table _prev on commit drop as select notation from wq_point_orgs "
               f"where organisation_id = {orgl} and notation like '%-%';")
    out.append(f"create temp table _got on commit drop as select distinct notation from _o"
               + ("" if not failed else f" where notation not in {failed_sql}") + ";")
    out.append(f"delete from wq_point_orgs where organisation_id = {orgl} and notation like '%-%'{keep};")
    out.append(f"insert into wq_point_orgs (organisation_id, notation) select {orgl}, notation from _got on conflict do nothing;")
    # a fetched point's record is complete since EA_OBS_FROM, so it replaces the shared copy for every river
    out.append("delete from wq_samples where notation in (select notation from _got);")
    out.append(f"""insert into wq_samples (notation, site_label, determinand, unit, result, result_qualifier, sampled_at,
    sample_material, purpose, wb_name, latitude, longitude, location, source)
  select distinct on (notation, determinand, sampled_at)
    notation, label, determinand, unit, result, qualifier, sampled_at, material, purpose, wb, lat, lon,
    case when lat is not null and lon is not null then st_setsrid(st_makepoint(lon, lat), 4326)::geography end,
    'ea-wqa-obs'
  from _o where notation in (select notation from _got)
  order by notation, determinand, sampled_at
  on conflict (notation, determinand, sampled_at) do nothing;""")
    # points this river no longer uses, and no other river does either
    out.append("delete from wq_samples s where s.notation in (select notation from _prev) "
               "and not exists (select 1 from wq_point_orgs m where m.notation = s.notation);")
    out.append(f"select 'EA observations: ' || count(*) from ea_wq_samples where organisation_id = {orgl};")
    out.append(f"select 'sites: ' || count(distinct notation) || ', determinands: ' || "
               f"count(distinct determinand) from ea_wq_samples where organisation_id = {orgl};")
    out.append("commit;")
    print("\n".join(out))


if __name__ == "__main__":
    main()
