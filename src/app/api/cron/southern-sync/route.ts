import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { syncSouthern } from "@/lib/southern";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Daily: Southern Water spills from its Rivers & Seas Watch release history, for the months after the EA's start/stop records
// end (src/lib/southern.ts, migration 0156). ?dry=1 counts what it would write and writes nothing.
// Always 200 with `errors` in the body, so a bad day at the API can't get the cron switched off.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const started = Date.now();
  try {
    const result = await syncSouthern(createAdminClient(), { dryRun: request.nextUrl.searchParams.get("dry") === "1" });
    if (result.errors.length) console.error(`[southern-sync] ${result.errors.join(" | ")}`);
    return NextResponse.json({ ranAt: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 1000), ...result });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[southern-sync] failed: ${message}`);
    return NextResponse.json({ ranAt: new Date(started).toISOString(), error: message });
  }
}
