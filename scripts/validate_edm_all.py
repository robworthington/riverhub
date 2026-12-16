#!/usr/bin/env python3
"""Check our annual overflow figures against the EA's annual returns, for every company and year.

For each English water company and each year 2021-2025 this compares what we hold in edm_annual_stats
with the EA's published Storm Overflow Annual Return (the all-years layer import_edm.py loads from):

  outlets   how many of our outlets have a figure for that year, against the company's typical year
            (a sharp drop means the import failed to match, as United Utilities 2023 did);
  matched   of our outlets, how many we can pair with an EA record by outlet id (2024+ ids directly,
            2023 via the old-to-new crosswalk; 2021-22 carry no ids, so only the totals are compared);
  exact     of those, how many have the same counted spills and hours (within 1 hour);
  share     our total spills as a share of the company's EA total (we only cover outlets on river pages,
            so this is a subset; over 100% is impossible and fails).

Welsh Water's outlets in Wales are reported to NRW, not the EA, so it is left out here.

Writes a Markdown report to stdout (and to $GITHUB_STEP_SUMMARY when set). Exits 1 when an id-matched
year has under 98% exact matches, a company-year has under half its typical outlets, or our total beats
the EA's. Data checks plan, Phase 2.

Usage:
    DB_URL=... python3 scripts/validate_edm_all.py [--years 2021-2025] [--company "United Utilities"]
"""
import argparse
import json
import os
import shutil
import ssl
import subprocess
import sys
import urllib.parse
import urllib.request

FS = "https://services1.arcgis.com/JZM7qJpmv7vJ0Hzx/arcgis/rest/services/edm_annual_returns_all_years_public/FeatureServer/0"
XWALK = "https://services3.arcgis.com/Bb8lfThdhugyc4G3/ArcGIS/rest/services/Storm_Overflow_EDM_Annual_Returns_2024/FeatureServer/0"
COMPANIES = ["Anglian Water", "Northumbrian Water", "Severn Trent Water", "South West Water", "Southern Water",
             "Thames Water", "United Utilities", "Wessex Water", "Yorkshire Water"]
SSL = ssl.create_default_context()


def get(url, params):
    with urllib.request.urlopen(f"{url}/query?{urllib.parse.urlencode(params)}", timeout=120, context=SSL) as r:
        return json.load(r)


def pages(url, where, fields):
    out, offset = [], 0
    while True:
        # The service caps a page at its own maxRecordCount (1,000 for the EA layer), which can be less
        # than asked for, so follow exceededTransferLimit rather than the page length.
        d = get(url, {"where": where, "outFields": fields, "returnGeometry": "false", "orderByFields": "OBJECTID",
                      "resultOffset": offset, "resultRecordCount": 2000, "f": "json"})
        if "error" in d:
            sys.exit(f"ArcGIS error: {d['error']}")
        batch = d.get("features", [])
        out += [f["attributes"] for f in batch]
        if not batch or not d.get("exceededTransferLimit"):
            return out
        offset += len(batch)


def psql(db_url, sql):
    base = ["-v", "ON_ERROR_STOP=1", "-qAt", "-F", "\t"]
    cmd = (["psql", db_url] if shutil.which("psql") else
           ["docker", "run", "--rm", "-i", "postgres:16", "psql", db_url]) + base + ["-c", sql]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"psql failed: {r.stderr.strip()[:300]}")
    return [ln.split("\t") for ln in r.stdout.splitlines() if ln]


def q(v):
    return "'" + str(v).replace("'", "''") + "'"


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=os.environ.get("DB_URL"))
    ap.add_argument("--years", default="2021-2025")
    ap.add_argument("--company", action="append", help="limit to one company (repeatable)")
    args = ap.parse_args()
    if not args.db:
        sys.exit("set DB_URL or pass --db")
    y0, y1 = (int(x) for x in args.years.split("-"))
    years = list(range(y0, y1 + 1))
    companies = args.company or COMPANIES

    lines = ["# Annual figures against the EA annual return", "",
             "| Company | Year | Our outlets | Typical | Matched by id | Exact | Our spills | EA spills | Share | |",
             "|---|---|---|---|---|---|---|---|---|---|"]
    problems, mismatched_examples = [], []

    for co in companies:
        xw = {a["UIDPre2024"].strip(): a["UID"].strip()
              for a in pages(XWALK, f"waterCompanyName = {q(co)} and UIDPre2024 is not null and UID is not null", "UID,UIDPre2024")
              if a.get("UIDPre2024") and a.get("UID")}
        ours = psql(args.db, f"""
            select s.outlet_id, s.year, coalesce(s.spill_count, 0), coalesce(s.total_duration_hours, 0)
            from edm_annual_stats s join organisations o on o.id = s.organisation_id
            where o.company_name = {q(co)} and s.year between {y0} and {y1}""")
        by_year = {}
        for oid, yr, sp, hr in ours:
            by_year.setdefault(int(yr), {})[oid] = (float(sp), float(hr))
        counts = sorted(len(v) for v in by_year.values()) or [0]
        typical = counts[len(counts) // 2]

        for yr in years:
            ea = pages(FS, f"water_company_name = {q(co)} and annual_return_year = '{yr}' and has_data = 1",
                       "unique_id,old_unique_id_pre_2024,counted_spills_12_24hr_calculated,total_spill_duration_hrs_calculated")
            ea_by_id = {}
            ea_spills = 0.0
            for a in ea:
                sp, hr = num(a.get("counted_spills_12_24hr_calculated")) or 0, num(a.get("total_spill_duration_hrs_calculated")) or 0
                ea_spills += sp
                uid = (a.get("unique_id") or "").strip() or xw.get((a.get("old_unique_id_pre_2024") or "").strip())
                if uid:
                    ea_by_id[uid] = (sp, hr)
            mine = by_year.get(yr, {})
            our_spills = sum(v[0] for v in mine.values())
            matched = [oid for oid in mine if oid in ea_by_id]
            exact = [oid for oid in matched
                     if round(mine[oid][0]) == round(ea_by_id[oid][0]) and abs(mine[oid][1] - ea_by_id[oid][1]) <= 1]
            share = (100 * our_spills / ea_spills) if ea_spills else 0
            flags = []
            if ea_by_id and matched and len(exact) < 0.98 * len(matched):
                flags.append("figures differ")
                mismatched_examples += [(co, yr, oid, mine[oid], ea_by_id[oid]) for oid in matched if oid not in exact][:3]
            if typical and len(mine) < typical / 2:
                flags.append("outlets missing")
            if our_spills > ea_spills * 1.001 and ea_spills:
                flags.append("over EA total")
            if flags:
                problems.append(f"{co} {yr}: {', '.join(flags)}")
            lines.append(f"| {co} | {yr} | {len(mine):,} | {typical:,} | "
                         f"{(f'{len(matched):,}' if ea_by_id else 'no ids')} | "
                         f"{(f'{100*len(exact)/len(matched):.1f}%' if matched else '–')} | "
                         f"{our_spills:,.0f} | {ea_spills:,.0f} | {share:.0f}% | {'**' + ', '.join(flags) + '**' if flags else 'ok'} |")

    lines += ["", f"**{'FAIL' if problems else 'PASS'}**: {len(problems)} problem(s)."]
    lines += [f"- {p}" for p in problems]
    if mismatched_examples:
        lines += ["", "Examples of differing figures (ours spills/hours → EA):"]
        lines += [f"- {co} {yr} {oid}: {m[0]:.0f}/{m[1]:.0f} → {e[0]:.0f}/{e[1]:.0f}" for co, yr, oid, m, e in mismatched_examples[:15]]
    report = "\n".join(lines)
    print(report)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            f.write(report + "\n")
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
