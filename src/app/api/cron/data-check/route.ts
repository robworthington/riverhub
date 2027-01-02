import { NextResponse, type NextRequest } from "next/server";
import { createPublicClient } from "@/lib/supabase/public";
import { createAdminClient } from "@/lib/supabase/server";
import { runConsistencyChecks, type CheckResult } from "@/lib/consistencyChecks";
import { emailConfigured, sendEmail } from "@/lib/email";
import { BRAND_NAME, CONTACT_EMAIL } from "@/lib/brand";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Daily data check (see vercel.json; plan: Clear-Rivers-data-checks-plan.md, Phase 1).
//
//   1. Database checks (run_data_checks(), migration 0153): every company's and every river's live feed
//      is arriving, rainfall is syncing, no impossible open spills, and spills open for weeks; and the
//      dry-spill warnings (run_dry_spill_checks() and run_dry_spill_class_check()): rain gauges reporting, the share of
//      recent spills that can't be classified, overflows with no gauge or a distant one.
//      Weekly (Mondays) adds run_weekly_data_checks() (double counts, official-record freshness, annual
//      completeness) and run_annual_reconciliation() (per asset, the annual return vs the summed granular
//      start/stop hours, to catch assets missing from the feed or double-counted).
//   2. Page checks (consistencyChecks.ts) for a rotating slice of rivers, through the anon client the
//      public pages use, so a data or logic regression on any river page is caught. RIVERS_PER_DAY
//      rivers a day covers all ~264 every four days.
//   3. An email to DATA_ALERT_EMAIL every run (a daily heartbeat): "N failed" with the failures when a
//      check fails, or a green "all clear" when they pass. Warnings are listed either way. So a day with
//      no email means the job did not run, never that all was fine. ?email=0 skips it (manual runs).
//
// Always returns 200 with `failed` in the body: Vercel switches off a cron job after repeated failed
// runs, and a check that keeps failing must not silence itself. The email is the alert.
//
// On demand:  curl -sH "authorization: Bearer $CRON_SECRET" "https://clearrivers.now/api/cron/data-check?slug=teign"
//   ?slug=<river_slug>   check one river      ?rivers=<n>   rivers in this run      ?email=0   don't email
//   ?weekly=1 / ?weekly=0   force the weekly database checks on or off (default: Mondays)
const RIVERS_PER_DAY = 66;
// One river at a time. Each river already loads its seven lists in parallel, and five rivers at once
// (35 heavy queries) made the database time out for real visitors on the first live run (14 Dec 2026).
const CONCURRENCY = 1;
const DEADLINE_MS = 240_000;

type DbCheck = { name: string; severity: "fail" | "warn"; ok: boolean; detail: string };
type Org = { id: string; river_slug: string };

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const auth = request.headers.get("authorization");
  if (!secret || auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const started = Date.now();
  const params = request.nextUrl.searchParams;
  const slug = params.get("slug")?.trim() || null;
  const perRun = Math.max(1, Math.min(300, Number(params.get("rivers")) || RIVERS_PER_DAY));
  const sendAlerts = params.get("email") !== "0";

  const admin = createAdminClient();
  const pub = createPublicClient();
  const results: CheckResult[] = [];
  const warnings: CheckResult[] = [];

  // ---- 1. database checks (daily), plus the heavier weekly ones on Mondays or with ?weekly=1 ----
  const weekly = params.get("weekly") === "1" || (params.get("weekly") !== "0" && new Date(started).getUTCDay() === 1);
  if (!slug) {
    const daily = ["run_data_checks", "run_dry_spill_checks", "run_dry_spill_class_check"];
    for (const fn of weekly ? [...daily, "run_weekly_data_checks", "run_annual_reconciliation"] : daily) {
      const { data, error } = await admin.rpc(fn as never);
      if (error) {
        results.push({ name: `${fn} ran`, ok: false, detail: error.message });
        continue;
      }
      for (const c of (data ?? []) as unknown as DbCheck[]) {
        const r = { name: c.name, ok: c.ok, detail: c.detail };
        if (c.severity === "warn") warnings.push(r);
        else results.push(r);
      }
    }
  }

  // ---- 2. page checks for today's rivers ----
  let orgQuery = admin.from("organisations").select("id, river_slug").eq("live", true).order("river_slug");
  if (slug) orgQuery = orgQuery.eq("river_slug", slug);
  const { data: orgRows, error: orgErr } = await orgQuery;
  if (orgErr) results.push({ name: "list rivers", ok: false, detail: orgErr.message });
  const orgs = ((orgRows ?? []) as unknown as Org[]).filter((o) => o.river_slug);
  if (slug && orgs.length === 0) {
    return NextResponse.json({ error: `no live river with slug "${slug}"` }, { status: 404 });
  }
  const todays = slug ? orgs : rotation(orgs, perRun, started);

  const rivers: { slug: string; passed: number; failed: number }[] = [];
  const skipped: string[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, todays.length) }, async () => {
      while (next < todays.length) {
        const org = todays[next++];
        if (Date.now() - started > DEADLINE_MS) { skipped.push(org.river_slug); continue; }
        try {
          const r = await runConsistencyChecks(pub, Date.now(), org.id);
          rivers.push({ slug: org.river_slug, passed: r.passed, failed: r.failed });
          for (const x of r.results) if (!x.ok) results.push({ ...x, name: `[${org.river_slug}] ${x.name}` });
        } catch (e) {
          rivers.push({ slug: org.river_slug, passed: 0, failed: 1 });
          results.push({ name: `[${org.river_slug}] page checks ran`, ok: false, detail: e instanceof Error ? e.message : String(e) });
        }
      }
    }),
  );
  rivers.sort((a, b) => a.slug.localeCompare(b.slug));

  const failures = results.filter((r) => !r.ok);
  const riverChecks = rivers.reduce((n, r) => n + r.passed + r.failed, 0);
  const passed = results.filter((r) => r.ok).length + rivers.reduce((n, r) => n + r.passed, 0);
  const failed = failures.length;

  // ---- 3. email: a daily heartbeat either way, so a quiet day is never ambiguous.
  //        Red when a check fails, a green "all clear" when they pass; standing warnings listed on both.
  let email: string = "not sent";
  if (failed > 0) {
    console.error(`[data-check] ${failed} FAILED: ${failures.map((f) => `${f.name}: ${f.detail}`).join(" | ").slice(0, 2000)}`);
  }
  if (!sendAlerts) email = "skipped (?email=0)";
  else if (!emailConfigured()) email = "email not configured";
  else {
    const to = process.env.DATA_ALERT_EMAIL || CONTACT_EMAIL;
    const subject = failed > 0 ? `${BRAND_NAME} data check: ${failed} failed` : `${BRAND_NAME} data check: all clear`;
    const html = failed > 0 ? alertHtml(failures, warnings, rivers.length) : clearHtml(passed, riverChecks, warnings, rivers.length);
    const sent = await sendEmail({ to, subject, html });
    email = sent.ok ? `sent to ${to}` : `failed: ${sent.error}`;
  }

  return NextResponse.json({
    ranAt: new Date(started).toISOString(),
    seconds: Math.round((Date.now() - started) / 1000),
    weekly,
    passed,
    failed,
    riverChecks,
    rivers,
    skipped,
    // the CLI prints these: database checks plus every failure (passing river checks are summarised in `rivers`)
    results: [...results.filter((r) => r.ok && !r.name.startsWith("[")), ...failures],
    warnings,
    email,
  });
}

/** A different slice of rivers each day, wrapping round, so every river is checked every few days. */
function rotation(orgs: Org[], n: number, now: number): Org[] {
  if (orgs.length <= n) return orgs;
  const day = Math.floor(now / 86_400_000);
  const start = (day * n) % orgs.length;
  return Array.from({ length: n }, (_, i) => orgs[(start + i) % orgs.length]);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function alertHtml(failures: CheckResult[], warnings: CheckResult[], riverCount: number): string {
  const rows = (list: CheckResult[]) =>
    list.map((r) => `<li style="margin:0 0 8px"><strong>${esc(r.name)}</strong><br><span style="color:#475569">${esc(r.detail.slice(0, 600))}</span></li>`).join("");
  const warn = warnings.filter((w) => w.detail !== "none");
  return `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f2937;max-width:640px">
  <h2 style="margin:0 0 8px">${failures.length} data check${failures.length === 1 ? "" : "s"} failed</h2>
  <p style="margin:0 0 16px;color:#475569">Daily check of the database and ${riverCount} river page${riverCount === 1 ? "" : "s"}.</p>
  <ul style="padding-left:18px">${rows(failures)}</ul>
  ${warn.length ? `<h3 style="margin:20px 0 8px">To look at</h3><ul style="padding-left:18px">${rows(warn)}</ul>` : ""}
  <p style="color:#94a3b8;font-size:12px">Re-run one river: /api/cron/data-check?slug=&lt;river&gt;</p>
  </body></html>`;
}

// The daily heartbeat when nothing failed: green, the run's tally, and any standing warnings to look at,
// so an absent email always means the job didn't run (not that everything is fine).
function clearHtml(passed: number, riverChecks: number, warnings: CheckResult[], riverCount: number): string {
  const warn = warnings.filter((w) => !w.ok && w.detail !== "none");
  const rows = warn.map((r) => `<li style="margin:0 0 8px"><strong>${esc(r.name)}</strong><br><span style="color:#475569">${esc(r.detail.slice(0, 600))}</span></li>`).join("");
  return `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f2937;max-width:640px">
  <h2 style="margin:0 0 8px;color:#15803d">All clear</h2>
  <p style="margin:0 0 16px;color:#475569">Daily check passed: ${passed} check${passed === 1 ? "" : "s"} across the database and ${riverCount} river page${riverCount === 1 ? "" : "s"} (${riverChecks} page check${riverChecks === 1 ? "" : "s"}), no failures.</p>
  ${warn.length ? `<h3 style="margin:20px 0 8px">To look at (warnings, not failures)</h3><ul style="padding-left:18px">${rows}</ul>` : ""}
  <p style="color:#94a3b8;font-size:12px">Daily heartbeat, so a quiet day always says so. Re-run one river: /api/cron/data-check?slug=&lt;river&gt;</p>
  </body></html>`;
}
