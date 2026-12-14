#!/usr/bin/env node
// Clear Rivers — run the data checks on demand and pretty-print the result.
//
// This is a thin client for the /api/cron/data-check route (the same code Vercel Cron runs daily), so
// there is no separate copy of the checks to drift. It just calls the endpoint and formats the report.
//
//   CRON_SECRET=… node scripts/check_data_consistency.mjs                 # today's rivers + database checks
//   CRON_SECRET=… node scripts/check_data_consistency.mjs teign           # one river
//   CRON_SECRET=… node scripts/check_data_consistency.mjs --rivers 264    # every river (may hit the 4-min cap)
//   CHECK_URL=http://localhost:3000 CRON_SECRET=… node scripts/check_data_consistency.mjs   # dev
// The CLI never sends the alert email (?email=0).
//
// CRON_SECRET must match the deployment's env var (read from .env.local if present). Exits non-zero if
// any check fails, so it doubles as a CI/pre-deploy gate.

import { readFileSync, existsSync } from "node:fs";

for (const f of [".env.local", ".env"]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

const BASE = (process.env.CHECK_URL || "https://clearrivers.now").replace(/\/$/, "");
const args = process.argv.slice(2);
const q = new URLSearchParams({ email: "0" });
const ri = args.indexOf("--rivers");
if (ri >= 0) q.set("rivers", args[ri + 1]);
const slugArg = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--rivers");
if (slugArg) q.set("slug", slugArg);
const SECRET = process.env.CRON_SECRET;
if (!SECRET) {
  console.error("Set CRON_SECRET (it must match the deployment's env var). Read from .env.local if present.");
  process.exit(2);
}

const res = await fetch(`${BASE}/api/cron/data-check?${q}`, { headers: { authorization: `Bearer ${SECRET}` } });
if (res.status === 401) {
  console.error("401 Unauthorized — CRON_SECRET does not match the deployment.");
  process.exit(2);
}
const body = await res.json().catch(() => ({}));
if (!Array.isArray(body.results)) {
  console.error(`Unexpected response (HTTP ${res.status}):`, JSON.stringify(body).slice(0, 300));
  process.exit(2);
}

console.log(`\nClear Rivers data check — ${BASE}  (${body.ranAt}, ${body.seconds ?? "?"}s)\n`);
for (const r of body.results) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}\n        ${r.detail}`);
for (const w of body.warnings ?? []) console.log(`  WARN  ${w.name}\n        ${w.detail}`);
if (body.rivers?.length) {
  const clean = body.rivers.filter((r) => !r.failed).length;
  console.log(`\n  Rivers: ${clean}/${body.rivers.length} clean (${body.rivers.map((r) => r.slug).join(", ")})`);
}
if (body.skipped?.length) console.log(`  Skipped (time limit): ${body.skipped.join(", ")}`);
console.log(`\n${body.passed}/${body.passed + body.failed} passed${body.failed ? ` — ${body.failed} FAILED` : ""}.\n`);
process.exit(body.failed ? 1 : 0);
