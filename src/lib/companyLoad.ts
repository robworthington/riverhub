// Server side of the in-browser company file uploads (companyFiles.ts, platform/data/actions.ts).
// The browser sends spills in batches; each batch is upserted and its live-feed copies cleared.
// Before the first batch the upload's date window is cleared, so a re-uploaded year-to-date file
// replaces what came before; after the last, rows an EA release has since covered are dropped.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { CompanyFile, FileSpill } from "@/lib/companyFiles";
import { assetIdsWithPrefix, removeFeedCopies, removeStale } from "@/lib/companySpills";

export async function officialCutoff(db: SupabaseClient, prefix: string): Promise<string> {
  const { data, error } = await db.rpc("official_cutoff" as never, { p_prefix: prefix } as never);
  if (error) throw new Error(`cutoff: ${error.message}`);
  return new Date((data as unknown as string | null) ?? "2026-09-30T23:59:59Z").toISOString();
}

/** Remove this source's rows between `from` and `to`, ready for a fresh copy. */
export async function clearWindow(db: SupabaseClient, cfg: CompanyFile, from: string, to: string): Promise<number> {
  return removeStale(db, cfg.source, await assetIdsWithPrefix(db, cfg.prefix), from, to, new Set());
}

export type OverflowMatch = { onPages: number; notOnPages: number };

/** How many of these overflow ids have a river page. */
export async function matchIds(db: SupabaseClient, ids: string[]): Promise<{ map: Map<string, { id: string; organisation_id: string }>; match: OverflowMatch }> {
  const map = new Map<string, { id: string; organisation_id: string }>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from("sewage_assets").select("id, organisation_id, asset_unique_id").in("asset_unique_id", ids.slice(i, i + 200));
    if (error) throw new Error(`assets: ${error.message}`);
    for (const a of (data ?? []) as { id: string; organisation_id: string; asset_unique_id: string }[]) {
      if (!map.has(a.asset_unique_id)) map.set(a.asset_unique_id, { id: a.id, organisation_id: a.organisation_id });
    }
  }
  return { map, match: { onPages: map.size, notOnPages: ids.length - map.size } };
}

export type BatchResult = { received: number; written: number; feedCopiesRemoved: number };

/** Upsert one batch (only spills after the cutoff) and clear its live-feed copies. */
export async function loadBatch(db: SupabaseClient, cfg: CompanyFile, spills: FileSpill[], cutoff: string): Promise<BatchResult> {
  const after = spills.filter((s) => s.start > cutoff && s.id.startsWith(cfg.prefix));
  const { map } = await matchIds(db, [...new Set(after.map((s) => s.id))]);
  const now = new Date().toISOString();
  const rows = new Map<string, { organisation_id: string; asset_id: string; outlet_id: string; event_start: string; event_end: string | null; ongoing: boolean; source: string; updated_at: string }>();
  for (const s of after) {
    const a = map.get(s.id);
    if (!a) continue;
    const key = `${a.id}|${s.start}`;
    const prev = rows.get(key);
    if (prev && (prev.event_end == null || (s.end != null && prev.event_end >= s.end))) continue;
    rows.set(key, { organisation_id: a.organisation_id, asset_id: a.id, outlet_id: s.id, event_start: s.start, event_end: s.end, ongoing: false, source: cfg.source, updated_at: now });
  }
  const out = [...rows.values()];
  let written = 0;
  for (let i = 0; i < out.length; i += 500) {
    const { error } = await db.from("spill_events").upsert(out.slice(i, i + 500) as never, { onConflict: "asset_id,event_start" });
    if (error) throw new Error(`upsert: ${error.message}`);
    written += Math.min(500, out.length - i);
  }
  return { received: spills.length, written, feedCopiesRemoved: await removeFeedCopies(db, out) };
}

/** Drop this source's rows that the EA's records now cover. */
export async function finishLoad(db: SupabaseClient, cfg: CompanyFile, cutoff: string): Promise<number> {
  const { data, error } = await db.rpc("prune_superseded_by_ea" as never, { p_prefix: cfg.prefix, p_source: cfg.source, p_cutoff: cutoff } as never);
  if (error) throw new Error(`prune superseded: ${error.message}`);
  return (data as unknown as number) ?? 0;
}
