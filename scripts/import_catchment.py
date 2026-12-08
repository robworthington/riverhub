#!/usr/bin/env python3
"""
Repeatable catchment-asset importer (see ../CATCHMENT-METHOD.md).

Given a per-catchment config, this:
  1. fetches the river's WFD water-body polygons + estuary polygon (EA ArcGIS),
  2. fetches the water company's live EDM outlets (the operational set the daily cron tracks),
  3. fetches type/site/permit enrichment per outlet from the EA all-years EDM FeatureServer,
     keyed by Unique ID (== the live feed's `Id`) — no manual spreadsheet (see ../EDM-DATA-SOURCING.md),
  4. emits an idempotent SQL script that, in PostGIS:
       - unions the boundary (+150 m shoreline buffer, in EPSG:27700),
       - keeps outlets inside it (point-in-polygon),
       - enriches them by exact Unique-ID join to the EDM data,
       - upserts sewage_systems (grouped by site/town token) and sewage_assets (with provenance).

Usage:
    python3 import_catchment.py [--config config/catchments/<x>.json] > /tmp/assets.sql
    docker run --rm -i postgres:16 psql "$DB_URL" < /tmp/assets.sql      # or local psql

All fetches are HTTP; geometry is done in SQL, so no Python geo/Excel deps are needed.
"""
import json, sys, ssl, time, urllib.parse, urllib.request, datetime

# Public open-data GET endpoints; this Python build lacks a root-cert bundle.
_SSL = ssl.create_default_context()
_SSL.check_hostname = False
_SSL.verify_mode = ssl.CERT_NONE

# ----------------- Per-catchment config (federation F3: config/catchments/*.json) -----------------
import os
import re
import catchment_config

_CC = catchment_config.load()
CONFIG = {
    "river": _CC["river"],
    "org_id": _CC["org_id"],
    "owner": _CC["company"]["name"],
    "buffer_m": _CC.get("wfd", {}).get("buffer_m", 150),
    # National EA services — identical for every catchment (central connectors).
    "wb_service": "https://environment.data.gov.uk/arcgis/rest/services/EA/WFDRiverWaterBodyCatchmentsCycle2/FeatureServer/0/query",
    "opcat_service": "https://environment.data.gov.uk/arcgis/rest/services/EA/WFDSurfaceWaterOperationalCatchmentsCycle2/FeatureServer/0/query",
    "wb_ids": _CC.get("wfd", {}).get("wb_ids", []),
    # estuary opcat(s): accept a list (estuary_opcat_ids) or a single id (estuary_opcat_id); a river
    # with no dedicated estuary (e.g. an inland tributary catchment) simply has no estuary polygon.
    "estuary_opcat_ids": (
        _CC.get("wfd", {}).get("estuary_opcat_ids")
        or ([_CC["wfd"]["estuary_opcat_id"]] if _CC.get("wfd", {}).get("estuary_opcat_id") else [])
    ),
    "feed": _CC["company"]["edm_feed"],
    "company": _CC["company"]["name"],
    # asset type/permit/site enrichment now comes from the EA all-years EDM FeatureServer
    # (was a manually-downloaded annual-return xlsx) — see ../EDM-DATA-SOURCING.md.
    "edm_fs": os.environ.get(
        "EDM_FS_URL",
        "https://services1.arcgis.com/JZM7qJpmv7vJ0Hzx/arcgis/rest/services/edm_annual_returns_all_years_public/FeatureServer/0/query",
    ),
    "provenance": _CC.get("provenance", f"{_CC['river']} import: EDM + WFD C2 + buffer"),
    # A page only takes outlets no other page already has, so each overflow sits on one page. This was
    # opt-in (coastal stretches only) until 4 Dec 2026, when 197 overflows were found on two pages at
    # once: their point lies within buffer_m of two neighbouring outlines. Now the default; a config
    # can still set wfd.exclude_other_orgs: false to share deliberately.
    "exclude_other_orgs": _CC.get("wfd", {}).get("exclude_other_orgs", True) is not False,
    # outlets outside every outline (sea outfalls etc.) pinned to their nearest page by hand
    "extra_outlet_ids": list(_CC.get("wfd", {}).get("extra_outlet_ids") or []),
}

TYPE_MAP = {
    "SO on sewer network": "combined_sewer_overflow",
    "Storm discharge at pumping station": "pumping_station",
    "Storm discharge at pumping station - with treatment": "pumping_station",
    "Inlet SO at WwTW": "sewage_treatment_works",
    "Storm tank at WwTW": "storm_tank",
    "Storm tank at WwTW - with treatment": "storm_tank",
}


def get(url, params):
    q = urllib.parse.urlencode(params)
    with urllib.request.urlopen(f"{url}?{q}", timeout=90, context=_SSL) as r:
        return json.load(r)


def fetch_boundary(cfg):
    geoms = []
    # A coastal config has no river water bodies. Never send `wb_id IN ('')`: the EA service answers
    # it with hundreds of unrelated water bodies, and unioning those crashed the national DB.
    if cfg["wb_ids"]:
        # Chunk + POST: a big river (the Tyne, 103 WBs) makes a GET URL long enough that the EA
        # ArcGIS gateway rejects it with HTTP 404. Send the where-clause as a POST body in batches
        # and union the geometries.
        wb_ids = cfg["wb_ids"]
        for i in range(0, len(wb_ids), 40):
            ids = "','".join(wb_ids[i:i + 40])
            data = urllib.parse.urlencode({
                "where": f"wb_id IN ('{ids}')", "outFields": "wb_id", "outSR": 4326,
                "f": "geojson"}).encode()
            req = urllib.request.Request(cfg["wb_service"], data=data)
            with urllib.request.urlopen(req, timeout=90, context=_SSL) as r:
                wb = json.load(r)
            geoms += [f["geometry"] for f in wb["features"]]
    est_ids = cfg.get("estuary_opcat_ids") or []
    if est_ids:
        est_in = ",".join(str(int(i)) for i in est_ids)
        est = get(cfg["opcat_service"], {
            "where": f"opcat_id IN ({est_in})", "outFields": "opcat_id",
            "outSR": 4326, "f": "geojson"})
        geoms += [f["geometry"] for f in est["features"]]
    if not geoms:
        sys.exit(f"no catchment geometry for {cfg['river']} (wb_ids and estuary_opcat_ids both empty?)")
    return geoms


def fetch_outlets(cfg):
    # National Storm Overflow Hub feeds share one schema but differ in field-name casing: SWW publishes
    # camelCase (`status`), the NSOH standard (Wessex, Thames, …) PascalCase (`Status`). outFields=* +
    # lowercase-normalised keys reads every company's feed — mirrors the sync.ts fix (commit b6911a0).
    # See NATIONAL-ONBOARDING.md §8.
    # Paged: a feed can hold more outlets than one page (Southern: 1,004 at 1,000 a page).
    meta = get(re.sub(r"/query/?$", "", cfg["feed"]), {"f": "json"})
    oid = meta.get("objectIdField") or "OBJECTID"   # SWW: ObjectId; NSOH: OBJECTID
    # Page in order of the outlet's own id, not the object id: the feeds are rebuilt on every refresh and
    # Yorkshire Water reissues every OBJECTID when it does, so a refresh between two pages shifted rows
    # across the page boundary and silently dropped a few outlets (4 Dec 2026). The outlet id is stable.
    names = [f.get("name", "") for f in meta.get("fields", [])]
    order = next((n for n in names if n.lower() == "id"), oid)
    for attempt in range(3):
        out, rows = _fetch_outlet_pages(cfg, order)
        expected = get(cfg["feed"], {"where": "1=1", "returnCountOnly": "true", "f": "json"}).get("count")
        if out and (expected is None or rows >= expected):
            break
        print(f"-- WARN feed returned {rows} rows, expected {expected}; retrying", file=sys.stderr)
        time.sleep(30)
    if not out:
        sys.exit(f"feed returned no outlets: {cfg['feed']}")
    return out


def _fetch_outlet_pages(cfg, order):
    out, offset, seen, rows = [], 0, set(), 0
    while True:
        d = get(cfg["feed"], {
            "where": "1=1",
            "outFields": "*",
            "orderByFields": order,
            "resultOffset": offset, "resultRecordCount": 1000,
            "returnGeometry": "false", "f": "json"})
        feats = d.get("features", [])
        rows += len(feats)
        for f in feats:
            a = {k.lower(): v for k, v in f["attributes"].items()}
            if a.get("longitude") is None or a.get("latitude") is None:
                continue
            # a feed can list the same outlet twice (Anglian AWS00528, 30 Nov 2026); a repeated id makes
            # the upsert touch one row twice, which aborts the whole asset step for that river
            if a["id"] in seen:
                continue
            seen.add(a["id"])
            out.append((a["id"], a.get("receivingwatercourse"), a.get("status"),
                        a["longitude"], a["latitude"]))
        offset += len(feats)
        if not feats or not d.get("exceededTransferLimit"):
            break
    return out, rows


def read_annual(cfg):
    """Asset type/permit/site enrichment per outlet, keyed by Unique ID (== the live feed's `Id`),
    from the EA all-years EDM FeatureServer. Keeps the latest annual-return year per outlet so the
    Unique ID matches the live feed. Replaces the old manual annual-return spreadsheet."""
    company = cfg["company"]
    best = {}   # uid -> (year, row)
    offset = 0
    while True:
        d = get(cfg["edm_fs"], {
            "where": f"water_company_name = '{company}'",
            "outFields": "unique_id,annual_return_year,storm_discharge_asset_type,"
                         "site_name_wasc_op_name,permit_reference_ea_condat,bathing_water,shellfish_water",
            "returnGeometry": "false", "resultOffset": offset, "resultRecordCount": 1000, "f": "json"})
        feats = d.get("features", [])
        for f in feats:
            a = f["attributes"]
            uid = (a.get("unique_id") or "").strip()
            if not uid:
                continue
            try:
                yr = int(str(a.get("annual_return_year")).strip())
            except (TypeError, ValueError):
                yr = 0
            if uid in best and best[uid][0] >= yr:
                continue
            site = (a.get("site_name_wasc_op_name") or "").strip()
            permit = (a.get("permit_reference_ea_condat") or "").strip()
            permit = None if permit in ("", "#TBC") else permit
            town = site.rsplit("_", 1)[-1].strip() if "_" in site else None
            clean = lambda v: (str(v).strip() or None) if v not in (None, "", "#TBC") else None
            best[uid] = (yr, {"type": TYPE_MAP.get((a.get("storm_discharge_asset_type") or "").strip()),
                              "site": site or None, "town": town, "permit": permit,
                              "bath": clean(a.get("bathing_water")), "shell": clean(a.get("shellfish_water"))})
        if len(feats) < 1000:
            break
        offset += len(feats)
    print(f"-- EDM enrichment: {len(best)} outlets for {company}", file=sys.stderr)
    return {uid: v[1] for uid, v in best.items()}


def q(v):
    if v is None:
        return "null"
    return "'" + str(v).replace("'", "''") + "'"


def main():
    cfg = CONFIG
    geoms = fetch_boundary(cfg)
    outlets = fetch_outlets(cfg)
    annual = read_annual(cfg)
    today = datetime.date.today().isoformat()
    prov = f"{cfg['provenance']} ({today})"

    P = print
    P("-- AUTO-GENERATED by import_catchment.py — idempotent. River: " + cfg["river"])
    P("begin;")
    P("create temp table _cat(geom geometry) on commit drop;")
    for g in geoms:
        P(f"insert into _cat values (st_setsrid(st_geomfromgeojson({q(json.dumps(g))}),4326));")
    P("create temp table _outlet(id text, rwc text, status int, lon float, lat float, geom geometry) on commit drop;")
    for (oid, rwc, st, lon, lat) in outlets:
        st = "null" if st is None else int(st)
        P(f"insert into _outlet values ({q(oid)},{q(rwc)},{st},{lon},{lat},st_setsrid(st_makepoint({lon},{lat}),4326));")
    P("create temp table _ar(id text primary key, asset_type text, site text, town text, permit text, bathing text, shellfish text) on commit drop;")
    for uid, a in annual.items():
        P(f"insert into _ar values ({q(uid)},{q(a['type'])},{q(a['site'])},{q(a['town'])},{q(a['permit'])},{q(a.get('bath'))},{q(a.get('shell'))});")

    # in-catchment outlets: within buffer_m of any outline polygon (in BNG).
    # Was: buffer the union of every polygon and test each outlet against it. On the Thames (58 polygons,
    # 187k vertices) that single GEOS buffer ran for 8+ minutes, ignored cancellation and starved the
    # live site (27 Nov 2026). Same answer, cheap: split the outline into small indexed pieces and ask
    # whether each outlet is within buffer_m of one of them.
    P("""create temp table _catp on commit drop as
  select st_subdivide(st_makevalid(st_transform(geom, 27700)), 256) g from _cat;""")
    P("create index on _catp using gist (g);")
    P("analyze _catp;")
    P(f"""create temp table _incat on commit drop as
  select o.*, a.asset_type, a.site, a.town, a.permit, a.bathing, a.shellfish
  from _outlet o
  left join _ar a on a.id = o.id
  where (exists (select 1 from _catp c where st_dwithin(c.g, st_transform(o.geom, 27700), {cfg['buffer_m']}))""" + (
        " or o.id in (" + ",".join(q(i) for i in cfg["extra_outlet_ids"]) + ")" if cfg["extra_outlet_ids"] else "") + ")" + (f"""
    and not exists (select 1 from sewage_assets s
                    where s.asset_unique_id = o.id and s.organisation_id <> {q(cfg['org_id'])}::uuid)"""
           if cfg["exclude_other_orgs"] else "") + ";")

    org = q(cfg["org_id"]) + "::uuid"
    # systems: one per distinct town token present in-catchment
    P(f"""insert into sewage_systems (organisation_id, name, description)
  select distinct {org}, town || ' system', {q(prov)}
  from _incat where town is not null
    and not exists (select 1 from sewage_systems s where s.organisation_id={org} and s.name = _incat.town || ' system');""")

    # assets: upsert by (organisation_id, asset_unique_id)
    P(f"""insert into sewage_assets
    (organisation_id, asset_name, asset_unique_id, asset_type, asset_owner, edm_feed_url,
     latitude, longitude, edm_enabled, sewage_system_id, notes, bathing_water, shellfish_water)
  select {org},
         coalesce(i.site, i.id),
         i.id,
         i.asset_type::asset_type,
         {q(cfg['owner'])},
         {q(cfg['feed'])},
         i.lat, i.lon, true,
         (select s.id from sewage_systems s where s.organisation_id={org} and s.name = i.town || ' system'),
         {q(prov)}, i.bathing, i.shellfish
  from _incat i
  on conflict (organisation_id, asset_unique_id) do update set
     asset_name = excluded.asset_name,
     edm_feed_url = excluded.edm_feed_url,
     asset_type = excluded.asset_type,
     latitude = excluded.latitude,
     longitude = excluded.longitude,
     sewage_system_id = excluded.sewage_system_id,
     notes = excluded.notes,
     bathing_water = excluded.bathing_water,
     shellfish_water = excluded.shellfish_water;""")

    P("""select 'imported assets: ' || count(*) from _incat;""")
    P("commit;")


if __name__ == "__main__":
    main()
