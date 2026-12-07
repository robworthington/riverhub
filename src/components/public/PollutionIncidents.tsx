import { createPublicClient } from "@/lib/supabase/public";
import { publicRpc } from "@/lib/supabase/publicRpc";
import { overflowLabel } from "@/lib/overflowNames";
import { wdtkNewRequestUrl } from "@/lib/requests";
import {
  type PublicIncident as Incident, fmtIncidentDate as fmtDate, impactText, incidentPublisher, incidentRef,
  incidentReportRequest, incidentsDataset, pollutantText,
} from "@/lib/incidents";
import { getCurrentRiver } from "@/lib/river-context";
import { regulatorFor, type Regulator } from "@/lib/nation";
import { RiverLink } from "@/components/public/RiverLink";
import { askedText, asksByTopic, incidentTopic, type PublicAsk } from "@/lib/wdtkTopics";

type Summary = { total: number; since_2020: number; category_1: number; latest: string | null; refreshed_at: string | null };

const CATEGORY = { 1: { label: "Major", cls: "border-[#e8b6ae] bg-rh-alarmTint text-rh-alarmDeep" }, 2: { label: "Significant", cls: "border-rh-chipAmberBorder bg-rh-chipAmberBg text-rh-amber" } } as const;

function Row({ i, linkAsset, riverName, riverSlug, asked }: { i: Incident; linkAsset: boolean; riverName: string; riverSlug: string; asked?: PublicAsk }) {
  const cat = CATEGORY[i.category as 1 | 2];
  const req = incidentReportRequest(i, riverName);
  const pub = incidentPublisher(i); // the EA, or NRW for a Welsh record (migration 0136)
  // once someone has asked for this report, point to that request rather than invite a duplicate
  const ask = riverSlug && !asked
    ? wdtkNewRequestUrl({ authoritySlug: pub.wdtkSlug, title: req.title, letter: req.letter, riverSlug, topic: incidentTopic(i.not_id) })
    : null;
  const near = i.asset_id && i.asset_name
    ? (
      <>
        {i.distance_m != null && i.distance_m <= 30 ? "at " : `about ${i.distance_m} m from `}
        {linkAsset ? (
          <RiverLink href={`/explore/spills/${i.asset_id}`} className="font-semibold text-brand-navy hover:underline">{overflowLabel(i.asset_name, i.asset_type)}</RiverLink>
        ) : (
          overflowLabel(i.asset_name, i.asset_type)
        )}
      </>
    )
    : null;
  return (
    <li className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5 text-[13.5px]">
      <span className="font-plexmono text-[12.5px] text-rh-ink2">{fmtDate(i.occurred_on)}</span>
      <span className="text-rh-ink">
        <strong>{pollutantText(i.pollutants)}</strong>
        {near && <span className="text-rh-ink2"> · {near}</span>}
        <span className="mt-0.5 block text-[12px] text-rh-ink3">
          {i.occurred_time ? `${i.occurred_time} · ` : ""}{impactText(i)} · {pub.short} ref {incidentRef(i)}
          {asked ? (
            <>
              {" · "}
              <a href={asked.url} target="_blank" rel="noopener noreferrer" className="text-brand-navy underline-offset-2 hover:underline">
                Report requested: {askedText(asked)} ↗
              </a>
            </>
          ) : ask && (
            <>
              {" · "}
              <a href={ask} target="_blank" rel="noopener noreferrer" className="text-brand-navy underline-offset-2 hover:underline">Ask for the full report ↗</a>
            </>
          )}
        </span>
      </span>
      {cat && <span className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${cat.cls}`}>{cat.label}</span>}
    </li>
  );
}

function Source({ refreshedAt, reg, nation }: { refreshedAt: string | null; reg: Regulator; nation: string }) {
  const ds = incidentsDataset(nation);
  const the = reg.short === "EA" ? "the EA" : reg.short;
  return (
    <p className="text-[11.5px] leading-[1.5] text-rh-ink3">
      {reg.name} pollution incident records (category 1 and 2, closed incidents), via the{" "}
      <a href={ds.url} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">open dataset</a>.{" "}
      {ds.attribution} {reg.short === "EA" ? "The EA" : reg.short} records where an incident happened, not who caused it: &ldquo;near&rdquo; an overflow is
      not a finding that it was responsible. Recent incidents appear only once {the} closes them; minor (category 3)
      incidents aren&rsquo;t published. The open data gives only the date, place, severity and
      pollutant: the cause, the watercourse, any sampling and any enforcement are in {the}&rsquo;s incident
      report, which anyone can ask for by its reference.
      {refreshedAt && <> Checked {new Date(refreshedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}.</>}
    </p>
  );
}

// Serious sewage pollution incidents near a river's overflows and works (migrations 0100, 0105).
// Renders nothing until the EA data has been loaded at least once, so a missing import never reads
// as "no incidents".
//   variant "page": every incident, on the river's own Pollution incidents page.
//   variant "pointer": one line on the live board pointing to that page (nothing if there are none).
//   variant "asset": incidents within 250 m of one overflow or works, on its page (nothing if none).
export async function PollutionIncidents({ orgId, riverName, riverSlug = "", assetId, variant = "page" }: { orgId: string; riverName: string; riverSlug?: string; assetId?: string; variant?: "page" | "pointer" | "asset" }) {
  const supabase = createPublicClient();
  const nation = (await getCurrentRiver())?.nation ?? "england";
  const reg = regulatorFor(nation); // who publishes this river's incidents: the EA, or NRW in Wales
  const [summaryRows, rows, askRows] = await Promise.all([
    publicRpc<Summary>(supabase, "public_pollution_incident_summary", { p_org: orgId }),
    variant === "pointer"
      ? Promise.resolve([] as Incident[])
      : publicRpc<Incident>(supabase, "public_pollution_incidents", assetId ? { p_org: orgId, p_asset: assetId, p_limit: 20 } : { p_org: orgId, p_limit: 500 }),
    // reports already requested from these pages (0119); [] before the migration or if none
    variant === "pointer" ? Promise.resolve([] as PublicAsk[]) : publicRpc<PublicAsk>(supabase, "public_wdtk_topics", { p_org: orgId }),
  ]);
  const asks = asksByTopic(askRows);
  const s = summaryRows[0];
  if (!s?.refreshed_at) return null; // dataset not loaded yet

  if (variant === "pointer") {
    if (!s.total) return null;
    return (
      <RiverLink
        href="/explore/spills/incidents"
        className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[3px] border border-rh-line border-l-[4px] border-l-brand-navyDeep bg-rh-card px-[22px] py-4 hover:bg-rh-rowHover"
      >
        <span className="font-plexmono text-[26px] font-bold leading-none text-brand-navyDeep">{s.total}</span>
        <span className="flex-1 text-[13.5px] text-rh-ink2">
          <strong className="text-rh-ink">serious sewage pollution incidents</strong> recorded by {reg.nameInSentence} near
          overflows on the {riverName}
          {s.since_2020 > 0 ? `, ${s.since_2020} of them since 2020` : ""}
          {s.category_1 > 0 ? `, ${s.category_1} rated major` : ""}.
        </span>
        <span className="text-[12.5px] font-semibold text-rh-teal">See the incidents →</span>
      </RiverLink>
    );
  }

  if (variant === "asset") {
    if (!rows.length) return null;
    return (
      <section aria-labelledby="asset-incidents-h" className="space-y-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="asset-incidents-h" className="text-[16px] font-bold text-rh-ink">Serious pollution incidents recorded here</h2>
          <RiverLink href="/explore/spills/incidents" className="text-[12.5px] font-semibold text-rh-teal hover:underline">
            All incidents on the {riverName} →
          </RiverLink>
        </div>
        <ol className="divide-y divide-rh-line rounded-[3px] border border-rh-line bg-white">
          {rows.map((i) => <Row key={i.not_id} i={i} linkAsset={false} riverName={riverName} riverSlug={riverSlug} asked={asks.get(incidentTopic(i.not_id))} />)}
        </ol>
        <Source refreshedAt={s.refreshed_at} reg={reg} nation={nation} />
      </section>
    );
  }

  return (
    <section aria-labelledby="incidents-h" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="incidents-h" className="text-[18px] font-bold text-rh-ink">Every incident</h2>
        <span className="text-[12.5px] text-rh-ink3">Newest first</span>
      </div>
      {s.total === 0 ? (
        <p className="rounded-[3px] border border-rh-line bg-rh-cardAlt px-4 py-3 text-[14px] text-rh-ink2">
          {reg.nameInSentence.charAt(0).toUpperCase() + reg.nameInSentence.slice(1)} has no closed category 1 or 2 sewage incidents recorded within 1 km of the overflows
          Clear Rivers tracks on the {riverName}. That isn&rsquo;t the same as none happening: minor incidents aren&rsquo;t
          published, and open investigations don&rsquo;t appear yet.
        </p>
      ) : (
        <ol className="divide-y divide-rh-line rounded-[3px] border border-rh-line bg-white">
          {rows.map((i) => <Row key={i.not_id} i={i} linkAsset riverName={riverName} riverSlug={riverSlug} asked={asks.get(incidentTopic(i.not_id))} />)}
        </ol>
      )}
      <Source refreshedAt={s.refreshed_at} reg={reg} nation={nation} />
    </section>
  );
}
