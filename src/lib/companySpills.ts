// Shared clean-up for the company spill importers (thames.ts, southern.ts, anglian.ts).
//
// spill_events has 5M+ rows and no index on `source`, so anything that filters by source alone scans
// the table and hits the API's statement timeout. prune_feed_overlaps() (0154) does exactly that and
// took ~56 s by 16 Dec 2026. These helpers work per overflow instead, through the (asset_id,
// event_start) index, and only over the assets and dates an importer has just loaded.

import type { SupabaseClient } from "@supabase/supabase-js";

export const FEED_SOURCE = "sww-edm-feed";
const CHUNK = 100;
const PAGE = 1000;
const QUARTER_HOUR = 15 * 60 * 1000;

type Loaded = { asset_id: string; event_start: string; event_end: string | null };

async function rowsFor(
  db: SupabaseClient, assetIds: string[], source: string, from: string, to: string,
): Promise<{ id: string; asset_id: string; event_start: string; event_end: string | null; ongoing: boolean }[]> {
  const out: { id: string; asset_id: string; event_start: string; event_end: string | null; ongoing: boolean }[] = [];
  for (let i = 0; i < assetIds.length; i += CHUNK) {
    for (let off = 0; ; off += PAGE) {
      const { data, error } = await db.from("spill_events")
        .select("id, asset_id, event_start, event_end, ongoing")
        .in("asset_id", assetIds.slice(i, i + CHUNK))
        .gte("event_start", from).lt("event_start", to).eq("source", source)
        .order("asset_id").order("event_start").range(off, off + PAGE - 1);
      if (error) throw new Error(error.message);
      out.push(...((data ?? []) as typeof out));
      if (!data || data.length < PAGE) break;
    }
  }
  return out;
}

async function deleteIds(db: SupabaseClient, ids: string[]): Promise<number> {
  let n = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await db.from("spill_events").delete().in("id", ids.slice(i, i + 200));
    if (error) throw new Error(error.message);
    n += Math.min(200, ids.length - i);
  }
  return n;
}

/**
 * Delete live-feed rows that are copies of spills just loaded: same overflow, overlapping in time (an
 * open end counts as 15 minutes, as in 0154). Ongoing feed rows are kept.
 */
export async function removeFeedCopies(db: SupabaseClient, loaded: Loaded[]): Promise<number> {
  if (!loaded.length) return 0;
  const byAsset = new Map<string, [number, number][]>();
  let lo = Infinity, hi = -Infinity;
  for (const r of loaded) {
    const s = Date.parse(r.event_start);
    const e = r.event_end ? Date.parse(r.event_end) : s + QUARTER_HOUR;
    (byAsset.get(r.asset_id) ?? byAsset.set(r.asset_id, []).get(r.asset_id)!).push([s, e]);
    lo = Math.min(lo, s); hi = Math.max(hi, e);
  }
  for (const list of byAsset.values()) list.sort((a, b) => a[0] - b[0]);
  // a feed spill can start up to a day before the official one it copies
  const feed = await rowsFor(db, [...byAsset.keys()], FEED_SOURCE,
    new Date(lo - 24 * 3600 * 1000).toISOString(), new Date(hi).toISOString());
  const copies = feed.filter((f) => {
    if (f.ongoing) return false;
    const s = Date.parse(f.event_start);
    const e = f.event_end ? Date.parse(f.event_end) : s + QUARTER_HOUR;
    return (byAsset.get(f.asset_id) ?? []).some(([os, oe]) => os < e && oe > s);
  });
  return deleteIds(db, copies.map((f) => f.id));
}

/**
 * Delete `source` rows on these overflows between `from` and `to` that the importer no longer holds
 * (a re-issued file, a release re-classed). `keep` holds "asset_id|ISO start" keys.
 */
export async function removeStale(
  db: SupabaseClient, source: string, assetIds: string[], from: string, to: string, keep: Set<string>,
): Promise<number> {
  if (!assetIds.length) return 0;
  const existing = await rowsFor(db, assetIds, source, from, to);
  const stale = existing.filter((e) => !keep.has(`${e.asset_id}|${new Date(e.event_start).toISOString()}`));
  return deleteIds(db, stale.map((e) => e.id));
}

/** Every overflow id with this prefix (e.g. "AWS"), so stale rows on overflows absent from a file are found too. */
export async function assetIdsWithPrefix(db: SupabaseClient, prefix: string): Promise<string[]> {
  const out: string[] = [];
  for (let off = 0; ; off += PAGE) {
    const { data, error } = await db.from("sewage_assets").select("id").like("asset_unique_id", `${prefix}%`).order("id").range(off, off + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as { id: string }[]).map((a) => a.id));
    if (!data || data.length < PAGE) return out;
  }
}
