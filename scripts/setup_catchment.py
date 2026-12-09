#!/usr/bin/env python3
"""
setup-catchment — one command configures a River Hub instance's geographic scope (federation F3).

Runs the importer pipeline from the Federation plan §3.2 in dependency order. Each step runs the
generator script (which fetches from national open-data services and prints SQL), applies the SQL
to the target database, then runs a verification count. All steps are idempotent — re-running is
safe and is also how an existing catchment (e.g. the Dart) is validated.

Steps:
  parishes      ONS parish + LAD boundaries for the bbox             (import_parishes.py)
  assets        WFD catchment geometry -> water-company EDM outlets  (import_catchment.py)*
  population    ONS Census 2021 OA -> parish + system populations    (estimate_system_population.py)
  annual-stats  EA EDM Annual Return spill history                   (import_annual_stats.py)†
  gauges        EA rainfall stations near the catchment centre       (import_rain_gauges.py)
  rivers        OSM waterways clipped to the loaded parishes         (import_rivers.py)
  ea-backfill   historical rainfall/flow readings (optional, slow)   (backfill_ea_history.py)

  * needs the EDM Annual Return 2024 xlsx on disk (EDM_ANNUAL_XLSX env) for permit enrichment.
  † downloads multi-hundred-MB ZIPs unless cached in EDM_CACHE.
Manual follow-ups (not orchestrated): water-quality bootstrap (group spreadsheets), river/flow
gauge registration specifics, EIR capacity data. See Federation plan §3.3.

Usage:
    python3 setup_catchment.py --config config/catchments/dart.json --db "$DB_URL" [options]
Options:
    --only step1,step2     run only these steps
    --skip step1,step2     skip these steps (default skips: ea-backfill)
    --dry-run              print the plan, run nothing
"""
import os, shutil, subprocess, sys, tempfile, time

import catchment_config

HERE = os.path.dirname(os.path.abspath(__file__))

STEPS = [
    ("parishes", "import_parishes.py",
     "select count(*) from parishes where boundary is not null", "parishes with boundary"),
    ("water-bodies", "import_water_bodies.py",
     "select count(*) from water_bodies", "water bodies"),
    # the river's real outline (WFD water-body catchments + estuary), for pages that must not count
    # the neighbours' records a bounding-box import picks up (River Hub, migration 0115)
    ("boundary", "import_catchment_boundary.py",
     "select count(*) from catchment_boundaries where organisation_id='{org}'", "catchment outline"),
    ("assets", "import_catchment.py",
     "select count(*) from sewage_assets", "sewage assets"),
    # spatial assignment of assets to parish + water body (after assets/parishes/water-bodies)
    ("assign", "assign_asset_water_bodies.py",
     "select count(*) from sewage_assets where parish_id is not null and water_body_id is not null",
     "assets coded to parish + water body"),
    # group assets into systems = terminal treatment works, by spatial assignment to the water
    # company's wastewater catchment areas (see ../ASSET-GROUPING-METHOD.md). Needs WWCA_DIR set to
    # the unzipped wastewater-catchment-areas release. Runs before population so demand is estimated
    # on the corrected works grouping.
    ("systems", "import_sewage_systems.py",
     "select count(*) from sewage_systems where source = 'wwca'", "works-grouped systems"),
    ("population", "estimate_system_population.py",
     "select count(*) from parishes where census_2021_population is not null", "parishes with population"),
    # historical spill stats from the EA all-years geocoded FeatureServer (supersedes the
    # annual-return spreadsheet path — see ../EDM-DATA-SOURCING.md; needs no manual download)
    ("edm", "import_edm.py",
     "select count(*) from edm_annual_stats", "EDM annual rows"),
    # Granular spill-event history from the SWW per-year EDM start/stop workbooks. The flagship spills
    # board, dry-spills, reduction tracker and live map pins all depend on spill_events — the annual
    # stats loaded by `edm` alone are not enough. With no file args import_edm_startstop.py globs
    # $EDM_STARTSTOP_DIR (default ~/Downloads) for the sww-*-edm-start-stop*.xlsx workbooks and is a
    # clean no-op when none are present. Must run after `assets` (it joins by asset_unique_id).
    ("spill_events", "import_edm_startstop.py",
     "select count(*) from spill_events where organisation_id='{org}'", "spill events"),
    # WINEP actions from the OFFICIAL EA PR24 WINEP National Dataset xlsx (every driver, incl. the
    # ungeocoded storm-overflow improvements) linked to water bodies / works / assets — see
    # ../WINEP-DATA-RESEARCH.md. Needs the xlsx on disk via WINEP_XLSX env (no-op skip if unset).
    # PR19 is a separate pass: import_winep.py --pr19-xlsx <official PR19 xlsx>.
    ("winep", "import_winep.py",
     "select count(*) from winep_actions", "WINEP actions"),
    # EA Water Quality Archive monitoring (chemistry/nutrients) per sampling point × determinand ×
    # year, from the CaBA ArcGIS mirror (OGL v3). See ../WATER-TESTING-DATA-SOURCES.md.
    ("ea-wq", "import_water_quality_ea.py",
     "select count(*) from ea_wq_stats", "EA water-quality rows"),
    # EA WQ Archive per-SAMPLE observations (granular, 490+ determinands) from the re-platformed EA
    # FastAPI — the sample-level source behind the EA site pages. See ../WATER-TESTING-DATA-SOURCES.md.
    ("ea-wq-samples", "import_ea_wq_samples.py",
     "select count(*) from ea_wq_samples where organisation_id='{org}'", "EA observations"),
    # Protected areas (each importer is config-driven and clips to the catchment bbox; all load into
    # protected_areas): shellfish waters, bathing waters, SSSIs, SAC/SPA/Ramsar/MCZ, drinking-water PAs.
    ("pa-shellfish", "import_shellfish_pas.py",
     "select count(*) from protected_areas where organisation_id='{org}'", "protected areas"),
    ("pa-bathing", "import_bathing_waters.py",
     "select count(*) from protected_areas where organisation_id='{org}'", "protected areas"),
    ("pa-sssi", "import_sssi.py",
     "select count(*) from protected_areas where organisation_id='{org}'", "protected areas"),
    ("pa-nature", "import_nature_sites.py",
     "select count(*) from protected_areas where organisation_id='{org}'", "protected areas"),
    ("pa-ogc", "import_ogc_areas.py",
     "select count(*) from protected_areas where organisation_id='{org}'", "protected areas"),
    ("gauges", "import_rain_gauges.py",
     "select count(*) from rainfall_stations", "rainfall stations"),
    ("rivers", "import_rivers.py",
     "select count(*) from river_segments", "river segments"),
    # Historical rainfall/flow readings — REQUIRED for dry-spill detection (the classifier correlates
    # each spill against rainfall; with no readings every spill is "unknown" and dry spills read 0).
    # backfill_ea_history.py self-reads the catchment's gauge list from the DB (via DB_URL) when the
    # /tmp gauge files are absent. Must run after `gauges`. Set EA_FROM (e.g. 2021-01-01) for depth.
    ("ea-backfill", "backfill_ea_history.py",
     "select count(*) from rainfall_readings rr join rainfall_stations rs on rs.id=rr.station_id "
     "where rs.organisation_id='{org}'", "rainfall readings"),
    # Pollution incidents: Wales only. England's come from the EA's weekly cron (/api/cron/pollution-
    # incidents); NRW's file can't be fetched by a script, so it is loaded here (all of Wales each time).
    ("incidents", "import_nrw_incidents.py",
     "select count(*) from pollution_incidents where source = 'nrw-epi'", "NRW incidents"),
]
# Steps with no English source: skipped for an English river.
WALES_ONLY_STEPS = {"incidents"}
# Steps that read the config's single `company` (its outlets, wastewater catchments, annual return,
# start/stop files, WINEP rows). For a catchment served by two companies (`extra_companies`), these run
# once per company with a per-company copy of the config; each importer limits its deletes to the
# company it is loading, so a second pass never wipes the first (ENGLAND-ROLLOUT-PLAN.md Phase 0.3).
COMPANY_STEPS = {"assets", "systems", "edm", "spill_events", "winep"}

# Steps whose source covers England only (EA, Natural England, ONS parishes, the English companies' NSOH
# feeds and the EA start/stop files). For a Welsh river (config "nation": "wales") they are skipped until
# the Welsh importer for that step exists (WALES-ROLLOUT-PLAN.md §5). WELSH_STEPS maps a step to its
# Welsh importer as each one is written; a mapped step runs that script instead. The steps not listed
# here already work for Wales: systems (wastewater catchment areas cover Great Britain), population (ONS
# output areas cover England and Wales) and rivers (OpenStreetMap).
ENGLAND_ONLY_STEPS = {"parishes", "water-bodies", "boundary", "assets", "assign", "edm", "spill_events",
                      "winep", "ea-wq", "ea-wq-samples", "pa-shellfish", "pa-bathing", "pa-sssi",
                      "pa-nature", "pa-ogc", "gauges", "ea-backfill"}
WELSH_STEPS = {
    "parishes": "import_wales_communities.py",      # Welsh communities into the parishes table
    "water-bodies": "import_wales_water_bodies.py",
    "boundary": "import_wales_boundary.py",
    "assets": "import_dcww_assets.py",              # Dŵr Cymru's live feed (needs the outline first)
    "assign": "assign_wales_assets.py",
    "edm": "import_wales_edm.py",                   # Dŵr Cymru's annual returns, 2022–2025
    # Dŵr Cymru's published start/stop event files (needs DCWW_STARTSTOP_DIR; no files = clean no-op)
    "spill_events": "import_dcww_startstop.py",
    "winep": "import_nep.py",                       # NRW's National Environment Programme (PR24)
    "ea-wq-samples": "import_nrw_wq_samples.py",    # NRW's Open Water Quality Archive (needs NRW_WQ_DIR)
    # NRW's designated sites, bathing and shellfish waters: one script, told the step by SETUP_STEP
    "pa-shellfish": "import_wales_protected_areas.py",
    "pa-bathing": "import_wales_protected_areas.py",
    "pa-sssi": "import_wales_protected_areas.py",
    "pa-nature": "import_wales_protected_areas.py",
    "gauges": "import_wales_rain_gauges.py",        # NRW telemetry rain gauges ("nrw:" measures)
    "ea-backfill": "backfill_nrw_rain.py",          # their daily rainfall from 2024
}

# A river in both nations (config "nation": "border", WALES-W5-PLAN.md W5b). Dŵr Cymru's feed and annual
# returns cover its English sites too, so the overflow steps use the Welsh (Dŵr Cymru) importers for the
# whole river. The regulators' data differs by side, so those steps run the English importer and then the
# Welsh one; each pair deletes only its own source's rows (protected areas by source, samples by EA/NRW
# sampling point, gauges and readings are keyed upserts) and the Welsh boundary step adds its catchments to
# the outline the English one wrote. Steps with an English source only run the English importer.
BORDER_BOTH = {"parishes", "water-bodies", "boundary", "winep", "ea-wq-samples", "pa-shellfish", "pa-bathing",
               "pa-sssi", "pa-nature", "gauges", "ea-backfill"}
# spill_events: Dŵr Cymru's own start/stop files cover its English sites too (the EA ones don't)
BORDER_WELSH = {"assets", "assign", "edm", "incidents", "spill_events"}
BORDER_SKIP = set()
# emergency_overflows has no importer yet (Dart's were loaded ad hoc) — not an orchestrated step.
# edm_snapshots (live status) comes from the hourly cron (/api/cron/edm-sync), not a load step.
DEFAULT_SKIP = set()


def arg(name, default=None):
    if name in sys.argv:
        i = sys.argv.index(name)
        if i + 1 < len(sys.argv):
            return sys.argv[i + 1]
    return default


# TCP keepalives on every import connection. A big statement (the Thames overflow load, a million EA
# samples) can run for minutes with nothing crossing the wire, and Docker Desktop's network layer or a
# home router drops connections that look idle: the Thames runs on 27 Nov 2026 failed with "SSL error:
# unexpected eof" while Supavisor logged "Client socket closed while state was busy". Keepalives every
# 30 s keep the connection visibly alive. Only added to URL-style connection strings.
KEEPALIVES = {"keepalives": "1", "keepalives_idle": "30", "keepalives_interval": "10", "keepalives_count": "6"}


def with_keepalives(db_url):
    if not db_url or "://" not in db_url:
        return db_url
    from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode
    parts = urlsplit(db_url)
    query = dict(parse_qsl(parts.query, keep_blank_values=True))
    for k, v in KEEPALIVES.items():
        query.setdefault(k, v)
    return urlunsplit(parts._replace(query=urlencode(query)))


def psql(db_url, sql_path=None, command=None):
    """Run psql via local binary if present, else dockerised postgres:16."""
    db_url = with_keepalives(db_url)
    if shutil.which("psql"):
        cmd = ["psql", db_url, "-v", "ON_ERROR_STOP=1", "-qAt"]
    else:
        local = "127.0.0.1" in db_url or "localhost" in db_url
        cmd = ["docker", "run", "--rm", "-i"] + (["--network", "host"] if local else []) + \
              ["postgres:16", "psql", db_url, "-v", "ON_ERROR_STOP=1", "-qAt"]
    # Big loads (a million EA samples on the Thames) outlast the session's statement timeout, which
    # cancelled them (Nov 2026). Imports run as the owner, so switch it off for this session only.
    # lock_timeout fails a blocked apply fast (seconds) instead of letting it sit until the Supabase
    # pooler drops the connection ~30 min later — seen loading United Utilities (Dec 2026), whose 15 MB
    # systems applies intermittently hit a lock/stall.
    cmd += ["-c", "set statement_timeout = 0", "-c", "set lock_timeout = 30000"]
    if command:
        cmd += ["-c", command]
        return subprocess.run(cmd, capture_output=True, text=True)
    # Retry a dropped apply: the pooler occasionally severs a large transaction mid-stream
    # ("SSL error: unexpected eof", "connection to server was lost"). Every step's SQL is idempotent
    # (delete-then-insert, scoped to this org), so re-applying is safe.
    DROP_SIGNS = ("connection to server was lost", "server closed the connection",
                  "SSL error", "could not translate host name", "EOF detected")
    for attempt in range(3):
        with open(sql_path) as f:
            r = subprocess.run(cmd + ["-f", "-"], stdin=f, capture_output=True, text=True)
        if r.returncode == 0 or not any(s in (r.stderr or "") for s in DROP_SIGNS) or attempt == 2:
            return r
        time.sleep(5 * (attempt + 1))
    return r


def main():
    cfg_path = arg("--config") or os.environ.get("CATCHMENT_CONFIG") or catchment_config.DEFAULT
    db_url = arg("--db") or os.environ.get("DB_URL")
    only = set((arg("--only") or "").split(",")) - {""}
    skip = set((arg("--skip") or "").split(",")) - {""} or set(DEFAULT_SKIP)
    dry = "--dry-run" in sys.argv

    cfg = catchment_config.load() if not cfg_path else json_load(cfg_path)
    plan = [s for s in STEPS if (not only or s[0] in only) and s[0] not in skip]
    nation = catchment_config.nation(cfg)
    no_welsh_source = []
    if nation == "border":
        expanded = []
        for name, script, verify_sql, label in plan:
            if name in BORDER_SKIP:
                no_welsh_source.append(name)
            elif name in BORDER_WELSH:
                expanded.append((name, WELSH_STEPS.get(name, script), verify_sql, label))
            elif name in BORDER_BOTH:
                expanded.append((name, script, verify_sql, label))
                expanded.append((name, WELSH_STEPS[name], verify_sql, label))
            else:
                expanded.append((name, script, verify_sql, label))
        plan = expanded
    elif nation == "wales":
        swapped = []
        for name, script, verify_sql, label in plan:
            if name in WELSH_STEPS:
                swapped.append((name, WELSH_STEPS[name], verify_sql, label))
            elif name in ENGLAND_ONLY_STEPS:
                no_welsh_source.append(name)
            else:
                swapped.append((name, script, verify_sql, label))
        plan = swapped
    else:
        plan = [p for p in plan if p[0] not in WALES_ONLY_STEPS]

    tag = {"wales": " [Wales]", "border": " [England and Wales]"}.get(nation, "")
    print(f"setup-catchment: {cfg['river']} ({cfg_path}){tag}")
    if no_welsh_source:
        print(f"  skipped, {'no source for a border river' if nation == 'border' else 'no Welsh importer yet'}: "
              f"{', '.join(no_welsh_source)}")
    print(f"  db: {'(dry run)' if dry else mask(db_url)}")
    for name, script, _, label in plan:
        print(f"  - {name:<13} {script}")
    if dry:
        return
    if not db_url:
        sys.exit("--db <url> (or DB_URL env) is required")

    env = dict(os.environ, CATCHMENT_CONFIG=cfg_path, DB_URL=db_url)
    companies = catchment_config.companies(cfg)
    if len(companies) > 1:
        print(f"  companies: {', '.join(c['name'] for c in companies)} (company steps run once each)")
    results = []
    for name, script, verify_sql, label in plan:
        t0 = time.time()
        print(f"\n=== {name} ===", flush=True)
        # one pass per company for company-specific steps; one pass otherwise
        passes = companies if (name in COMPANY_STEPS and len(companies) > 1) else [None]
        failed = None
        for company in passes:
            # SETUP_STEP tells a script shared by several steps which one it is running (the Welsh
            # protected-areas importer loads only that step's designations)
            step_env = dict(env, SETUP_STEP=name)
            if company is not None:
                print(f"   -- {company['name']}", flush=True)
                with tempfile.NamedTemporaryFile("w", suffix=f"_{name}_cfg.json", delete=False) as cf:
                    import json
                    json.dump({**cfg, "company": company}, cf)
                step_env = dict(step_env, CATCHMENT_CONFIG=cf.name)
            gen = subprocess.run([sys.executable, os.path.join(HERE, script)],
                                 capture_output=True, text=True, env=step_env)
            sys.stderr.write(gen.stderr)
            if gen.returncode != 0:
                failed = ("FAILED (generate)", "")
                print(f"!! {script} failed; continuing with remaining steps")
                break
            with tempfile.NamedTemporaryFile("w", suffix=f"_{name}.sql", delete=False) as f:
                f.write(gen.stdout)
                sql_path = f.name
            app = psql(db_url, sql_path=sql_path)
            if app.returncode != 0:
                failed = ("FAILED (apply)", app.stderr.strip()[-300:])
                print(f"!! apply failed: {app.stderr.strip()[-300:]}")
                break
        if failed:
            results.append((name, *failed))
            continue
        ver = psql(db_url, command=verify_sql.replace("{org}", str(cfg["org_id"])))
        count = ver.stdout.strip() if ver.returncode == 0 else "?"
        results.append((name, "ok", f"{count} {label}"))
        print(f"   ok in {time.time()-t0:.0f}s — {count} {label}")

    print("\n===== summary =====")
    for name, status, detail in results:
        print(f"  {name:<13} {status:<18} {detail}")
    if any(s != "ok" for _, s, _ in results):
        sys.exit(1)


def json_load(path):
    import json
    with open(path) as f:
        return json.load(f)


def mask(url):
    if not url:
        return "(none)"
    import re
    return re.sub(r":[^:@/]+@", ":****@", url)


if __name__ == "__main__":
    main()
