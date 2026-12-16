# Clear Rivers — onboarding runbook (for Holly / FoD rollout lead)

*Internal operating manual for the person running group onboarding and support. Pairs with the user-facing
[Onboarding Guide](CLEAR-RIVERS-ONBOARDING-GUIDE.md) and [Quick start](CLEAR-RIVERS-QUICK-START.md), the
[rollout plan](CLEAR-RIVERS-GROUP-ONBOARDING-PLAN.md), and the technical [NATIONAL-ONBOARDING.md](NATIONAL-ONBOARDING.md).
Keep contact details in the CRM doc, not here.*

## Your remit

You own **L2 (group & people setup)** and **L3 (training & ongoing support)**. You do **not** touch the
database or load river data — that's **L1**, owner-only (Rob). You're first-line for anything in the app;
bugs, data loads and a new water company escalate to Rob.

**Access:** the restricted **support-operator** role (Option A) lets you use `/platform/rivers` and
`/platform/groups` to create groups, invite leads and manage members — without DB access.
⚠️ *Until that role ships, Rob does the `/platform/*` actions; you drive everything else (triage, the call,
materials, follow-ups). Flag to Rob which groups are waiting.*

## The onboarding runbook (per group)

**Stage 0 — Triage (you).**
- Confirm the river and **water company**. If it's an already-onboarded company (SWW, Wessex, Southern,
  Thames, Welsh Water…), L1 is light. A new company needs Rob's one-off adapter step — flag early.
- Check the group has a **lead** and at least a couple of samplers.
- Send the **info pack / cost reply** if they've asked "how much?" (use the agreed figure — see below).

**Stage 1 — River live (Rob, L1).**
- Raise an "onboard this river" request to Rob with: river name, water company, slug, any vanity domain
  wanted. Rob loads + verifies + flips live. Track it on the tracker; don't promise a date you can't keep.

**Stage 2 — Group & lead (you, support-operator).**
- On `/platform/rivers`, **create the group** on the river (or approve their adopt-a-river request).
- On `/platform/groups`, **invite the lead** (base role = lead). They get an email → `/auth/accept`.
- Confirm they accepted (nothing joins until the invited address accepts; links expire after **14 days** —
  resend if needed).

**Stage 3 — Onboarding call (you, L3).** 45–60 min. See agenda below. Help them invite 2–3 members, choose
the **result-approval** setting (leave on to start), and add logo/links.

**Stage 4 — First use (them, you coaching).** Dashboard tour, dry-spill review, add a site + a result,
look at the public page.

**Stage 5 — Embed (you, light touch).** Point them at the 90-day checklist; invite to **office hours** and
the **group community**; check in at ~2 and ~6 weeks.

## Onboarding tracker

One row per group, columns: Group · River · Water co. · **Stage (0–5)** · Lead invited? · Lead accepted? ·
Approval setting · Vanity domain? · Last contact · Next step · Owner. Review weekly; it's also the unit-cost
and donor-reporting source.

## Onboarding-call agenda (45–60 min)

1. What Clear Rivers does automatically vs what their group adds (5).
2. Live tour of their river page + members area (10).
3. Invite their team; explain base roles + the 8 tasks; set approval (10).
4. Do one loop live: add a site, enter a result (10).
5. Dry-spill review; find a repeat offender (10).
6. The 90-day checklist + where to get help; book a 2-week check-in (5).

## Templated comms (keep current copies in the shared drive)

- **Invite email** — short, warm, with the accept link and "set a password if new, expires in 14 days."
- **Info-pack / cost reply** — what they get, that it's free to use, the fundraising ask figure, and that
  we're happy to name them in bids if they're willing.
- **EIR templates** — the two existing requests (emergency overflows; STW permits + operating capacity +
  population). Send to the group's `requests`-task holder.
- **Onboarding-call booking** + **2-week / 6-week check-in** notes.

## Answering common questions

Use the Onboarding Guide **FAQ** as your script. The ones that come up most:
- *"How much?"* → free to use; we fundraise to run/grow it; the agreed figure + naming-in-bids.
- *"Who owns our data?"* → your group owns your sites/results/photos/requests; approved results are public;
  you keep them if you leave.
- *"Our river isn't South West Water."* → supported; some companies need a small one-off setup (Rob).
- *"Can we have our own web address?"* → yes, a vanity subdomain pointing at your river (Rob sets DNS/env).

## Escalate to Rob

- L1 data load, a new water company, or a river page missing/wrong data.
- Vanity subdomain (DNS + env is owner-only).
- Any bug, access problem, or anything touching the database.
- Granting/adjusting your support-operator access.

## Office hours & community of practice

- **Monthly office hours** — open call; bring-your-questions; demo one feature each time.
- **Group community** — a shared channel where groups swap templates and wins; you seed it and keep it
  alive. Groups sharing the same method is the point — let them help each other.

## Per-group effort (track for the donor case)

Rough shape to validate against reality and feed unit-cost tracking: triage + info reply (~1h), onboarding
call + prep (~2h), follow-ups/check-ins (~2–3h over the first weeks), plus a share of fixed time (materials,
office hours). Record actuals on the tracker so Charlotte can put credible figures in funding bids.

## Train-the-trainer (getting you up to speed)

1. Read the Onboarding Guide + Quick start as a group lead would.
2. Shadow Rob on the **Yealm/RYWQG pilot** end-to-end.
3. Co-run the next group with Rob; then run one solo with Rob on standby.
4. Keep this runbook and the FAQ current — every new question you field goes into the FAQ.
