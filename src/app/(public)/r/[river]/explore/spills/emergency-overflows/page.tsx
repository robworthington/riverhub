import Link from "next/link";
import type { Metadata } from "next";
import { createPublicClient } from "@/lib/supabase/public";
import { getBranding } from "@/lib/river-context";
import { regulatorFor } from "@/lib/nation";
import { StatCard } from "@/components/public/StatCard";
import { EmergencyOverflowsTable } from "@/components/public/EmergencyOverflowsTable";
import { EoMap } from "@/components/public/EoMap";
import { type EoRow, type EoSummary, fmtHours, eoDisplayName } from "@/lib/emergencyOverflows";
import { prettyWorksName } from "@/lib/overflowNames";
import { PageHeaderBand, PageBody } from "@/components/public/PublicNav";
import { DonateAsk } from "@/components/public/DonateAsk";
import { publicRpc } from "@/lib/supabase/publicRpc";

// Cached for 10 min (ISR) so a traffic spike is served from cache, not the DB per request
export const revalidate = 600;

export async function generateMetadata(): Promise<Metadata> {
  const b = await getBranding();
  return {
  title: `Emergency overflows — ${b.portalName}`,
  description: `Pumping-station emergency overflows on the ${b.riverName} — meant to fire only when a pump fails. Not in any live feed; obtained by an EIR request.`,
  };
}

export default async function EmergencyOverflowsPage() {
  const b = await getBranding();
  const reg = regulatorFor(b.nation);
  const supabase = createPublicClient();
  const [rows, sumData] = await Promise.all([
    publicRpc<EoRow>(supabase, "public_emergency_overflows"),
    publicRpc<EoSummary>(supabase, "public_eo_summary"),
  ]);
  const summary = sumData[0] ?? null;

  // "Not an emergency": the worst offenders, worst-first, above a meaningful threshold.
  const worst = rows.filter((r) => (r.worst_hours ?? 0) >= 100).sort((a, b) => (b.worst_hours ?? 0) - (a.worst_hours ?? 0)).slice(0, 5);
  const totalHoursAll = rows.reduce((s, r) => s + r.total_hours, 0);

  // The "hundreds of hours" claim is only made where this river's own records show it.
  const intro = worst.length > 0
    ? `A separate class of overflow, hidden from the usual data. Meant to discharge only when a pumping station fails — yet some spill into the ${b.riverName} for hundreds of hours a year.`
    : `A separate class of overflow, hidden from the usual data. Meant to discharge only when a pumping station fails, and not in any live feed.`;

  if (rows.length === 0) {
    const company = b.companyName || "the water company";
    return (
      <>
        <PageHeaderBand title="Emergency overflows" intro={intro} />
        <PageBody>
          <div className="max-w-[760px] space-y-3 rounded-[3px] border border-rh-line bg-rh-cardAlt px-[22px] py-6 text-[14px] leading-[1.6] text-rh-ink2">
            <span className="inline-block rounded-full border border-rh-line bg-white px-2.5 py-0.5 text-[12px] font-semibold text-rh-ink3">Not yet loaded</span>
            <p>
              Pumping-station emergency overflows aren&rsquo;t in any live feed or national dataset. Their records have to
              be requested from {company} under the Environmental Information Regulations (EIR), and Clear Rivers
              doesn&rsquo;t hold them for the {b.riverName} yet.
            </p>
            <p>
              On the River Dart, that request found 18 emergency overflows, some discharging for hundreds of hours a
              year.{" "}
              <a href="/r/dart/explore/spills/emergency-overflows" className="font-semibold text-brand-navy hover:underline">See what it found</a>.
              Have an EIR reply for the {b.riverName}?{" "}
              <a href="mailto:hello@friendsofthedart.org?subject=Clear%20Rivers%20—%20emergency%20overflow%20records" className="font-semibold text-brand-navy hover:underline">Send it to us</a>.
            </p>
          </div>
        </PageBody>
      </>
    );
  }

  return (
    <>
      <PageHeaderBand title="Emergency overflows" intro={intro} />
      <PageBody className="space-y-7">

      {/* what an EO is + why there's no feed */}
      <div className="grid gap-[18px] md:grid-cols-2">
        <div className="rounded-[3px] border border-rh-line border-l-[4px] border-l-[#6b4a8f] bg-rh-card px-[22px] py-5">
          <h2 className="text-[15px] font-bold text-rh-ink">What is an emergency overflow?</h2>
          <p className="mt-2 text-[13.5px] leading-[1.55] text-rh-ink2">
            A pumping station lifts sewage over hills toward a treatment works. An <strong>emergency overflow</strong> (EO,
            or PSEO) is a relief outlet that discharges raw sewage straight to the river if that pump fails — a power cut,
            a mechanical failure, a blockage — to stop it backing up into homes and streets. It is permitted, but only for
            genuine emergencies. An EO firing for hundreds of hours is not an emergency; it is a chronic fault.
          </p>
        </div>
        <div className="rounded-[3px] border border-rh-line border-l-[4px] border-l-[#7d8a8c] bg-rh-card px-[22px] py-5">
          <h2 className="text-[15px] font-bold text-rh-ink">Why there is no live feed</h2>
          <p className="mt-2 text-[13.5px] leading-[1.55] text-rh-ink2">
            EOs carry the same EDM monitoring hardware as storm overflows, but their data sits in a{" "}
            <strong>different regulatory category</strong>: it is not published in the near-real-time storm-overflow feed
            this site tracks, nor in the annual storm-overflow return to {reg.nameInSentence}. The only way to see it is
            to ask. The figures below were obtained by an <strong>EIR request{b.slug === "dart" ? " (EIR26209)" : ""}</strong> — a snapshot, not a feed,
            refreshed when a new disclosure is made.
          </p>
        </div>
      </div>

      {/* headline stats */}
      <div className="flex flex-wrap gap-3">
        <StatCard accent="prestw" value={summary?.eo_count ?? rows.length} caption="Emergency overflows on record" subline={`across the ${b.riverName} catchment`} />
        <StatCard accent="alarm" value={summary?.active_count ?? 0} caption={`Discharged in ${summary?.lfy ?? "the last full year"}`} subline="the last complete year of data" />
        <StatCard accent="amber" value={fmtHours(summary?.hours_lfy)} caption={`Hours discharged, ${summary?.lfy ?? ""}`} subline="raw sewage, in one year" />
        <StatCard accent="alarm" value={fmtHours(summary?.worst_hours)} caption="Worst single overflow that year" subline={summary?.worst_name ? eoDisplayName(summary.worst_name) : undefined} />
      </div>

      {/* not an emergency — worst offenders */}
      {worst.length > 0 && (
        <div className="rounded-[3px] border border-[#e8b6ae] border-l-[4px] border-l-rh-alarm bg-rh-alarmTint px-[26px] py-6">
          <h2 className="text-[20px] font-bold leading-[1.3] text-rh-ink">These are not emergencies.</h2>
          <p className="mt-2 max-w-[760px] text-[13.5px] leading-[1.55] text-rh-ink2">
            An emergency overflow should fire for minutes, a handful of times, when something breaks. In their worst single
            year, these fired for the durations below — the equivalent of days or weeks of continuous discharge.
          </p>
          <div className="mt-4 space-y-2">
            {worst.map((r, i) => {
              const days = (r.worst_hours ?? 0) / 24;
              return (
                <div key={r.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-t border-[#ecd3ce] pt-2 first:border-0 first:pt-0">
                  <span className="font-plexmono text-[13px] font-bold text-rh-alarm">{i + 1}</span>
                  <span className="text-[14.5px] font-semibold text-rh-ink">{eoDisplayName(r.overflow_name)}</span>
                  <span className="font-plexmono text-[13px] font-bold text-rh-alarm">{fmtHours(r.worst_hours)} hours</span>
                  <span className="text-[12.5px] text-rh-ink2">
                    in {r.worst_year} — about {days >= 1 ? `${days.toFixed(days >= 10 ? 0 : 1)} days` : "under a day"} of discharge{r.system_name ? `, at ${prettyWorksName(r.system_name)} works` : ""}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* full record */}
      <div>
        <h2 className="mb-2 text-[16px] font-bold text-rh-ink">Every emergency overflow, {rows.length} in all</h2>
        <p className="mb-3 max-w-[760px] text-[12.5px] text-rh-ink3">
          Hours of discharge per year, 2020–2025. Sort by any column. Together they account for about{" "}
          <strong>{Math.round(totalHoursAll).toLocaleString()} hours</strong> of recorded discharge. Duration is the honest
          measure here — the spill <em>count</em> uses the standard 12/24-hour block method, which folds one long discharge
          into just a few &ldquo;spills&rdquo;.
        </p>
        <EmergencyOverflowsTable rows={rows} />
      </div>

      {/* map */}
      <div>
        <h2 className="mb-2 text-[16px] font-bold text-rh-ink">Where they are</h2>
        <p className="mb-3 max-w-[720px] text-[12.5px] text-rh-ink3">
          Sized and coloured by total recorded hours.
          {b.slug === "dart" && <> Clustered around Dartmouth, Totnes and Buckfastleigh — at the pumping stations that lift sewage to each town&apos;s works.</>}
        </p>
        <EoMap rows={rows} />
      </div>

      {/* caveats */}
      <div className="rounded-[3px] border border-rh-line border-l-[4px] border-l-[#7d8a8c] bg-rh-cardAlt px-[22px] py-5">
        <h2 className="text-[15px] font-bold text-rh-ink">How to read this, and what it cannot show</h2>
        <ul className="mt-2 max-w-[820px] list-disc space-y-1.5 pl-5 text-[13px] leading-[1.5] text-rh-ink2">
          <li>A <strong>dash</strong> means there was no monitor that year — most EOs were only fitted with EDM around 2022, so a zero before then is absence of data, not absence of spills.</li>
          {rows.some((r) => r.years.some((y) => y.partial)) && (
            <li>A year marked <strong>ytd</strong> is year-to-date and incomplete; it is excluded from the &ldquo;last full year&rdquo; figures.</li>
          )}
          <li>The spill <strong>count</strong> follows the standard 12/24-hour block method: a discharge&apos;s first 12 hours count as one spill, each further 24 hours as one more — so a very long spill shows a low count.</li>
          <li>This is an <strong>EIR snapshot{b.slug === "dart" ? " (EIR26209)" : ""}</strong>, not a live feed. It will not change until the next disclosure. Figures are as supplied by the water company.</li>
        </ul>
      </div>

      <DonateAsk
        title={`${summary?.eo_count ?? rows.length} emergency overflows. One EIR request to find them.`}
        body="Every figure on this page came from an information request, not a public feed. Help us do the same for every river before the next round of national spending is decided."
      />
      </PageBody>
    </>
  );
}
