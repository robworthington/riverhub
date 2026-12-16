# Clear Rivers (riverhub) — notes for Claude Code

## Database migrations — use a timestamp prefix (not a sequential number)

New migrations are named with a 14-digit UTC timestamp prefix, **not** the old sequential `NNNN_` number:

```
supabase/migrations/YYYYMMDDHHMMSS_short_name.sql
```

Create one with: `scripts/new-migration.sh <snake_case_name>` (it generates a unique, timestamped file).

This avoids the number collisions that happen when two branches or two concurrent Claude Code sessions add
a migration at once. The existing `0001_…`–`0159_…` files keep their numbers — do not renumber them. Full
detail in [`supabase/migrations/README.md`](supabase/migrations/README.md).
