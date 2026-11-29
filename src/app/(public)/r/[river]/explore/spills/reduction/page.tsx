import { RiverLink } from "@/components/public/RiverLink";
import type { Metadata } from "next";
import { createPublicClient } from "@/lib/supabase/public";
import { getBranding } from "@/lib/river-context";
import { OverflowName } from "@/components/public/OverflowName";
import { PageHeaderBand, PageBody } from "@/components/public/PublicNav";
import { publicRpc } from "@/lib/supabase/publicRpc";
import { type EoRow, fmtHours, eoDisplayName } from "@/lib/emergencyOverflows";

// Cached for 10 min (ISR) so a traffic spike is served from cache, not the DB per request
export const revalidate = 600;

export async function generateMetadata(): Promise<Metadata> {
  const b = await getBranding();
  return {
  title: `Reduction tracker — ${b.portalName}`,
  description: `The Storm Overflows Discharge Reduction Plan sets no target for any individual overflow — so we build one from the EDM record: each outlet's spills per year against its ${b.nation === "wales" ? "2022" : "2020"} baseline and the plan's 10/year cap.`,
  };
}

type ReductionRow = {
  asset_id: string; asset_name: string; asset_code: string | null; system_name: string | null;
  baseline_year: number; baseline: number; latest_year: number; latest: number; latest_events: number;
  pct_change: number | null; x_cap: number | string; deadline: string;
  verdict: "within" | "rising" | "falling"; series: { year: number; count: number }[];
};

function Sparkline({ counts, verdict }: { counts: number[]; verdict: string }) {
  const W = 120, H = 30, pad = 3, cap = 10;
  if (counts.length < 2) return <span className="text-rh-quiet">—</span>;
  const max = Math.max(...counts, cap) * 1.08;
  const x = (i: number) => pad + (W - 2 * pad) * (i / (counts.length - 1));
  const y = (v: number) => H - pad - (H - 2 * pad) * (v / max);
  const col = verdict === "within" ? "#0d6b62" : verdict === "rising" ? "#b8342a" : "#c07a12";
  const d = counts.map((v, i) => `${i ? "L" : "M"} ${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const area = `${d} L ${x(counts.length - 1).toFixed(1)} ${(H - pad).toFixed(1)} L ${x(0).toFixed(1)} ${(H - pad).toFixed(1)} Z`;
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`trajectory, latest ${counts[counts.length - 1]}`}>
      <line x1={0} x2={W} y1={y(cap)} y2={y(cap)} stroke="#101b1d" strokeWidth={1} strokeDasharray="2 2.5" opacity={0.4} />
      <path d={area} fill={col} opacity={0.12} />
      <path d={d} fill="none" stroke={col} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(counts.length - 1)} cy={y(counts[counts.length - 1])} r={2.4} fill={col} />
    </svg>
  );
}

function verdictChip(r: ReductionRow) {
  const xcap = Number(r.x_cap);
  if (r.verdict === "within") return { label: "Within the cap", cls: "text-rh-teal bg-rh-chipTealBg border-rh-chipTealBorder" };
  if (r.verdict === "rising") return { label: "Rising", cls: "text-rh-alarm bg-rh-alarmTint border-rh-alarmBorder" };
  if (r.deadline === "2035") return { label: "Behind for 2035", cls: "text-rh-alarm bg-rh-alarmTint border-rh-alarmBorder" };
  if (xcap <= 1.5) return { label: "Nearly there", cls: "text-rh-amber bg-rh-chipAmberBg border-rh-chipAmberBorder" };
  return { label: "Falling — behind", cls: "text-rh-amber bg-rh-chipAmberBg border-rh-chipAmberBorder" };
}

// Trajectory of catchment-wide emergency-overflow hours. No cap line — EOs are not under the
// 10/year storm-overflow cap — colour follows the falling/rising verdict.
function EoTrend({ values, verdict }: { values: number[]; verdict: string }) {
  const W = 150, H = 34, pad = 4;
  if (values.length < 2) return <span className="text-rh-quiet">—</span>;
  const max = Math.max(...values) * 1.08 || 1;
  const x = (i: number) => pad + (W - 2 * pad) * (i / (values.length - 1));
  const y = (v: number) => H - pad - (H - 2 * pad) * (v / max);
  const col = verdict === "falling" ? "#0d6b62" : verdict === "rising" ? "#b8342a" : "#c07a12";
  const d = values.map((v, i) => `${i ? "L" : "M"} ${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const area = `${d} L ${x(values.length - 1).toFixed(1)} ${(H - pad).toFixed(1)} L ${x(0).toFixed(1)} ${(H - pad).toFixed(1)} Z`;
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="emergency-overflow hours per year">
      <path d={area} fill={col} opacity={0.12} />
      <path d={d} fill="none" stroke={col} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(values.length - 1)} cy={y(values[values.length - 1])} r={2.6} fill={col} />
    </svg>
  );
}

export default async function ReductionPage() {
  const supabase = createPublicClient();
  const b = await getBranding();
  const rows = await publicRpc<ReductionRow>(supabase, "public_spills_reduction", {}, { required: true });

  // Emergency overflows — a SEPARATE regulatory category, not under the 10/year storm-overflow cap.
  // Their EIR-sourced record spans the same years, so we show the catchment-wide trend (hours is the
  // honest measure: the 12/24 method folds one long discharge into a few "spills"). Monitored years only.
  const eoRows = await publicRpc<EoRow>(supabase, "public_emergency_overflows");
  const eoByYear = new Map<number, { spills: number; hours: number; active: number }>();
  for (const eo of eoRows) {
    for (const yr of eo.years ?? []) {
      if (!yr.monitored) continue;
      const cur = eoByYear.get(yr.year) ?? { spills: 0, hours: 0, active: 0 };
      cur.spills += yr.spills ?? 0;
      cur.hours += yr.hours ?? 0;
      if ((yr.hours ?? 0) > 0) cur.active += 1;
      eoByYear.set(yr.year, cur);
    }
  }
  const eoSeries = [...eoByYear.entries()].sort((a, c) => a[0] - c[0]).map(([year, v]) => ({ year, ...v }));
  const eoHasTrend = eoRows.length > 0 && eoSeries.length >= 2;
  const eoBaseline = eoSeries[0];
  const eoLatest = eoSeries[eoSeries.length - 1];
  const eoActiveLatest = eoLatest?.active ?? 0;
  const eoHoursChange = eoBaseline && eoBaseline.hours > 0
    ? Math.round(((eoLatest.hours - eoBaseline.hours) / eoBaseline.hours) * 100) : null;
  const eoVerdict = !eoHasTrend ? "flat"
    : eoLatest.hours < eoBaseline.hours * 0.98 ? "falling"
    : eoLatest.hours > eoBaseline.hours * 1.02 ? "rising" : "flat";
  const eoChip = eoVerdict === "falling" ? { label: "Falling", cls: "text-rh-teal bg-rh-chipTealBg border-rh-chipTealBorder" }
    : eoVerdict === "rising" ? { label: "Rising", cls: "text-rh-alarm bg-rh-alarmTint border-rh-alarmBorder" }
    : { label: "Broadly flat", cls: "text-rh-amber bg-rh-chipAmberBg border-rh-chipAmberBorder" };
  const eoWorst = eoRows
    .filter((e) => (e.latest_hours ?? 0) > 0 && e.latest_year === eoLatest?.year)
    .sort((a, c) => (c.latest_hours ?? 0) - (a.latest_hours ?? 0))[0] ?? null;

  const overCap = rows.filter((r) => r.latest > 10).length;
  const rising = rows.filter((r) => r.verdict === "rising").length;
  const within = rows.filter((r) => r.latest <= 10).length;
  const on2035 = rows.filter((r) => r.deadline === "2035").length;
  const latestYear = rows[0]?.latest_year ?? new Date().getUTCFullYear() - 1;

  const stats = [
    { v: overCap, k: "Above the 2050 cap", n: `of ${rows.length} tracked`, tone: "crit" },
    { v: rising, k: "Rising since baseline", n: "trend is the wrong way", tone: "crit" },
    { v: on2035, k: "On a 2035 deadline", n: "near a bathing water", tone: "warn" },
    { v: within, k: "Within the cap", n: `≤10 spills in ${latestYear}`, tone: "ok" },
  ];
  const toneColor = (t: string) => (t === "crit" ? "#b8342a" : t === "warn" ? "#c07a12" : "#0d6b62");

  return (
    <>
      <PageHeaderBand
        title="Reduction tracker"
        intro={<>Is each overflow actually spilling less? The reduction plan won&apos;t tell you per overflow — so we measure it from the spill record.</>}
      />
      <PageBody className="space-y-7">
      {b.nation === "border" && (
        <p className="max-w-[820px] rounded-[3px] border border-rh-line border-l-[4px] border-l-rh-amber bg-rh-cardAlt px-[20px] py-3 text-[13px] leading-[1.55] text-rh-ink2">
          The Storm Overflows Discharge Reduction Plan covers England only. The {b.riverName} crosses the border: its
          English overflows come under the plan, and its Welsh ones under Wales&rsquo;s own targets. Every overflow
          here is Dŵr Cymru&rsquo;s, whose annual returns start in 2022, so the baseline is each overflow&rsquo;s 2022
          figure, not 2020.
        </p>
      )}
      {b.nation === "wales" && (
        <p className="max-w-[820px] rounded-[3px] border border-rh-line border-l-[4px] border-l-rh-amber bg-rh-cardAlt px-[20px] py-3 text-[13px] leading-[1.55] text-rh-ink2">
          The Storm Overflows Discharge Reduction Plan covers England only. The {b.riverName} is in Wales, which sets its
          own storm overflow targets. The figures below still show how often each overflow spills against its own
          baseline and against 10 spills a year, but that cap is England&rsquo;s. Welsh annual returns start in 2022,
          so the baseline here is each overflow&rsquo;s 2022 figure, not 2020.
        </p>
      )}
      {/* intro — what the plan is */}
      <div className="rounded-[3px] border border-rh-line bg-rh-card px-[26px] py-6">
        <h2 className="text-[16px] font-bold text-rh-ink">What the plan is, and what it leaves out</h2>
        <p className="mt-2 max-w-[820px] text-[13.5px] leading-[1.6] text-rh-ink2">
          The <strong>Storm Overflows Discharge Reduction Plan</strong> is the government&apos;s plan — published in 2022 and expanded in September 2023 — to cut how often England&apos;s storm overflows discharge. It sets deadlines by <strong>category</strong>, not by overflow:
        </p>
        <ul className="mt-3 max-w-[820px] space-y-1.5 text-[13.5px] leading-[1.5] text-rh-ink2">
          <li><span className="font-plexmono font-semibold text-rh-ink">By 2035</span> — overflows near <em>every</em> designated bathing water, and 75% of those near high-priority nature sites, must be improved.</li>
          <li><span className="font-plexmono font-semibold text-rh-ink">By 2045</span> — the remaining high-priority overflows.</li>
          <li><span className="font-plexmono font-semibold text-rh-ink">By 2050</span> — <em>every</em> storm overflow, with discharges capped at around <strong>10 spills a year</strong> regardless of location.</li>
        </ul>
        <p className="mt-3 max-w-[820px] text-[13.5px] leading-[1.6] text-rh-ink2">
          The targets are due to be <strong>reviewed in 2027</strong> — a commitment in the plan, not a statutory duty. But the plan sets <strong>no target for any individual overflow and publishes no per-overflow progress</strong> — only these whole-category deadlines, and it doesn&apos;t even publish which specific overflows are high-priority. So there is no official way to ask &ldquo;is <em>this</em> overflow on track?&rdquo; This page builds that view from the EDM record: each overflow&apos;s <strong>counted spills</strong> per year — the standard 12/24-hour block figure, the same basis the cap is written in — against its <strong>{b.nation === "wales" ? "2022 baseline (the first Welsh annual return)" : "2020 baseline"}</strong> and the <strong>2050 cap of ~10</strong>, with the deadline its location implies.
        </p>
      </div>

      {/* summary */}
      <div className="flex flex-wrap gap-3">
        {stats.map((s) => (
          <div key={s.k} className="flex-[1_1_200px] rounded-[3px] border border-rh-line bg-rh-card px-[18px] py-4" style={{ borderLeft: `4px solid ${toneColor(s.tone)}` }}>
            <div className="font-plexmono text-[30px] font-bold leading-none" style={{ color: toneColor(s.tone) }}>{s.v}</div>
            <div className="mt-1.5 text-[13px] font-semibold text-rh-ink">{s.k}</div>
            <div className="text-[12px] text-rh-ink3">{s.n}</div>
          </div>
        ))}
      </div>

      {/* board */}
      <div>
        <h2 className="mb-1 text-[16px] font-bold text-rh-ink">Every overflow against its cap</h2>
        <p className="mb-3 max-w-[760px] text-[12.5px] text-rh-ink3">Ranked by the latest full year&apos;s spills. The deadline is derived from proximity to a designated site — indicative, not an official per-overflow target. The dotted line on each trajectory is the 10-spills cap.</p>
        <div className="overflow-x-auto rounded-[3px] border border-rh-line bg-rh-card">
          <table className="min-w-[800px] w-full text-[13px]">
            <thead>
              <tr className="border-b border-rh-lineSoft bg-rh-cardAlt text-[10.5px] font-semibold uppercase tracking-[.07em] text-rh-label">
                <th className="px-[18px] py-2 text-left">Overflow</th>
                <th className="px-3 py-2 text-left">Deadline</th>
                <th className="px-3 py-2 text-right">Baseline</th>
                <th className="px-3 py-2 text-right">Latest</th>
                <th className="px-3 py-2 text-right">Since baseline</th>
                <th className="px-3 py-2 text-right">vs cap</th>
                <th className="px-3 py-2 text-left">Trajectory</th>
                <th className="px-[18px] py-2 text-left">Verdict</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const vc = verdictChip(r);
                const xcap = Number(r.x_cap);
                return (
                  <tr key={r.asset_id} className="border-b border-rh-rowDiv align-middle hover:bg-rh-rowHover">
                    <td className="px-[18px] py-2.5">
                      <RiverLink href={`/explore/spills/${r.asset_id}`} className="font-semibold text-rh-ink hover:text-rh-teal hover:underline"><OverflowName raw={r.asset_name} /></RiverLink>
                      <div className="font-plexmono text-[10.5px] text-rh-quiet">{r.asset_code ?? "—"}</div>
                    </td>
                    <td className="px-3 py-2.5"><span className={`font-plexmono text-[12px] ${r.deadline === "2035" ? "font-semibold text-rh-alarm" : "text-rh-ink2"}`}>{r.deadline}</span></td>
                    <td className="px-3 py-2.5 text-right font-plexmono text-rh-ink2">{r.baseline}{r.baseline_year !== 2020 && <span className="text-rh-quiet"> ·{String(r.baseline_year).slice(2)}</span>}</td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="font-plexmono font-semibold text-rh-ink" title="Counted spills — the standard 12/24-hour method, the basis the 10-a-year cap is written in">{r.latest}</div>
                      <div className="font-plexmono text-[10.5px] text-rh-quiet" title="River Hub discharge events (>= 15 min) — shown for context">{(r.latest_events ?? 0).toLocaleString()} events</div>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {r.pct_change == null ? <span className="text-rh-quiet">—</span>
                        : <span className={`font-plexmono font-semibold ${r.pct_change > 0 ? "text-rh-alarm" : r.pct_change < 0 ? "text-rh-teal" : "text-rh-ink3"}`}>{r.pct_change > 0 ? "+" : ""}{r.pct_change}%</span>}
                    </td>
                    <td className="px-3 py-2.5 text-right"><span className="font-plexmono font-semibold" style={{ color: xcap <= 1 ? "#0d6b62" : xcap <= 5 ? "#c07a12" : "#b8342a" }}>{xcap}×</span></td>
                    <td className="px-3 py-2.5"><Sparkline counts={(r.series ?? []).map((s) => s.count)} verdict={r.verdict} /></td>
                    <td className="px-[18px] py-2.5"><span className={`inline-flex whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[11px] font-semibold ${vc.cls}`}>{vc.label}</span></td>
                  </tr>
                );
              })}
              {rows.length === 0 && <tr><td colSpan={8} className="px-[18px] py-8 text-center text-rh-ink3">No spill history to track yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {/* emergency overflows — a separate category (not under the 10/year cap) */}
      {eoHasTrend && (
        <div className="rounded-[3px] border border-rh-line bg-rh-card px-[26px] py-6">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h2 className="text-[16px] font-bold text-rh-ink">Emergency overflows — a separate category</h2>
            <span className={`inline-flex whitespace-nowrap rounded-[2px] border px-2 py-0.5 text-[11px] font-semibold ${eoChip.cls}`}>{eoChip.label} since {eoBaseline.year}</span>
          </div>
          <p className="mt-2 max-w-[820px] text-[13.5px] leading-[1.6] text-rh-ink2">
            The {eoRows.length} emergency overflows on the {b.riverName} are <strong>not</strong> covered by the reduction plan&apos;s 10-spills cap — they are relief outlets, meant to fire only when a pumping station fails. But one discharging for hundreds of hours is a chronic fault, not an emergency, so the same question applies: <strong>is it falling?</strong> This is the whole catchment&apos;s emergency-overflow record, from the EIR disclosure — measured in hours, since the 12/24-hour count folds one long discharge into just a few &ldquo;spills&rdquo;. <RiverLink href="/explore/spills/emergency-overflows" className="text-rh-teal hover:underline">Every emergency overflow →</RiverLink>
          </p>
          <div className="mt-5 flex flex-wrap items-end gap-x-9 gap-y-5">
            <div>
              <div className="font-plexmono text-[30px] font-bold leading-none text-rh-ink">{fmtHours(eoLatest.hours)}</div>
              <div className="mt-1.5 text-[13px] font-semibold text-rh-ink">Hours discharged in {eoLatest.year}</div>
              <div className="text-[12px] text-rh-ink3">{eoLatest.spills} counted spills, across {eoActiveLatest} overflow{eoActiveLatest === 1 ? "" : "s"}</div>
            </div>
            <div>
              <div className="font-plexmono text-[30px] font-bold leading-none" style={{ color: eoHoursChange == null ? "#5b6a6c" : eoHoursChange > 0 ? "#b8342a" : eoHoursChange < 0 ? "#0d6b62" : "#5b6a6c" }}>
                {eoHoursChange == null ? "—" : `${eoHoursChange > 0 ? "+" : ""}${eoHoursChange}%`}
              </div>
              <div className="mt-1.5 text-[13px] font-semibold text-rh-ink">Hours vs {eoBaseline.year} baseline</div>
              <div className="text-[12px] text-rh-ink3">{fmtHours(eoBaseline.hours)} → {fmtHours(eoLatest.hours)} hours</div>
            </div>
            <div className="min-w-[150px]">
              <EoTrend values={eoSeries.map((s) => s.hours)} verdict={eoVerdict} />
              <div className="mt-0.5 flex items-baseline justify-between font-plexmono text-[10.5px] text-rh-quiet"><span>{eoBaseline.year}</span><span className="text-[10px] uppercase tracking-[.05em]">hours / year</span><span>{eoLatest.year}</span></div>
            </div>
            {eoWorst && (
              <div className="max-w-[230px]">
                <div className="text-[10.5px] font-semibold uppercase tracking-[.06em] text-rh-label">Worst in {eoLatest.year}</div>
                <div className="mt-1 text-[13.5px] font-semibold leading-tight text-rh-ink">{eoDisplayName(eoWorst.overflow_name)}</div>
                <div className="font-plexmono text-[12px] text-rh-alarm">{fmtHours(eoWorst.latest_hours)} hours discharged</div>
              </div>
            )}
          </div>
          <p className="mt-4 max-w-[820px] text-[12px] leading-[1.5] text-rh-ink3">
            No official reduction target applies to emergency overflows, and these figures are an EIR snapshot, not a live feed — a falling trend is progress, but the honest goal is near-zero: an emergency overflow should fire for minutes a handful of times a year, not hundreds of hours.
          </p>
        </div>
      )}

      {/* caveat */}
      <div className="rounded-[3px] border border-rh-line border-l-[4px] border-l-rh-nodata bg-rh-cardAlt px-[22px] py-5">
        <h2 className="text-[15px] font-bold text-rh-ink">What this is — and what it is not</h2>
        <p className="mt-2 max-w-[820px] text-[13px] leading-[1.55] text-rh-ink2">
          This is <strong>River Hub&apos;s measurement, not the plan&apos;s.</strong> The reduction plan publishes no target for an individual overflow and no per-overflow progress — so we compare each outlet&apos;s <strong>counted spills</strong> to its {b.nation === "wales" ? "2022" : "2020"} baseline and the 10/year cap. Counted spills use the standard <strong>12/24-hour block method</strong> — the figure the cap is actually written in — taken from the published annual return where we have it and computed the same way for the current year; the smaller &ldquo;events&rdquo; figure beneath each is River Hub&apos;s count of discrete discharges over 15 minutes, shown for context. The deadline shown is <strong>derived by proximity</strong> to a designated site, not an official determination, and the plan is a policy commitment rather than a statutory duty. A falling trend is progress, but only ≤10 by the deadline is compliance. Where 2020 data is thin the baseline falls back to the earliest year on record, shown beside it. <RiverLink href="/explore/spills/method#counting" className="text-rh-teal hover:underline">How the two counts differ →</RiverLink>
        </p>
      </div>
      </PageBody>
    </>
  );
}
