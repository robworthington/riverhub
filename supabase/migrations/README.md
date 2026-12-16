# Database migrations

## Naming — timestamp prefix, going forward

**New migrations use a UTC timestamp prefix, not a sequential number:**

```
supabase/migrations/YYYYMMDDHHMMSS_short_name.sql
```

Create one with the helper (it guarantees a unique name even across concurrent sessions):

```bash
scripts/new-migration.sh add_operator_role
# -> supabase/migrations/20261216140233_add_operator_role.sql
```

**Why:** the old sequential scheme (`0157_…`, `0158_…`) collides when two branches or two Claude Code
sessions add a migration at the same time — both reach for the same next number. We hit this three times
in Dec 2026. A 14-digit UTC timestamp is unique, is the Supabase-standard `version` format (it matches the
`supabase_migrations.version` column and `supabase db push`), and sorts **after** every existing `0001_…`
file, so ordering is preserved.

## Existing files

The sequential `0001_…` – `0159_…` files **keep their numbers** — do not renumber them. The switch is for
new migrations only.

## How migrations are applied

Migrations are applied to the national Supabase project (`scmtmyoxylnjqzaoysek`) and recorded in
`supabase_migrations.schema_migrations` by their **version** (the timestamp), independent of the filename
number — which is why the earlier duplicate `0157`/`0158` filenames caused no functional problem. There is
no `supabase db push` step in CI today; migrations are applied directly (e.g. via the Supabase tooling)
when a change lands.

## Concurrent sessions

Two sessions can each run `scripts/new-migration.sh` safely — the timestamps differ (the script also waits
out a same-second clash). If your migration depends on another that is still only on a sibling branch, say
so in the file header; order within one branch is by timestamp.
