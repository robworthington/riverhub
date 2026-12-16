#!/usr/bin/env bash
# Create a new database migration with a timestamp-prefixed filename.
#
# Going forward we name migrations with a UTC timestamp prefix, not a sequential number, so two
# branches / Claude Code sessions adding a migration at the same time can never pick the same name.
# See supabase/migrations/README.md.
#
# Usage: scripts/new-migration.sh <snake_case_name>
#   e.g. scripts/new-migration.sh add_operator_role  ->  supabase/migrations/20261216140233_add_operator_role.sql
set -euo pipefail

name="${1:-}"
if [[ -z "$name" || ! "$name" =~ ^[a-z0-9_]+$ ]]; then
  echo "usage: $0 <snake_case_name>   (lower-case letters, digits, underscores)" >&2
  exit 1
fi

dir="$(cd "$(dirname "$0")/../supabase/migrations" && pwd)"
# 14-digit UTC timestamp — the Supabase-standard version format (matches supabase_migrations.version
# and `supabase db push`); sorts after every existing 0001_… file.
ts="$(date -u +%Y%m%d%H%M%S)"
# Guard against a same-second clash across concurrent sessions.
while compgen -G "$dir/${ts}_*" > /dev/null; do sleep 1; ts="$(date -u +%Y%m%d%H%M%S)"; done

file="$dir/${ts}_${name}.sql"
printf -- '-- %s_%s\n-- (describe the change)\n\n' "$ts" "$name" > "$file"
echo "$file"
