#!/usr/bin/env python3
"""
Take loaded, verified rivers live (NATIONAL-ONBOARDING.md §8), with the checks and follow-up steps that
used to be run by hand after each batch:

  1. Check each river. A river failing a hard check is held back (--force overrides):
       - its organisation row exists and its config's org_id matches
       - it has a catchment outline and overflows
       - every overflow is grouped into a works system (the systems step can fail without stopping a load)
       - it has a spill record: spill events, or annual returns (Wales has no start/stop history)
       - overflows on a live feed have readings from the last 3 hours
     Warnings only: a Welsh river with no Welsh name; a river that is already live (it is refreshed anyway).
  2. Set live = true for the rivers that pass.
  3. assign_pollution_incidents(): incidents attach only to live rivers.
  4. refresh_national_record(1, <org>) for EACH river. Called with no arguments it refreshes only the 12
     rivers refreshed longest ago, which left new rivers showing 0 overflows after W4 (28 Nov 2026).
  5. refresh_national_live().
  6. Confirm each river in national_rivers(): listed, in a district, with the overflow count its own
     record gives.

  go_live.py --rivers taff usk --db "$DB_URL" --dry-run     # checks only, changes nothing
  go_live.py --sheet batches/wales-sev.csv --db "$DB_URL"   # every approved river in a sheet

Exit status 1 if any river was held back or failed the final check.
"""
import argparse
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
sys.path.insert(0, HERE)
from run_batch import rivers_from_sheet  # noqa: E402

FEED_HOURS = 3


def psql(db, sql):
    """Rows of a query as lists of strings (tab-separated, unaligned)."""
    res = subprocess.run(["psql", db, "-X", "-q", "-A", "-t", "-F", "\t", "-v", "ON_ERROR_STOP=1", "-c", sql],
                         capture_output=True, text=True)
    if res.returncode != 0:
        # never echo the connection string: psql's own errors don't include it, but be safe
        sys.exit("psql failed: " + res.stderr.replace(db, "<db>").strip())
    return [line.split("\t") for line in res.stdout.splitlines() if line.strip()]


def q(s):
    return "'" + str(s).replace("'", "''") + "'"


def slugs_from_args(a):
    if a.sheet:
        return [os.path.splitext(os.path.basename(p))[0] for p in rivers_from_sheet(a.sheet)]
    return list(dict.fromkeys(a.rivers))


def config_org(slug):
    p = os.path.join(ROOT, "config", "catchments", f"{slug}.json")
    if not os.path.exists(p):
        return None
    with open(p) as f:
        return json.load(f).get("org_id")


CHECK_SQL = """
select o.id, o.live, coalesce(o.nation, 'england'), coalesce(o.river_name_cy, ''),
  (select count(*) from catchment_boundaries b where b.organisation_id = o.id),
  (select count(*) from sewage_assets a where a.organisation_id = o.id),
  (select count(*) from sewage_assets a where a.organisation_id = o.id and a.sewage_system_id is null),
  (select count(*) from sewage_assets a where a.organisation_id = o.id and a.edm_enabled),
  (select count(distinct e.asset_id) from edm_snapshots e
     where e.organisation_id = o.id and e.captured_at > now() - interval '{hours} hours'),
  (select count(*) from (select 1 from spill_events s where s.organisation_id = o.id limit 1) x),
  (select count(*) from (select 1 from edm_annual_stats s where s.organisation_id = o.id limit 1) x)
from organisations o where o.river_slug = {slug}
"""


def check(db, slug):
    """(org_id or None, already_live, problems, warnings, summary)"""
    rows = psql(db, CHECK_SQL.format(hours=FEED_HOURS, slug=q(slug)))
    if not rows:
        return None, False, ["no organisation row"], [], ""
    org, live, nation, name_cy, outline, assets, ungrouped, fed, reading, events, annual = rows[0]
    live = live == "t"
    outline, assets, ungrouped, fed, reading = map(int, (outline, assets, ungrouped, fed, reading))
    has_record = events == "1" or annual == "1"
    problems, warnings = [], []
    cfg_org = config_org(slug)
    if cfg_org and cfg_org != org:
        problems.append(f"config org_id {cfg_org} differs from the database's {org}")
    if not outline:
        problems.append("no catchment outline")
    if not assets:
        problems.append("no overflows")
    if ungrouped:
        problems.append(f"{ungrouped} of {assets} overflows not grouped into a works system (re-run systems,population)")
    if not has_record:
        problems.append("no spill events and no annual returns")
    if fed and reading == 0:
        problems.append(f"no live readings in the last {FEED_HOURS} hours from {fed} overflows on a feed")
    elif fed and reading < fed * 0.5:
        warnings.append(f"only {reading} of {fed} overflows on a feed reported in the last {FEED_HOURS} hours")
    if nation in ("wales", "border") and not name_cy:
        warnings.append("Welsh river with no Welsh name (river_name_cy)")
    if live:
        warnings.append("already live (refreshed anyway)")
    summary = f"{assets} overflows, {fed} on a feed, {reading} reporting, {nation}"
    return org, live, problems, warnings, summary


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--rivers", nargs="+", help="river slugs")
    src.add_argument("--sheet", help="a review sheet: every row with approve=yes")
    ap.add_argument("--db", default=os.environ.get("DB_URL"), help="database URL (default $DB_URL)")
    ap.add_argument("--dry-run", action="store_true", help="check and report only; change nothing")
    ap.add_argument("--force", action="store_true", help="take rivers live despite failed checks")
    a = ap.parse_args()
    if not a.db:
        sys.exit("no database: pass --db or set DB_URL")

    slugs = slugs_from_args(a)
    print(f"== Checking {len(slugs)} rivers{' (dry run)' if a.dry_run else ''}")
    ready, held = [], []
    for slug in slugs:
        org, live, problems, warnings, summary = check(a.db, slug)
        ok = org is not None and (not problems or a.force)
        mark = "ok  " if not problems else ("FORCE" if ok else "HOLD")
        print(f"  {mark} {slug:<28} {summary}")
        for p in problems:
            print(f"         ! {p}")
        for w in warnings:
            print(f"         - {w}")
        (ready if ok else held).append((slug, org, live))

    if held:
        print(f"\n{len(held)} held back: {', '.join(s for s, _, _ in held)}")
    if not ready:
        print("Nothing to take live.")
        return 1
    if a.dry_run:
        print(f"\nDry run: would take {len(ready)} live: {', '.join(s for s, _, _ in ready)}")
        return 1 if held else 0

    ids = ",".join(q(org) + "::uuid" for _, org, _ in ready)
    print(f"\n== Taking {len(ready)} live")
    switched = psql(a.db, f"update organisations set live = true where id in ({ids}) and not live returning river_slug")
    print(f"  switched on: {', '.join(r[0] for r in switched) or 'none (all already live)'}")

    print("== Linking pollution incidents")
    n = psql(a.db, "select assign_pollution_incidents()")[0][0]
    print(f"  {n} incidents linked to live rivers")

    print("== Refreshing each river's national record")
    for slug, org, _ in ready:
        psql(a.db, f"select refresh_national_record(1, {q(org)}::uuid)")
        print(f"  {slug}")
    psql(a.db, "select refresh_national_live()")
    print("  national live figures refreshed")

    print("== Final check")
    bad = []
    for slug, org, _ in ready:
        rows = psql(a.db, f"""select n.overflows, coalesce(n.district_slug, ''), coalesce(n.spilling_now, 0),
              (select count(*) from public_spills_problems({q(org)}::uuid))
            from national_rivers() n where n.slug = {q(slug)}""")
        if not rows:
            bad.append(slug)
            print(f"  FAIL {slug:<28} not in national_rivers()")
            continue
        overflows, district, now, own = rows[0]
        problems = []
        if overflows != own:
            problems.append(f"national record says {overflows} overflows, the river's own record {own}")
        if not district:
            problems.append("no river basin district")
        if problems:
            bad.append(slug)
        print(f"  {'ok  ' if not problems else 'FAIL'} {slug:<28} {overflows} overflows, {now} spilling now, district {district or '-'}")
        for p in problems:
            print(f"         ! {p}")

    live_n = psql(a.db, "select count(*) from organisations where live and river_slug is not null")[0][0]
    print(f"\n{len(ready) - len(bad)} of {len(ready)} live and checked; {live_n} live rivers in all.")
    return 1 if (held or bad) else 0


if __name__ == "__main__":
    sys.exit(main())
