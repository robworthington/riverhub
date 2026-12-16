// Thames Water spill events from its open data API (no key needed).
//
// The EA's start/stop records end some weeks behind (30 Sep 2026 as of 14 Dec 2026), and after that the
// hourly live feed only catches about one spill in five. Thames publishes every start and stop alert,
// current to the previous hour, at /opendata/v2/discharge/alerts; checked against the EA file for
// September 2026 the times agree to the minute. This loads the spills that start after the EA's
// records end, so Thames rivers stay complete until the next EA release replaces them.
//
// Alerts are keyed by permit number. /discharge/status maps each permit to the outlet's TWL id, which
// is our sewage_assets.asset_unique_id. Nine permits cover more than one outlet; their alerts can't be
// pinned to one outlet, so those are left to the live feed.

import type { SupabaseClient } from "@supabase/supabase-js";
import { removeFeedCopies } from "@/lib/companySpills";

const API = "https://api.thameswater.co.uk/opendata/v2/discharge";
const PAGE = 1000;
const MAX_PAGES = 60; // ~1,000 alerts per 12 days: room for well over a year

export const THAMES_SOURCE = "thames-api";

type Alert = { permitNumber: string; alertType: string; datetime: string };
type Status = { permitNumber: string; uniqueId?: string | null };
export type ThamesSpill = { permit: string; start: string; end: string | null };

async function getJson<T>(url: string): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: { accept: "application/json" }, cache: "no-store" });
      if (res.ok) return (await res.json()) as T;
      last = new Error(`HTTP ${res.status}`);
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  throw new Error(`Thames API ${url.replace(API, "")}: ${last instanceof Error ? last.message : String(last)}`);
}

/** The API's times carry no zone; they agree with the EA's GMT/UTC records, so read them as UTC. */
const utc = (t: string) => (/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? new Date(t) : new Date(`${t}Z`)).toISOString();

/** permit -> TWL id, for permits that map to exactly one outlet. */
export async function permitToOutlet(): Promise<{ map: Map<string, string>; shared: string[] }> {
  const { items } = await getJson<{ items: Status[] }>(`${API}/status?limit=${PAGE}`);
  const ids = new Map<string, Set<string>>();
  for (const s of items) {
    if (!s.permitNumber || !s.uniqueId) continue;
    (ids.get(s.permitNumber) ?? ids.set(s.permitNumber, new Set()).get(s.permitNumber)!).add(s.uniqueId);
  }
  const map = new Map<string, string>();
  const shared: string[] = [];
  for (const [permit, set] of ids) {
    if (set.size === 1) map.set(permit, [...set][0]);
    else shared.push(permit);
  }
  return { map, shared };
}

/** Every alert newer than `since` (the API returns newest first). */
export async function fetchAlertsSince(since: Date): Promise<Alert[]> {
  const out: Alert[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { items } = await getJson<{ items: Alert[] }>(`${API}/alerts?limit=${PAGE}&offset=${page * PAGE}`);
    out.push(...items);
    if (items.length < PAGE) break;
    const oldest = items.reduce((m, a) => (a.datetime < m ? a.datetime : m), items[0].datetime);
    if (new Date(utc(oldest)) < since) break; // this page reaches back past the cutoff
  }
  return out;
}

/**
 * Pair Start/Stop alerts into spills, per permit, oldest first. A Start while a spill is already open is
 * a repeat and ignored; a Stop with no open spill (its Start fell before the fetched window) is dropped.
 * A spill still open at the end is ongoing. "Offline start/stop" alerts are monitor outages, not spills.
 */
export function pairAlerts(alerts: Alert[]): ThamesSpill[] {
  const byPermit = new Map<string, Alert[]>();
  for (const a of alerts) {
    if (a.alertType !== "Start" && a.alertType !== "Stop") continue;
    (byPermit.get(a.permitNumber) ?? byPermit.set(a.permitNumber, []).get(a.permitNumber)!).push(a);
  }
  const spills: ThamesSpill[] = [];
  for (const [permit, list] of byPermit) {
    list.sort((x, y) => (x.datetime < y.datetime ? -1 : x.datetime > y.datetime ? 1 : x.alertType === "Start" ? -1 : 1));
    let open: string | null = null;
    for (const a of list) {
      if (a.alertType === "Start") {
        if (open == null) open = utc(a.datetime);
      } else if (open != null) {
        const end = utc(a.datetime);
        spills.push({ permit, start: open, end: end > open ? end : null });
        open = null;
      }
    }
    if (open != null) spills.push({ permit, start: open, end: null });
  }
  return spills;
}

export type ThamesSyncResult = {
  cutoff: string | null;
  alerts: number;
  spills: number;
  matched: number;
  written: number;
  ongoing: number;
  sharedPermits: number;
  unmatchedOutlets: number;
  supersededRemoved: number | null;
  feedOverlapsRemoved: number | null;
  errors: string[];
};

/**
 * Load Thames spills that start after the EA's official records end. Idempotent: upserts on
 * (asset_id, event_start), and first removes thames-api rows an EA release has since covered.
 */
export async function syncThames(db: SupabaseClient, opts: { dryRun?: boolean } = {}): Promise<ThamesSyncResult> {
  const errors: string[] = [];
  const r: ThamesSyncResult = {
    cutoff: null, alerts: 0, spills: 0, matched: 0, written: 0, ongoing: 0, sharedPermits: 0,
    unmatchedOutlets: 0, supersededRemoved: null, feedOverlapsRemoved: null, errors,
  };

  const { data: cut, error: cutErr } = await db.rpc("thames_official_cutoff" as never);
  if (cutErr) throw new Error(`cutoff: ${cutErr.message}`);
  const cutoff = new Date((cut as unknown as string | null) ?? "2026-09-30T23:59:59Z");
  r.cutoff = cutoff.toISOString();

  const [{ map, shared }, alerts] = await Promise.all([permitToOutlet(), fetchAlertsSince(cutoff)]);
  r.sharedPermits = shared.length;
  r.alerts = alerts.length;
  const spills = pairAlerts(alerts).filter((s) => new Date(s.start) > cutoff);
  r.spills = spills.length;

  // TWL id -> our asset (one page per overflow, so each id is one asset)
  const outlets = [...new Set(spills.map((s) => map.get(s.permit)).filter((x): x is string => !!x))];
  const assets = new Map<string, { id: string; organisation_id: string }>();
  for (let i = 0; i < outlets.length; i += 200) {
    const { data, error } = await db
      .from("sewage_assets")
      .select("id, organisation_id, asset_unique_id")
      .in("asset_unique_id", outlets.slice(i, i + 200));
    if (error) throw new Error(`assets: ${error.message}`);
    for (const a of (data ?? []) as { id: string; organisation_id: string; asset_unique_id: string }[]) {
      if (!assets.has(a.asset_unique_id)) assets.set(a.asset_unique_id, { id: a.id, organisation_id: a.organisation_id });
    }
  }
  r.unmatchedOutlets = outlets.filter((o) => !assets.has(o)).length;

  const now = new Date().toISOString();
  const rows = spills.flatMap((s) => {
    const outlet = map.get(s.permit);
    const asset = outlet ? assets.get(outlet) : undefined;
    if (!outlet || !asset) return [];
    return [{
      organisation_id: asset.organisation_id, asset_id: asset.id, outlet_id: outlet,
      event_start: s.start, event_end: s.end, ongoing: s.end == null, source: THAMES_SOURCE, updated_at: now,
    }];
  });
  r.matched = rows.length;
  r.ongoing = rows.filter((x) => x.ongoing).length;
  if (opts.dryRun) return r;

  // An EA release that now covers this period replaces our thames-api rows for it.
  const { data: sup, error: supErr } = await db.rpc("prune_thames_superseded" as never, { p_cutoff: r.cutoff } as never);
  if (supErr) errors.push(`prune superseded: ${supErr.message}`);
  else r.supersededRemoved = (sup as unknown as number) ?? 0;

  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from("spill_events").upsert(rows.slice(i, i + 500) as never, { onConflict: "asset_id,event_start" });
    if (error) errors.push(`upsert: ${error.message}`);
    else r.written += Math.min(500, rows.length - i);
  }

  // live-feed copies of these spills would now count twice
  try {
    r.feedOverlapsRemoved = await removeFeedCopies(db, rows);
  } catch (e) {
    errors.push(`remove live-feed copies: ${e instanceof Error ? e.message : String(e)}`);
  }

  return r;
}
