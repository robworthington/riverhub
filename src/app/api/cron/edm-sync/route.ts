import { NextResponse, type NextRequest } from "next/server";
import { revalidateTag } from "next/cache";
import { createAdminClient } from "@/lib/supabase/server";
import { syncFleetEdm, type SyncSummary } from "@/lib/edm/sync";

export const dynamic = "force-dynamic";
// At ~264 rivers the EDM pass alone takes ~45-60 s, so the old 60 s cap killed every run from 11 Dec
// 2026 and the last companies in the loop (United Utilities, Southern, Yorkshire, Northumbrian) stopped
// updating. The project is on Vercel Pro, so allow 300 s. EA rainfall/flow now has its own cron
// (/api/cron/ea-sync), so it can no longer be crowded out by the EDM pass (it had not run since 1 Dec).
export const maxDuration = 300;

// EDM is synced for the whole fleet in one pass: each company's live feed is fetched once and shared
// between its rivers (syncFleetEdm), so the hourly cost is ~one request per company, not per river.

// National rollup (migration 0113): live counts for every river each run, then record figures for the
// least-recently-refreshed rivers in small batches for ROLLUP_BUDGET_MS after the EDM pass (~1 s/river),
// so at ~340 rivers each is refreshed about daily. RUN_DEADLINE_MS keeps the run well inside maxDuration.
const ROLLUP_BUDGET_MS = 45_000;
const RUN_DEADLINE_MS = 240_000;
const RECORD_BATCH = 4;

// Snapshot pruning (migration 0111) runs once a day, in this UTC hour, or on demand with ?prune=1.
const PRUNE_HOUR_UTC = 3;
const PRUNE_KEEP_DAYS = 7;

// A single stalled run (0 snapshots, e.g. a brief ArcGIS/DB blip) must NOT return 5xx: Vercel
// disables a cron job after repeated failed runs, so one bad hour could switch the whole sync off
// (this is how the Teign cron ended up disabled). Only escalate to 5xx once an org has had no fresh
// snapshot for this long — a sustained outage worth a red run and an alert.
const STALL_GRACE_HOURS = 3;
const STALL_GRACE_MS = STALL_GRACE_HOURS * 3_600_000;

// Hourly EDM live status for every river (EA rainfall/flow: /api/cron/ea-sync). Triggered by Vercel Cron
// (see vercel.json) with `Authorization: Bearer ${CRON_SECRET}`. Runs for every org by default; pass
// `?slug=<river_slug>` to sync a single river on demand (targeted re-sync / backfilling a new river).
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const auth = request.headers.get("authorization");
  if (!secret || auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = createAdminClient();
  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);

  // Optional single-river scope. Lets us sync one river without waiting out (or timing out) the whole
  // fleet — the fix for a river the full run never reaches, and a handle for targeted re-syncs.
  const slug = request.nextUrl.searchParams.get("slug")?.trim() || null;

  const started = Date.now();
  let orgQuery = db.from("organisations").select("id");
  if (slug) orgQuery = orgQuery.eq("river_slug", slug);
  const { data: orgRows, error } = await orgQuery;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  const orgs = (orgRows ?? []) as unknown as { id: string }[];
  if (slug && orgs.length === 0) {
    return NextResponse.json({ error: `no organisation with river_slug '${slug}'` }, { status: 404 });
  }

  const results: Record<string, { edm?: SyncSummary }> = {};
  let totalSnapshots = 0;
  const errors: string[] = [];

  // --- EDM: the whole fleet (or the one river) in one pass ---
  try {
    const edmByOrg = await syncFleetEdm(db, nowIso, slug ? orgs.map((o) => o.id) : undefined);
    for (const [orgId, edm] of edmByOrg) {
      results[orgId] = { edm };
      totalSnapshots += edm.snapshotsWritten;
      if (edm.errors.length) errors.push(...edm.errors.map((e) => `${orgId} edm: ${e}`));
      // A healthy run writes one snapshot per monitored asset, so 0 from a non-empty asset list is a stall.
      if (edm.assetsChecked > 0 && edm.snapshotsWritten === 0) {
        console.warn(`[edm-sync] org ${orgId}: 0 snapshots from ${edm.assetsChecked} assets — feed fetch or match failed`);
      }
    }
  } catch (e) {
    errors.push(`edm: ${e instanceof Error ? e.message : String(e)}`);
  }

  // --- daily snapshot pruning ---
  let pruned: number | null = null;
  let feedOverlapsPruned: number | null = null;
  if (!slug && (new Date().getUTCHours() === PRUNE_HOUR_UTC || request.nextUrl.searchParams.get("prune") === "1")) {
    const { data: n, error: pruneErr } = await db.rpc("prune_edm_snapshots" as never, { p_keep_days: PRUNE_KEEP_DAYS } as never);
    if (pruneErr) errors.push(`prune: ${pruneErr.message}`);
    else pruned = (n as unknown as number) ?? 0;
    // Live-feed spills that an official start/stop import has since covered would count twice (0154).
    // One company at a time (0157): the whole table in one call is over the 8-second statement limit.
    const { data: px, error: pxErr } = await db.rpc("feed_prefixes" as never);
    if (pxErr) errors.push(`feed prefixes: ${pxErr.message}`);
    else {
      feedOverlapsPruned = 0;
      for (const prefix of (px as unknown as string[] | null) ?? []) {
        const { data: o, error: overlapErr } = await db.rpc("prune_feed_overlaps" as never, { p_prefix: prefix } as never);
        if (overlapErr) errors.push(`prune feed overlaps ${prefix}: ${overlapErr.message}`);
        else feedOverlapsPruned += (o as unknown as number) ?? 0;
      }
    }
  }

  // Refresh the national rollup table that the home, district and map pages read (migration 0113).
  // Live counts for every river (one index lookup per overflow, well under a second), then record
  // figures (gaps, dry spills, reduction…) for the stalest rivers until the deadline. A river with
  // `?slug=` gets its own record refreshed straight away. Best-effort: never fails the run.
  let rollupRefreshed = false;
  let recordsRefreshed = 0;
  try {
    const { error: liveErr } = await db.rpc("refresh_national_live" as never);
    if (liveErr) errors.push(`rollup live: ${liveErr.message}`);
    else rollupRefreshed = true;
    if (slug) {
      const { data: n, error: recErr } = await db.rpc("refresh_national_record" as never, { p_limit: 1, p_org: orgs[0].id } as never);
      if (recErr) errors.push(`rollup record: ${recErr.message}`);
      else recordsRefreshed += (n as unknown as number) ?? 0;
    } else {
      const rollupDeadline = Math.min(Date.now() + ROLLUP_BUDGET_MS, started + RUN_DEADLINE_MS);
      while (Date.now() < rollupDeadline && recordsRefreshed < orgs.length) {
        const { data: n, error: recErr } = await db.rpc("refresh_national_record" as never, { p_limit: RECORD_BATCH } as never);
        if (recErr) {
          errors.push(`rollup record: ${recErr.message}`);
          break;
        }
        const got = (n as unknown as number) ?? 0;
        recordsRefreshed += got;
        if (got === 0) break;
      }
    }
  } catch (e) {
    errors.push(`rollup refresh: ${e instanceof Error ? e.message : String(e)}`);
  }

  const payload = { ranAt: new Date().toISOString(), today, slug, orgs: orgs.length, totalSnapshots, pruned, feedOverlapsPruned, rollupRefreshed, recordsRefreshed, ms: Date.now() - started, errors, results };

  // The public board/asset pages read through cachedRpc, tagged "public-rpc" (see src/lib/publicData.ts).
  // When the sync writes new snapshots, drop those caches so the live board reflects the fresh data at
  // once, instead of waiting out each view's revalidate window (which left the default view showing a
  // stale "feeds not reporting" state for up to an hour after a fix).
  if (totalSnapshots > 0) {
    revalidateTag("public-rpc");
  }

  // Fail loudly per ORG, not just on a global zero. A single org that writes no snapshots from a
  // non-empty asset list has stalled — but the old check only fired when EVERY org wrote zero, so a
  // healthy sibling org (e.g. Teign) kept the run green while the other (Dart) went silently stale.
  // Flagging any per-org stall makes that visible as a red cron run.
  const stalledOrgs = Object.entries(results)
    .filter(([, r]) => {
      const edm = r.edm;
      return (edm?.assetsChecked ?? 0) > 0 && (edm?.snapshotsWritten ?? 0) === 0;
    })
    .map(([id]) => id);

  if (stalledOrgs.length) {
    // Distinguish a one-off stall from a sustained one: an org is only "sustained" if it has written
    // no snapshot since STALL_GRACE_MS ago. Transient stalls are reported in the body but return 200,
    // so a brief upstream blip can't trip Vercel's auto-disable; sustained ones still return 5xx.
    const freshCutoffMs = Date.now() - STALL_GRACE_MS;
    const sustainedOrgs: string[] = [];
    for (const orgId of stalledOrgs) {
      const { data: last } = await db
        .from("edm_snapshots")
        .select("captured_at")
        .eq("organisation_id", orgId)
        .order("captured_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      // Parse to epoch — timestamptz string formats vary (+00:00 vs Z), so don't compare as strings.
      const lastMs = last?.captured_at ? Date.parse(last.captured_at) : NaN;
      if (!Number.isFinite(lastMs) || lastMs < freshCutoffMs) sustainedOrgs.push(orgId);
    }

    const body = {
      ...payload,
      stalledOrgs,
      error: `no snapshots written for org(s): ${stalledOrgs.join(", ")}`,
    };

    if (sustainedOrgs.length) {
      console.error(
        `[edm-sync] SUSTAINED STALL (no snapshot in >${STALL_GRACE_HOURS}h): org(s) ${sustainedOrgs.join(", ")}. errors=${JSON.stringify(errors)}`,
      );
      return NextResponse.json({ ...body, sustainedOrgs }, { status: 502 });
    }

    // Transient: a recent snapshot still exists, so the feed data on the board is not yet stale.
    console.warn(
      `[edm-sync] transient stall for org(s) ${stalledOrgs.join(", ")} — last snapshot still within ${STALL_GRACE_HOURS}h, not failing the run. errors=${JSON.stringify(errors)}`,
    );
    return NextResponse.json(body);
  }
  if (errors.length) {
    console.warn(`[edm-sync] completed with ${errors.length} error(s): ${JSON.stringify(errors)}`);
  }
  return NextResponse.json(payload);
}
