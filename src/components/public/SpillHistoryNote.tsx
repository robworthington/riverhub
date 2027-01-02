import { getBranding } from "@/lib/river-context";
import { historyDate, regulatorFor } from "@/lib/nation";

/**
 * On a Welsh or border river, says what the discharge-by-discharge record covers. Dŵr Cymru's published
 * start/stop files (import_dcww_startstop.py) run from 2020 to the end of 2025, and Clear Rivers' own hourly
 * readings of its live feed begin on Regulator.feedReadFrom. Between the two we hold only the latest spill
 * the feed showed for some overflows when we first read it, so counts for 2026 are too low. When Dŵr Cymru's
 * 2026 file is loaded, this note can go. Renders nothing on an English river.
 */
export async function SpillHistoryNote() {
  const b = await getBranding();
  const from = regulatorFor(b.nation).feedReadFrom;
  if (!from) return null;
  return (
    <p className="max-w-[820px] rounded-[3px] border border-rh-line border-l-[4px] border-l-rh-teal bg-rh-cardAlt px-[20px] py-3 text-[13px] leading-[1.55] text-rh-ink2">
      <strong className="text-rh-ink">Individual spills are recorded from 2020, with a gap in 2026.</strong>{" "}
      {b.companyName}&rsquo;s published start and stop times run to the end of 2025, and Clear Rivers has read its live
      feed every hour since {historyDate(from)}. Most spills between those dates are missing, so the 2026 figures here are
      too low.
    </p>
  );
}
