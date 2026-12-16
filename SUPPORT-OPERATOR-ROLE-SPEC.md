# Support-operator role — build spec

*Scopes the restricted "support operator" site role (Option A in
[CLEAR-RIVERS-GROUP-ONBOARDING-PLAN.md](CLEAR-RIVERS-GROUP-ONBOARDING-PLAN.md)). It lets a trusted FoD
person (Holly) run **L2 group onboarding** — create groups, attach them to rivers, invite leads — without
any database access and **without the ability to take rivers live/offline**, which stays with the owner.
Builds on the roles/groups model (migrations 0125–0131, [ROLES-AND-GROUPS-SPEC.md](ROLES-AND-GROUPS-SPEC.md));
it was listed there as the unbuilt "onboarding operator".*

## The boundary this enforces

| Layer | Action | Owner (Rob) | **Operator (Holly)** | Why |
|---|---|---|---|---|
| L1 | Load river data / verify | ✅ | ❌ | needs DB password, outside the app |
| L1 | **Take a river live / offline** (`platform_set_live`) | ✅ | ❌ | **the go-live gate** — publishing an unverified river is the exact trap `scripts/verify-river.sh` guards; stays owner-only |
| L2 | View `/platform/rivers` and `/platform/groups` | ✅ | ✅ | needs the overview to work |
| L2 | Create a group (`platform_create_group`) | ✅ | ✅ | core onboarding |
| L2 | Attach / detach a group (`platform_attach`/`_detach`) | ✅ | ✅ | core onboarding |
| L2 | Invite a lead / member (`platform_invite`) | ✅ | ✅ | core onboarding |
| L2 | Approve an adopt-a-river request | ✅ | ✅ | adoption = create group + invite lead |
| — | Moderate photos / adoption queue | ✅ (+moderators) | ✅ | operator is a moderator superset (decided 16 Dec) |
| — | Edit imported river data (water_bodies, spills, WINEP…) | ✅ | ❌ | owner-only RLS (0127) unchanged |

The operator can fully prep a group on a **not-yet-live** river; nothing becomes public until the owner
flips `live=true` after verification. That is the clean L1/L2 split.

## Data model

1. **Add `operator` to the `site_role` enum** (currently `('owner','moderator')`, migration 0126 L21).
   ⚠️ *Postgres gotcha:* `alter type … add value` must be **committed before** any function/cast uses the
   new value. Do the `add value` in its own migration (or its own committed statement) ahead of the helper
   below — don't add-and-use in one transaction.
2. **New helper** `is_site_operator()` = owner **or** operator:
   ```sql
   create function public.is_site_operator() returns boolean
   language sql stable security definer set search_path = public, extensions as $$
     select exists (select 1 from site_roles s join profiles p on p.id = s.profile_id
       where s.profile_id = auth.uid() and s.role in ('owner','operator') and p.active)
   $$;
   ```
3. **Redefine `is_site_moderator()`** (0126 L98) to `role in ('owner','moderator','operator')`. Today it
   matches *any* `site_roles` row (implicit); making it explicit **and including operator** is how operators
   get the adopt-a-river queue (decided 16 Dec) — the whole adoption surface flows through
   `is_moderator()` → `is_site_moderator()`, so no 0107 changes are needed. Role hierarchy: owner ⊃
   operator ⊃ moderator-surface.

## RPC changes (`0131_platform.sql`)

Swap the owner gate for the operator gate on the **L2 subset only**; leave `platform_set_live` owner-only.

| Function | Current gate | New gate |
|---|---|---|
| `platform_rivers()` | `require_site_owner()` | `require_site_operator()` |
| `platform_groups()` | `require_site_owner()` | `require_site_operator()` |
| `platform_create_group()` | `require_site_owner()` | `require_site_operator()` |
| `platform_attach()` / `platform_detach()` | `require_site_owner()` | `require_site_operator()` |
| `platform_invite()` | `is_site_owner() or (moderator & first lead)` | `is_site_operator() or (moderator & first lead)` |
| **`platform_set_live()`** | `require_site_owner()` | **unchanged — owner only** |
| `sync_river_steward()` | internal | unchanged |

Add `require_site_operator()` (mirrors `require_site_owner`, raises `not_operator`). Keep all `revoke … from
public, anon` grants; the functions are security-definer so the gate is the enum check, not table grants.

*Adoption approval (decided yes):* no change to `0107` needed — `approve_adoption`/`decide_adoption` and
the adoption RLS all gate on `is_moderator()` → `is_site_moderator()`, which now includes operator. The
`/admin/adoptions` pages use `requireModerator()` (JS), which calls the same RPC, so operators get the
queue for free.

## App changes

- **`src/lib/auth.ts`** — add `isSiteOperator()` (rpc `is_site_operator`) and `requireOperator()` (owner or
  operator, else `/dashboard`), mirroring `isSiteOwner`/`requireOwner`.
- **`/platform/rivers` + `/platform/groups` pages** — guard with `requireOperator()` instead of
  `requireOwner()`.
- **`platform/actions.ts`** — `createGroup`, `attach`, `detach`, `invite` switch to `requireOperator()`;
  **`setLive` keeps `requireOwner()`** (and the RPC enforces it regardless).
- **`/platform/rivers` UI** — hide/disable the **take live/offline** control for non-owners (pass an
  `isOwner` flag to the page), so an operator never sees a button that would 403. Everything else stays.
- Nav: show the Platform menu to operators as well as owners.

## Granting an operator

No UI needed initially — the owner adds a row:
```sql
insert into site_roles (profile_id, role)
select id, 'operator' from profiles where id = '<holly-profile-uuid>';
```
(A later `/platform` admin screen to grant/revoke operators is a nice-to-have, out of scope here.)

## Security / what stays locked

- **No data writes.** Operator gets none of the 0127 owner-write policies (water_bodies, spills, WINEP,
  etc.). Those stay `is_site_owner()`.
- **No go-live.** `platform_set_live` stays owner-only in both the RPC and the action — double-gated.
- **No DB access, no secrets.** Everything is session RPCs; the operator never sees the DB URL or keys.
- **Operator is a moderator superset** — operators clear the adopt-a-river queue and the photo-report
  queue, but have no owner-only data-write or go-live powers. Pure moderators are unaffected.

## Test plan (dry-run in a rolled-back tx, impersonating each)

Impersonate an **operator**, an **owner**, a **lead**, and **someone with no site role**; assert:
- operator: can `platform_create_group`, `platform_attach`, `platform_invite`, read both platform RPCs;
  **cannot** `platform_set_live` (expect `not_owner`); **cannot** update `water_bodies`/`spill_events`.
- owner: unchanged (all pass).
- lead / nobody: `/platform/*` redirects; platform RPCs raise.
- `is_site_moderator()` returns false for a pure operator (no photo/adoption-queue access).
Then apply and re-check live, as the roles build did (0126–0131 pattern).

## Effort & scope

- **~1 small migration pair** (enum add-value; helper + moderator fix) + **~1 migration** editing the six
  platform functions' gates.
- **~5 small file edits** in `src/lib/auth.ts`, the two platform pages, `platform/actions.ts`, nav config.
- No new tables, no public-facing change, no data migration.

**Out of scope:** a grant/revoke UI for operators; operator-scoped audit log; letting operators load data or
go live (never). 

## Acceptance

Holly, granted `operator`, can take a group from "river is live" through created → attached → lead invited
→ accepted, entirely in the app, and **cannot** take any river live/offline or touch imported data. Rob's
owner experience is unchanged.
