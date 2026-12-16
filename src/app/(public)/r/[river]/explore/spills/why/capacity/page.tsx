import { RiverLink } from "@/components/public/RiverLink";
import type { Metadata } from "next";
import { createPublicClient } from "@/lib/supabase/public";
import { getBranding, getCurrentRiver } from "@/lib/river-context";
import { regulatorFor } from "@/lib/nation";
import { cachedRpc } from "@/lib/publicData";
import { templateByKey, wdtkNewRequestUrl } from "@/lib/requests";
import { PERMITS_TOPIC, askedText, type PublicAsk } from "@/lib/wdtkTopics";
import { prettyWorksName } from "@/lib/overflowNames";
import { PageHeaderBand, PageBody } from "@/components/public/PublicNav";
import { sparePeople, fmtSpare, winepSourceSentence, winepPlanSentence, winepMismatchSentence, type CapacitySource } from "@/lib/capacity";
import { publicRpc } from "@/lib/supabase/publicRpc";

// Cached for 10 min (ISR) so a traffic spike is served from cache, not the DB per request
export const revalidate = 600;

export async function generateMetadata(): Promise<Metadata> {
  const b = await getBranding();
  const reg = regulatorFor(b.nation);
  return {
    title: `Treatment works capacity — ${b.portalName}`,
    description: `Is each treatment works big enough for the population it serves? We estimate each works' capacity from its ${reg.name} permit against the population on the sewage system across the ${b.riverName} catchment.`,
  };
}

type Verdict = "over" | "limit" | "within" | "not_assessed";
type Diagnosis = "capacity" | "upstream" | "both" | "not_assessed" | "none";
type WorksRow = {
  system_id: string; system_name: string; works_asset_id: string; works_name: string;
  population: number | null; permit_dwf: number | string | null; demand_central: number | string | null;
  load_pct: number | null; verdict: Verdict; has_monitor: boolean;
  works_hours: number; upstream_count: number; pre_stw_count: number; diagnosis: Diagnosis;
};

const num = (v: number | string | null) => (v == null ? null : typeof v === "number" ? v : Number(v));

// The latest published permits/capacity request from the river's request log (public_river_evidence).
type RequestStep = { layer: string; status: string; sent_on: string | null; due_on: string | null; extended_to: string | null; answered_on: string | null; wdtk_url: string | null };
const OPEN = ["sent", "acknowledged", "extended", "internal_review", "ico"];
const fmtDate = (d: string | null) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

/** "The permits were requested on 4 Nov 2026; a reply is due by 2 Dec 2026." — or null when there's no open request. */
function requestSentence(r: RequestStep | undefined): string | null {
  if (!r || !OPEN.includes(r.status)) return null;
  const due = r.extended_to ?? r.due_on;
  if (r.status === "internal_review") return `The permits were requested on ${fmtDate(r.sent_on)} and the reply is now under internal review.`;
  if (r.status === "ico") return `The permits were requested on ${fmtDate(r.sent_on)} and the request is now with the Information Commissioner.`;
  return `The permits were requested on ${fmtDate(r.sent_on)}${due ? `; a reply is due by ${fmtDate(due)}` : ""}.`;
}

export default async function WorksCapacityPage() {
  const supabase = createPublicClient();
  const b = await getBranding();
  const reg = regulatorFor(b.nation);
  const rows = await publicRpc<WorksRow>(supabase, "public_spills_works", {}, { required: true });

  const total = rows.length;
  const over = rows.filter((r) => r.verdict === "over");
  const atLimit = rows.filter((r) => r.verdict === "limit");
  const unassessed = rows.filter((r) => r.verdict === "not_assessed");
  const affectedPop = [...over, ...atLimit].reduce((s, r) => s + (r.population ?? 0), 0);
  // "Headroom but spills" only makes sense for a works we could assess (diagnosis can be "upstream" on an
  // unassessed works too, from its overflow pattern alone).
  const headroomButSpills = rows.filter((r) => r.diagnosis === "upstream" && r.verdict !== "not_assessed").length;
  const noPermit = rows.filter((r) => r.permit_dwf == null).length;
  const assessed = total - unassessed.length;
  const unassessedPop = unassessed.reduce((s, r) => s + (r.population ?? 0), 0);
  const short = b.riverName.replace(/^River\s+/i, "");

  // Where the permit gap stands: an open request from the river's log, if a group has published one.
  const river = await getCurrentRiver();
  let permitReq: RequestStep | undefined;
  if (river) {
    try {
      const ev = await cachedRpc<{ requests: RequestStep[] }>("public_river_evidence", { p_org: river.orgId });
      const reqs = ev[0]?.requests ?? [];
      permitReq = reqs.find((r) => r.layer === "permits") ?? reqs.find((r) => r.layer === "capacity");
    } catch {
      /* the page works without it */
    }
  }
  const reqLine = requestSentence(permitReq);
  // a permits request sent from this page by anyone (0119): point to it rather than invite another
  let publicAsk: PublicAsk | undefined;
  if (river && !reqLine) {
    try {
      const asks = await cachedRpc<PublicAsk>("public_wdtk_topics", { p_org: river.orgId });
      publicAsk = asks.find((a) => a.topic === PERMITS_TOPIC);
    } catch {
      /* the page works without it */
    }
  }

  // Works whose permitted flow came from WINEP, or whose WINEP figure was refused as implausible (0103).
  let sources: CapacitySource[] = [];
  if (river) {
    try {
      sources = await cachedRpc<CapacitySource>("public_capacity_sources", { p_org: river.orgId });
    } catch {
      /* labels are optional */
    }
  }
  const sourceFor = (systemId: string) => sources.find((s) => s.system_id === systemId);
  const winepUsed = sources.filter((s) => s.source === "winep").length;
  // Anyone can ask the regulator (EA, or NRW in Wales) for the missing permits through WhatDoTheyKnow, pre-filled from the template.
  const tpl = templateByKey("permits");
  const askUrl = tpl && river && unassessed.length > 0
    ? wdtkNewRequestUrl({
        authoritySlug: reg.wdtkSlug,
        title: tpl.title({ river: b.riverName, company: b.companyName ?? "the water company", assets: [] }),
        letter: tpl.letter({ river: b.riverName, company: b.companyName ?? "the water company", assets: unassessed.slice(0, 40).map((r) => prettyWorksName(r.system_name)) }),
        riverSlug: river.slug,
        topic: PERMITS_TOPIC,
      })
    : null;

  const statCards = [
    { accent: "#b8342a", value: over.length, label: "Over their permitted flow", sub: unassessed.length ? `of the ${assessed} works we could assess` : "estimated load above the permit" },
    { accent: "#9a4415", value: headroomButSpills, label: "Have headroom but spill anyway", sub: unassessed.length ? `of the ${assessed} assessed: points to another problem` : "points to another problem" },
    { accent: "#7d8a8c", value: unassessed.length, label: "Cannot be assessed yet", sub: "no permit loaded" },
    { accent: "#b8342a", value: affectedPop.toLocaleString(), label: "People on an over-loaded works", sub: unassessed.length ? "among the works we could assess" : "served by works over or at the limit" },
  ];

  return (
    <>
      <PageHeaderBand
        title="Treatment works capacity"
        intro={<>Every overflow goes to a sewage treatment works that serves a fixed area. There is no public data available to understand if the works has sufficient capacity to treat the sewage for the local population. We estimate this capacity based on the required capacity in the EA permit compared to the local population estimated to be on the sewage system. As we receive data on the actual processing capacity from {b.companyName ?? "the water company"} we will add that too.{b.capacityResponse && <> {b.companyName ?? "The water company"} has now given an initial response to our information requests, with figures for the flow to full treatment and the population served at several of the works, which we have built into the estimates here. We are still seeking the rest.</>}</>}
      />
      <PageBody className="space-y-6">

      {/* headline banner */}
      <div className="rounded-[3px] bg-rh-ink px-[26px] py-6 text-[#e8efee]">
        <p className="text-[10.5px] font-semibold uppercase tracking-[.08em] text-[#8fa5a3]">Capacity across the {b.riverName}</p>
        {total > 0 && assessed === 0 ? (
          // Nothing assessed: say so, rather than "none are over".
          <>
            <p className="mt-2 max-w-[760px] text-[22px] font-bold leading-[1.3] tracking-[-0.01em]">
              Not yet known whether the {short}&rsquo;s {total} treatment works {total === 1 ? "is" : "are"} big enough
            </p>
            <p className="mt-2 max-w-[760px] text-[15px] leading-[1.55] text-[#c9d6d4]">
              {unassessedPop > 0 && <>{total === 1 ? "It serves" : "They serve"} about <strong className="font-plexmono text-white">{unassessedPop.toLocaleString()}</strong> people. </>}
              Judging capacity needs each works&rsquo; permitted flow, and Clear Rivers hasn&rsquo;t loaded those permits for the {short}.
              That is a gap in what Clear Rivers holds, not a finding about the works.{reqLine && <> {reqLine}</>}
            </p>
          </>
        ) : (
          <p className="mt-2 max-w-[760px] text-[22px] font-bold leading-[1.3] tracking-[-0.01em]">
            {unassessed.length > 0 ? (assessed === 1 ? <>Of the works we could assess, </> : <>Of the {assessed} works we could assess, </>) : null}
            {over.length > 0 ? (
              <><span className="text-[#f0a59c]">{unassessed.length > 0 && assessed === 1 ? `${prettyWorksName(over[0].system_name)}` : over.length}{unassessed.length > 0 ? "" : ` of the ${total} works`}</span>{unassessed.length > 0 ? "" : " we track"} {over.length === 1 ? "is" : "are"} estimated to take more flow than {over.length === 1 ? "its" : "their"} permit allows</>
            ) : unassessed.length > 0 ? (
              <>none {assessed === 1 ? "is" : "are"} estimated to be over {assessed === 1 ? "its" : "their"} permitted flow</>
            ) : (
              <>None of the {total} works we track {total === 1 ? "is" : "are"} estimated to be over its permitted flow</>
            )}
            {atLimit.length > 0 && <>, and {atLimit.length} more {atLimit.length === 1 ? "has" : "have"} no headroom left</>}
            {affectedPop > 0 && (over.length + atLimit.length === 1 ? <> — it serves about {affectedPop.toLocaleString()} people</> : <> — between them they serve about {affectedPop.toLocaleString()} people</>)}.
            {unassessed.length > 0 && <> <span className="text-[#e8c98a]">{unassessed.length} more</span> can&rsquo;t be assessed yet: Clear Rivers has no permit for {unassessed.length === 1 ? "it" : "them"}.</>}
          </p>
        )}
      </div>

      {/* stat cards: hidden while nothing is assessed, so unknowns never show as zeros */}
      {assessed > 0 && (
      <div className="flex flex-wrap gap-3">
        {statCards.map((c) => (
          <div key={c.label} className="flex-[1_1_210px] rounded-[3px] border border-rh-line border-l-[4px] bg-rh-card px-5 py-4" style={{ borderLeftColor: c.accent }}>
            <div className="font-plexmono text-[32px] font-bold leading-none" style={{ color: c.accent }}>{c.value}</div>
            <div className="mt-1.5 text-[13.5px] font-semibold text-rh-ink">{c.label}</div>
            <div className="text-[12.5px] text-rh-ink3">{c.sub}</div>
          </div>
        ))}
      </div>
      )}

      {/* works table */}
      <div className="overflow-x-auto rounded-[3px] border border-rh-line bg-rh-card">
        <div className="min-w-[860px]">
          <div className="flex gap-3.5 border-b border-rh-lineSoft bg-rh-cardAlt px-[18px] py-2 text-[10.5px] font-semibold uppercase tracking-[.07em] text-rh-label">
            <div className="flex-[1_1_190px]">Works</div>
            <div className="flex-[0_0_150px]">Load against permit</div>
            <div className="flex-[0_0_110px]">Overflow at works</div>
            <div className="flex-[1_1_200px]">Spare capacity</div>
          </div>
          {rows.map((r) => {
            const permit = num(r.permit_dwf);
            const src = sourceFor(r.system_id);
            return (
              <div key={r.system_id} className="flex gap-3.5 border-b border-rh-rowDiv px-[18px] py-3 hover:bg-rh-rowHover">
                {/* works */}
                <div className="flex-[1_1_190px]">
                  {r.works_asset_id ? (
                    <RiverLink href={`/explore/spills/${r.works_asset_id}`} className="text-[14.5px] font-semibold text-rh-ink hover:text-rh-teal hover:underline">{prettyWorksName(r.system_name)}</RiverLink>
                  ) : (
                    <div className="text-[14.5px] font-semibold text-rh-ink">{prettyWorksName(r.system_name)}</div>
                  )}
                  <div className="mt-0.5 font-plexmono text-[11px] text-rh-ink3">
                    {r.population != null && r.population > 0 ? `${r.population.toLocaleString()} people` : "population unknown"}
                    {permit != null ? ` · ${permit.toLocaleString()} m³/day permitted` : " · permit not found"}
                    {src?.source === "winep" && permit != null && <span className="text-rh-amber"> (from {reg.programme})</span>}
                  </div>
                  {src?.source === "winep" && (() => {
                    const plan = winepPlanSentence(src);
                    return plan ? <div className="mt-1 max-w-[340px] text-[11.5px] leading-[1.4] text-rh-ink2">{plan}</div> : null;
                  })()}
                  {src?.source === "mismatch" && (
                    <div className="mt-1 max-w-[360px] text-[11.5px] leading-[1.4] text-rh-ink2">{winepMismatchSentence(src)}</div>
                  )}
                </div>
                {/* load */}
                <div className="flex-[0_0_150px]">
                  <LoadCell verdict={r.verdict} loadPct={r.load_pct} />
                </div>
                {/* overflow at works */}
                <div className="flex-[0_0_110px]">
                  {r.has_monitor ? (
                    <>
                      <div className="font-plexmono text-[13px] font-semibold text-rh-ink">{r.works_hours.toLocaleString()} h</div>
                      <div className="mt-0.5 text-[11px] text-rh-ink3">
                        {r.upstream_count} upstream{r.pre_stw_count > 0 ? ` · ${r.pre_stw_count.toLocaleString()} pre-STW` : ""}
                      </div>
                    </>
                  ) : (
                    <div className="font-plexmono text-[12.5px] text-rh-ink3">No monitor</div>
                  )}
                </div>
                {/* spare capacity */}
                <div className="flex-[1_1_200px]">
                  <SpareCell permit={r.permit_dwf} demand={r.demand_central} population={r.population} />
                </div>
              </div>
            );
          })}
          {rows.length === 0 && <p className="px-[18px] py-8 text-center text-[13px] text-rh-ink3">No works data yet.</p>}
        </div>
      </div>

      <p className="max-w-[820px] text-[12px] text-rh-ink3">
        The black line marks 100% of permitted dry-weather flow; a dashed empty bar means no permit was found to measure against. Load is an estimate — population served × per-head water use, plus infiltration — not a permit-compliance finding. A works over 100% here is a signal to investigate, not a proven breach. Overflow hours are the works&apos; own storm overflow in the last full year.
        {winepUsed > 0 && <> Where a works&rsquo; permit isn&rsquo;t loaded, its permitted flow may come from {reg.programme}, the regulator&rsquo;s list of required improvements (marked &ldquo;from {reg.programme}&rdquo;); that figure is used only when it fits our population estimate, and a loaded permit always takes its place.</>}
      </p>

      {/* cannot-assess callout */}
      {unassessed.length > 0 && (
        <div className="rounded-[3px] border border-rh-line border-l-[4px] border-l-[#7d8a8c] bg-rh-card px-[22px] py-4">
          <h2 className="text-[15px] font-bold text-rh-ink">{unassessed.length} works with no permit loaded</h2>
          <p className="mt-1 max-w-[720px] text-[13px] text-rh-ink2">
            Clear Rivers doesn&rsquo;t yet hold the permits for {unassessed.map((r) => prettyWorksName(r.system_name)).slice(0, 6).join(", ")}{unassessed.length > 6 ? ` and ${unassessed.length - 6} more` : ""}, so it can&rsquo;t check whether {unassessed.length === 1 ? "it is" : "they are"} big enough for the people {unassessed.length === 1 ? "it serves" : "they serve"}. That&rsquo;s a gap, not a clean bill of health, and it&rsquo;s the quickest thing on this page to fix: discharge permits are public, and {reg.nameInSentence} must supply them on request.
            {" "}{reqLine ?? (publicAsk ? `Someone has already asked ${reg.nameInSentence} for them.` : "No request for them has been published on Clear Rivers yet.")}
          </p>
          <ol className="mt-3 max-w-[720px] list-decimal space-y-1.5 pl-5 text-[13px] text-rh-ink2">
            <li>
              Look a works up on the{" "}
              <a href={reg.permitRegisterUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-navy hover:underline">{reg.short}&rsquo;s public register of discharge permits</a>.
            </li>
            {publicAsk && !reqLine && (
              <li>
                <a href={publicAsk.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-navy hover:underline">Follow the request on WhatDoTheyKnow</a>{" "}
                ({askedText(publicAsk)}). There&rsquo;s no need to send another.
              </li>
            )}
            {askUrl && !reqLine && !publicAsk && (
              <li>
                <a href={askUrl} target="_blank" rel="noopener noreferrer" data-umami-event="ask-permits" className="font-semibold text-brand-navy hover:underline">Ask {reg.nameInSentence} for them</a>{" "}
                through WhatDoTheyKnow: the request is written for you, and it and the reply are published there.
              </li>
            )}
            <li>
              Got a permit already?{" "}
              <a href={`mailto:hello@friendsofthedart.org?subject=${encodeURIComponent(`Permits for the ${b.riverName}`)}`} className="font-semibold text-brand-navy hover:underline">Send it to us</a>{" "}
              and the works will be assessed.
            </li>
          </ol>
        </div>
      )}

      {/* why this matters */}
      <div>
        <h2 className="mb-3 text-[16px] font-bold text-rh-ink">Why this matters for reading spills</h2>
        <div className="flex flex-wrap gap-3">
          <Explainer accent="#b8342a" title="Works over capacity" body="If a works cannot treat the flow it receives, it spills to protect itself. The remedy is capital investment or a lower permitted load — years and millions, but it is the water company's to fix." />
          <Explainer accent="#9a4415" title="Headroom, but still spills" body="A works with spare capacity whose network still spills points to another problem — often something on that branch, like a blockage, a failed pump, or groundwater getting into the sewer. Frequently cheap to fix, and fixable now." />
          <Explainer accent="#7d8a8c" title="No permit found" body="Where we cannot find the permitted flow, the works cannot be assessed at all. That is a gap in the public record, and closing it is the first step to holding capacity to account." />
        </div>
      </div>

      {/* how growth becomes spills */}
      <div className="rounded-[3px] border border-rh-line bg-rh-card px-[22px] py-5">
        <h2 className="text-[16px] font-bold text-rh-ink">How growth becomes spills</h2>
        <p className="mt-2 max-w-[820px] text-[13.5px] leading-[1.55] text-rh-ink2">
          A developer has a section 106 right to connect to the public sewer, and the water company has a section 94 duty to accept the flow — but capacity is only funded on a five-yearly capital cycle. New connections can therefore arrive years before the works is enlarged to take them, and the overflow absorbs the gap. Schedule 3 to the Flood and Water Management Act 2010, which would make sustainable drainage mandatory and give a SuDS Approving Body a say, has been in force in Wales since 2018 but remains uncommenced in England — so here there is no such body.
        </p>
      </div>

      {/* what the permit actually sets */}
      <div className="rounded-[3px] border border-rh-line border-l-[4px] border-l-rh-teal bg-rh-card px-[22px] py-5">
        <h2 className="text-[16px] font-bold text-rh-ink">What the permit actually sets</h2>
        <p className="mt-2 max-w-[820px] text-[13.5px] leading-[1.55] text-rh-ink2">
          The permitted dry-weather flow is set by Formula A — roughly <span className="font-plexmono text-[12.5px]">DWF + 1,360 × population + 2 × trade effluent</span> (litres/day). The permit also sets a flow to full treatment, typically about three times DWF, below which everything must be treated rather than spilled. Our load figure compares estimated demand against that permitted DWF. {noPermit > 0 ? <>{noPermit === 1 ? "One works here has" : `${noPermit} works here have`} no permitted flow loaded in Clear Rivers yet, so {noPermit === 1 ? "its" : "their"} load can&rsquo;t be calculated: {noPermit === 1 ? "it shows" : "they show"} as <em>not assessed</em>, never 0%.</> : <>Every works here has a permitted flow to measure against.</>}
        </p>
      </div>
      </PageBody>
    </>
  );
}

function LoadCell({ verdict, loadPct }: { verdict: Verdict; loadPct: number | null }) {
  if (verdict === "not_assessed" || loadPct == null) {
    return (
      <div>
        <div className="font-plexmono text-[13px] text-rh-ink3">Not known</div>
        <div className="mt-1.5 h-2 rounded-[2px] border border-dashed border-[#c9c3b5]" />
        <div className="mt-1.5"><VerdictChip verdict="not_assessed" /></div>
      </div>
    );
  }
  // bar scaled to 130%; 100% line at 76.9%
  const fillPct = Math.min(loadPct, 130) / 130 * 100;
  const barColor = verdict === "over" ? "#b8342a" : verdict === "limit" ? "#c07a12" : "#0d6b62";
  return (
    <div>
      <div className="font-plexmono text-[13px] font-semibold" style={{ color: barColor }}>{loadPct}%</div>
      <div className="relative mt-1.5 h-2 rounded-[2px] bg-rh-lineSoft">
        <div className="h-full rounded-[2px]" style={{ width: `${fillPct}%`, backgroundColor: barColor }} />
        <div className="absolute top-[-1px] bottom-[-1px] w-px bg-rh-ink" style={{ left: "76.9%" }} />
      </div>
      <div className="mt-1.5"><VerdictChip verdict={verdict} /></div>
    </div>
  );
}

function VerdictChip({ verdict }: { verdict: Verdict }) {
  const map: Record<Verdict, { label: string; cls: string }> = {
    over: { label: "Over capacity", cls: "bg-rh-alarmTint text-rh-alarm border-[#e8b6ae]" },
    limit: { label: "At the limit", cls: "bg-[#fbf1de] text-[#8a5a0c] border-[#e8d3ab]" },
    within: { label: "Within capacity", cls: "bg-[#eaf1ef] text-rh-teal border-[#d3dedb]" },
    not_assessed: { label: "Not assessed", cls: "bg-[#f0efe9] text-rh-ink3 border-rh-line" },
  };
  const { label, cls } = map[verdict];
  return <span className={`inline-flex items-center whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[11px] font-semibold ${cls}`}>{label}</span>;
}

// Spare capacity as people the works could still take before its permitted flow (see @/lib/capacity).
function SpareCell({ permit, demand, population }: { permit: number | string | null; demand: number | string | null; population: number | null }) {
  const extra = sparePeople(permit, demand, population);
  if (extra == null) return <span className="text-[12.5px] text-rh-ink3">Not known</span>;
  if (extra <= 0) {
    return (
      <div>
        <div className="text-[13px] font-semibold text-rh-ink2">None</div>
        <div className="text-[11.5px] text-rh-ink3">at or over its permit</div>
      </div>
    );
  }
  return (
    <div>
      <div className="font-plexmono text-[14px] font-semibold text-rh-teal">{fmtSpare(extra)}</div>
      <div className="text-[11.5px] text-rh-ink3">more people it could serve</div>
    </div>
  );
}

function Explainer({ accent, title, body }: { accent: string; title: string; body: string }) {
  return (
    <div className="flex-[1_1_260px] rounded-[3px] border border-rh-line border-l-[4px] bg-rh-card px-[18px] py-4" style={{ borderLeftColor: accent }}>
      <h3 className="text-[14px] font-bold text-rh-ink">{title}</h3>
      <p className="mt-1 text-[12.5px] leading-[1.55] text-rh-ink2">{body}</p>
    </div>
  );
}
