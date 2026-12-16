// Anglian Water spill events from its monthly EDM publication (one spreadsheet a month).
//
// The EA's start/stop records end some weeks behind (30 Sep 2026 as of 16 Dec 2026), and after that the
// hourly live feed only catches about one spill in five. Anglian publishes every spill for each month
// ("Storm Overflow Map <Month> <Year>" on anglianwater.co.uk/environment/storm-overflows/monthly-edm-
// publication; one row per spill: site code, start, end, minutes) a couple of weeks after the month
// ends. Site codes are the AWS ids we use; times are UTC (October's file matches the live feed to the
// minute either side of the clock change, and not an hour off).
//
// Anglian's site sits behind a Cloudflare challenge that refuses any request that isn't a browser, so
// these files can't be fetched by a job. The owner downloads each month's file and uploads it at
// /platform/data, which calls loadAnglianMonth.
//
// Checked 16 Dec 2026: 69 of 80 sampled November live-feed spills, and 48 of 60 October ones, start
// within a minute of a spill in the file. Against the EA's September records the file covers more
// overflows (369 against 176) and records long spills as one where the EA often splits them into
// 2-minute pieces, so totals differ; when the EA's next release reaches these months it replaces these
// rows (prune_superseded_by_ea, migration 0156).

import ExcelJS from "exceljs";
import type { SupabaseClient } from "@supabase/supabase-js";

export const ANGLIAN_SOURCE = "anglian-monthly";
const PREFIX = "AWS";

type Spill = { outlet: string; start: string; end: string | null };

/** A cell as a UTC instant. exceljs reads Excel dates as UTC wall-clock, which is what the file holds. */
function instant(v: ExcelJS.CellValue): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === "string" && /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d/.test(v.trim())) {
    const d = new Date(`${v.trim().replace(" ", "T")}Z`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

export async function readMonth(buf: ArrayBuffer): Promise<Spill[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  // find the columns by header, in case Anglian reorders them
  let cols: { code: number; start: number; end: number } | null = null;
  const out: Spill[] = [];
  ws.eachRow((row) => {
    const vals = row.values as ExcelJS.CellValue[];
    if (!cols) {
      const h = Array.from(vals, (v) => String(v ?? "").toUpperCase()); // row.values is sparse
      const code = h.findIndex((x) => x.includes("SITE CODE"));
      const start = h.findIndex((x) => x.startsWith("START"));
      const end = h.findIndex((x) => x.startsWith("END"));
      if (code > 0 && start > 0 && end > 0) cols = { code, start, end };
      return;
    }
    const outlet = String(vals[cols.code] ?? "").trim().toUpperCase();
    const start = instant(vals[cols.start]);
    if (!outlet.startsWith(PREFIX) || !start) return;
    const end = instant(vals[cols.end]);
    out.push({ outlet, start, end: end && end > start ? end : null });
  });
  if (!cols) throw new Error("no SITE CODE / START / END header row");
  return out;
}

export type AnglianLoadResult = {
  month: string | null;
  cutoff: string | null;
  rows: number;
  spills: number;
  matched: number;
  unmatchedOutlets: number;
  written: number;
  replacedRemoved: number | null;
  supersededRemoved: number | null;
  feedOverlapsRemoved: number | null;
  errors: string[];
};

/**
 * Load one month's file. Only spills that start after the EA's official records end are kept.
 * Idempotent: upserts on (asset_id, event_start), and removes anglian-monthly rows for that month the
 * file doesn't hold (a re-issued file replaces its month). With dryRun, counts and writes nothing.
 */
export async function loadAnglianMonth(db: SupabaseClient, buf: ArrayBuffer, opts: { dryRun?: boolean } = {}): Promise<AnglianLoadResult> {
  const errors: string[] = [];
  const r: AnglianLoadResult = {
    month: null, cutoff: null, rows: 0, spills: 0, matched: 0, unmatchedOutlets: 0, written: 0,
    replacedRemoved: null, supersededRemoved: null, feedOverlapsRemoved: null, errors,
  };

  const all = await readMonth(buf);
  r.rows = all.length;
  if (!all.length) throw new Error("The file has no spills (expected SITE CODE, START and END columns).");
  // The file's month: the month most of its spills start in. A file must be one month.
  const counts = new Map<string, number>();
  for (const s of all) counts.set(s.start.slice(0, 7), (counts.get(s.start.slice(0, 7)) ?? 0) + 1);
  const month = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  r.month = month;
  const [y, m] = month.split("-").map(Number);
  const windowStart = Date.UTC(y, m - 1, 1);
  const windowEnd = Date.UTC(y, m, 1);

  const { data: cut, error: cutErr } = await db.rpc("official_cutoff" as never, { p_prefix: PREFIX } as never);
  if (cutErr) throw new Error(`cutoff: ${cutErr.message}`);
  const cutoff = new Date((cut as unknown as string | null) ?? "2026-09-30T23:59:59Z");
  r.cutoff = cutoff.toISOString();
  if (windowEnd <= cutoff.getTime()) {
    throw new Error(`${month} is already covered by the EA's records (they run to ${r.cutoff.slice(0, 10)}).`);
  }

  const after = all.filter((s) => { const t = new Date(s.start).getTime(); return t > cutoff.getTime() && t >= windowStart && t < windowEnd; });
  r.spills = after.length;

  // AWS id -> our asset (one page per overflow, so each id is one asset)
  const outlets = [...new Set(after.map((s) => s.outlet))];
  const assets = new Map<string, { id: string; organisation_id: string }>();
  for (let i = 0; i < outlets.length; i += 200) {
    const { data, error } = await db.from("sewage_assets").select("id, organisation_id, asset_unique_id").in("asset_unique_id", outlets.slice(i, i + 200));
    if (error) throw new Error(`assets: ${error.message}`);
    for (const a of (data ?? []) as { id: string; organisation_id: string; asset_unique_id: string }[]) {
      if (!assets.has(a.asset_unique_id)) assets.set(a.asset_unique_id, { id: a.id, organisation_id: a.organisation_id });
    }
  }
  r.unmatchedOutlets = outlets.filter((o) => !assets.has(o)).length;

  const now = new Date().toISOString();
  const rows = new Map<string, { organisation_id: string; asset_id: string; outlet_id: string; event_start: string; event_end: string | null; ongoing: boolean; source: string; updated_at: string }>();
  for (const s of after) {
    const a = assets.get(s.outlet);
    if (!a) continue;
    const key = `${a.id}|${s.start}`;
    const prev = rows.get(key);
    if (prev && (prev.event_end == null || (s.end != null && prev.event_end >= s.end))) continue;
    rows.set(key, {
      organisation_id: a.organisation_id, asset_id: a.id, outlet_id: s.outlet,
      event_start: s.start, event_end: s.end, ongoing: false, source: ANGLIAN_SOURCE, updated_at: now,
    });
  }
  const out = [...rows.values()];
  r.matched = out.length;
  if (opts.dryRun) return r;

  const { data: sup, error: supErr } = await db.rpc("prune_superseded_by_ea" as never, { p_prefix: PREFIX, p_source: ANGLIAN_SOURCE, p_cutoff: r.cutoff } as never);
  if (supErr) errors.push(`prune superseded: ${supErr.message}`);
  else r.supersededRemoved = (sup as unknown as number) ?? 0;

  for (let i = 0; i < out.length; i += 500) {
    const { error } = await db.from("spill_events").upsert(out.slice(i, i + 500) as never, { onConflict: "asset_id,event_start" });
    if (error) errors.push(`upsert: ${error.message}`);
    else r.written += Math.min(500, out.length - i);
  }

  // A re-issued file replaces its month: remove anglian-monthly rows in it that the file no longer
  // holds. Only when every upsert landed, so a partial load never deletes.
  if (!errors.length) {
    const keep = new Set(rows.keys());
    const from = new Date(Math.max(windowStart, cutoff.getTime())).toISOString();
    const to = new Date(windowEnd).toISOString();
    const stale: string[] = [];
    for (let off = 0; ; off += 1000) {
      const { data, error } = await db.from("spill_events").select("id, asset_id, event_start")
        .eq("source", ANGLIAN_SOURCE).gte("event_start", from).lt("event_start", to).order("id").range(off, off + 999);
      if (error) { errors.push(`read existing: ${error.message}`); break; }
      for (const e of (data ?? []) as { id: string; asset_id: string; event_start: string }[]) {
        if (!keep.has(`${e.asset_id}|${new Date(e.event_start).toISOString()}`)) stale.push(e.id);
      }
      if (!data || data.length < 1000) break;
    }
    if (!errors.length) {
      let n = 0;
      for (let i = 0; i < stale.length; i += 200) {
        const { error } = await db.from("spill_events").delete().in("id", stale.slice(i, i + 200));
        if (error) { errors.push(`remove replaced: ${error.message}`); break; }
        n += Math.min(200, stale.length - i);
      }
      r.replacedRemoved = n;
    }
  }

  // live-feed copies of these spills would now count twice (0154)
  const { data: ov, error: ovErr } = await db.rpc("prune_feed_overlaps" as never);
  if (ovErr) errors.push(`prune feed overlaps: ${ovErr.message}`);
  else r.feedOverlapsRemoved = (ov as unknown as number) ?? 0;

  return r;
}
