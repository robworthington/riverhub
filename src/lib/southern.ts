// Southern Water spill events from its Rivers & Seas Watch release history (public ArcGIS layer).
//
// The EA's start/stop records end some weeks behind (30 Sep 2026 as of 16 Dec 2026), and after that the
// hourly live feed only catches about one spill in five. Rivers & Seas Watch publishes every release,
// current to the hour, with Southern's own verdict on each: Genuine, Not Genuine (e.g. a faulty
// monitor) or Under Review. Checked against the EA file for September 2026, Genuine releases match the
// EA's spills to the second (985 Genuine against 998 EA spills on the same overflows), and Not Genuine
// ones are mostly absent from the EA's, so only Genuine releases are loaded. A release that Southern
// later re-classes drops out on the next run. This loads the spills that start after the EA's records
// end, so Southern rivers stay complete until the next EA release replaces them.
//
// Matching: the layer uses Southern's own site numbers. Our Southern overflow names end in the
// overflow's site number ("ABBEY ROAD STEYNING CSO - 107379"), and the Outfalls layer gives each
// outfall's overflow site number, so most match exactly. The rest fall back to location: an outfall
// and an overflow within MATCH_M of each other, and of nothing else, are the same.
//
// The layer is one row per release per bathing water it may affect, so rows are de-duplicated on
// Event_ID.

import type { SupabaseClient } from "@supabase/supabase-js";

const RSW = "https://services-eu1.arcgis.com/6qJmARkS2dt2IjVA/arcgis/rest/services/COR_RO_RSW_MainData_PROD_View/FeatureServer";
const OUTFALLS = `${RSW}/2/query`;
const RELEASES = `${RSW}/5/query`;
const PAGE = 1000;
const MAX_PAGES = 200; // ~3,000 rows a month in a wet September: room for well over a year
const MATCH_M = 15;

export const SOUTHERN_SOURCE = "southern-rsw";
const PREFIX = "SWS";

type Outfall = { OutfallSiteID: number; OverflowSiteID: number | null; latitude: number | null; longitude: number | null };
type Release = { Event_ID: number; Status: string; Start: number; End_: number | null; OutfallID: number };
type Asset = { id: string; organisation_id: string; asset_unique_id: string; asset_name: string | null; latitude: number | null; longitude: number | null };

async function query<T>(url: string, params: Record<string, string | number>): Promise<{ rows: T[]; more: boolean }> {
  const qs = new URLSearchParams({ f: "json", ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(`${url}?${qs}`, { cache: "no-store" });
      if (res.ok) {
        const d = (await res.json()) as { features?: { attributes: T }[]; exceededTransferLimit?: boolean; error?: { message?: string } };
        if (d.error) throw new Error(d.error.message ?? "ArcGIS error");
        return { rows: (d.features ?? []).map((f) => f.attributes), more: !!d.exceededTransferLimit };
      }
      last = new Error(`HTTP ${res.status}`);
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  throw new Error(`Rivers & Seas Watch ${url.replace(RSW, "")}: ${last instanceof Error ? last.message : String(last)}`);
}

async function all<T>(url: string, where: string, outFields: string): Promise<T[]> {
  const out: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { rows, more } = await query<T>(url, {
      where, outFields, returnGeometry: "false", orderByFields: "OBJECTID", resultOffset: page * PAGE, resultRecordCount: PAGE,
    });
    out.push(...rows);
    if (!more || rows.length === 0) return out;
  }
  throw new Error(`Rivers & Seas Watch: more than ${MAX_PAGES} pages`);
}

const metres = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const r = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
};

/** Outfall site number -> our asset, by overflow site number, then by unique location. */
export function matchOutfalls(outfalls: Outfall[], assets: Asset[]): { map: Map<number, Asset>; byNumber: number; byPlace: number } {
  const byNum = new Map<number, Asset>();
  for (const a of assets) {
    const m = a.asset_name?.match(/ - (\d+)$/);
    if (m) byNum.set(Number(m[1]), a);
  }
  const map = new Map<number, Asset>();
  const used = new Set<string>();
  let byNumber = 0;
  for (const o of outfalls) {
    const a = o.OverflowSiteID != null ? byNum.get(o.OverflowSiteID) : undefined;
    if (a && !used.has(a.id)) { map.set(o.OutfallSiteID, a); used.add(a.id); byNumber++; }
  }
  // location fallback, one-to-one only
  const freeAssets = assets.filter((a) => !used.has(a.id) && a.latitude != null && a.longitude != null);
  const freeOutfalls = outfalls.filter((o) => !map.has(o.OutfallSiteID) && o.latitude != null && o.longitude != null);
  const near = (o: Outfall) => freeAssets.filter((a) => metres({ lat: o.latitude!, lon: o.longitude! }, { lat: a.latitude!, lon: a.longitude! }) <= MATCH_M);
  let byPlace = 0;
  for (const o of freeOutfalls) {
    const cands = near(o);
    if (cands.length !== 1) continue;
    const a = cands[0];
    const rivals = freeOutfalls.filter((x) => metres({ lat: x.latitude!, lon: x.longitude! }, { lat: a.latitude!, lon: a.longitude! }) <= MATCH_M);
    if (rivals.length !== 1) continue;
    map.set(o.OutfallSiteID, a); byPlace++;
  }
  return { map, byNumber, byPlace };
}

export type SouthernSyncResult = {
  cutoff: string | null;
  releases: number;
  genuine: number;
  notGenuine: number;
  underReview: number;
  matched: number;
  unmatchedOutfalls: number;
  outfallsByNumber: number;
  outfallsByPlace: number;
  written: number;
  ongoing: number;
  reclassedRemoved: number | null;
  supersededRemoved: number | null;
  feedOverlapsRemoved: number | null;
  errors: string[];
};

/**
 * Load Southern's Genuine releases that start after the EA's official records end. Idempotent: upserts
 * on (asset_id, event_start); removes southern-rsw rows that are no longer Genuine releases, and those
 * an EA release has since covered.
 */
export async function syncSouthern(db: SupabaseClient, opts: { dryRun?: boolean } = {}): Promise<SouthernSyncResult> {
  const errors: string[] = [];
  const r: SouthernSyncResult = {
    cutoff: null, releases: 0, genuine: 0, notGenuine: 0, underReview: 0, matched: 0, unmatchedOutfalls: 0,
    outfallsByNumber: 0, outfallsByPlace: 0, written: 0, ongoing: 0, reclassedRemoved: null, supersededRemoved: null,
    feedOverlapsRemoved: null, errors,
  };

  const { data: cut, error: cutErr } = await db.rpc("official_cutoff" as never, { p_prefix: PREFIX } as never);
  if (cutErr) throw new Error(`cutoff: ${cutErr.message}`);
  const cutoff = new Date((cut as unknown as string | null) ?? "2026-09-30T23:59:59Z");
  r.cutoff = cutoff.toISOString();
  // ArcGIS date literal, UTC
  const since = cutoff.toISOString().slice(0, 19).replace("T", " ");

  const loadAssets = async () => {
    const out: Asset[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from("sewage_assets")
        .select("id, organisation_id, asset_unique_id, asset_name, latitude, longitude")
        .like("asset_unique_id", `${PREFIX}%`).order("id").range(from, from + 999);
      if (error) throw new Error(`assets: ${error.message}`);
      out.push(...((data ?? []) as Asset[]));
      if (!data || data.length < 1000) return out;
    }
  };
  const [outfalls, rawReleases, assets] = await Promise.all([
    all<Outfall>(OUTFALLS, "1=1", "OutfallSiteID,OverflowSiteID,latitude,longitude"),
    all<Release>(RELEASES, `Start > TIMESTAMP '${since}'`, "Event_ID,Status,Start,End_,OutfallID"),
    loadAssets(),
  ]);
  const { map, byNumber, byPlace } = matchOutfalls(outfalls, assets);
  r.outfallsByNumber = byNumber;
  r.outfallsByPlace = byPlace;

  const releases = new Map<number, Release>();
  for (const x of rawReleases) if (!releases.has(x.Event_ID)) releases.set(x.Event_ID, x);
  r.releases = releases.size;
  const list = [...releases.values()];
  r.genuine = list.filter((x) => x.Status === "Genuine").length;
  r.notGenuine = list.filter((x) => x.Status === "Not Genuine").length;
  r.underReview = list.filter((x) => x.Status === "Under Review").length;

  const unmatched = new Set<number>();
  const now = new Date().toISOString();
  const rows = new Map<string, { organisation_id: string; asset_id: string; outlet_id: string; event_start: string; event_end: string | null; ongoing: boolean; source: string; updated_at: string }>();
  for (const x of list) {
    if (x.Status !== "Genuine" || new Date(x.Start) <= cutoff) continue;
    const a = map.get(x.OutfallID);
    if (!a) { unmatched.add(x.OutfallID); continue; }
    const start = new Date(x.Start).toISOString();
    const end = x.End_ != null && x.End_ > x.Start ? new Date(x.End_).toISOString() : null;
    const key = `${a.id}|${start}`;
    const prev = rows.get(key);
    // two releases on one outfall with the same start: keep the longer
    if (prev && (prev.event_end == null || (end != null && prev.event_end >= end))) continue;
    rows.set(key, {
      organisation_id: a.organisation_id, asset_id: a.id, outlet_id: a.asset_unique_id,
      event_start: start, event_end: end, ongoing: x.End_ == null, source: SOUTHERN_SOURCE, updated_at: now,
    });
  }
  r.unmatchedOutfalls = unmatched.size;
  const out = [...rows.values()];
  r.matched = out.length;
  r.ongoing = out.filter((x) => x.ongoing).length;
  if (opts.dryRun) return r;

  // An EA release that now covers this period replaces our southern-rsw rows for it.
  const { data: sup, error: supErr } = await db.rpc("prune_superseded_by_ea" as never, { p_prefix: PREFIX, p_source: SOUTHERN_SOURCE, p_cutoff: r.cutoff } as never);
  if (supErr) errors.push(`prune superseded: ${supErr.message}`);
  else r.supersededRemoved = (sup as unknown as number) ?? 0;

  for (let i = 0; i < out.length; i += 500) {
    const { error } = await db.from("spill_events").upsert(out.slice(i, i + 500) as never, { onConflict: "asset_id,event_start" });
    if (error) errors.push(`upsert: ${error.message}`);
    else r.written += Math.min(500, out.length - i);
  }

  // Releases Southern has since re-classed (no longer Genuine) or withdrawn. Only when every upsert
  // landed, so a partial run never deletes rows it failed to rewrite.
  if (!errors.length) {
    const keep = new Set(rows.keys());
    const stale: string[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from("spill_events").select("id, asset_id, event_start")
        .eq("source", SOUTHERN_SOURCE).gt("event_start", r.cutoff).order("id").range(from, from + 999);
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
        if (error) { errors.push(`remove re-classed: ${error.message}`); break; }
        n += Math.min(200, stale.length - i);
      }
      r.reclassedRemoved = n;
    }
  }

  // live-feed copies of these spills would now count twice (0154)
  const { data: ov, error: ovErr } = await db.rpc("prune_feed_overlaps" as never);
  if (ovErr) errors.push(`prune feed overlaps: ${ovErr.message}`);
  else r.feedOverlapsRemoved = (ov as unknown as number) ?? 0;

  return r;
}
