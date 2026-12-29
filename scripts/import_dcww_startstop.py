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
live feed River Hub's overflows come from (DCWW_ID) has no permit. Each overflow gets the spills of its own
permit only: the one whose annual-return row `edm` (import_wales_edm.py) uses for its yearly figure that
year (wc.annual_pick), plus the permit it replaced if it was split part-way through the year. Neighbouring
permits within 100 m used to be added in too, which gave some overflows their neighbours' spills (35 of
them in 2024). 2020-21 have no annual layer, so they use 2022's.

The 2024 EA file (Dŵr Cymru's outlets in England) has unique ids (DCW00125) and no permit; the EA's
annual return gives each id's permit and location.

Input files: every *.xlsx / *.csv in DCWW_STARTSTOP_DIR whose name contains "start" and "stop"
. A missing folder or no files is a clean no-op, but a file whose
columns can't be read stops the import: the 2024 EA file was skipped without a word until Dec 2026. Replaces this river's 'dcww-startstop' events for the years it loads; idempotent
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
    if p is None:
        p = find("unique id")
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
                sys.exit(f"{os.path.basename(path)}: no permit/unique id, start and finish columns")
            for r in rd:
                yield r[cols[0]], r[cols[1]], r[cols[2]]
        return
    from openpyxl import load_workbook
    wb = load_workbook(path, read_only=True, data_only=True)
    found = False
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
        found = True
        for r in it:
            if r and len(r) > max(cols):
                yield r[cols[0]], r[cols[1]], r[cols[2]]
    if not found:
        sys.exit(f"{os.path.basename(path)}: no sheet with permit/unique id, start and finish columns")


EA_ID = re.compile(r"^DCW\d+$")


class Linker:
    """Which live outlet a permit's spills belong to, year by year."""

    def __init__(self, annual, live, surrendered, ea_ids, present=()):
        """annual: {year: rows of wc.dcww_annual}; surrendered: {year: wc.surrendered_rows(year)};
        present: the (permit, year) pairs the spill files hold."""
        self.live, self.ea, self.years = live, ea_ids, sorted(annual)
        self.exact, self.base, self.known, self.owner = {}, {}, {}, {}
        for y in self.years:
            self.known[y] = {norm_permit(r.get("permit")) for r in annual[y]}
            self.exact[y], self.base[y], self.owner[y] = {}, {}, {}
            for dcww_id, (_, r) in wc.annual_pick(annual[y], live).items():
                p = norm_permit(r.get("permit"))
                if not p:
                    continue
                self.owner[y][dcww_id] = p
                self.exact[y][p] = dcww_id
                if p == base_permit(p):                   # the return has no outlet suffix; the file may
                    self.base[y][p] = dcww_id
                for old, *_rest in surrendered.get(y, {}).get(str(r.get("permit") or "").strip(), []):
                    self.exact[y].setdefault(norm_permit(old), dcww_id)
        # A return can use a site's old permit when the spill file already uses its new one. If an
        # outlet's permit has no spills in a year, use the permit it has in the nearest year that does.
        self.renamed = {}
        bases = {(base_permit(p), y) for p, y in present}
        for y in sorted({y for _, y in present}):
            for dcww_id, p in (self.owner[self.near(y)] if self.years else {}).items():
                if (p, y) in present or (base_permit(p), y) in bases:
                    continue
                for k in sorted(self.years, key=lambda k: abs(k - y)):
                    alt = self.owner[k].get(dcww_id)
                    if alt and alt != p and (alt, y) in present and alt not in self.exact[self.near(y)]:
                        self.renamed[alt, y] = dcww_id
                        break

    def near(self, year):
        return min(self.years, key=lambda k: abs(k - year))

    def outlet(self, permit, year):
        if not self.years:
            return None
        y = self.near(year)
        if permit in self.exact[y]:
            return self.exact[y][permit]
        if (permit, year) in self.renamed:
            return self.renamed[permit, year]
        if permit in self.known[y]:                       # a neighbour's permit that year: not ours
            return None
        return self.base[y].get(base_permit(permit))

    def ea_outlet(self, uid, year):
        """An EA unique id -> outlet, by its permit, else by place if no other permit has that outlet."""
        e = self.ea.get(uid)
        if not e:
            return None
        o = self.outlet(norm_permit(e["permit"]), year)
        if o is None and e["lon"] is not None and self.years:
            m = wc.best_match((e["lon"], e["lat"]), e["site"], self.live, radius=100)
            if m and m[0] not in self.owner[self.near(year)]:
                o = m[0]
        return o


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
    bbox = (w, s, e, n)
    live = [((lon, lat), name, dcww_id) for dcww_id, name, (lon, lat), _ in wc.dcww_live(bbox)]
    annual = {y: wc.dcww_annual(y, bbox) for y in sorted(wc.DCWW_ANNUAL)}
    spills = {}
    for path in files:
        spills[path] = [(norm_permit(p), to_utc(st), fin) for p, st, fin in rows_from(path)]
        spills[path] = [r for r in spills[path] if r[0] and r[1]]
    present = {(p, st.year) for rows in spills.values() for p, st, _ in rows}
    link = Linker(annual, live, {y: wc.surrendered_rows(y) for y in annual}, wc.dcww_ea_ids(), present)
    print(f"-- {cfg['river']}: {len(live)} live outlets in the bbox", file=sys.stderr)

    events, years = {}, set()
    for path in files:
        k, cache = 0, {}
        for permit, st, finish in spills[path]:
            years.add(st.year)
            if (permit, st.year) not in cache:
                cache[permit, st.year] = (link.ea_outlet if EA_ID.match(permit) else link.outlet)(permit, st.year)
            dcww_id = cache[permit, st.year]
            if not dcww_id:
                continue
            fin = to_utc(finish)
            if fin is not None and fin < st:
                fin = None
            key = (dcww_id, st)
            if key not in events or (fin and (events[key] is None or fin > events[key])):
                events[key] = fin
            k += 1
        print(f"-- {os.path.basename(path)}: {k} events on this river's outlets", file=sys.stderr)

    outlets = {d for d, _ in events}
    print(f"-- {len(events)} distinct events on {len(outlets)} outlets, years {sorted(years)}", file=sys.stderr)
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
