// Anglian Water spill events from its monthly EDM publication (one spreadsheet a month).
//
// The EA's start/stop records end some weeks behind (30 Sep 2026 as of 16 Dec 2026), and after that the
// hourly live feed only catches about one spill in five. Anglian publishes every spill for each month
// ("Storm Overflow Map <Month> <Year>", one row per spill: site code, start, end, minutes) a couple of
// weeks after the month ends. Site codes are the AWS ids we use; times are UTC (October's file matches
// the live feed to the minute either side of the clock change, and not an hour off).
//
// Checked 16 Dec 2026: 69 of 80 sampled November live-feed spills, and 48 of 60 October ones, start
// within a minute of a spill in the file. Against the EA's September records the file covers more
// overflows (369 against 176) and records long spills as one where the EA often splits them into
// 2-minute pieces, so totals differ; when the EA's next release reaches these months it replaces these
// rows (prune_superseded_by_ea, migration 0156).
//
// File names don't follow a pattern ("storm-overflow-map-october.xlsx", "storm--overflow-map-june-2026"),
// so the links are read from the publication page by their "Storm Overflow Map <Month> <Year>" text.

import ExcelJS from "exceljs";
import type { SupabaseClient } from "@supabase/supabase-js";

const SITE = "https://www.anglianwater.co.uk";
const PAGE_URL = `${SITE}/environment/storm-overflows/monthly-edm-publication`;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export const ANGLIAN_SOURCE = "anglian-monthly";
const PREFIX = "AWS";

type Spill = { outlet: string; start: string; end: string | null };
export type MonthFile = { year: number; month: number; url: string };

async function fetchWithRetry(url: string): Promise<Response> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: { "user-agent": "Clear Rivers (clearrivers.now)" }, cache: "no-store" });
      if (res.ok) return res;
      last = new Error(`HTTP ${res.status}`);
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  throw new Error(`Anglian ${url.replace(SITE, "")}: ${last instanceof Error ? last.message : String(last)}`);
}

/** The monthly files listed on the publication page, newest first. */
export function parseMonthLinks(html: string): MonthFile[] {
  const out = new Map<string, MonthFile>();
  const re = /href="([^"]+\.xlsx)"[^>]*>\s*Storm Overflow Map\s+([A-Za-z]+)\s+(\d{4})\s*</gi;
  for (const m of html.matchAll(re)) {
    const month = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    if (month < 1) continue;
    const year = Number(m[3]);
    const url = new URL(m[1].replace(/&amp;/g, "&"), SITE).toString();
    if (!url.startsWith(`${SITE}/`)) continue; // only Anglian's own files
    const key = `${year}-${month}`;
    if (!out.has(key)) out.set(key, { year, month, url });
  }
  return [...out.values()].sort((a, b) => b.year - a.year || b.month - a.month);
}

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

export type AnglianSyncResult = {
  cutoff: string | null;
  months: string[];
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
 * Load Anglian spills that start after the EA's official records end, from every monthly file that
 * reaches past that point. Idempotent: upserts on (asset_id, event_start); within the months it read,
 * removes anglian-monthly rows the files no longer hold (a re-issued file), and drops rows an EA
 * release has since covered.
 */
export async function syncAnglian(db: SupabaseClient, opts: { dryRun?: boolean } = {}): Promise<AnglianSyncResult> {
  const errors: string[] = [];
  const r: AnglianSyncResult = {
    cutoff: null, months: [], spills: 0, matched: 0, unmatchedOutlets: 0, written: 0,
    replacedRemoved: null, supersededRemoved: null, feedOverlapsRemoved: null, errors,
  };

  const { data: cut, error: cutErr } = await db.rpc("official_cutoff" as never, { p_prefix: PREFIX } as never);
  if (cutErr) throw new Error(`cutoff: ${cutErr.message}`);
  const cutoff = new Date((cut as unknown as string | null) ?? "2026-09-30T23:59:59Z");
  r.cutoff = cutoff.toISOString();

  const html = await (await fetchWithRetry(PAGE_URL)).text();
  // every month that ends after the cutoff
  const files = parseMonthLinks(html).filter((f) => Date.UTC(f.year, f.month, 1) > cutoff.getTime());
  if (!files.length) return r;

  const spills: Spill[] = [];
  let windowStart = Infinity;
  let windowEnd = -Infinity;
  for (const f of files) {
    try {
      const buf = await (await fetchWithRetry(f.url)).arrayBuffer();
      const month = await readMonth(buf);
      spills.push(...month);
      r.months.push(`${f.year}-${String(f.month).padStart(2, "0")} (${month.length})`);
      windowStart = Math.min(windowStart, Date.UTC(f.year, f.month - 1, 1));
      windowEnd = Math.max(windowEnd, Date.UTC(f.year, f.month, 1));
    } catch (e) {
      errors.push(`${f.year}-${f.month}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const after = spills.filter((s) => new Date(s.start) > cutoff);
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

  // A re-issued file can drop or move spills: remove anglian-monthly rows in the months read that the
  // files no longer hold. Only when every file and upsert landed, so a partial run never deletes.
  if (!errors.length && Number.isFinite(windowStart)) {
    const keep = new Set(rows.keys());
    const from = new Date(Math.max(windowStart, cutoff.getTime())).toISOString();
    const to = new Date(windowEnd).toISOString();
    const stale: string[] = [];
    for (let off = 0; ; off += 1000) {
      const { data, error } = await db.from("spill_events").select("id, asset_id, event_start")
        .eq("source", ANGLIAN_SOURCE).gt("event_start", from).lt("event_start", to).order("id").range(off, off + 999);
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

  const { data: ov, error: ovErr } = await db.rpc("prune_feed_overlaps" as never);
  if (ovErr) errors.push(`prune feed overlaps: ${ovErr.message}`);
  else r.feedOverlapsRemoved = (ov as unknown as number) ?? 0;

  return r;
}
