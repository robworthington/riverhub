# Water-quality data-analysis roadmap

*Requirements for how Clear Rivers presents and analyses water-quality (bacterial) testing data.
Extracted 16 Dec 2026 from the water-quality **data-analysis** calls with Jon — the "River Water
Quality Scope" call (11 Oct 2026) and the "Jon Harvey" River Hub demo (7 Aug 2026). The ingestion /
licensing side is covered separately in [WATER-TESTING-DATA-SOURCES.md](WATER-TESTING-DATA-SOURCES.md);
this doc is about analysis and presentation.*

> Provenance note: in the scope call the data-analysis lead ("Jon") addresses the other participant as
> "George" and the diarisation labels are scrambled, so ideas below are attributed to "Jon (data lead)"
> rather than to a transcript label. Confirm whether this Jon is the same person as Jon Harvey before
> treating the two calls as one thread.

## Framing

Jon's central idea is a **three-tier user model over one dataset**, revealed by progressive
disclosure: a dead-simple risk verdict for the public, a correlation explorer for the
scientifically-minded, and investigative hotspot modelling for EA contacts and river groups. Scope is
drawn deliberately tight to start: **bacterial testing (E. coli)** at **specific high-use sites**,
building a statistical baseline under varying conditions — not exploratory "find a problem" sampling.

Clear Rivers already holds most of the raw inputs (EDM spills, EA rainfall/flow, the manual
`test_sites`/`test_results` citizen data, EA river-health verdicts, the map WQ layer and per-sampling-point
pages). The gap these requirements fill is the **analytical and presentation layer** on top of that data.

## Requirements

Status key: 🆕 net-new · 🟡 partly built, needs extending · ✅ built, formalise/confirm on national.

### A. Tiered presentation model

| ID | Requirement | Source | Status |
|----|-------------|--------|--------|
| **R1** | **Tier 1 — simple risk verdict.** Traffic-light high/medium/low for a site, abstracting away standard deviation and rainfall variance. | Scope | 🟡 (sampling-point pages exist; add simplified top layer) |
| **R2** | **Confidence score as a %.** A plain "86%"-style confidence figure with prominent caveats, instead of raw stats. Both agreed a percentage is the right abstraction for general users. | Scope | 🆕 |
| **R3** | **Tier 2 — correlation explorer.** Views for bacteria vs rainfall, bacteria vs sewage spills, and seasonal variation (summer/winter, best/worst months per site). | Scope | 🆕 (inputs already held) |
| **R4** | **Tier 3 — investigative hotspot modelling.** Let EA contacts and river groups model investigations to hone in on pollution hotspots, missed connections and industrial sources. (Jon's EA contact is migrating Access→Power BI and scraping his own tool.) | Scope | 🆕 |
| **R5** | **Progressive disclosure.** Start simplest; "do you want to go deeper?" teasers step users into Tiers 2–3 at their own pace. | Scope | 🆕 (cross-cutting UX) |

### B. Conversational / programmatic access

| ID | Requirement | Source | Status |
|----|-------------|--------|--------|
| **R6** | **MCP server over the WQ dataset.** Expose an MCP endpoint so users query the data in their own tool (Claude/ChatGPT), framed as the "go deeper" destination from Tier 1. Custom AI UI optional. | Scope | 🆕 |

### C. Scope & data model

| ID | Requirement | Source | Status |
|----|-------------|--------|--------|
| **R7** | **Bacterial-first scope (E. coli).** Anchor on "is the water going to make me sick?" = E. coli. Explicitly defer other bacteria, chemicals and animal-source tests behind a kept-open door. | Scope | 🟡 (state as a roadmap boundary) |
| **R8** | **Per-site statistical baseline, not exploratory.** Build a statistical understanding of bacteria at specific high-use sites under varying conditions. Leverages sites with 3 years of weekly, year-round data. | Scope | 🆕 (framing for existing data) |
| **R9** | **Multi-cadence ingest.** Weekly MCERTS lab cadence **and** daily rapid tests (FoRT's ~30-min tests), plus ad-hoc investigative sampling. | Scope | 🟡 (confirm daily-cadence handling) |
| **R10** | **Method/bias labelling.** Distinguish MCERTS vs Petrifilm and carry the Petrifilm-vs-MCERTS validation bias so comparisons are honest. | Scope / Dart data-align | 🟡 (test-type field exists; bias correction new) |

### D. Sensors & source-tracking

| ID | Requirement | Source | Status |
|----|-------------|--------|--------|
| **R11** | **Tryptophan + physical sonde ingest.** Valeport/SONDE tryptophan plus temperature, salinity, turbidity — with interpretation thresholds and caveats (tryptophan is contested, "an indicator of an indicator"). | Scope / demo thread | 🆕 |
| **R12** | **MST source-tracking results.** Store and surface microbial source-tracking (human/animal source) against sites. | Demo thread | 🆕 |
| **R13** | **Investigative signal detection.** Tidal-cycle peak detection (9am / 5–6pm misconnection signature) and upstream/downstream spot-sample comparison. | Demo thread | 🆕 (Tier-3) |

### E. Demoed capabilities to formalise (Jon Harvey call)

| ID | Requirement | Source | Status |
|----|-------------|--------|--------|
| **R14** | **Dry-spill method** — no rain on spill day + 4 preceding; <15-min events filtered as sensor noise. Matches `classify_spills`. | Demo | ✅ (keep documented) |
| **R15** | **Asset→treatment-works routing.** Determine which assets discharge to a given works. | Demo | 🟡 (known gap) |
| **R16** | **Capacity model** — census pop → connected households vs permitted dry-weather flow. | Demo | ✅ |
| **R17** | **Parish-level snapshot view** — assets, testing data, results, spill trends for parish councils/guardians. | Demo | ✅ (on national) |
| **R18** | **Incident data via EIR** — categorised + geolocated NURSE data for a region/time window. | Demo | 🆕 (mostly) |

### F. Process

| ID | Requirement | Source | Status |
|----|-------------|--------|--------|
| **R19** | **UX A/B testing with real swimmers.** Validate Tier-1 presentations with a representative panel before committing. | Scope | 🆕 (process) |

## Suggested sequencing

1. **Phase 1 — Tier-1 verdict + confidence.** R1, R2, R5, R8, R19. The highest-leverage public-facing
   win; turns existing per-site data into a plain risk verdict + confidence %, validated with swimmers.
2. **Phase 2 — Tier-2 analytics.** R3 (rainfall/spill/seasonality correlations), R10 (method/bias
   labelling), R9 (cadence). Builds on data already held.
3. **Phase 3 — Query layer.** R6 (MCP server) as the bridge from Tier 1 to deeper querying.
4. **Phase 4 — Investigative (Tier 3) + new sensor classes.** R4, R11, R12, R13, R15, R18.

## Open questions

- Is "Jon" (scope call) the same person as Jon Harvey? Affects who owns the backend data-modelling work.
- Division of labour from the scope call: Jon on **backend data aggregation/modelling**, the other
  participant on **frontend/presentation** — confirm who carries each on the Clear Rivers side.
- Confidence-score methodology (R2): what statistical basis produces the % and its caveats?
- Testing-data ownership (national vs per-river) was raised as a blocker in the Jon Harvey call —
  resolved in favour of the single national platform, but worth a line in any partner conversation.
