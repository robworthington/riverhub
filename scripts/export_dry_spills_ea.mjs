#!/usr/bin/env node
// Clear Rivers: export an overflow's dry spills as a CSV for the EA pollution-report form.
//
// Built for Stuart's form-filling prototype (Friends of the River Teign, Dec 2026). One row per dry
// spill, in exactly the columns his tool reads:
//
//   asset_name,asset_id,waterbody,spill_start,spill_end,rainfall_24h_mm,rainfall_48h_mm
//
//   node scripts/export_dry_spills_ea.mjs SBB00254                      # every dry spill on record
//   node scripts/export_dry_spills_ea.mjs SBB00254 SBB00376 --from 2026-01-01 --out teign.csv
//   node scripts/export_dry_spills_ea.mjs --river friends-of-the-river-teign --from 2026-11-01
//
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (read from .env.local if present).
// Needs Node 23.6+ (it imports the site's own name tidier, a .ts file, directly).
//
// What the columns mean:
//   asset_name       the site's display name ("CHUDLEIGH STW_SO_NEWTON ABBOT" -> "Chudleigh STW, Newton Abbot")
//   asset_id         the water company's outlet id (EA permit-style, e.g. SBB00254)
//   waterbody        receiving watercourse from the live feed ("River Teign"); WFD water body if none
//   spill_start/end  UTC, ISO 8601; spill_end is empty while a spill is still ongoing
//   rainfall_24h_mm  the overflow's rain gauge, daily total for the day the spill started
//   rainfall_48h_mm  that day plus the day before
// Those two days are exactly what the dry-spill test checks: a spill is dry when both are present and
// neither exceeds 0.25 mm (EA method, classify_spills with a 1-day window). Spills under 15 minutes, or
// with no measured length, are left out.

import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { overflowLabel } from "../src/lib/overflowNames.ts";

const THRESHOLD_MM = 0.25;
const MIN_MINUTES = 15;

for (const f of [".env.local", ".env"]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

// ---------- arguments ----------
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return null;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const from = opt("from");
const to = opt("to");
const out = opt("out");
const river = opt("river");
const ids = args.flatMap((a) => a.split(",")).map((s) => s.trim()).filter(Boolean);
if (!ids.length && !river) {
  console.error("Usage: node scripts/export_dry_spills_ea.mjs <outlet id>... [--river <org slug>] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--out file.csv]");
  process.exit(2);
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (read from .env.local if present).");
  process.exit(2);
}
const db = createClient(url, key, { auth: { persistSession: false } });

// The API returns at most 1,000 rows per request, so read in pages until a short page comes back.
async function all(query) {
  const rows = [];
  for (let at = 0; ; at += 1000) {
    const { data, error } = await query().range(at, at + 999);
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

// ---------- which overflows ----------
let q = db.from("sewage_assets").select("id, asset_name, asset_unique_id, asset_type, rainfall_station_id, organisation_id, water_bodies(label)");
if (river) {
  const { data: org, error } = await db.from("organisations").select("id").eq("slug", river).maybeSingle();
  if (error || !org) { console.error(`No river with slug "${river}".`); process.exit(2); }
  q = q.eq("organisation_id", org.id);
}
if (ids.length) q = q.in("asset_unique_id", ids);
const { data: assets, error: aErr } = await q;
if (aErr) { console.error(aErr.message); process.exit(1); }
for (const id of ids) if (!assets.some((a) => a.asset_unique_id === id)) console.error(`warning: no overflow ${id}`);

const titleCase = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const day = (iso) => iso.slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const cell = (v) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
// PostgREST gives "2026-11-08T12:05:31+00:00"; normalise anything else to that shape.
const iso = (t) => (t ? new Date(t).toISOString().replace(/\.\d{3}Z$/, "+00:00") : "");
const mm = (v) => (v == null ? "" : Number(v).toFixed(1));

const lines = ["asset_name,asset_id,waterbody,spill_start,spill_end,rainfall_24h_mm,rainfall_48h_mm"];
let total = 0;

for (const a of assets) {
  // classify_spills is the same function the site's pages use, so the export always agrees with them.
  let ev;
  try {
    ev = await all(() => db.rpc("classify_spills", { p_window: 1, p_threshold: THRESHOLD_MM, p_asset: a.id, p_year: null }));
  } catch (err) { console.error(`${a.asset_unique_id}: ${err.message}`); continue; }
  const dry = ev
    .filter((e) => e.weather_class === "dry")
    // A report needs a measured spill: keep one still running, or one that lasted 15+ minutes. Records
    // with no usable length (start = end, as in SWW's 2022 history file, or an end never captured) are
    // left out here, though the site's own dry-spill counts include them.
    .filter((e) => e.ongoing || (e.duration_minutes != null && e.duration_minutes >= MIN_MINUTES))
    .filter((e) => (!from || day(e.event_start) >= from) && (!to || day(e.event_start) <= to))
    .sort((x, y) => x.event_start.localeCompare(y.event_start));
  if (!dry.length) continue;

  // receiving watercourse as the company's feed names it, else the WFD water body
  const { data: snap } = await db.from("edm_snapshots").select("receiving_water_course")
    .eq("asset_id", a.id).not("receiving_water_course", "is", null)
    .order("captured_at", { ascending: false }).limit(1).maybeSingle();
  const waterbody = snap?.receiving_water_course ? titleCase(snap.receiving_water_course) : (a.water_bodies?.label ?? "");

  // the gauge's daily totals across the whole span, in one query
  const rain = new Map();
  if (a.rainfall_station_id) {
    const rr = await all(() => db.from("rainfall_readings").select("reading_date, rainfall_mm")
      .eq("station_id", a.rainfall_station_id)
      .gte("reading_date", addDays(day(dry[0].event_start), -1))
      .lte("reading_date", day(dry[dry.length - 1].event_start))
      .order("reading_date"));
    for (const r of rr) rain.set(r.reading_date, r.rainfall_mm);
  }

  const name = overflowLabel(a.asset_name, a.asset_type);
  for (const e of dry) {
    const d = day(e.event_start);
    const r0 = rain.get(d);
    const r1 = rain.get(addDays(d, -1));
    lines.push([
      name, a.asset_unique_id, waterbody,
      iso(e.event_start), e.ongoing ? "" : iso(e.event_end),
      mm(r0), r0 == null || r1 == null ? "" : mm(Number(r0) + Number(r1)),
    ].map(cell).join(","));
    total++;
  }
}

const csv = lines.join("\n") + "\n";
if (out) {
  writeFileSync(out, csv);
  console.error(`${total} dry spill${total === 1 ? "" : "s"} written to ${out}`);
} else {
  process.stdout.write(csv);
}
