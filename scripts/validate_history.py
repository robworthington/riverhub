#!/usr/bin/env python3
"""
Data checks plan B7: does each overflow's spill history add up to its yearly figure?

For every live river's overflow with a yearly figure (edm_annual_stats, from the EA's annual returns),
count its spill_events for that year with the EA's 12/24-hour block rule (counted_spills_12_24, migration
0075) and compare. Reported per company (overflow id prefix) and year:
  - share of overflows within 5% (or 1 spill) of the yearly figure;
  - overflows with a yearly figure but no history at all;
  - overflows where history counts clearly more, or clearly less.
A company-year fails when fewer than 95% of its overflows agree. On 16 Dec 2026, 2025 ranged from 96.4%
(Welsh Water) to 99.8%.

One counting call per overflow (~16,000 a year), so this runs here, straight against the database,
not inside the site's 8-second statement limit.

    DB_URL=... python3 scripts/validate_history.py [--years 2024-2025]
"""
import argparse
import os
import shutil
import subprocess
import sys

NAMES = {"AWS": "Anglian Water", "DCW": "Dŵr Cymru Welsh Water", "NWL": "Northumbrian Water", "SBB": "South West Water",
         "SVT": "Severn Trent Water", "SWS": "Southern Water", "TWL": "Thames Water", "UUP": "United Utilities",
         "WXW": "Wessex Water", "YWS": "Yorkshire Water"}
PASS_PCT = 95.0


def psql(db_url, sql):
    cmd = (["psql", db_url] if shutil.which("psql") else ["docker", "run", "--rm", "-i", "postgres:16", "psql", db_url]) \
        + ["-v", "ON_ERROR_STOP=1", "-qAt", "-F", "\t", "-c", sql]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"psql failed: {r.stderr.strip()[:300]}")
    return [ln.split("\t") for ln in r.stdout.splitlines() if ln]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=os.environ.get("DB_URL"))
    ap.add_argument("--years", default="2024-2025")
    args = ap.parse_args()
    if not args.db:
        sys.exit("set DB_URL or pass --db")
    y0, y1 = (int(x) for x in args.years.split("-"))

    lines = ["# Spill history against yearly figures (B7)", "",
             "Each overflow's spill history, counted with the EA's 12/24-hour rule, against its yearly figure.", "",
             "| Company | Year | Overflows | Yearly total | History total | Within 5% | No history | History more | History less | |",
             "|---|---|---|---|---|---|---|---|---|---|"]
    problems, examples = [], []
    for yr in range(y0, y1 + 1):
        rows = psql(args.db, f"""
            set statement_timeout = 0;
            with s as (
              select left(a.asset_unique_id, 3) co, a.asset_unique_id oid, o.river_slug slug,
                     st.spill_count::numeric annual, counted_spills_12_24(a.id, {yr}) hist
                from edm_annual_stats st
                join sewage_assets a on a.id = st.asset_id
                join organisations o on o.id = a.organisation_id and o.live
               where st.year = {yr} and st.spill_count is not null)
            select 'S', co, count(*)::text, round(sum(annual))::text, sum(hist)::text,
                   round(100.0 * count(*) filter (where abs(hist - annual) <= greatest(1, 0.05 * annual)) / count(*), 1)::text,
                   (count(*) filter (where hist = 0 and annual > 0))::text,
                   (count(*) filter (where hist > annual * 1.05 + 1))::text,
                   (count(*) filter (where hist > 0 and hist < annual * 0.95 - 1))::text
              from s group by co
            union all
            select * from (select 'X', co, oid, slug, round(annual)::text, hist::text, '', '', ''
                             from s where abs(hist - annual) > greatest(1, 0.05 * annual)
                            order by abs(hist - annual) desc limit 10) x
            order by 1, 2""")
        for r in rows:
            if r[0] == "S":
                _, co, n, ann, hist, pct, missing, over, under = r
                bad = float(pct) < PASS_PCT
                if bad:
                    problems.append(f"{NAMES.get(co, co)} {yr}: {pct}% of overflows agree")
                lines.append(f"| {NAMES.get(co, co)} | {yr} | {int(n):,} | {int(float(ann)):,} | {int(hist):,} | {pct}% | "
                             f"{missing} | {over} | {under} | {'**below 95%**' if bad else 'ok'} |")
            else:
                _, co, oid, slug, ann, hist, *_ = r
                examples.append(f"- {yr} {oid} ({slug}): yearly {int(float(ann))}, history {hist}")

    lines += ["", f"**{'FAIL' if problems else 'PASS'}**: {len(problems)} company-year(s) below {PASS_PCT:.0f}%."]
    lines += [f"- {p}" for p in problems]
    if examples:
        lines += ["", "Largest differences:"] + examples
    report = "\n".join(lines)
    print(report)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            f.write(report + "\n")
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
