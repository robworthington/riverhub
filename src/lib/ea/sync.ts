import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types";

const BASE = "https://environment.data.gov.uk/hydrology/id/measures";

export interface EaSyncSummary {
  gauges: number;
  rainfallStations: number;
  flowRows: number;
  rainfallRows: number;
  /** stopped before every gauge was fetched (run time limit); the river isn't marked synced */
  incomplete: boolean;
  errors: string[];
}

interface Reading {
  date?: string;
  dateTime?: string;
  value?: number | null;
}

// Both the EA hydrology API and NRW's telemetry API rate-limit (HTTP 429). With ~1,650 gauge requests
// an hour, five rivers at a time, from late Nov 2026 they refused enough to stop rain for ~40 rivers.
// Requests to each service are spaced out (shared across the route's concurrent workers), a 429 waits
// for Retry-After or backs off, and a hung request times out.
const MIN_GAP_MS: Record<string, number> = { EA: 250, NRW: 1000 };
// The hosted run is killed at 300 s; past this, no new request or back-off wait is started, so a run
// always gets to save what it has, mark what finished and write its log line.
let hardDeadline = Infinity;
export function setSyncDeadline(epochMs: number): void {
  hardDeadline = epochMs;
}
const pastDeadline = (extraMs = 0) => Date.now() + extraMs > hardDeadline;
const nextSlot: Record<string, number> = { EA: 0, NRW: 0 };

async function waitTurn(service: "EA" | "NRW"): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, nextSlot[service]);
  nextSlot[service] = at + MIN_GAP_MS[service];
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

async function getJson(url: string, service: "EA" | "NRW", label: string): Promise<Response> {
  let last = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    if (pastDeadline()) { last = last || "run time limit"; break; }
    await waitTurn(service);
    let wait = 2000 * 2 ** attempt;
    try {
      const res = await fetch(url, { headers: { accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (res.ok) return res;
      last = `HTTP ${res.status}`;
      if (res.status !== 429 && res.status < 500) break;
      const ra = Number(res.headers.get("retry-after"));
      if (Number.isFinite(ra) && ra > 0) wait = Math.min(ra * 1000, 30_000);
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    if (attempt < 3) {
      if (pastDeadline(wait)) break;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw new Error(`${label}: ${last}`);
}

async function fetchReadings(measure: string, fromDate: string): Promise<Reading[]> {
  const params = new URLSearchParams({ "min-date": fromDate, _limit: "500" });
  const res = await getJson(`${BASE}/${encodeURIComponent(measure)}/readings?${params}`, "EA", `EA ${measure}`);
  const json = (await res.json()) as { items?: Reading[] };
  return json.items ?? [];
}

const dateOf = (r: Reading): string | null =>
  (r.date ?? r.dateTime ?? "").slice(0, 10) || null;

// Welsh rain gauges come from NRW's telemetry API, not the EA: their measure is stored as "nrw:<measure
// id>" (scripts/import_wales_rain_gauges.py). NRW gives 15-minute totals stamped at the end of each
// period, so they are added into UTC days here, as scripts/wales_common.nrw_daily_rainfall does.
export const NRW_PREFIX = "nrw:";
const NRW_READINGS = "https://api.naturalresources.wales/telemetry/api/readings";
const NRW_FULL_DAY = 87; // of 96 readings: a day with gaps would read as dry, so it is left out

interface NrwReading {
  timestamp?: string;
  value?: string | number | null;
}

/** Daily totals from NRW 15-minute readings: a day with too few readings is dropped (today is kept). */
export function nrwDailyTotals(readings: NrwReading[], today: string): Reading[] {
  const totals = new Map<string, { mm: number; n: number }>();
  for (const r of readings) {
    const mm = Number(r.value);
    const t = Date.parse(`${(r.timestamp ?? "").slice(0, 19).replace(" ", "T")}Z`);
    if (!Number.isFinite(mm) || mm < 0 || mm > 200 || Number.isNaN(t)) continue;
    const day = new Date(t - 15 * 60_000).toISOString().slice(0, 10);
    const cur = totals.get(day) ?? { mm: 0, n: 0 };
    totals.set(day, { mm: cur.mm + mm, n: cur.n + 1 });
  }
  return [...totals.entries()]
    .filter(([d, v]) => v.n >= NRW_FULL_DAY || d === today)
    .map(([date, v]) => ({ date, value: Math.round(v.mm * 10) / 10 }));
}

async function fetchNrwDaily(measure: string, fromDate: string): Promise<Reading[]> {
  // NRW refuses a request without an end (HTTP 400)
  const end = `${new Date().toISOString().slice(0, 19)}Z`;
  const params = new URLSearchParams({ measureId: measure.slice(NRW_PREFIX.length), start: `${fromDate}T00:00:00Z`, end });
  const res = await getJson(`${NRW_READINGS}?${params}`, "NRW", `NRW ${measure}`);
  const readings = (await res.json()) as NrwReading[];
  return nrwDailyTotals(Array.isArray(readings) ? readings : [], new Date().toISOString().slice(0, 10))
    .filter((r) => (r.date ?? "") >= fromDate);
}

/**
 * Pull recent EA readings for an organisation's gauges + rainfall stations
 * and upsert daily rows. Idempotent per (station/gauge, date).
 */
export async function syncOrgEa(
  db: SupabaseClient<Database>,
  organisationId: string,
  fromDate: string,
): Promise<EaSyncSummary> {
  const summary: EaSyncSummary = {
    gauges: 0,
    rainfallStations: 0,
    flowRows: 0,
    rainfallRows: 0,
    incomplete: false,
    errors: [],
  };

  // ---- River flow gauges ----
  const { data: gauges } = await db
    .from("river_gauges")
    .select("id, ea_measure_flow, ea_measure_level")
    .eq("organisation_id", organisationId)
    .eq("ea_enabled", true);

  for (const g of gauges ?? []) {
    summary.gauges++;
    const byDate = new Map<string, { flow_m3s?: number | null; level_m?: number | null }>();
    try {
      if (g.ea_measure_flow) {
        for (const r of await fetchReadings(g.ea_measure_flow, fromDate)) {
          const d = dateOf(r);
          if (d) byDate.set(d, { ...byDate.get(d), flow_m3s: r.value ?? null });
        }
      }
      if (g.ea_measure_level) {
        for (const r of await fetchReadings(g.ea_measure_level, fromDate)) {
          const d = dateOf(r);
          if (d) byDate.set(d, { ...byDate.get(d), level_m: r.value ?? null });
        }
      }
    } catch (e) {
      summary.errors.push(e instanceof Error ? e.message : String(e));
      continue;
    }
    const rows = [...byDate.entries()].map(([reading_date, v]) => ({
      organisation_id: organisationId,
      gauge_id: g.id,
      reading_date,
      flow_m3s: v.flow_m3s ?? null,
      level_m: v.level_m ?? null,
    }));
    if (rows.length) {
      const { error } = await db.from("flow_readings").upsert(rows, { onConflict: "gauge_id,reading_date" });
      if (error) summary.errors.push(`flow upsert: ${error.message}`);
      else summary.flowRows += rows.length;
    }
  }

  // ---- Rainfall stations ----
  const { data: stations } = await db
    .from("rainfall_stations")
    .select("id, ea_measure_rainfall")
    .eq("organisation_id", organisationId)
    .eq("ea_enabled", true);

  for (const s of stations ?? []) {
    if (pastDeadline()) { summary.incomplete = true; break; }
    summary.rainfallStations++;
    if (!s.ea_measure_rainfall) continue;
    // Fetch only what's missing: from 3 days before this gauge's newest reading (late corrections),
    // never earlier than fromDate. A 30-day NRW request is ~2,900 15-minute values.
    const { data: newest } = await db.from("rainfall_readings").select("reading_date")
      .eq("station_id", s.id).order("reading_date", { ascending: false }).limit(1);
    const have = (newest as { reading_date: string }[] | null)?.[0]?.reading_date;
    const since = have ? new Date(Math.max(Date.parse(fromDate), Date.parse(have) - 3 * 86400_000)).toISOString().slice(0, 10) : fromDate;
    let readings: Reading[];
    try {
      readings = s.ea_measure_rainfall.startsWith(NRW_PREFIX)
        ? await fetchNrwDaily(s.ea_measure_rainfall, since)
        : await fetchReadings(s.ea_measure_rainfall, since);
    } catch (e) {
      summary.errors.push(e instanceof Error ? e.message : String(e));
      continue;
    }
    const rows = readings
      .map((r) => ({ d: dateOf(r), v: r.value ?? null }))
      .filter((x): x is { d: string; v: number | null } => !!x.d)
      .map((x) => ({
        organisation_id: organisationId,
        station_id: s.id,
        reading_date: x.d,
        rainfall_mm: x.v,
      }));
    if (rows.length) {
      const { error } = await db
        .from("rainfall_readings")
        .upsert(rows, { onConflict: "station_id,reading_date" });
      if (error) summary.errors.push(`rainfall upsert: ${error.message}`);
      else summary.rainfallRows += rows.length;
    }
  }

  return summary;
}
