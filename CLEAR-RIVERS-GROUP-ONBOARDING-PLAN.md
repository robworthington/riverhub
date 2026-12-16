# Clear Rivers — group rollout & support plan

*Agreed approach for onboarding and supporting the river groups now asking to use Clear Rivers, and for
building the capacity to do it inside Friends of the Dart (FoD). Decisions taken 16 Dec 2026.
Companion to the user-facing [CLEAR-RIVERS-ONBOARDING-GUIDE.md](CLEAR-RIVERS-ONBOARDING-GUIDE.md) and the
technical [NATIONAL-ONBOARDING.md](NATIONAL-ONBOARDING.md). Contact PII for the groups below is kept in the
CRM doc, not in this repo.*

## Decisions

1. **Support model: Option A — build the restricted "support operator" role** (the roles spec's
   planned-but-unbuilt onboarding operator). Holly can then create groups, invite leads and manage members
   without any database access, so the owner (Rob) is only ever needed for the L1 data load.
2. **FoD rollout lead = Holly**, as a recognised role with allocated time.
3. **Funding: start now on initial funding; growth needs donor support.** Several interested groups are
   happy to be named in funding bids (RYWQG, Planet Wimborne) — the rollout and its unit costs become the
   case for that fundraising.

## 1. What "onboarding a river group" means — three layers

| Layer | What it is | Needs | Owner |
|---|---|---|---|
| **L1 — River onto the platform** | Config + data load (spills, rainfall, assets, WFD, EA WQ), verify, `live=true`, optional vanity subdomain | DB password, runs outside the app, dev skills | **Rob / owner only** |
| **L2 — Group & people** | Create the group on the river, invite the lead, members + base role + 8 tasks, approval on/off, branding/donate | In-app (`/platform/*`, `/g/<slug>`) | **Holly** (via support-operator role) |
| **L3 — Capability & engagement** | Train them to use it: sites, results, dry-spills, dossiers, the Collect→Analyse→Engage playbook | Materials, calls, hand-holding | **Holly** |

Only **L1** needs a developer. L2 + L3 are the FoD-owned capacity this plan builds.

## 2. The onboarding journey

0. **Triage** — confirm the river's water company (affects L1 effort), data readiness, and that the group
   has a lead + samplers.
1. **River live** on national (Rob, L1).
2. **Group created + lead invited** (Holly, L2) → lead accepts at `/auth/accept`.
3. **Lead builds the team** — invites members with base role + tasks; sets result-approval on/off.
4. **First use** — add test sites, enter/import results, explore spills, build a dossier.
5. **Embed** — rota, engagement, advocacy; light-touch support + community of practice.

## 3. Roles & responsibilities

| Who | Owns | Escalates / defers |
|---|---|---|
| **Rob / owner** | L1 onboarding, data pipeline, platform fixes, builds the support-operator role | — |
| **Holly / rollout lead** | L2 setup + L3 training, onboarding calls, first-line support, materials, the onboarding tracker, community of practice | DB/data/bugs → Rob |
| **Group lead** | Their members, roles/tasks, their testing data, local engagement | Platform issues → Holly |
| **Group members** | Granted tasks (sampling, data_entry, requests, regulatory, comms…) | → their lead |

**Support tiers:** self-serve docs → Holly (anything in-app) → Rob (L1, bugs, a new water company).

## 4. What we ask a new group to do (first 90 days)

1. **Set up** — lead accepts, invites 2–3 core people, picks approval setting, adds logo/links.
2. **Orient** — dashboard tour; weekly dry-spill review; find repeat-offender assets.
3. **Collect** — photograph priority outlets; stand up a sampling rota at 2–3 high-use sites; submit the
   EIR permit letter (shared template).
4. **Analyse** — build one evidence dossier for a high-confidence repeat offender.
5. **Engage** — take it to a parish council; apply for bathing-water designation if relevant.
6. **Embed** — adopt the River Guardians model; join the community of practice.

## 5. Support materials (build order)

| # | Material | Status |
|---|---|---|
| 1 | **Group Onboarding Guide** (master) | **drafted — this stack** |
| 2 | Quick-start 1-pager / checklist | to do (extract from the guide §4) |
| 3 | Role & tasks cheat-sheet | in the guide; pull out as a 1-pager |
| 4 | FAQ | in the guide; keep as the living FAQ |
| 5 | Data-entry SOP + sampling protocol | to do (from VOLUNTEER-DATA doc) |
| 6 | Video walkthroughs | to do |
| 7 | Templated comms (EIR, invite, parish/MP dossier) | EIR templates exist; collate |
| 8 | "What the platform does for you" explainer | exists; refresh for Clear Rivers |
| 9 | Holly's train-the-trainer pack + runbook | to do |

## 6. Phasing

- **Phase 0 — Decide (done):** Option A, Holly as lead, initial funding + donor growth. Pilot group = **RYWQG (Yealm)** — already part-onboarded and committee-backed, with a Spring 2027 deadline that gives a real target.
- **Phase 1 — Build the kit:** materials #1–#5 + #9, the onboarding tracker, and the **support-operator role** (L2 access for Holly without the DB).
- **Phase 2 — Pilot (Yealm):** Rob + Holly co-onboard RYWQG end-to-end; every question/snag feeds the FAQ + runbook.
- **Phase 3 — Holly solo:** Holly onboards the next groups; Rob only does L1 + escalations. Start monthly office hours + community of practice.
- **Phase 4 — Scale:** videos, templatise, grow with donor funding; revisit self-serve adoption.

## 7. Interested-group pipeline

Six groups/individuals have asked so far (source: *River Hub Interested Groups*, CRM doc — contact details
there). Water-company column drives L1 effort: groups in an already-onboarded company area are near-ready.

| Group | River | Water co. (confirm) | Platform readiness | Immediate next step |
|---|---|---|---|---|
| **River Yealm WQ Group (RYWQG)** | Yealm | SWW | **Part-onboarded** (test river, Nov 2026) — finish/verify + attach group | **Pilot.** Cost estimate to Tony; EIR templates to Jane; awaits two Nov committee approvals (YEM backs it, RYWQG leads) |
| **Friends of the River Axe** | Axe (Devon/Seaton) | SWW (confirm not a Wessex Axe) | Likely ready in SWW area | Forward two EIR templates; get her view on separate vs national site |
| **Drip Drip Tamar** | Tamar | SWW | Likely ready in SWW area | Share cost estimate (via Holly) |
| **Planet Wimborne** | Dorset (Stour/Allen?) | Wessex | Wessex area live — confirm the river | Send info pack + the fundraising figure; may help fundraise; happy to be named |
| **Ouse & Seaford Bay** (Emile) | Sussex Ouse | Southern | Southern area live — confirm river page | Confirm contact; advise on a south-east launch |
| **Mark Savill** (group TBC) | Wye, lower | Welsh Water / border | Lower Wye live | Call; note his software company could help dev; wary of the regulator route |

Most sit in company areas Clear Rivers has already onboarded, so L1 is light — mostly confirm/attach rather
than a fresh load. Several want a **single national site with their own area** (not a separate clone),
which is exactly the national model — reinforce that in replies.

## 8. Open items

- **Pricing / cost estimate** — several groups asked "how much?" (RYWQG, Planet Wimborne, Tamar). Decide a
  simple figure/model (free to use + a named fundraising ask) and put it in the info pack.
- **Confirm water company + river page** for Axe, Planet Wimborne, Ouse before quoting readiness.
- **Unit-cost tracking** (already being set up with Holly) feeds the donor case.
- **Self-serve adoption** stays owner-gated for now; revisit at Phase 4.
