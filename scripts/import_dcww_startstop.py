#!/usr/bin/env python3
"""
Dŵr Cymru Welsh Water start/stop spill events (step `spill_events` for "nation": "wales" or "border").

Dŵr Cymru publishes the raw EDM events behind its annual returns as spreadsheets on
corporate.dwrcymru.com/en/community/environment/event-duration-monitoring ("EDM Start Stop Data 2025",
"... 2022 to 2023", "... 2020 to 2021", and for 2024 an NRW file and an EA file). One row per spill:
PermitNo, Start, Finish, DurationHours, at 15-minute resolution, in UTC (there are spills logged at
01:00 on the spring clock-change night). Counted with River Hub's 12/24 rule, the 2025 file reproduces
the official counted spills exactly for 1,922 of 1,961 overflows (30 Nov 2026).

The files key events by NRW/EA permit (plus "Unpermitted-NNNN" and "_A1"-style outlet suffixes); the
live feed River Hub's overflows come from (DCWW_ID) has no permit. So, exactly as `edm`
(import_wales_edm.py) links the annual returns, each annual-return row in the river's bbox (2022–2025
layers, which carry the permit) is matched to a live outlet by location and name, and that gives a
permit -> DCWW_ID map for the river. Where several outlets share a permit, the events go to the single
best-matched outlet only, so nothing is counted twice. Files are matched on the exact permit code first,
then on the permit without its outlet suffix.

Input files: every *.xlsx / *.csv in DCWW_STARTSTOP_DIR whose name contains "start" and "stop"
(the EA-format 2024 file is read the same way if its columns are recognisable). A missing folder or no
files is a clean no-op. Replaces this river's 'dcww-startstop' events for the years it loads; idempotent
on (asset_id, event_start).
  DCWW_STARTSTOP_DIR=~/dcww-startstop python3 scripts/import_dcww_startstop.py --config config/catchments/teifi.json > /tmp/ss.sql
  ... --report   # match statistics only, no SQL
"""
import csv
import datetime as dt
import glob
import os
import re
import sys

import catchment_config
import wales_common as wc

SOURCE = "dcww-startstop"
SUFFIX = re.compile(r"_[A-Z]\d+$")


def base_permit(p):
    return SUFFIX.sub("", p)


def norm_permit(v):
    return re.sub(r"\s+", "", str(v or "")).upper().replace("UNPERMITTED", "Unpermitted")


def to_utc(v):
    """A cell value -> naive UTC datetime (the files are UTC), or None."""
    if v is None or v == "":
        return None
    if isinstance(v, dt.datetime):
        return v.replace(tzinfo=None) if v.tzinfo is None else v.astimezone(dt.timezone.utc).replace(tzinfo=None)
    if isinstance(v, (int, float)):                       # Excel serial date
        return dt.datetime(1899, 12, 30) + dt.timedelta(days=float(v))
    s = str(v).strip().replace("Z", "+00:00")
    for fmt in (None, "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            d = dt.datetime.fromisoformat(s) if fmt is None else dt.datetime.strptime(s, fmt)
            return d.replace(tzinfo=None) if d.tzinfo is None else d.astimezone(dt.timezone.utc).replace(tzinfo=None)
        except ValueError:
            continue
    return None


def columns(header):
    """Find the permit, start and finish columns by name."""
    h = [str(c or "").strip().lower() for c in header]

    def find(*keys, avoid=()):
        for i, c in enumerate(h):
            if any(k in c for k in keys) and not any(a in c for a in avoid):
                return i
        return None
    p = find("permit")
    s = find("start", avoid=("date only",))
    f = find("finish", "stop", "end")
    return (p, s, f) if None not in (p, s, f) else None


def rows_from(path):
    """Yield (permit, start, finish) from one file."""
    if path.lower().endswith(".csv"):
        with open(path, newline="", encoding="utf-8-sig") as fh:
            rd = csv.reader(fh)
            cols = columns(next(rd, []))
            if not cols:
                print(f"-- {os.path.basename(path)}: columns not recognised, skipped", file=sys.stderr)
                return
            for r in rd:
                yield r[cols[0]], r[cols[1]], r[cols[2]]
        return
    from openpyxl import load_workbook
    wb = load_workbook(path, read_only=True, data_only=True)
    for ws in wb.worksheets:
        it = ws.iter_rows(values_only=True)
        cols = None
        for _ in range(10):                               # header may sit below a title row
            hdr = next(it, None)
            if hdr is None:
                break
            cols = columns(hdr)
            if cols:
                break
        if not cols:
            continue
        for r in it:
            if r and len(r) > max(cols):
                yield r[cols[0]], r[cols[1]], r[cols[2]]


def permit_map(bbox):
    """{permit: dcww_id} for the river, from the annual returns matched to live outlets (as `edm` does)."""
    live = [((lon, lat), name, dcww_id) for dcww_id, name, (lon, lat), _ in wc.dcww_live(bbox)]
    best = {}                                             # permit -> ((shared words, -distance), dcww_id)
    for yr in sorted(wc.DCWW_ANNUAL):
        for r in wc.dcww_annual(yr, bbox):
            permit = norm_permit(r.get("permit"))
            if not permit:
                continue
            m = wc.best_match((r["lon"], r["lat"]), r["site"], live, radius=100)
            if not m:
                continue
            dcww_id, d, shared = m
            score = (shared, -d)
            if permit not in best or score > best[permit][0]:
                best[permit] = (score, dcww_id)
    return {p: v[1] for p, v in best.items()}, len(live)


def main():
    cfg = catchment_config.load()
    report = "--report" in sys.argv
    # DCWW_STARTSTOP_DIR if set. Otherwise, in CI, the files sit beside the EA zips in EDM_STARTSTOP_DIR
    # (fetch_inputs.sh) under a dcww-startstop- prefix, so other companies' files there are never read.
    prefix = ""
    if os.environ.get("DCWW_STARTSTOP_DIR"):
        folder = os.environ["DCWW_STARTSTOP_DIR"]
    elif os.environ.get("EDM_STARTSTOP_DIR"):
        folder, prefix = os.environ["EDM_STARTSTOP_DIR"], "dcww-startstop"
    else:
        folder = "~/dcww-startstop"
    folder = os.path.expanduser(folder)
    files = sorted(p for p in glob.glob(os.path.join(folder, "*"))
                   if p.lower().endswith((".xlsx", ".xlsm", ".csv"))
                   and os.path.basename(p).lower().startswith(prefix)
                   and "start" in os.path.basename(p).lower() and "stop" in os.path.basename(p).lower())
    if not files:
        print(f"-- no Dŵr Cymru start/stop files in {folder}; skipping (no spill_events).", file=sys.stderr)
        print("-- River Hub: no Dŵr Cymru start/stop events to load (no files).")
        return

    s, w, n, e = cfg["geo"]["bbox"]
    pmap, n_live = permit_map((w, s, e, n))
    by_base = {}
    for p, d in pmap.items():
        by_base.setdefault(base_permit(p), d)
    print(f"-- {cfg['river']}: {n_live} live outlets in the bbox, {len(pmap)} permits linked to them", file=sys.stderr)

    events, seen_permits, matched_permits = {}, set(), set()
    years = set()
    for path in files:
        k = 0
        for permit, start, finish in rows_from(path):
            permit = norm_permit(permit)
            st = to_utc(start)
            if not permit or st is None:
                continue
            dcww_id = pmap.get(permit) or by_base.get(base_permit(permit))
            seen_permits.add(permit)
            if not dcww_id:
                continue
            matched_permits.add(permit)
            fin = to_utc(finish)
            if fin is not None and fin < st:
                fin = None
            key = (dcww_id, st)
            if key not in events or (fin and (events[key] is None or fin > events[key])):
                events[key] = fin
            years.add(st.year)
            k += 1
        print(f"-- {os.path.basename(path)}: {k} events on this river's outlets", file=sys.stderr)

    outlets = {d for d, _ in events}
    print(f"-- {len(events)} distinct events on {len(outlets)} outlets, years {sorted(years)}; "
          f"{len(matched_permits)} of the river's {len(pmap)} linked permits appear in the files", file=sys.stderr)
    if report:
        return
    if not events:
        print("-- River Hub: no Dŵr Cymru start/stop events for this river's outlets.")
        return

    org = wc.q(cfg["org_id"]) + "::uuid"
    yrs = ",".join(str(y) for y in sorted(years))
    out = [f"-- River Hub: {wc.DCWW_NAME} start/stop events for {cfg['river']}, {min(years)}–{max(years)}. Idempotent.",
           "begin;",
           "create temp table _ss(outlet_id text, event_start timestamptz, event_end timestamptz) on commit drop;"]
    items = sorted(events.items())
    for i in range(0, len(items), 1000):
        vals = ",".join(f"({wc.q(d)},'{st.isoformat()}+00'::timestamptz,"
                        f"{'null' if f is None else repr(f.isoformat() + '+00') + '::timestamptz'})"
                        for (d, st), f in items[i:i + 1000])
        out.append(f"insert into _ss values {vals};")
    out.append(f"""delete from spill_events where organisation_id = {org} and source = '{SOURCE}'
  and extract(year from event_start)::int in ({yrs});
insert into spill_events (organisation_id, asset_id, outlet_id, event_start, event_end, source)
  select {org}, a.id, x.outlet_id, x.event_start, x.event_end, '{SOURCE}'
  from _ss x join sewage_assets a on a.organisation_id = {org} and a.asset_unique_id = x.outlet_id
  on conflict (asset_id, event_start) do update set event_end = excluded.event_end, source = excluded.source;
select 'Dŵr Cymru start/stop events: ' || count(*) from spill_events where organisation_id = {org} and source = '{SOURCE}';
commit;""")
    print("\n".join(out))


if __name__ == "__main__":
    main()
