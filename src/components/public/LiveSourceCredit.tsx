import { createPublicClient } from "@/lib/supabase/public";
import { getCurrentRiver } from "@/lib/river-context";
import { historyDate, regulatorFor } from "@/lib/nation";

/**
 * Per-company attribution for the live storm-overflow status feed.
 *
 * The live "spilling now" data comes from each water company's own near-real-time storm-overflow
 * activity feed — South West Water's WaterFit feed and, for every other company, its node on the
 * National Storm Overflow Hub (Water UK). Those feeds are published under CC BY 4.0, which requires
 * attribution to the company, so we credit the current river's company by name. The annual spill
 * history shown alongside is Environment Agency EDM data under the Open Government Licence.
 *
 * Wales (lib/nation): Dŵr Cymru's live feed is its own public map service, not the Hub, and its licence
 * is still being asked for, so no licence is claimed. Its annual returns go to NRW. Its
 * discharge-by-discharge history is its own published start/stop files (2020 to 2025), then Clear Rivers'
 * hourly readings of the feed.
 *
 * Thames Water (src/lib/thames.ts): discharges after the EA's start/stop data come from Thames's open
 * data API, under its attribution licence (credit, link to the licence, say what changed: we pair its
 * start and stop alerts into discharges).
 *
 * Southern Water (src/lib/southern.ts): discharges after the EA's start/stop data come from its Rivers &
 * Seas Watch release history. That layer states no licence (Southern's live feed is CC BY 4.0), so the
 * credit names the source and claims none.
 *
 * Anglian Water (src/lib/anglian.ts): discharges after the EA's start/stop data come from its monthly EDM
 * publication spreadsheets, which state no licence either.
 *
 * Wessex Water (src/lib/companyFiles.ts): its year-to-date storm overflow monitoring spreadsheet, uploaded
 * by the owner; no licence stated.
 */
export async function LiveSourceCredit({ companyName }: { companyName: string }) {
  // A catchment served by two companies (migration 0112) credits both, largest first; otherwise the
  // river's own company as before.
  let names = [companyName];
  const river = await getCurrentRiver();
  if (river) {
    const { data } = await createPublicClient().rpc("public_river_companies" as never, { p_org: river.orgId } as never);
    const list = (data as unknown as string[] | null) ?? [];
    if (list.length > 1) names = list;
  }
  const who = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  const reg = regulatorFor(river?.nation);
  if (reg.feedReadFrom) {
    return (
      <p className="text-[11.5px] leading-[1.6] text-rh-ink3">
        Live storm-overflow status: {who}&rsquo;s public storm overflow map. Spill history: {who}&rsquo;s annual returns to{" "}
        {reg.nameInSentence} for whole years; individual discharges from {who}&rsquo;s published start and stop
        times for 2020 to 2025, then from the hourly readings Clear Rivers has taken of the live feed since {historyDate(reg.feedReadFrom)}.
      </p>
    );
  }
  return (
    <p className="text-[11.5px] leading-[1.6] text-rh-ink3">
      Live storm-overflow status: © {who} storm overflow activity data,{" "}
      <a
        href="https://creativecommons.org/licenses/by/4.0/"
        target="_blank"
        rel="noopener"
        className="underline hover:text-rh-ink2"
      >
        CC BY 4.0
      </a>
      . Spill history: Environment Agency EDM annual returns, Open Government Licence.
      {names.includes("Thames Water") && (
        <>
          {" "}Thames Water discharges after the Environment Agency&rsquo;s latest start/stop data: Thames Water open
          data,{" "}
          <a
            href="https://data.thameswater.co.uk/s/terms-of-service"
            target="_blank"
            rel="noopener"
            className="underline hover:text-rh-ink2"
          >
            Thames Water licence
          </a>
          , paired into discharges by Clear Rivers.
        </>
      )}
      {names.includes("Anglian Water") && (
        <>
          {" "}Anglian Water discharges after the Environment Agency&rsquo;s latest start/stop data: Anglian Water&rsquo;s
          monthly EDM publication.
        </>
      )}
      {names.includes("Wessex Water") && (
        <>
          {" "}Wessex Water discharges after the Environment Agency&rsquo;s latest start/stop data: Wessex Water&rsquo;s
          year-to-date storm overflow monitoring data (partially quality assured).
        </>
      )}
      {names.includes("Southern Water") && (
        <>
          {" "}Southern Water discharges after the Environment Agency&rsquo;s latest start/stop data: Southern
          Water&rsquo;s Rivers &amp; Seas Watch release history, releases Southern marks as genuine.
        </>
      )}
    </p>
  );
}
