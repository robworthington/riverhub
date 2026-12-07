/**
 * Which nation a river is in, and the wording that follows from it (WALES-ROLLOUT-PLAN.md §4).
 *
 * England and Wales have different regulators and improvement programmes. Pages that name them use
 * these helpers with the river's `nation` (organisations.nation, migration 0135) instead of writing
 * "Environment Agency" or "WINEP" into the text. A missing nation means England: every river loaded
 * before 0135 is English, and rows from an older RPC simply lack the field.
 */

/** "border": a river in both countries (WALES-W5-PLAN.md W5b, e.g. the lower Wye and the lower Dee). Its
 *  overflows are Dŵr Cymru's on both sides, so its record follows the Welsh rules (annual returns from 2022,
 *  events from Clear Rivers' own readings); its pages name both regulators. */
export type Nation = "england" | "wales" | "border";

export function asNation(v: string | null | undefined): Nation {
  return v === "wales" ? "wales" : v === "border" ? "border" : "england";
}

export type Regulator = {
  /** "Environment Agency" / "Natural Resources Wales" */
  name: string;
  /** "the Environment Agency" / "Natural Resources Wales", for use mid-sentence */
  nameInSentence: string;
  /** "EA" / "NRW" */
  short: string;
  /** "WINEP" / "NEP" */
  programme: string;
  /** "Water Industry National Environment Programme" / "National Environment Programme" */
  programmeName: string;
  /** The smallest council area pages group by: "parish" / "community" */
  councilArea: string;
  /** Its plural: "parishes" / "communities" */
  councilAreas: string;
  /** The council above it: "District" / "County" (Wales's principal councils) */
  districtLabel: string;
  /** The regulator's WhatDoTheyKnow body slug, for information requests */
  wdtkSlug: string;
  /** "the EA" / "NRW": the short name mid-sentence */
  the: string;
  /** "The EA" / "NRW": the short name starting a sentence */
  The: string;
  /** "The Environment Agency" / "Natural Resources Wales": the full name starting a sentence */
  TheName: string;
  /** Where the annual spill figures come from, for source lines ("the company's …" in Wales) */
  edmSource: string;
  /** The regulator's water-quality archive, for source lines */
  wqSource: string;
  /** Rainfall data behind the dry-spill test, for source lines */
  rainSource: string;
  /** "Environment Agency rain gauge" / "NRW rain gauge" */
  gaugeLabel: string;
  /** The public register of discharge permits */
  permitRegisterUrl: string;
  /** The first day of discharge-by-discharge spill history, where it starts late: Wales has no
   *  published start/stop files, so its history begins with Clear Rivers' own hourly snapshots of the
   *  water company's live feed. Null for England (the EA's files go back to 2024 and earlier). */
  spillHistoryFrom: string | null;
};

const REGULATORS: Record<Nation, Regulator> = {
  england: {
    name: "Environment Agency",
    nameInSentence: "the Environment Agency",
    short: "EA",
    programme: "WINEP",
    programmeName: "Water Industry National Environment Programme",
    councilArea: "parish",
    councilAreas: "parishes",
    districtLabel: "District",
    wdtkSlug: "environment_agency",
    the: "the EA",
    The: "The EA",
    TheName: "The Environment Agency",
    edmSource: "Environment Agency EDM annual returns",
    wqSource: "Environment Agency Water Quality Archive",
    rainSource: "Environment Agency rainfall and flow data (Hydrology and flood-monitoring APIs)",
    gaugeLabel: "Environment Agency rain gauge",
    permitRegisterUrl: "https://environment.data.gov.uk/public-register/view/search-water-discharge-consents",
    spillHistoryFrom: null,
  },
  wales: {
    name: "Natural Resources Wales",
    nameInSentence: "Natural Resources Wales",
    short: "NRW",
    programme: "NEP",
    programmeName: "National Environment Programme",
    councilArea: "community",
    councilAreas: "communities",
    districtLabel: "County",
    wdtkSlug: "natural_resources_wales",
    the: "NRW",
    The: "NRW",
    TheName: "Natural Resources Wales",
    edmSource: "annual returns to Natural Resources Wales",
    wqSource: "Natural Resources Wales Open Water Quality Archive",
    rainSource: "Natural Resources Wales telemetry rainfall data",
    gaugeLabel: "NRW rain gauge",
    permitRegisterUrl: "https://publicregister.naturalresources.wales/",
    spillHistoryFrom: "2026-11-28",
  },
  border: {
    name: "Environment Agency and Natural Resources Wales",
    nameInSentence: "the Environment Agency and Natural Resources Wales",
    short: "EA and NRW",
    programme: "WINEP and NEP",
    programmeName: "Water Industry National Environment Programme (England) and National Environment Programme (Wales)",
    councilArea: "parish or community",
    councilAreas: "parishes and communities",
    districtLabel: "District or county",
    // requests about a border river's overflows go to whichever side the overflow is on; NRW is offered
    // because all of a border river's annual returns are Dŵr Cymru's, which reports to NRW
    wdtkSlug: "natural_resources_wales",
    the: "the EA and NRW",
    The: "The EA and NRW",
    TheName: "The Environment Agency and Natural Resources Wales",
    edmSource: "Dŵr Cymru's annual returns to the Environment Agency and Natural Resources Wales",
    wqSource: "Environment Agency Water Quality Archive and Natural Resources Wales Open Water Quality Archive",
    rainSource: "Environment Agency and Natural Resources Wales rainfall data",
    gaugeLabel: "rain gauge",
    permitRegisterUrl: "https://publicregister.naturalresources.wales/",
    spillHistoryFrom: "2026-11-29",
  },
};

/** Does the river's record follow the Welsh rules (annual returns from 2022, events from Clear Rivers' own
 *  readings of the company's feed)? True in Wales and on a border river. */
export function welshRecord(nation: string | null | undefined): boolean {
  return asNation(nation) !== "england";
}

/** "28 November 2026": a spillHistoryFrom date in words. */
export function historyDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

export function regulatorFor(nation: string | null | undefined): Regulator {
  return REGULATORS[asNation(nation)];
}

const NATION_NAMES: Record<Nation, string> = { england: "England", wales: "Wales", border: "England and Wales" };

export function nationName(nation: string | null | undefined): string {
  return NATION_NAMES[asNation(nation)];
}

/** How national pages name their coverage: "England" while every live river is English, "England and
 *  Wales" once a Welsh river is live. `nations` comes from national_nations() (migration 0135). */
export function coverageName(nations: readonly string[] | null | undefined): string {
  const set = new Set((nations?.length ? nations : ["england"]).map(asNation));
  if (set.has("border") || (set.has("england") && set.has("wales"))) return "England and Wales";
  return set.has("wales") ? "Wales" : "England";
}

/** "England’s rivers" while coverage is England; "rivers in England and Wales" once it isn't (the
 *  possessive of "England and Wales" reads badly). Capitalise the first letter for a heading. */
export function riversOf(coverage: string, capitalise = false): string {
  const s = coverage === "England" ? "England\u2019s rivers" : `rivers in ${coverage}`;
  return capitalise ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** The Welsh name worth showing beside the English one: null when there is none or it is the same. */
export function welshName(name: string | null | undefined, nameCy: string | null | undefined): string | null {
  const cy = (nameCy ?? "").trim();
  return cy && cy !== (name ?? "").trim() ? cy : null;
}

/** A river's display name with its Welsh name where it has one: "River Teifi (Afon Teifi)". */
export function riverDisplayName(name: string | null | undefined, nameCy: string | null | undefined): string {
  const en = name ?? "";
  const cy = welshName(en, nameCy);
  return cy ? `${en} (${cy})` : en;
}

/** Both names for plain text such as a page title, Welsh first on a Welsh river's own pages:
 *  "Afon Teifi / River Teifi". The English name alone when there is no Welsh one. */
export function bilingualName(name: string, nameCy: string | null | undefined, welshFirst = true): string {
  const cy = welshName(name, nameCy);
  if (!cy) return name;
  return welshFirst ? `${cy} / ${name}` : `${name} / ${cy}`;
}

/** Does a search term match a river by either name? Ignores case and Welsh accents (â, ŵ, ŷ), so
 *  "llyn" finds "Llŷn" and "dwr" finds "Dŵr". */
export function riverMatches(needle: string, name: string, nameCy?: string | null): boolean {
  const fold = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const n = fold(needle.trim());
  return !n || fold(name).includes(n) || (!!nameCy && fold(nameCy).includes(n));
}
