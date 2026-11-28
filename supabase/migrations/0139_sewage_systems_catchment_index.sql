-- 0139: record the sewage_systems (organisation_id, catchment_identifier) unique index as a migration.
--
-- scripts/import_sewage_systems.py used to create this index itself, inside each river's load
-- transaction. `create unique index if not exists` takes a share lock on the whole table even when the
-- index already exists, so two rivers loading in parallel deadlocked on sewage_systems (W4 and W5a,
-- 28 Nov 2026). The script no longer creates it; this migration does, once. On the national database it
-- already exists, so this is a no-op there.

create unique index if not exists sewage_systems_org_catchment_uniq
  on public.sewage_systems (organisation_id, catchment_identifier)
  where catchment_identifier is not null;
