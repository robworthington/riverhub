#!/usr/bin/env python3
"""
Import EA designated Bathing Waters (England) into `protected_areas` for a catchment.
Layer 2 of the protected/priority-site ingestion — see ../PRIORITY-SITES-METHOD.md.

Source: the EA Bathing Water Quality API (environment.data.gov.uk/doc/bathing-water.json). Each
bathing water carries an eubwid, name, a WGS84 sampling point, water type (coastal/inland) and the
latest annual compliance classification (Excellent/Good/Sufficient/Poor). Coordinates are already
4326 so no reprojection is needed. Bathing waters are SODRP high-priority (2035 target), so
sodrp_high_priority is set. Config-driven, idempotent (replaces this org's bathing_water rows).

The classification changes yearly — re-run to refresh.

Usage:
  python3 import_bathing_waters.py --config ../config/catchments/teign.json > /tmp/bw.sql
  docker run --rm -i -e PGPASSWORD="$PGPASSWORD" postgres:16 \
    psql -h "$PGHOST" -U "postgres.$PROJECT_REF" -d postgres -p 5432 -v ON_ERROR_STOP=1 < /tmp/bw.sql
"""
import json, os, ssl, sys, time, urllib.error, urllib.request

import catchment_config

_SSL = ssl.create_default_context(); _SSL.check_hostname = False; _SSL.verify_mode = ssl.CERT_NONE
API = os.environ.get("BW_API", "https://environment.data.gov.uk/doc/bathing-water.json")


# The EA's API answers 429 (Too Many Requests) to GitHub's shared runner addresses at times (all three
# border rivers, 29 Nov 2026, even one at a time), while answering normally elsewhere. So: identify the
# client plainly (Python's default User-Agent is throttled hardest), pause between pages, and on a 429 or a
# temporary server error wait (honouring Retry-After) and try again, for up to about seven minutes.
HEADERS = {"User-Agent": "RiverHub-importer/1.0 (open data loader)", "Accept": "application/json"}
WAITS = [15, 30, 60, 120, 240]


def fetch_json(url):
    for attempt in range(len(WAITS) + 1):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=180, context=_SSL) as r:
                return json.load(r)
        except urllib.error.HTTPError as err:
            if err.code not in (429, 500, 502, 503, 504) or attempt == len(WAITS):
                raise
            try:
                wait = int(err.headers.get("Retry-After") or WAITS[attempt])
            except ValueError:
                wait = WAITS[attempt]
            wait = min(max(wait, WAITS[attempt]), 300)
            print(f"-- {err.code} from the bathing-water API; waiting {wait}s (try {attempt + 2} of {len(WAITS) + 1})",
                  file=sys.stderr)
            time.sleep(wait)


def keep_sql(org, g, wt):
    """SQL: is bathing water geometry g (water type wt) within its SODRP distance of the river (see main())."""
    return '' + (
        '(not exists (select 1 from catchment_boundaries b where b.organisation_id = {org})\n'
        '     or exists (select 1 from catchment_boundaries b where b.organisation_id = {org}\n'
        "                and ST_DWithin(b.geom::geography, {g}::geography, (case when {wt} = 'inland' then 5000 else 1000 end) + 150))\n"
        '     or exists (select 1 from sewage_assets a where a.organisation_id = {org} and a.latitude is not null\n'
        '                and ST_DWithin(ST_SetSRID(ST_MakePoint(a.longitude, a.latitude), 4326)::geography, {g}::geography,\n'
        "                               case when {wt} = 'inland' then 5000 else 1000 end)))"
    ).format(org=org, g=g, wt=wt)


def q(v):
    return "null" if v is None or v == "" else "'" + str(v).replace("'", "''") + "'"


def name_of(x):
    return x.get("_value") if isinstance(x, dict) else x


def main():
    cfg = catchment_config.load()
    org = cfg["org_id"]
    s, w, n, e = cfg["geo"]["bbox"]  # lat_min, lon_min, lat_max, lon_max

    items, page = [], 0
    while True:
        got = fetch_json(f"{API}?_pageSize=500&_page={page}").get("result", {}).get("items", [])
        items += got
        if len(got) < 500:
            break
        page += 1
        time.sleep(1)
    print(f"-- {len(items)} bathing waters nationally", file=sys.stderr)

    rows = []
    for it in items:
        sp = it.get("samplingPoint") or {}
        lat, lon = sp.get("lat"), sp.get("long")
        if lat is None or lon is None or not (s <= lat <= n and w <= lon <= e):
            continue
        types = it.get("type") or []
        water_type = ("coastal" if any("Coastal" in str(t) for t in types)
                      else "inland" if any("Inland" in str(t) for t in types) else None)
        cc = (it.get("latestComplianceAssessment") or {}).get("complianceClassification") or {}
        rows.append({
            "id": it.get("eubwidNotation"),
            "name": name_of(it.get("name")),
            "lat": lat, "lon": lon,
            "attrs": {"classification": name_of(cc.get("name")) if isinstance(cc, dict) else None,
                      "water_type": water_type, "year_designated": it.get("yearDesignated")},
        })
    print(f"-- {len(rows)} bathing waters in the {cfg['river']} bbox", file=sys.stderr)

    orgl = q(org) + "::uuid"
    out = [f"-- River Hub: EA designated Bathing Waters for {cfg['river']} (OGL v3). Idempotent.",
           "begin;",
           f"delete from protected_areas where organisation_id = {orgl} and source not like 'nrw-%' and designation = 'bathing_water';",
           "create temp table _bw(source_id text, name text, geom geometry, attrs jsonb) on commit drop;"]
    for r in rows:
        geom = f"ST_SetSRID(ST_MakePoint({r['lon']}, {r['lat']}), 4326)"
        out.append(f"insert into _bw values ({q(r['id'])}, {q(r['name'])}, {geom}, {q(json.dumps(r['attrs']))}::jsonb);")
    # A bathing water is kept only if it could matter to this river: within its SODRP distance (5 km for an
    # inland water, 1 km otherwise; sodrp_for_asset) of the river's outline (plus the 150 m the overflows are
    # taken within) or of one of the river's own overflows. The source is queried by bounding box, which used to
    # put every beach in the box on the river: Bournemouth's beaches on three rivers, Prestatyn on the lower Dee,
    # Ludlow (River Teme) on the Lugg. With no outline yet, every bathing water in the box is kept.
    out.append(f"""insert into protected_areas (organisation_id, designation, source_id, name, sodrp_high_priority, geom, attrs, source)
  select {orgl}, 'bathing_water', source_id, name, true, geom, attrs, 'ea-bathing-water'
  from _bw w
  where {keep_sql(orgl, 'w.geom', "w.attrs->>'water_type'")};""")
    out.append(f"select 'bathing waters in catchment: ' || count(*) from protected_areas "
               f"where organisation_id = {orgl} and designation = 'bathing_water';")
    out.append("commit;")
    print("\n".join(out))


if __name__ == "__main__":
    main()
