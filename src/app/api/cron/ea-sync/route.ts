import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { setSyncDeadline, syncOrgEa } from "@/lib/ea/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Hourly run; each river refreshed every REFRESH_HOURS. EA/NRW rainfall and EA flow (30 days per gauge) for
// the least-recently-synced rivers, a few at a time,
// until BUDGET_MS is used. This used to run inside /api/cron/edm-sync after the EDM pass, but as rivers
// were added the EDM pass filled the whole 60 s and this part had not completed since 1 Dec 2026, so
// rainfall (and the dry-spill test that depends on it) went stale. Its own cron keeps it independent.
// Triggered by Vercel Cron (vercel.json, at :30) with `Authorization: Bearer ${CRON_SECRET}`; pass
// `?slug=<river_slug>` to sync one river on demand.
const CONCURRENCY = 5;
const BUDGET_MS = 240_000;
const REFRESH_HOURS = 6;

// Run `worker` over `items` with at most `concurrency` in flight, stopping new work once `deadline`
// (epoch ms) has passed. JS is single-threaded, so the shared aggregates the workers mutate are safe.
async function mapPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>, deadline = Infinity): Promise<void> {
  let next = 0;
  async function run(): Promise<void> {
    while (Date.now() < deadline) {
      const i = next++;
      if (i >= items.length) return;
      await worker(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
}

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = createAdminClient();
  const started = Date.now();
  // maxDuration is 300 s: stop requests at 270 s so the run saves, marks and logs before it's killed.
  setSyncDeadline(started + 270_000);
  const fromDate = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const slug = request.nextUrl.searchParams.get("slug")?.trim() || null;

  let orgQuery = db.from("organisations").select("id, river_slug, ea_synced_at" as "id");
  if (slug) orgQuery = orgQuery.eq("river_slug", slug);
  const { data: orgRows, error } = await orgQuery;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const orgs = (orgRows ?? []) as unknown as { id: string; river_slug: string | null; ea_synced_at: string | null }[];
  if (slug && orgs.length === 0) {
    return NextResponse.json({ error: `no organisation with river_slug '${slug}'` }, { status: 404 });
  }

  // Least-recently-synced first, and only rivers not synced in the last REFRESH_HOURS: rain readings are
  // daily totals, and refreshing every gauge hourly (~1,650 requests) tripped the EA's and NRW's rate
  // limits. A river whose gauges all failed isn't marked synced, so it is retried at the next run.
  const due = Date.now() - REFRESH_HOURS * 3600_000;
  const order = [...orgs]
    .filter((o) => slug || !o.ea_synced_at || Date.parse(o.ea_synced_at) < due)
    .sort((a, b) => (a.ea_synced_at ?? "").localeCompare(b.ea_synced_at ?? ""));
  const results: Record<string, unknown> = {};
  const errors: string[] = [];
  let synced = 0;
  await mapPool(order, CONCURRENCY, async (org) => {
    try {
      const r = await syncOrgEa(db, org.id, fromDate);
      results[org.id] = r;
      if (r.errors.length) errors.push(`${org.river_slug ?? org.id}: ${r.errors.length} gauge error(s), e.g. ${r.errors[0]}`);
      // A river whose gauges all failed isn't marked synced, so it goes first next hour instead of
      // keeping its slot (and its failure) run after run.
      const allFailed = r.rainfallStations > 0 && r.rainfallRows === 0 && r.errors.length > 0;
      if (allFailed || r.incomplete) return;
      synced++;
      await db.from("organisations").update({ ea_synced_at: new Date().toISOString() } as never).eq("id", org.id);
    } catch (e) {
      errors.push(`${org.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, slug ? Infinity : started + BUDGET_MS);

  if (errors.length) console.warn(`[ea-sync] ${errors.length} error(s): ${JSON.stringify(errors)}`);
  // Errors return 200 (reported in the body) so a bad hour never gets the cron switched off.
  return NextResponse.json({ ranAt: new Date().toISOString(), slug, orgs: orgs.length, synced, ms: Date.now() - started, errors, results });
}
