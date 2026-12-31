// Wording for spills open for more than two weeks: say it in days, and set it against the overflow's own
// history (public_long_spills). Many overflows do this every winter; a few reports look like a stuck
// monitor. Either way the company still reports it as spilling, so it stays counted as spilling and the
// advice to avoid the water stays.
const DAY_MIN = 1440;
export const LONG_SPILL_DAYS = 14;
const YEAR_MS = 365 * 86_400_000;
// Suggest a faulty monitor only when the spill is well beyond anything seen before at the overflow.
const FAR_BEYOND = 3;

export type LongSpillRow = {
  asset_id: string;
  since: string;
  past_long: number; // earlier spills of 14 days or more
  longest_minutes: number | null; // longest earlier spill
  first_record: string | null; // start of the first earlier spill we hold
};

export type LongSpill = {
  days: number;
  /** usual: done it before; longest: longest yet; doubt: far beyond its history; new: too little history; plain: history not available */
  kind: "usual" | "longest" | "doubt" | "new" | "plain";
  headline: string; // "Spilling for 44 days"
  short: string | null; // one line, for lists and map pop-ups
  detail: string | null; // a sentence or two, for the overflow page
};

function lasted(min: number): string {
  if (min < DAY_MIN) return "less than a day";
  const d = Math.floor(min / DAY_MIN);
  return `${d} day${d === 1 ? "" : "s"}`;
}

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });

/** Null unless the overflow has been spilling for at least two weeks. */
export function longSpill(spillMinutes: number | null, row?: LongSpillRow | null): LongSpill | null {
  if (spillMinutes == null || spillMinutes < LONG_SPILL_DAYS * DAY_MIN) return null;
  const days = Math.floor(spillMinutes / DAY_MIN);
  const spilling = `Spilling for ${days} days`;
  if (!row) return { days, kind: "plain", headline: spilling, short: null, detail: null };

  const longest = row.longest_minutes;
  if (row.past_long > 0 && longest != null) {
    return {
      days, kind: "usual", headline: spilling,
      short: `Has done this ${row.past_long === 1 ? "once" : `${row.past_long} times`} before`,
      detail: row.past_long === 1
        ? `It has spilled for more than two weeks once before, for ${lasted(longest)}.`
        : `It has spilled for more than two weeks ${row.past_long} times before. The longest was ${lasted(longest)}.`,
    };
  }
  if (!row.first_record || Date.parse(row.since) - Date.parse(row.first_record) < YEAR_MS) {
    return {
      days, kind: "new", headline: spilling,
      short: "Too little history to compare",
      detail: `${row.first_record
        ? `Our spill-by-spill record here only starts on ${fmtDate(row.first_record)}`
        : "We hold no start and end times for earlier spills here"}, so we can't say whether this is usual.`,
    };
  }
  if (longest == null || spillMinutes > FAR_BEYOND * longest) {
    return {
      days, kind: "doubt", headline: `Reported as spilling for ${days} days`,
      short: "Unusual here: could be a faulty monitor",
      detail: `This is unusual here${longest != null ? `: the longest spill before this lasted ${lasted(longest)}` : ""}. It could be a real spill or a faulty monitor. The water company's own feed still reports it as spilling.`,
    };
  }
  return {
    days, kind: "longest", headline: spilling,
    short: "Longest on record here",
    detail: `This is the longest spill we have on record here. The longest before it lasted ${lasted(longest)}.`,
  };
}
